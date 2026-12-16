import * as v from "valibot";
import { DEFAULT_ENGINE_PORT } from "../shared/engine-port";
import { GODOTJS_OUT_DIR } from "./engine-out-dir";

/* ------------------------------------------------------------------ *
 * 子形状
 * ------------------------------------------------------------------ */

/** 官方 `fileReplacements` 的一项 */
export const fileReplacementSchema = v.object({
  replace: v.pipe(v.string(), v.description("被替换的文件（相对 workspaceRoot）。")),
  with: v.pipe(v.string(), v.description("用于替换的目标文件。")),
});

/** 官方 `assetPattern`：字符串等价于 `{ glob }` */
export const assetPatternSchema = v.union([
  v.string(),
  v.looseObject({
    glob: v.pipe(v.string(), v.description("匹配模式。")),
    input: v.optional(
      v.pipe(v.string(), v.description("搜索根目录，相对 workspaceRoot。")),
    ),
    output: v.optional(
      v.pipe(v.string(), v.description("输出子目录，相对 outputPath。")),
    ),
    ignore: v.optional(v.pipe(v.array(v.string()), v.description("排除的 glob。"))),
  }),
]);

/**
 * `optimization` 的一项：布尔等价于所有子项同时开启或同时关闭，对象形式逐项指定。
 *
 * 上游另有 `styles` 与 `fonts` 两项，本包无对应处理能力（CSS 不压缩、字体不内联），
 * 因此不予接受：书写时将被直接拒绝，而非接受后静默无效。
 *
 * 此处不带 `v.transform`：JSON Schema 生成器不支持 transform（选项 schema 需参与生成），
 * 归一化置于 `normalizeOptimization`，由消费方显式调用。
 *
 * 子对象使用 `strictObject`：其余选项沿用“丢弃未声明键”的口径，但 `styles` / `fonts` 是
 * 上游实际存在的键，静默丢弃会造成“配置已写入但无效果”的假象，此处要求直接报错。
 */
export const optimizationSchema = v.union([
  v.boolean(),
  v.strictObject({
    scripts: v.optional(
      v.pipe(
        v.boolean(),
        v.description("JS 压缩，并将 ngDevMode 定义为 false（运行期告警随之停止）。"),
      ),
    ),
  }),
]);

/** 归一化后的 `optimization`：下游仅可见这一种形状 */
export interface NormalizedOptimization {
  scripts: boolean;
}

/**
 * 将 `true` / `false` / `{ scripts }` 归一为一个对象。
 *
 * 来源：angular-cli `utils/normalize-optimization.ts` 的 `normalizeOptimization`
 * 等级：仅思路一致（上游另需处理 styles / fonts，本包仅涉及 scripts）
 */
export function normalizeOptimization(
  raw: v.InferInput<typeof optimizationSchema> | undefined,
): NormalizedOptimization {
  if (raw === undefined || typeof raw === "boolean") return { scripts: raw === true };
  return { scripts: raw.scripts === true };
}

/**
 * 来源：无
 *
 * 官方 `styles` 的一项：字符串等价于 `{ input }`。上游的 `bundleName` / `inject` 故意
 * 不接受（`v.object` 严格，多余键直接报错）——那两个字段描述的是样式进入哪个 HTML 入口，
 * 而 Godot 没有 HTML。
 */
export const styleEntrySchema = v.union([
  v.pipe(v.string(), v.description("全局样式表文件（相对 workspaceRoot）。")),
  v.object({
    input: v.pipe(v.string(), v.description("全局样式表文件（相对 workspaceRoot）。")),
  }),
]);

/**
 * `entries` 的一项。形状故意与 assetPatternSchema 同一套，只是 input 缺省取 glob 自身的
 * 静态前缀而不是 workspaceRoot，因此不复用同一个 schema（否则会把两边的 description 和默认值混在一起）。
 */
