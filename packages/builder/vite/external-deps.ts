import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detect } from "package-manager-detector";
import { resolveCommand } from "package-manager-detector/commands";

/**
 * `externalDependencies` 的构建后链路：`install` 列出的包（排除并安装）要在产物目录附近解析到。
 *
 * 引擎的 Node 模块解析从脚本所在位置逐级向上找 node_modules（产物在
 * `.godot/GodotJS/...`，向上第一站就是产物目录自己的 node_modules），所以把包装在
 * 产物目录里，开发时（工程根也有 node_modules）和分发时（产物目录自包含）都能解析到。
 *
 * 流程：把被排除的包按当前工作区里实际安装的版本写进产物目录的 package.json，再执行
 * `npm install`。依赖清单没变且 node_modules 还在时跳过安装，watch 每轮不会重复装。
 */

export interface ExternalLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** 生成物 package.json 的包名。认这个字段来区分“构建器生成的”与“用户自己放的”。 */
const EXTERNAL_MANIFEST_NAME = "godot-angular-external";

/**
 * 把说明符归一为 npm 包名：`@scope/name/sub` → `@scope/name`，`name/sub` → `name`。
 * 相对路径、绝对路径、协议前缀（`res://` 等）不是包名，返回 null。
 */
export function packageNameOf(specifier: string): string | null {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || specifier.includes(":")) {
    return null;
  }
  const segments = specifier.split("/");
  if (specifier.startsWith("@")) {
    return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : null;
  }
  return segments[0] ?? null;
}

