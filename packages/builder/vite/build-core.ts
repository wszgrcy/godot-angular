import type { BuilderContext } from "@angular-devkit/architect";
import angular from "@analogjs/vite-plugin-angular";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { ReplaySubject } from "rxjs";
import { bufferedValuesFrom } from "rxjs-for-await";
import { exactRegex } from "@rolldown/pluginutils";
import { toPosix, withoutQuery } from "../shared/path";
import { idEndingWith } from "../shared/hook-filter";
import {
  build,
  loadConfigFromFile,
  mergeConfig,
  type InlineConfig,
  type Plugin,
  type UserConfig,
} from "vite";
import { assetsPlugin } from "./assets-plugin";
import { budgetsPlugin } from "./budgets-plugin";
import {
  POLYFILL_ENTRY_NAME,
  POLYFILL_ENTRY_SPECIFIER,
  polyfillPlugin,
} from "./polyfill";

import { cssPlugins, GLOBAL_CSS_VIRTUAL } from "./css-plugin";
import { entryImportLockPlugin } from "./entry-import-plugin";
import { godotInteropPlugin } from "./godot-interop";
import { finalizeExternalDependencies, type InstallRunner } from "./external-deps";
import { nodeExternalizeDepsPlugin, resolveExternalStrategy } from "./node-external";
import {
  normalizeAssets,
  normalizeEntries,
  normalizeGlobalStyles,
} from "./options";
import { assertEngineOutDir } from "./engine-out-dir";
import { globInputPaths } from "./glob-input";
import {
  applicationOptionsSchema,
  normalizeOptimization,
  type ApplicationOptions,
  type EntryPattern,
  type FileReplacement,
} from "./options-schema";

interface GodotViteEntry {
  /** 产物里的入口名，也是 Godot 侧 require 的名字 */
  name: string;
  file: string;
}

/**
 * 入口模式 → 入口表。名字 = 文件相对 workspaceRoot 的路径（去掉 .ts），不接受配置干预：
 * 引擎拿“产物路径去掉 .godot/GodotJS 前缀”反推 `.ts` 源码，名字只有等于源码位置这一种可能。
 * `.tscn` 里直接挂的脚本与代码里 `new` 出来的脚本类走的是同一条反推，所以两边共用这套命名。
 *
 * 多条模式命中同一个文件（glob 与显式路径重叠、或同一条写了两遍）只算一个入口；不同文件
 * 也不可能撞名——相对路径本身唯一。
 */
export function resolveEntries(
  workspaceRoot: string,
  patterns: EntryPattern[],
): GodotViteEntry[] {
  const out: GodotViteEntry[] = [];
  const taken = new Set<string>();
  for (const p of normalizeEntries(patterns)) {
    if (p.output) {
      throw new Error(
        `入口的 output 字段已移除（收到 “${p.output}”）：产物名必须等于源码相对工程根的路径，` +
          "另起目录会让引擎反推不到 .ts 源码。删掉 output 即可。",
      );
    }
    const found = globInputPaths(workspaceRoot, { glob: p.glob, input: p.input, ignore: p.ignore });
    if (found.length === 0) {
      // 路径转 posix：报错要能直接复制去命令行，也不能同一条消息里两种分隔符混着
      const shown = toPosix(p.input === "" ? workspaceRoot : resolve(workspaceRoot, p.input));
      throw new Error(`入口 glob 未匹配到任何文件：${p.glob}（input: ${shown}）`);
    }
    for (const { abs } of found) {
      // name 会作为 rollup 的 input 键与 [name] 使用，只认 /
      const name = relative(workspaceRoot, abs).replace(/\\/g, "/").replace(/\.(ts|cts|mts)$/, "");
      if (taken.has(name)) continue;
      taken.add(name);
      out.push({ name, file: abs });
    }
  }
  return out;
}

/**
 * 把废弃的 `scriptClassEntries` 并进 `entries`。
 *
 * 两者现在完全等价：场景里 `script = ExtResource(...)` 直接挂的脚本，与代码里 `new`
 * 出来的脚本类，受的是同一条引擎约束（产物名必须等于源码相对路径），所以不需要两个入
 * 口列表。分成两个时，同一个文件很容易被两边各列一次而变成两个入口，合成一张表后由
 * resolveEntries 按名字去重。
 *
 * 第二个返回值表示用到了废弃选项，调用方据此给出迁移警告。
 */