export const entryPatternSchema = v.union([
  v.string(),
  v.looseObject({
    glob: v.pipe(v.string(), v.description("入口匹配模式，相对 input（未提供 input 时见下）。")),
    input: v.optional(
      v.pipe(
        v.string(),
        v.description(
          "搜索根目录，相对 workspaceRoot。只决定 glob 从哪里开始匹配，不影响产物名。"
            + "默认取 glob 中第一个含通配符的段之前的部分，"
            + "因此 \"src/pages/**/*.ts\" 等价于 input=src/pages + glob=**/*.ts。",
        ),
      ),
    ),
    ignore: v.optional(v.pipe(v.array(v.string()), v.description("排除的 glob。"))),
  }),
]);

/** 体积预算的一项，阈值写法与 type 取值全部对齐 @angular/build */
export const budgetSchema = v.looseObject({
  type: v.pipe(
    v.picklist(["any", "all", "initial", "anyScript", "anyComponentStyle", "bundle"]),
    v.description("预算作用范围。"),
  ),
  name: v.optional(v.pipe(v.string(), v.description("type=bundle 时指定 chunk 名。"))),
  minimumWarning: v.optional(v.string()),
  minimumError: v.optional(v.string()),
  maximumWarning: v.optional(v.string()),
  maximumError: v.optional(v.string()),
});

/** 覆盖率阈值。字段名沿用 vitest 的 coverage.thresholds（数字都是百分比）。 */
export const coverageThresholdsSchema = v.object({
  lines: v.optional(v.pipe(v.number(), v.description("行覆盖率下限（0-100）。"))),
  branches: v.optional(v.pipe(v.number(), v.description("分支覆盖率下限（0-100）。"))),
  functions: v.optional(v.pipe(v.number(), v.description("函数覆盖率下限（0-100）。"))),
  statements: v.optional(v.pipe(v.number(), v.description("语句覆盖率下限（0-100）。"))),
  perFile: v.optional(v.pipe(v.boolean(), v.description("true 表示每个文件都必须达标，而非仅统计总体。"))),
});

/**
 * 引擎测试的覆盖率（vitest builder 专有）。
 *
 * 插桩发生在**构建期**且对象是发布物（`node_modules/godot-angular/fesm2022/*.mjs`），
 * 报告再经产物自带的 source map remap 回源码。因此：`enabled` 开启时不要 `skipBuild`；
 * 而 include/exclude 匹配的是 remap 后的**源码路径**，相对 sourceRoot。
 */
export const coverageOptionsSchema = v.object({
  enabled: v.optional(
    v.pipe(v.boolean(), v.description("启用覆盖率统计。插桩发生在构建期，因此与 skipBuild 互斥。")),
    false,
  ),
  sourceRoot: v.optional(
    v.pipe(
      v.string(),
      v.description(
        "remap 写入根路径，相对 workspaceRoot。发布物中的 source map 记录的是“相对打包时的 dist”，装入 "
          + "node_modules 后无法对应，provider 会在 sourceRoot 下按相同尾部路径查找真实文件。默认 `..`：monorepo 中 "
          + "test-app 的上一级即仓库根，packages/** 位于该处。无源码的外部用户保持默认即可，"
          + "报告会自动改为按发布物生成（而非输出一份空报告）。该选项只影响 remap，不影响 include 的基准。",
      ),
    ),
    "..",
  ),
  include: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        "计入报告的源文件。glob 相对 workspaceRoot（与 vitest 的 coverage.include 同口径），"
          + "匹配工作区外的文件需使用 `../` 前缀，例如 monorepo 中的 `../packages/library/**/*.ts`。"
          + "未配置时仅统计实际执行到的文件；配置后报告只保留范围内实际执行到的文件 —— 一条语句都"
          + "未执行到的文件（未进入 bundle）不会出现在报告中。",
      ),
    ),
  ),
  exclude: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description("从报告中排除的源文件 glob，基准与 include 相同。node_modules 无条件排除，无需书写。"),
    ),
  ),
  instrument: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        "插桩范围的文件 glob（相对 workspaceRoot），如 [\"src/**/*.ts\"]。默认不插桩任何文件。" +
          "只有被插桩的文件才可能出现在 include 结果中 —— 两者需配套配置。",
      ),
    ),
  ),
  reportsDirectory: v.optional(
    v.pipe(v.string(), v.description("报告输出目录，相对 workspaceRoot（沿用 vitest 的 coverage.reportsDirectory）。")),
    "coverage",
  ),
  reporter: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        "istanbul reporter，取值同 vitest 的 coverage.reporter（text / html / text-summary / " +
          "json / json-summary / lcov / clover …）。默认 text + html + text-summary + json-summary。",
      ),
    ),
  ),
  thresholds: v.optional(
    v.pipe(coverageThresholdsSchema, v.description("覆盖率下限，语义与 vitest 相同：报告照常生成，但未达标会使整个 run 的退出码为 1。")),
  ),
  reportOnFailure: v.optional(
    v.pipe(v.boolean(), v.description("用例失败时仍生成报告（沿用 vitest 的 coverage.reportOnFailure）。")),
    false,
  ),
});

