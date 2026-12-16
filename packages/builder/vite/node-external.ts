import { join } from "node:path";
import type { Plugin } from "vite";
import { externalizeDeps } from "vite-plugin-externalize-deps";

/**
 * `externalDependencies` 的对象写法。第一级固定 `{ enable, value }`，全部配置在
 * `value` 里；写成裸数组时等价于 `{ enable: true, value: { install: [...] } }`。
 */
export interface ExternalDependenciesObject {
  enable?: boolean;
  value?: ExternalValueConfig;
}

/**
 * vite-plugin-externalize-deps 的选项里构建器透传用的部分（插件的类型文件没有导出它的
 * 选项 interface，按实际行为声明）。include / useFile 不接受用户配置：两列包名与
 * package.json 位置由构建器固定。
 */
export type ExternalValueConfig = {
  /** 单纯排除：不打包也不安装（运行时靠工程/工作区 node_modules 解析）。 */
  exclude?: string[];
  /** 排除并安装：不打包，且写入产物目录生成的 package.json 并自动安装。 */
  install?: string[];
  deps?: boolean;
  devDeps?: boolean;
  peerDeps?: boolean;
  optionalDeps?: boolean;
  nodeBuiltins?: boolean;
  except?: Array<string | RegExp>;
};

export interface ExternalStrategy {
  exclude: string[];
  install: string[];
  pluginOptions: Omit<ExternalValueConfig, "exclude" | "install">;
}

/**
 * 解析 `externalDependencies` 配置；未配置或关闭（`enable: false`）返回 null，调用方
 * 据此跳过用户依赖的排除与安装（引擎自带模块与 Node 内置模块不受此影响，始终外部）。
 */
export function resolveExternalStrategy(
  raw: string[] | ExternalDependenciesObject | undefined,
): ExternalStrategy | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return { exclude: [], install: [...raw], pluginOptions: {} };
  }
  if (raw.enable === false) return null;
  const value = raw.value ?? {};
  const { exclude, install, ...pluginOptions } = value;
  return {
    exclude: [...(exclude ?? [])],
    install: [...(install ?? [])],
    pluginOptions: stripUndefined(pluginOptions),
  };
}

/**
 * 引擎自带的模块（`godot` / `godot-jsb` / `godot.*` / `jsb.*`）：运行时由引擎提供，
 * 磁盘上没有文件，必须原样保留。判定范围与 `options.ts` 的 `isGodotBuiltinModule`
 * 一致（spec 里有逐条等价断言，防止两处漂移）。
 */
const GODOT_MODULE_RES: RegExp[] = [
  /^godot$/,
  /^godot-jsb$/,
  /^godot\/.+$/,
  /^godot\..+$/,
  /^jsb\..+$/,
];

/**
 * 按策略生成 vite 插件（**直接放进 vite plugins 数组使用**）。规则全部表达为
 * vite-plugin-externalize-deps 自己的选项：
 * - `include`：引擎自带模块 + `exclude ∪ install` 两列，**原样透传**：写什么就外部
 *   什么，说明符精确匹配（子路径要外部就在配置里写子路径，口径同官方
 *   `externalDependencies`）；Node 内置模块由插件的 `nodeBuiltins`（默认开）负责；
 *   external 判定按说明符全局生效，同一说明符不会一半外部一半打包，peer 依赖（如
 *   库产物的 `@angular/*`）不会出现两份实例，构建器不设额外保护；
 * - `except`：Angular / rxjs / godot-angular 的保护 + 用户的 `value.except`；
 * - `deps` 等默认关（只处理两列），用户透传 `deps: true` 等时按插件语义接管；
 * - `useFile`：读工程（workspaceRoot）的 package.json 取依赖清单。
 */
export function nodeExternalizeDepsPlugin(strategy: ExternalStrategy, projectRoot: string): Plugin {
  return externalizeDeps({
    deps: false,
    devDeps: false,
    peerDeps: false,
    optionalDeps: false,
    nodeBuiltins: true,
    ...strategy.pluginOptions,
    include: [
      ...GODOT_MODULE_RES,
      ...strategy.exclude,
      ...strategy.install.filter((name) => !strategy.exclude.includes(name)),
    ],
    useFile: join(projectRoot, "package.json"),
  });
}

function stripUndefined<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}