export function mergeEntryPatterns(
  entries: EntryPattern[],
  scriptClassEntries: EntryPattern[],
): { patterns: EntryPattern[]; usedDeprecated: boolean } {
  return {
    patterns: [...entries, ...scriptClassEntries],
    usedDeprecated: scriptClassEntries.length > 0,
  };
}

/**
 * 把 Vite 的 preload helper 换成直通实现。
 *
 * ESM 分包下每个动态 `import()` 都会被包一层 `__vitePreload(factory, deps)`，它靠往页面插
 * `<link rel=modulepreload>` 预热依赖。GodotJS 没有真 DOM，chunk 由引擎按 `res://` 自己加载，
 * 这层包装只剩副作用：helper 模块顶层就会跑 `document.createElement("link")` 探测支持度。
 * `build.modulePreload: false` 只能清空依赖列表，探测试探那一段仍然会生成，所以直接替掉它。
 */
const PRELOAD_HELPER_ID = "\0vite/preload-helper.js";

export function preloadHelperStubPlugin(): Plugin {
  return {
    name: "godot-angular-preload-helper-stub",
    enforce: "pre",
    resolveId: {
      filter: { id: exactRegex(PRELOAD_HELPER_ID) },
      handler() {
        return PRELOAD_HELPER_ID;
      },
    },
    load: {
      filter: { id: exactRegex(PRELOAD_HELPER_ID) },
      handler() {
        // 参数比 Vite 的实现少也没关系：多传的参数会被忽略，返回值就是 import() 的 Promise
        return "export function __vitePreload(baseModule) { return baseModule(); }";
      },
    },
  };
}

/**
 * 将产物中对兄弟 chunk 的相对 `require("./x")` 改写为 `res://` 绝对路径——GodotJS 会将
 * `require("./x")` 拼接为 `res:/x`（单斜杠）从而找不到文件。只处理以 ./ ../ 开头的字面量。
 * 必须在 generateBundle 完成：那里才知道 chunk 自身的产物路径，renderChunk 只能拿到源路径。
 */