/** 引擎与传输配置（vitest builder 专有） */
export const engineOptionsSchema = v.object({
  projectPath: v.pipe(
    v.string(),
    v.description("Godot 工程目录（含 project.godot），相对 workspaceRoot。"),
  ),
  scene: v.pipe(
    v.string(),
    v.description("引擎中要执行的场景，如 res://engine_vitest.tscn。"),
  ),
  port: v.optional(
    v.pipe(
      v.number(),
      v.description(
        "宿主 WebSocket 端口的起始值（默认 18781）。监听先于构建开起来，该端口被占用则 +1 继续试，"
          + "真正绑定的那个同时写进产物、用于宿主监听、并在启动引擎时经 CUJ_WS_PORT 传入，三方始终一致。"
          + "启用 skipBuild 时产物不会重建，端口钉在配置值上不自增。",
      ),
    ),
    DEFAULT_ENGINE_PORT,
  ),
  connectTimeout: v.optional(
    v.pipe(v.number(), v.description("等待引擎连接的时间上限（毫秒）。")),
    30_000,
  ),
  godotBin: v.optional(
    v.pipe(
      v.string(),
      v.description(
        "指定引擎二进制；默认按 GODOT_BIN → <workspaceRoot>/bin/<平台>/ 预置表查找（仅检索工作区根目录，不向上级目录搜索）。" +
          "此处也可以指向一个**目录**：按 bin/<平台目录>/<可执行文件> 布局时，平台子目录与文件名由内置表补齐，" +
          "因此同一份配置在 Linux 与 Windows 上均可使用。",
      ),
    ),
  ),
  noLaunch: v.optional(
    v.pipe(v.boolean(), v.description("不自动启动引擎，仅等待其主动连接。")),
    false,
  ),
  headless: v.optional(
    v.pipe(
      v.boolean(),
      v.description(
        "是否以 `--headless` 启动引擎（默认 true）。设为 false 时引擎会真的开一个窗口，"
        + "截图取像素这类只能在实际渲染下验证的用例需要它。此时运行环境必须提供显示服务"
        + "（Linux 上为 `DISPLAY`，CI 中通常由 Xvfb 提供），否则引擎起不来。"
        + "无头下视口尺寸固定为 64x64 且 `Viewport.get_texture().get_image()` 返回 null。",
      ),
    ),
    true,
  ),
  fixedFps: v.optional(
    v.pipe(
      v.number(),
      v.description(
        "启动引擎时附加 `--fixed-fps <值>`（0 或不填 = 不加）。默认 0。\n"
        + "⚠ **先不要填非 0**：GodotJS 的 `frame()` 用整数毫秒把帧间隔交给 JS 定时器轮，"
        + "且丢掉不足 1ms 的余数。固定步长下引擎不节流、一秒跑几万帧，每帧增量恒为 0，"
        + "所有 `setTimeout` / `setInterval` / RxJS `asyncScheduler` **不报错地永久停摆**。"
        + "根因与修法见 GodotJS 的 `weaver/jsb_script_language.cpp`（`frame()`）"
        + "与回归用例 `tests/project/tests/timer/test-timer-clock.ts`。"
        + "只有纯物理、不碰 JS 定时器的场景（如逐帧确定性比对）才能用。\n"
        + "平时每一帧的时长是从真实时钟量出来的，物理因此被钉在“每秒跑 `physics_ticks_per_second` 步”，"
        + "等 240 个物理帧就是实打实的 4 秒。开了它之后每帧的时长改为直接**声明**为 1/值（不看真实耗时），"
        + "引擎就能按 CPU 能跑多快跑多快，而传给 `_physics_process` 的 `delta` 与不实时同步时完全一样，"
        + "因此物理结果逐位不变。实测 240 个物理帧：不加 4002ms，加 `--fixed-fps 60` 为 1ms。\n"
        + "填 60 时与默认的 `physics_ticks_per_second=60` 对齐，即每帧恰好一个物理步。\n"
        + "另外两个代价：① 主循环不再睡，会占满一个核；② 任何拿墙上时间做判据的断言（比如“每帧装配预算 8ms”"
        + "“100 chunk 必须在 2000ms 内”）量到的不再是真实节奏，这类门禁要么改成按帧数计，"
        + "要么别开这个开关。",
      ),
    ),
    0,
  ),
});