/** 从 workspaceRoot 起（含自身）向上找 `<dir>/node_modules/<pkg>/package.json` 的版本。 */
export function resolvePackageVersion(workspaceRoot: string, pkg: string): string | null {
  let dir = resolve(workspaceRoot);
  for (;;) {
    const manifest = join(dir, "node_modules", pkg, "package.json");
    if (existsSync(manifest)) {
      try {
        const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown }).version;
        if (typeof version === "string") return version;
      } catch {
        // package.json 坏了：继续向上找（pnpm 的软链场景上层可能有完整的一份）
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** 依赖清单 → package.json 的文本。固定字段顺序与两空格缩进，内容可直接 diff。 */
export function externalPackageJsonText(deps: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const name of Object.keys(deps).sort()) sorted[name] = deps[name];
  return `${JSON.stringify(
    {
      name: EXTERNAL_MANIFEST_NAME,
      version: "0.0.0",
      private: true,
      description: "godot-angular 构建生成：产物运行时所需的被排除依赖（npm install 装在这里）。手改会被下次构建覆盖。",
      dependencies: sorted,
    },
    null,
    2,
  )}\n`;
}

/**
 * 写产物目录的 package.json。返回是否发生了写入（内容一致时不写，调用方据此决定要不要装）。
 *
 * 已存在的文件不是本构建器生成的（name 对不上）时**不动它**：产物目录里出现用户自己的
 * package.json 说明依赖由用户管理，覆盖会把人家的文件洗掉。
 */
export function writeExternalPackageJson(
  outDir: string,
  deps: Record<string, string>,
  log: ExternalLogger,
): boolean {
  const target = join(outDir, "package.json");
  if (existsSync(target)) {
    let existing: { name?: unknown };
    try {
      existing = JSON.parse(readFileSync(target, "utf8"));
    } catch {
      existing = {};
    }
    if (existing.name !== EXTERNAL_MANIFEST_NAME) {
      log.warn(
        `产物目录里已有一份非构建器生成的 package.json（${target}），不覆盖、也不自动安装；` +
          "被排除的依赖请自行维护在那份文件里。",
      );
      return false;
    }
  }
  const text = externalPackageJsonText(deps);
  if (existsSync(target) && readFileSync(target, "utf8") === text) return false;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(target, text);
  return true;
}

/** `npm install` 的执行结果。runner 可注入，测试不必真的跑 npm。 */
export interface InstallResult {
  ok: boolean;
  /** 失败时的输出（stderr 优先），直接拼进构建日志 */
  output: string;
}
export type InstallRunner = (cwd: string) => InstallResult;

/**
 * 各包管理器的 install 附加参数：只装生产依赖、去噪音。两个易错点：pnpm 产物目录在
 * 工程内部，不加 `--ignore-workspace` 会被上层 pnpm workspace 接管拒绝安装；yarn berry
 * 不认 `--production`（它靠 NODE_ENV），传了会直接报错。表里没有的（deno 等）退回 npm。
 */
const INSTALL_EXTRA_ARGS: Record<string, string[]> = {
  npm: ["--omit=dev", "--no-audit", "--no-fund"],
  pnpm: ["--prod", "--ignore-workspace"],
  "pnpm@6": ["--prod", "--ignore-workspace"],
  yarn: ["--production"],
  "yarn@berry": [],
  bun: ["--production"],
};

export interface InstallPlan {
  command: string;
  args: string[];
}

/**
 * 用 package-manager-detector（Nuxt/Vite 生态通用库）判定工程用哪个包管理器：
 * 依次看 lockfile、package.json 的 packageManager / devEngines 字段，找不到时逐级
 * 向上查找；都没命中就退回 npm。
 */
export async function resolveInstallPlan(workspaceRoot: string, log: ExternalLogger): Promise<InstallPlan> {
  const detected = await detect({ cwd: workspaceRoot });
  const agent = detected?.agent ?? "npm";
  const extra = INSTALL_EXTRA_ARGS[agent];
  if (extra) {
    const resolved = resolveCommand(agent as never, "install", extra);
    if (resolved) return { command: resolved.command, args: resolved.args };
  }
  log.warn(`检测到包管理器 ${agent}，构建器没有它的安装命令写法，退回用 npm 安装。`);
  return { command: "npm", args: ["install", ...INSTALL_EXTRA_ARGS.npm] };
}

/** 在 cwd 里执行安装计划。Windows 上包管理器都是 .cmd 批处理，Node 不允许不经 shell
 * 直接 spawn（安全限制），只能开 shell；参数全是本文件常量，没有用户输入，无注入面。 */
export function runInstallPlan(plan: InstallPlan, cwd: string): InstallResult {
  const isWin = process.platform === "win32";
  const res = spawnSync(plan.command, plan.args, {
    cwd,
    encoding: "utf8",
    shell: isWin,
  });
  if (res.error) return { ok: false, output: String(res.error.message ?? res.error) };
  const output = `${res.stderr ?? ""}${res.stdout ?? ""}`.trim();
  return { ok: res.status === 0, output };
}

/**
 * 构建完成后的收尾。返回 false 表示“产物缺依赖且补救失败”（npm install 失败），调用方
 * 据此判构建失败——装不上依赖的产物运行时必然找不到包，不能当成功放行。
 *
 * 版本以当前工作区 node_modules 里实际安装的为准：开发时 import 到的就是这份，产物装
 * 同版本才能保证“测试过的代码 = 分发的代码”。工作区里找不到的包（workspace 链接等）
 * 只能警告，交给用户处理。
 */
export async function finalizeExternalDependencies(options: {
  installPackages: string[];
  workspaceRoot: string;
  outDir: string;
  log: ExternalLogger;
  runner?: InstallRunner;
}): Promise<boolean> {
  const names = [...new Set(options.installPackages.map(packageNameOf).filter((n): n is string => !!n))];
  if (names.length === 0) return true;

  const deps: Record<string, string> = {};
  for (const name of names) {
    const version = resolvePackageVersion(options.workspaceRoot, name);
    if (version) {
      deps[name] = version;
    } else {
      options.log.warn(
        `外部依赖 ${name} 在工作区的 node_modules 里找不到（workspace 链接 / 未安装？），` +
          "不会写入产物 package.json，需要自行安装到产物目录。",
      );
    }
  }
  if (Object.keys(deps).length === 0) return true;

  const changed = writeExternalPackageJson(options.outDir, deps, options.log);
  // 清单没变且 node_modules 还在（比如 watch 的下一轮）就不重复装；
  // 清空过产物目录时 node_modules 已随构建删除，needInstall 会自动把它带回来。
  const needInstall = changed || !existsSync(join(options.outDir, "node_modules"));
  if (!needInstall) return true;

  options.log.info(`向产物目录安装外部依赖：${Object.keys(deps).join(", ")}`);
  const result = options.runner
    ? options.runner(options.outDir)
    : runInstallPlan(await resolveInstallPlan(options.workspaceRoot, options.log), options.outDir);
  if (!result.ok) {
    options.log.error(`产物目录的安装依赖失败：\n${result.output}`);
    return false;
  }
  return true;
}