export function godotRequirePlugin(resRoot: string): Plugin {
  return {
    name: "godot-angular-godot-require",
    enforce: "post",
    generateBundle(_info, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== "chunk") continue;
        const base = dirname(fileName);
        item.code = item.code.replace(
          /require\((['"])(\.{1,2}\/[^'"]+)\1\)/g,
          // join 已将 ./ 和 .. 折叠，仅剩“Windows 上 join 输出反斜杠”这一步需要归一
          (_full, _q: string, spec: string) =>
            `require(${JSON.stringify(`${resRoot}/${toPosix(join(base, spec))}`)})`,
        );
      }
    },
  };
}

/**
 * `loader` 选项：将某个扩展名作为纯文本 / base64 内联。官方六种中的 `file` / `dataurl` /
 * `binary` 在 Godot 语境下没有对应处理，schema 直接不接受，而不是静默降级为 text。
 */
function loaderPlugin(loader: Record<string, string> | undefined): Plugin[] {
  const entries = Object.entries(loader ?? {});
  if (!entries.length) return [];
  return entries.map(([ext, kind]) => ({
    name: `godot-angular-loader-${ext.replace(/\W/g, "")}`,
    enforce: "pre",
    load: {
      filter: { id: idEndingWith(ext) },
      handler(id: string) {
        // 读取文件前移除查询串：id 可能是 `./x.txt?raw`
        const source = readText(withoutQuery(id), kind === "base64" ? "base64" : "utf8");
        return `export default ${JSON.stringify(source)}`;
      },
    },
  })) as Plugin[];
}

function readText(id: string, encoding: "utf8" | "base64"): string {
  // 给定 encoding 时返回 string（base64 是编码后的字符串，不是 Buffer）
  return readFileSync(id, encoding);
}

/** 不在 schema 中的内部通道，由 builder 入口在 parse **之后**附加。 */
export type GodotViteBuildInternals = {
  /**
   * 追加到 vite plugins 末尾。`runGodotViteWatch` 靠它注入每轮完成的 observer。
   */
  extraPlugins?: Plugin[];
  /**
   * 直接给定 input（名字 → id），跳过 `entries` 的 glob。
   * 引擎测试用它将入口替换为虚拟模块：场景脚本不应让使用方自行编写一份。
   */
  inputOverride?: Record<string, string>;
  /**
   * 替换安装执行器（测试用）。默认自动判定工程的包管理器（lockfile / packageManager
   * 字段，npm / pnpm / yarn / bun）后执行它的生产依赖安装。
   */
  installRunner?: InstallRunner;
};

/**
 * 构建核心接收的选项：已经过 `parseOptions` 的形状 + 内部字段。
 *
 * 使用 InferOutput（而不是 InferInput）是故意的：默认值已由 schema 补齐，这里每个
 * 字段都存在，因此下游不需要 `?? 默认值`。调用方必须先 parse，否则类型对不上。
 *
 * 两条链路共用这个核心，而 `styles` 只存在于 application 的 schema（vitest 那边在 schema
 * 层就拒掉了它），所以它是唯一被放宽成可选的字段：`Omit` 掉再 `Partial` 回来，其余字段
 * 仍严格取自 ApplicationOptions，schema 加字段时这里不会漏。缺省 = 没有全局样式表。
 */
export type GodotViteBuildOptions = Omit<ApplicationOptions, "styles"> &
  Partial<Pick<ApplicationOptions, "styles">> &
  GodotViteBuildInternals;

export async function runGodotViteBuild(
  options: GodotViteBuildOptions,
  context: BuilderContext,
): Promise<{ success: boolean }> {
  const prepared = await prepareConfig(options, context);
  if (!prepared) return { success: false };
  const { config, entryCount, outDir } = prepared;
  try {
    await build(config);
  } catch (err) {
    context.logger.error(formatBuildError(err));
    return { success: false };
  }
  if (!(await finalizeExternal({ ...options, outDir }, context))) return { success: false };
  context.logger.info(
    `已生成 ${entryCount} 个入口 → ${relative(context.workspaceRoot, resolve(context.workspaceRoot, options.outputPath))}` +
      "（产物名 = 源码相对工程根的路径）",
  );
  return { success: true };
}

/**
 * 构建产物完成后的外部依赖收尾：写产物 package.json + 按工程的包管理器自动安装。
 * 没有要安装的包时零操作。
 */
async function finalizeExternal(
  options: GodotViteBuildOptions & { outDir: string },
  context: BuilderContext,
): Promise<boolean> {
  const strategy = resolveExternalStrategy(options.externalDependencies);
  return finalizeExternalDependencies({
    // 安装清单只包含排除并安装的包；关闭机制（enable:false）时清单为空，收尾零操作
    installPackages: strategy ? strategy.install : [],
    workspaceRoot: context.workspaceRoot,
    outDir: options.outDir,
    log: context.logger,
    runner: options.installRunner,
  });
}

/**
 * watch 形态：每轮构建完成 yield 一次结果，进程不退出。watch 只保证产物是新的，Godot
 * 将 .js 作为 Script 资源缓存，不重启或不 `--import` 就看不到新内容——价值在于“修改后立即
 * 得知能否编译成功”，而不是热替换。轮次靠一个观察插件的 buildEnd 推进，事件流用 ReplaySubject
 * 桥接为异步迭代，保证不丢轮次。
 */
export async function* runGodotViteWatch(
  options: GodotViteBuildOptions,
  context: BuilderContext,
): AsyncGenerator<{ success: boolean }> {
  const cycles = new ReplaySubject<boolean>();
  const observer: Plugin = {
    name: "godot-angular-watch-cycle",
    // 失败轮**也会**走到这里（err 非空），且本钩子先于 vite 自身的错误输出被调用
    buildEnd(err?: Error) {
      cycles.next(!err);
    },
  };

  const prepared = await prepareConfig(
    {
      ...options,
      watch: true,
      extraPlugins: [...(options.extraPlugins ?? []), observer],
    },
    context,
  );
  if (!prepared) {
    yield { success: false };
    return;
  }

  // watch 下 build() 不会等待全部轮次，它 resolve 出来的是 rolldown 的 watcher。健康 watch
  // 下这个 promise **不会 settle**，不能当作收尾点（收尾在下面的 finally）。此处保留 catch 仅为
  // 兜底：确实 reject 时若不挂 handler 会变成 unhandled rejection 直接终止进程。
  build(prepared.config).catch((err: unknown) => {
    context.logger.error(formatBuildError(err));
    cycles.next(false);
  });

  // 此处故意不注册 SIGINT 监听：Node 的规则是“有监听器就接管”，而 complete() 只能结束
  // 本构建器的循环，支撑事件循环的是 rolldown watcher 的句柄（无法获取、无法关闭）。注册监听后
  // Ctrl-C 反而从“立即终止”变成“无法退出”。

  try {
    // bufferedValuesFrom：一轮不丢——消费端尚未 yield 完就编译完成的几轮，会以数组形式一次性传递
    for await (const batch of bufferedValuesFrom(cycles)) {
      for (const ok of batch) {
        // 外部依赖收尾靠“清单没变且 node_modules 还在”跳过重复安装；首轮装完后
        // 后续轮几乎都是空操作。失败轮不收尾：产物是坏的，装依赖没有意义。
        const settled = ok && (await finalizeExternal({ ...options, outDir: prepared.outDir }, context));
        if (settled) {
          context.logger.info(
            `已生成 ${prepared.entryCount} 个入口 → ${relative(
              context.workspaceRoot,
              resolve(context.workspaceRoot, options.outputPath),
            )}${options.watch ? "（watch）" : ""}`,
          );
        } else {
          context.logger.warn(`本轮构建失败（watch 继续监听，文件修改后将自动重新构建）`);
        }
        // 失败不结束生成器：watch 的语义就是“出错后继续监听”，修改后下一轮自动到来
        yield { success: settled };
      }
    }
  } finally {
    // 结束 Subject：使 bufferedValuesFrom 的异步迭代收尾，不留挂着的订阅
    cycles.complete();
  }
}

/** 组装 vite 配置。返回 null 表示选项本身不合法，已输出日志。 */
async function prepareConfig(
  options: GodotViteBuildOptions,
  context: BuilderContext,
): Promise<{ config: InlineConfig; entryCount: number; outDir: string } | null> {
  const {
    entries,
    tsConfig,
    outputPath,
    polyfills,
    optimization,
    sourceMap,
    define,
    externalDependencies,
    fileReplacements,
    assets,
    styles,
    deleteOutputPath,
    outputHashing,
    preserveSymlinks,
    conditions,
    loader,
    budgets,
    statsJson,
    watch,
    poll,
    logLevel,
    compilation,
  } = options;

  // 外部化判定始终由 vite-plugin-externalize-deps 承担：引擎自带模块与 Node 内置模块
  // 是运行时事实（引擎/Node 提供，打包必炸），不管开关都外部；开关只决定用户依赖
  // 的两列（exclude/install）与自动安装是否生效
  const externalStrategy = resolveExternalStrategy(externalDependencies) ?? {
    exclude: [],
    install: [],
    pluginOptions: {},
  };

  // 引擎只认 .godot/GodotJS 前缀，写到外面时带导出属性的脚本类会让引擎硬崩，
  // 原因见 script-class-path.ts 顶部。
  const outRel = assertEngineOutDir(outputPath);
  const outDir = resolve(context.workspaceRoot, outRel);
  const outResRoot = `res://${outRel}`;

  // 布尔与对象两种书写在此处归一，下游仅读取 `.scripts`
  const optimize = normalizeOptimization(optimization);

  // 入口表：废弃的 scriptClassEntries 已并进 entries（见 mergeEntryPatterns）
  const { patterns: entryPatterns, usedDeprecated } = mergeEntryPatterns(
    entries,
    options.scriptClassEntries,
  );
  if (usedDeprecated) {
    context.logger.warn(
      "scriptClassEntries 已废弃（与 entries 等价），请把它的条目合并进 entries。" +
        "本次构建已自动并入，行为不变；该选项后续版本会移除。",
    );
  }

  // inputOverride 把入口换成虚拟模块（引擎测试用），entries 照建不误：引擎测试也要带脚本类
  const input: Record<string, string> = {};
  if (entryPatterns.length) {
    try {
      for (const e of resolveEntries(context.workspaceRoot, entryPatterns)) {
        input[e.name] = e.file;
      }
    } catch (err) {
      context.logger.error((err as Error).message);
      return null;
    }
  }
  if (options.inputOverride) {
    Object.assign(input, options.inputOverride);
  } else if (!Object.keys(input).length) {
    context.logger.error("entries 未配置任何入口");
    return null;
  }
  const entryCount = Object.keys(input).length;
  // 补丁入口是**虚拟的、必带的**：内容第一行写定对构建器补丁模块的 import（见
  // `MANDATORY_POLYFILL_SPECIFIER`），用户 polyfills 只能往后追加。它作为入口必然单独成文件
  // 且不会被摇树，随后由 polyfillPlugin 将 require 写回每个入口顶部。inputOverride（引擎测试）
  // 同样适用。
  const extras = [...polyfills];
  // 全局样式表挂在补丁入口后面：那个入口的存在就是为了抢在 Angular 之前求值，
  // 而全局 CSS 必须在第一个组件创建前就已存在（application 层样式表）。
  const globalStyles = normalizeGlobalStyles(styles, context.workspaceRoot);
  if (globalStyles.length) extras.push(GLOBAL_CSS_VIRTUAL);

  const log = (level: "warn" | "info", msg: string): void => {
    if (level === "warn") context.logger.warn(msg);
    else context.logger.info(msg);
  };

  // 入口名必须稳定：Godot 的 .tscn 按名字引用脚本，hash 只能加在共享 chunk 上。
  const hashed = outputHashing === "bundles" ? "-[hash]" : "";

  const config: InlineConfig = {
    configFile: false,
    root: context.workspaceRoot,
    mode: optimize.scripts ? "production" : "development",
    logLevel,
    cacheDir: resolve(context.workspaceRoot, ".ng-cache"),
    // 裸 `global` 必须编译期替换：GodotJS 中 global/self/window 全不存在，而很多“自动注入
    // 全局”的库写 (typeof self !== "undefined" ? self : global)。运行时补 globalThis.global
    // 无法补救——它在模块体内求值，早于本构建器的任何代码。
    // ngDevMode 在两个方向均固定定义：优化开启时 false（告警分支连同文案被摇除），否则 true。
    // 不可仅在优化时定义：否则未优化产物中它将成为自由标识符，运行期一经读取即抛
    // ReferenceError（GodotJS 无可供挂载的 window）。声明见仓库根 typings/ng-dev-mode.d.ts。
    define: {
      global: "globalThis",
      ngDevMode: optimize.scripts ? "false" : "true",
      ...define,
    },
    resolve: {
      dedupe: ["@angular/core", "@angular/common", "@angular/router", "@angular/platform-browser", "rxjs"],
      ...(preserveSymlinks === undefined ? {} : { preserveSymlinks }),
      ...(conditions?.length ? { conditions } : {}),
    },
    plugins: [
      // 外部化判定（只读 package.json 生成 external 判定，不参与其它钩子，顺序无关）
      nodeExternalizeDepsPlugin(externalStrategy, context.workspaceRoot),
      preloadHelperStubPlugin(),
      ...loaderPlugin(loader),
      // polyfill 由一个插件同时管理两头（虚拟入口 + 产物层注入 require）。必须在最前面：
      // 它的 resolveId 要抢在 vite 核心解析之前
      polyfillPlugin({ resRoot: outResRoot, extras }),
      // 入口之间互相 import 时锁到对方的产物文件（必须在 angular 之前，见插件顶部说明）
      entryImportLockPlugin(input, (m) => context.logger.info(m)),
      ...angularPlugins(tsConfig, fileReplacements, compilation, context),
      // CSS 通道（源码层 styleUrls 守卫 + 全局样式虚拟模块）。数组位置只决定同阶段的先后，
      // 真正的顺序由 enforce 决定（源码层必须抢在 analog 之前）。
      ...cssPlugins({
        globalStyles,
        workspaceRoot: context.workspaceRoot,
        log: (m) => context.logger.info(m),
      }),
      // 必须在 godotRequirePlugin 之前：它改的是**模块源码**里的 import，而
      // godotRequirePlugin 改的是**产物**里的 require，两者不在一个阶段。
      godotInteropPlugin((m) => context.logger.info(m)),
      godotRequirePlugin(outResRoot),
      assetsPlugin(normalizeAssets(assets), context.workspaceRoot),
      budgetsPlugin({ budgets, statsJson, log }),
      ...(options.extraPlugins ?? []),
    ],
    build: {
      outDir,
      emptyOutDir: options.deleteOutputPath,
      sourcemap: sourceMap,
      // ESM 分包下 Vite 会给动态 import 包一层 preload-helper，靠 `document.getElementsByTagName`
      // 往页面插 `<link rel=modulepreload>`。GodotJS 没有真 DOM（引擎自己按 res:// 加载 chunk），
      // 这层只会把测试环境弄坏，整块关掉。
      modulePreload: false,
      minify: optimize.scripts ? "esbuild" : false,
      target: "es2022",
      ...(watch
        ? {
          watch: {
            buildDelay: 100,
            ...(poll ? { usePolling: true, pollInterval: poll } : {}),
          },
        }
        : {}),
      rollupOptions: {
        // 外部化判定全部由 plugins 里的 nodeExternalizeDepsPlugin 负责（见 node-external.ts）
        input: { ...input, [POLYFILL_ENTRY_NAME]: POLYFILL_ENTRY_SPECIFIER },
        // 不设这个，入口的具名导出会被摇掉且**不报错**（整个 App 组件会跟着一起消失）
        preserveEntrySignatures: "strict",
        output: {
          // 引擎按扩展名分流：`.js` / `.cjs` 被包成 CommonJS 函数执行，只有 `.mjs` 交给
          // V8 自己的模块机制。产物全部用 `.mjs`，`import` / `export` / `import.meta`
          // 才是标准语义（代价：产物里的相对路径必须带扩展名，rollup 本来就会写全）。
          format: "es",
          // 脚本类入口名自带相对目录（如 src/fixtures/probe），rollup 会照原样建目录，
          // 正好等于引擎反推 .ts 源码时要求的位置。
          entryFileNames: "[name].mjs",
          chunkFileNames: `chunks/[name]${hashed}.mjs`,
        },
      },
    },
  };

  if (options.viteConfig) {
    const merged = await mergeUserViteConfig(config, options.viteConfig, context);
    if (!merged) return null;
    return { config: merged, entryCount, outDir };
  }
  return { config, entryCount, outDir };
}

function angularPlugins(
  tsConfig: string,
  fileReplacements: FileReplacement[] | undefined,
  compilation: ApplicationOptions["compilation"],
  context: BuilderContext,
): Plugin[] {
  return angular({
    tsconfig: tsConfig,
    workspaceRoot: context.workspaceRoot,
    // ngp：Angular 官方编译器的新版本地实现（随插件一起附带的 wasm 包），整程序一次分析。
    compilation,
    // 产物里必须有最终的 Ivy 定义，JIT 形态在引擎里没人能补上（构建期也不跑 JIT 编译）。
    // 显式写死而不是留空：analog 在 Vitest 环境下会把 jit 默认成 true。
    jit: false,
    // 模板与类型诊断需要 TypeScript 7 的原生检查器（tsgo/tsrs），本构建链不引入；
    // 类型检查一律交给 pnpm typecheck 与编辑器（与 analog 2.x 时代的行为一致）。
    // 注意这只关掉语义/模板类型检查，ngp 的 DOM schema 校验（未知标签、未知属性绑定）仍然会报错。
    disableTypeChecking: true,
    // fileReplacements 直接交给 analog：它自身有一个 resolveId 版的 replaceFiles 插件，语义与
    // 官方一致。不要改为 vite resolve.alias——alias 比对的是**未解析的说明符**（`./env`），
    // 而 fileReplacements 给出的是文件路径，正则永远不会命中。
    ...(fileReplacements?.length ? { fileReplacements } : {}),
  });
}

/**
 * 逃生口：将用户 vite 配置叠加在本构建器的配置之上（vite 的 loadConfigFromFile + mergeConfig）。
 * plugins 是追加而不是替换——本构建器的插件若被顶掉，产物直接无法运行。
 */
async function mergeUserViteConfig(
  config: InlineConfig,
  viteConfig: string,
  context: BuilderContext,
): Promise<InlineConfig | null> {
  const path = resolve(context.workspaceRoot, viteConfig);
  let loaded: { config: UserConfig } | null;
  try {
    loaded = await loadConfigFromFile({ command: "build", mode: config.mode ?? "production" }, path, context.workspaceRoot);
  } catch (err) {
    context.logger.error(`viteConfig 读取失败（${viteConfig}）：${formatBuildError(err)}`);
    return null;
  }
  if (!loaded) {
    context.logger.error(`viteConfig 指向的文件未导出任何配置：${viteConfig}`);
    return null;
  }
  return mergeConfig(config, loaded.config) as InlineConfig;
}

/** vite/rollup 将插件名、文件、代码帧挂在 error 对象上，String() 只剩第一行 */
function formatBuildError(err: unknown): string {
  const e = err as { message?: string; plugin?: string; frame?: string };
  const parts = [e.message ?? String(err)];
  if (e.plugin) parts.unshift(`[${e.plugin}]`);
  if (e.frame) parts.push(e.frame);
  return parts.join("\n");
}