/* ------------------------------------------------------------------ *
 * 两条链路共用的选项
 * ------------------------------------------------------------------ */

/** `externalDependencies` 的对象写法；字段含义见 schema 描述 */
/** 对象写法的 value：全部排除配置（字段含义见各说明） */
const externalDependenciesValueSchema = v.object({
  exclude: v.optional(
    v.pipe(v.array(v.string()), v.description("单纯排除：不打包，也不写入产物目录的安装清单；这些包运行时必须能从工程 / 工作区的 node_modules 逐级向上找到（典型是构建期才碰得到的工具库）。")),
    [],
  ),
  install: v.optional(
    v.pipe(v.array(v.string()), v.description("排除并安装：同样整包排除，另外写进产物目录生成的 package.json 并随工程包管理器自动安装（node binding / wasm / 内部按相对路径读文件的包常用）。")),
    [],
  ),
  deps: v.optional(
    v.pipe(v.boolean(), v.description("透传插件：连工程 dependencies 里的包也整批排除。默认 false。")),
    false,
  ),
  devDeps: v.optional(
    v.pipe(v.boolean(), v.description("透传插件：连 devDependencies 里的包也排除。默认 false。")),
    false,
  ),
  peerDeps: v.optional(
    v.pipe(v.boolean(), v.description("透传插件：peerDependencies 里的包排除。默认 false。")),
    false,
  ),
  optionalDeps: v.optional(
    v.pipe(v.boolean(), v.description("透传插件：optionalDependencies 里的包排除。默认 false。")),
    false,
  ),
  nodeBuiltins: v.optional(
    v.pipe(
      v.boolean(),
      v.description("透传插件：Node 内置模块直通。默认 true，关掉需自行承担内置模块被替换成浏览器桩的后果。"),
    ),
    true,
  ),
  except: v.optional(
    v.pipe(v.array(v.string()), v.description("透传插件：从外部名单里再排除掉的包名（这些包照常打包）。")),
    [],
  ),
});

/** `externalDependencies` 的对象写法：第一级固定 `{ enable, value }`，配置全部在 value 里 */
const externalDependenciesObjectSchema = v.object({
  enable: v.optional(
    v.pipe(v.boolean(), v.description("默认开；关掉后不排除任何用户依赖、不写安装清单、不安装，npm 依赖全部照常打包（引擎自带模块与 Node 内置模块由运行时提供，始终不打包，不受本开关影响）。")),
    true,
  ),
  value: v.optional(
    v.pipe(externalDependenciesValueSchema, v.description("排除配置；省略或留空 = 全部默认（只直通 Node 内置模块，其余照常打包）。")),
  ),
});

