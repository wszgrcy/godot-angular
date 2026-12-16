import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin, ViteUserConfig } from "vitest/config";
import type { PoolRunnerInitializer, VitestPluginContext } from "vitest/node";
import type { EngineOptions } from "../../vite/options-schema";
import { ensureImported, requireGodotBin } from "../../shared/godot-bin.js";
import { GodotPoolWorker } from "./pool-worker.js";
import { GodotVitestSession } from "./session.js";

/** 引擎侧选项：端口与超时不在此列，它们属于会话，见 `session` 字段 */
export type GodotEngineLaunchOptions = Partial<
  Omit<EngineOptions, "port" | "connectTimeout">
>;

export interface GodotEngineVitestOptions extends GodotEngineLaunchOptions {
  /**
   * 已 `start()` 的宿主会话。端口在它 start 的那一刻就定了（起始值被占则已自增），
   * 写进产物的、宿主监听的、启动引擎时传的都是同一个 `session.port`。
   *
   * 为什么由调用方创建而不是插件内部：顺序必须是“开监听 → 构建 → 启动引擎”，
   * 端口晚一步确定就来不及写进产物，而插件挂钩子时构建已经跑完了。
   */
  session: GodotVitestSession;
  /** spec 文件 glob（相对 workspaceRoot），直接用作 vitest 的 `include`；不传则用调用方配的 `test.include` */
  specInclude?: string[];
  exclude?: string[];
}

/**
 * 将 vitest 的文件执行搬进真实 GodotJS 进程：宿主照常运行 vitest，只将
 * “执行一个文件”换成往 WebSocket 发一条 WorkerRequest，由引擎内的常驻 worker 执行。
 *
 * 使用自定义 pool 而不是 browser provider：引擎中 fetch / XHR / 动态 import 全不可用，
 * 无法获取 vitest 那个 `/__vitest_test__/` 页面和它的模块图，provider 换不掉这一层地基。
 */
export function godotEngineTest(options: GodotEngineVitestOptions): Plugin {
  const { session } = options;
  let child: ChildProcess | undefined;

  return {
    name: "vitest-godot-pool",
    /** 默认开启 `test.globals`：引擎端据此决定是否需要 `registerApiGlobally()`，未开启则裸 `describe` 直接 ReferenceError 并一直等到超时 */
    config(config: ViteUserConfig): void {
      const test = (config.test ??= {});
      if (test.globals === undefined) test.globals = true;
    },

    configureVitest(context: VitestPluginContext): void {
      const { project } = context;
      const poolRunner: PoolRunnerInitializer = {
        name: "godot",
        // 引擎只有一个常驻 worker，所有 PoolWorker 都是它的代理，不传递序号
        createPoolWorker: () => new GodotPoolWorker(session),
      };

      project.config.pool = poolRunner.name;
      project.config.poolRunner = poolRunner;
      // 并发固定为 1：引擎只有一个运行环境，session 也只保存一条 socket
      project.config.maxWorkers = 1;
      // 常驻环境，而不是可丢弃进程：隔离会让每个文件重新等待一次 worker-ready
      project.config.isolate = false;
      if (options.specInclude?.length) {
        project.config.include = options.specInclude;
      }
      if (options.exclude) project.config.exclude = options.exclude;


      void session
        .start()
        .then(() => launchEngine(options, session.port))
        .then((proc: ChildProcess | undefined) => {
          child = proc;
        })
        .catch((err: Error) => {
          process.stderr.write(`[cuj-vitest] ${err.message}\n`);
        });
    },

    closeBundle(): void {
      terminate(child);
      child = undefined;
    },
  };
}

/**
 * 记下由 builder 主动终止的进程：信号终止后子进程没有退出码（Node 报 null），
 * 光看退出码分不清“宿主收尾时主动终止”和“引擎自己被信号杀死（崩溃、OOM）”。
 */
const hostKilled = new WeakSet<ChildProcess>();

/** SIGTERM 后给出有限宽限期，未退出则 SIGKILL（引擎卡在未返回的调用中时会接收 SIGTERM 但不退出） */
function terminate(proc: ChildProcess | undefined): void {
  if (!proc || proc.exitCode !== null) return;
  hostKilled.add(proc);
  proc.kill("SIGTERM");
  const hard = setTimeout(() => {
    if (proc.exitCode === null) proc.kill("SIGKILL");
  }, 5_000);
  // 已正常退出时不要让这个 timer 继续维持事件循环
  proc.once("exit", () => clearTimeout(hard));
  hard.unref?.();
}

/** 拉起引擎进程。返回 undefined 表示按配置不应由宿主启动。 */
async function launchEngine(
  options: GodotEngineLaunchOptions,
  port: number,
): Promise<ChildProcess | undefined> {
  if (options.noLaunch || !options.projectPath || !options.scene) return undefined;
  const root = process.cwd();
  const projectDir = resolve(root, options.projectPath);
  if (!existsSync(projectDir)) {
    throw new Error(`projectPath 不存在：${projectDir}`);
  }
  const bin = requireGodotBin(root, options.godotBin);
  ensureImported(projectDir, bin);
  // 有头模式用于截图取像素；默认无头。见 `engineOptionsSchema.headless` 的说明。
  const launchArgs = options.headless === false ? [] : ["--headless"];
  /*
   * `--fixed-fps` 把每帧时长从“量真实时钟”改成“直接声明为 1/N 秒”，物理因此不再被钉在
   * 每秒 N 步上，可以按 CPU 速度跑完，而 `delta` 与实时同步时一致。等物理帧的用例由此
   * 从“等墙上时间”变成“等计算”，实测 240 帧 4002ms → 1ms。详见 schema 里的 `fixedFps`。
   */
  if (options.fixedFps && options.fixedFps > 0) {
    launchArgs.push("--fixed-fps", String(options.fixedFps));
  }
  const proc = spawn(bin, [...launchArgs, "--path", projectDir, options.scene], {
    env: { ...process.env, CUJ_WS_PORT: String(port) },
  });
  // 引擎自身的 stdout 中 [EVITEST]/[JS] 那些行是有用的诊断，透传输出。
  proc.stdout?.on("data", (d: Buffer) => process.stdout.write(d));
  proc.stderr?.on("data", (d: Buffer) => process.stderr.write(d));
  proc.on("exit", (code, signal) => {
    const how =
      code !== null
        ? `退出码 ${code}`
        : hostKilled.has(proc)
          ? `宿主收尾时主动终止，信号 ${signal}`
          : `异常终止，信号 ${signal}`;
    process.stdout.write(`[cuj-vitest] 引擎进程已退出（${how}）\n`);
  });
  const bye = (): void => {
    terminate(proc);
  };
  process.once("exit", bye);
  process.once("SIGINT", bye);
  return proc;
}