/**
 * application 与 vitest 两条链路同名同义的字段。写于一处，两个 schema 展开同一份，
 * 不会出现“application 已加而 vitest 漏加”。
 */
export const sharedOptionFields = {
  // —— 自有 ——
  entries: v.pipe(
    v.array(entryPatternSchema),
    v.description(
      "入口 .ts，可配置多个，形状沿用 assets 的 { glob, input, ignore }。场景里 "
        + "`script = ExtResource(...)` 直接挂的脚本、以及代码里 `new` 出来的脚本类，都从这里进："
        + "引擎对两者的产物位置要求是同一条。产物名 = 文件相对 workspaceRoot 的路径（去除 .ts），"
        + "例如 `src/main.ts` 生成 .godot/GodotJS/src/main.mjs——引擎拿“产物路径去掉 "
        + ".godot/GodotJS 前缀”反推 .ts 源码，名字必须与源码位置一致，所以产物名不接受配置。"
        + "同一个文件被多条模式命中只算一个入口。",
    ),
  ),
  // 这里故意没有 resRoot：outputPath 就是相对工程根（= res://）的，res 前缀恒等于
  // res:// 拼 outputPath，推出来就行。老配置里写了 resRoot 的会被 v.object 洗掉，不报错。
  scriptClassEntries: v.optional(
    v.pipe(
      v.array(entryPatternSchema),
      v.description(
        "【已废弃，请改用 `entries`】过去用来单独列脚本类入口的选项。它与 `entries` 其实完全"
          + "等价：场景直接挂的与代码 `new` 出来的脚本类，受的是同一条引擎约束。写在这里的"
          + "内容会被直接并进 `entries`（同一个文件不会围此重复成两个入口），构建时会给一次"
          + "警告。保留只为让老配置不至于一夜失效，后续版本会删除。",
      ),
    ),
    [],
  ),
  viteConfig: v.optional(
    v.pipe(
      v.string(),
      v.description(
        "vite 配置文件路径（相对 workspaceRoot），叠加在本 builder 之上。plugins 为追加而非" +
          "替换，因此 polyfill / res:// require 等关键插件不会被覆盖。未在此暴露的 vite 能力可通过该配置接入。",
      ),
    ),
  ),
  compilation: v.optional(
    v.pipe(
      v.picklist(["ngp", "ngtsc"]),
      v.description(
        "Angular 编译后端，默认 ngp。ngp 是 Angular 官方编译器的新一代实现（整程序一次分析）；"
          + "它对模板必做 DOM schema 校验：Godot 节点名（Label、VBoxContainer 等）不是 HTML 元素，"
          + "因此模板里用到它们的组件必须写 `schemas: [NO_ERRORS_SCHEMA]`，否则构建会报"
          + "“xxx is not a known element”。ngtsc 是上一代编译器，不做这项校验；模板里不想补 "
          + "schemas 的存量工程可用它过渡。",
      ),
    ),
    "ngp",
  ),

  // —— 名称与语义对齐 @angular/build:application ——
  tsConfig: v.pipe(v.string(), v.description("应用 tsconfig（相对 workspaceRoot）。")),
  outputPath: v.pipe(
    v.string(),
    v.description(
      "产物目录（相对 workspaceRoot），入口、chunk、补丁全在这里。entry 的 output 字段是它的子目录。"
        + "必须是 " + GODOTJS_OUT_DIR + "（引擎写死的约定目录）或它的子目录：产物写到外面时，带导出属性的"
        + "脚本类一被实例化就让引擎直接崩溃。",
    ),
  ),
  polyfills: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        '额外追加的 polyfill 说明符（只能追加，不能替换）。builder 始终先生成一个虚拟入口，'
          + '其首行固定引入构建器自带的补丁模块（本包唯一带副作用的模块，Angular 在模块'
          + '求值期即要求环境就绪），本选项的每一项都追加在其后。'
          + '不提供关闭必带项的开关：该项属于结构要求，而非可选项。',
      ),
    ),
    [],
  ),
  optimization: v.optional(
    v.pipe(
      optimizationSchema,
      v.description("生产优化（压缩 + Angular 生产模式）。可接受布尔值，或按项书写为 { scripts }。"),
    ),
    false,
  ),
  sourceMap: v.optional(
    v.pipe(v.boolean(), v.description("输出 sourcemap。")),
    false,
  ),
  define: v.optional(
    v.pipe(
      v.record(v.string(), v.string()),
      v.description("编译期常量替换，语义同 vite 的 define。裸 global 已固定换成 globalThis。"),
    ),
  ),
  externalDependencies: v.optional(
    v.pipe(
      v.union([v.array(v.string()), externalDependenciesObjectSchema]),
      v.description(
        `控制哪些 npm 包不打包进产物、运行时由外部提供。两种写法：
① 包名数组（简写）：\`["picomatch"]\`，等价于对象写法的 \`install\` 列表（排除并安装）。排除口径同官方：说明符精确匹配，写什么就外部什么；子路径（\`@foo/bar/baz\`）要外部就在列表里单独写它。
② 对象 \`{ enable, value }\`（第一级固定这两个字段）：\`enable\` 默认 \`true\`，排除配置全部写在 \`value\` 里：
- \`exclude\`：单纯排除，不打包也不安装，运行时靠工程 / 工作区的 node_modules 解析；
- \`install\`：排除并安装，额外写进产物目录生成的 package.json 并自动安装；
- 打包时的排除面是两个列表的并集；node binding / wasm / 内部按相对路径读文件的包走 \`install\`（只拆二进制会碰坏包内部的相对路径布局，整包交给运行时解析才安全）；
- \`deps\` / \`devDeps\` / \`peerDeps\` / \`optionalDeps\` / \`nodeBuiltins\` / \`except\` 透传给匹配实现（vite-plugin-externalize-deps），默认只排除 Node 内置模块与两个列表列的包，例如 \`{ "deps": true }\` 可改成按工程 package.json 整批排除依赖。
\`enable: false\` 时不排除任何用户依赖、不写清单、不安装，npm 依赖全部照常打包（引擎自带模块与 Node 内置模块由运行时提供，始终不打包，不受本开关影响）。
被写入安装清单的包，构建完成后构建器会在产物目录生成 package.json（列出它们及工作区内实装的版本）并自动安装（按工程的包管理器：从 lockfile / packageManager 字段自动判定 npm / pnpm / yarn / bun，判不出用 npm），运行时从产物目录逐级向上的 node_modules 解析到。引擎自带的模块（\`godot\`、\`godot.annotations\`、\`godot.worker\`、\`jsb.*\` 等）始终不打包，不用写在这里。`,
      ),
    ),
    [],
  ),
  fileReplacements: v.optional(
    v.pipe(
      v.array(fileReplacementSchema),
      v.description("按文件替换（对应 environment.prod.ts 的用法），语义与官方一致。"),
    ),
  ),
  assets: v.optional(
    v.pipe(
      v.array(assetPatternSchema),
      v.description(
        "原样复制到产物目录的静态文件（主题 .tres / 字体 / 图标），不做 hash，也不修改内容。",
      ),
    ),
  ),
  deleteOutputPath: v.optional(
    v.pipe(v.boolean(), v.description("构建前清空 outputPath。")),
    true,
  ),
  outputHashing: v.optional(
    v.pipe(
      v.picklist(["none", "bundles"]),
      v.description(
        "官方枚举的 Godot 子集。入口名必须稳定（.tscn 按名称引用脚本），因此仅共享 " +
          "chunk 可被 hash；all / media 在此无对应能力，不接受。",
      ),
    ),
    "none",
  ),
  preserveSymlinks: v.optional(
    v.pipe(v.boolean(), v.description("模块解析不还原软链接，语义同官方。")),
  ),
  conditions: v.optional(
    v.pipe(v.array(v.string()), v.description("exports 条件解析，透传 vite resolve.conditions。")),
  ),
  loader: v.optional(
    v.pipe(
      v.record(v.pipe(v.string(), v.regex(/^\.\S+$/)), v.picklist(["text", "base64"])),
      v.description(
        "扩展名 → 内联方式。官方六种中的 Godot 子集：text（原样字符串）与 base64；" +
          "file / dataurl / binary 依赖 URL 或 CSS url()，此处无对应能力。",
      ),
    ),
  ),
  budgets: v.optional(
    v.pipe(
      v.array(budgetSchema),
      v.description("体积预算。阈值写法与 all / any / initial / bundle 口径全部复用 @angular/build。"),
    ),
  ),
  statsJson: v.optional(
    v.pipe(v.boolean(), v.description("生成 stats.json（各产物文件的体积清单）。")),
    false,
  ),
  watch: v.optional(
    v.pipe(
      v.boolean(),
      v.description(
        "监听并重新构建。注意其仅保证产物为最新：Godot 将 .js 作为 Script 资源缓存，引擎不重启或"
          + "不执行 --import 时无法看到新内容。",
      ),
    ),
    false,
  ),
  poll: v.optional(
    v.pipe(
      v.number(),
      v.description("轮询间隔（毫秒），用于 watch 在网络盘/容器中不触发的场景。"),
    ),
  ),
  logLevel: v.optional(
    v.pipe(
      v.picklist(["silent", "info", "warn", "error"]),
      v.description(
        "构建日志详细程度，默认 info（Vite banner、「✓ N modules transformed」、产物清单与耗时，" +
          "连同插件 info 级日志）。降为 warn 会把上面这些一并吞掉，只剩告警与错误；" +
          "构建器自身走 architect logger 的输出不受本选项影响。",
      ),
    ),
    "info",
  ),
};

/* ------------------------------------------------------------------ *
 * 两个 builder 的完整选项
 * ------------------------------------------------------------------ */

/**
 * `godot-angular:application`。`styles` 故意不在 sharedOptionFields 里：vitest builder
 * 不走那条 CSS 链路，接一个会被静默忽略的选项比不接更糟，因此在 schema 层就拒绝。
 */
export const applicationOptionsSchema = v.object({
  ...sharedOptionFields,
  styles: v.optional(
    v.pipe(
      v.array(styleEntrySchema),
      v.description(
        "全局样式表（名称与语义沿用上游）。内容在构建期解析并编入产物，运行时作为 " +
          "application 层的样式表参与级联（等价于 NativeScript 的 Application.addCss）。" +
          "缺少该选项时全局 CSS 没有入口：组件的 styles 只能在作用域内生效。" +
          "上游 items 中的 bundleName / inject 面向 HTML，此处不接受。",
      ),
    ),
    [],
  ),
});

/** vitest builder 专有项 */
export const vitestOnlyOptionFields = {
  // 入口由 builder 合成（虚拟模块），使用方无法也无需配置；保留为可选只是为了
  // 使旧配置不报错（配置后会被忽略）。
  entries: v.optional(
    v.pipe(
      v.array(entryPatternSchema),
      v.description("已忽略：引擎测试的入口由 builder 合成。"),
    ),
    [],
  ),
  specInclude: v.pipe(
    v.array(v.string()),
    v.description("spec 文件的 glob（相对 workspaceRoot）。为 glob 的唯一来源，直接来自参数而非磁盘扫描。"),
  ),
  exclude: v.optional(
    v.pipe(
      v.array(v.string()),
      v.description(
        "排除的 spec glob（相对 workspaceRoot），语义与 @angular/build:unit-test 的 exclude 相同。"
          +"引擎中的产物是封闭 bundle，因此该选项同时作用于“编入 bundle 的文件清单”和 vitest 的 exclude，"
          +"两者必须一并过滤，否则宿主会指定一个未编入的文件。",
      ),
    ),
  ),
  // 此处**没有** setupFiles，并非遗漏：引擎运行的是一个编译完成的 bundle，vitest 在运行时
  // 无法再 import 一个未被编进去的文件，把官方那个选项搬过来只会“配置了不生效”。
  // 等价做法：将全局环境写进 spec 自身的 beforeEach（见 testing 的 initGodotTestEnvironment）。
  engine: v.pipe(engineOptionsSchema, v.description("引擎与传输配置：测试在真实 Godot 中运行，此处指定引擎位置与要执行的场景。")),
  skipRun: v.optional(
    v.pipe(v.boolean(), v.description("仅构建不执行。适用于引擎运行在另一台机器的场景。")),
    false,
  ),
  skipBuild: v.optional(
    v.pipe(v.boolean(), v.description("仅执行不构建，适用于单文件迭代调试。")),
    false,
  ),
  reporters: v.optional(
    v.pipe(v.array(v.string()), v.description("透传 vitest reporter。")),
  ),
  filter: v.optional(
    v.pipe(v.string(), v.description("按用例名过滤（透传 vitest testNamePattern）。")),
  ),
  fileFilters: v.optional(
    v.pipe(v.array(v.string()), v.description("按文件过滤（透传 vitest 位置参数）。")),
  ),
  coverage: v.optional(
    v.pipe(
      v.union([v.boolean(), coverageOptionsSchema]),
      v.description(
        "覆盖率统计（istanbul provider；因运行于引擎内，插桩发生在构建期）。传 true 等价于 { enabled: true }；"
          + "命令行仅支持布尔值（Angular CLI 不接受对象类型的 builder 选项，engine 同理），"
          + "细粒度配置需写在 angular.json 中。",
      ),
    ),
  ),
};

/**
 * `godot-angular:vitest`。
 *
 * `watch` 在此处**覆盖** shared 的定义：这边“监听”的主语是 vitest（重跑用例），
 * 而不是 vite（重编），语义不同必须说明清楚。
 */
export const vitestOptionsSchema = v.object({
  ...sharedOptionFields,
  ...vitestOnlyOptionFields,
  watch: v.optional(
    v.pipe(
      v.boolean(),
      v.description("vitest 监听模式：修改 spec 或库产物后重新执行。"),
    ),
    false,
  ),
});

/* ------------------------------------------------------------------ *
 * 由形状派生的 TS 类型（此处**是唯一的出口**，其他位置不得重新 `v.Infer*` 一份）
 *
 * 两个口径不要混淆：
 *  - `InferOutput`（无 Raw 前缀）= parse **之后**的形状，`v.optional(x, 默认)` 的字段在这里是必填；
 *    builder 内部一律使用它，因此下游不需要 `?? 默认值`。
 *  - `InferInput`（Raw 前缀）= angular.json 中写出的原始形状，那些字段仍是可选；
 *    仅用于 `createBuilder<T>` 的泛型。
 * ------------------------------------------------------------------ */

export type FileReplacement = v.InferOutput<typeof fileReplacementSchema>;
export type AssetPattern = v.InferOutput<typeof assetPatternSchema>;
export type StyleEntry = v.InferOutput<typeof styleEntrySchema>;
export type EntryPattern = v.InferOutput<typeof entryPatternSchema>;
export type BudgetEntry = v.InferOutput<typeof budgetSchema>;
export type EngineOptions = v.InferOutput<typeof engineOptionsSchema>;
export type CoverageOptions = v.InferOutput<typeof coverageOptionsSchema>;
export type CoverageThresholds = v.InferOutput<typeof coverageThresholdsSchema>;
/** `coverage` 字段的原样形状：布尔是开关速记，对象是完整配置 */
export type CoverageOptionInput = v.InferOutput<typeof vitestOptionsSchema>["coverage"];
export type ApplicationOptions = v.InferOutput<typeof applicationOptionsSchema>;
export type VitestOptions = v.InferOutput<typeof vitestOptionsSchema>;

export type RawApplicationOptions = v.InferInput<typeof applicationOptionsSchema>;
export type RawVitestOptions = v.InferInput<typeof vitestOptionsSchema>;
