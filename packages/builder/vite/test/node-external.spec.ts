import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "vite";
import { nodeExternalizeDepsPlugin, resolveExternalStrategy, type ExternalStrategy } from "../node-external";
import { isGodotBuiltinModule } from "../options";

describe("resolveExternalStrategy", () => {
  it("未配置 → null（整条外部依赖机制跳过）", () => {
    expect(resolveExternalStrategy(undefined)).toBeNull();
  });

  it("enable: false → null：不排除用户依赖、不写清单、不安装，value 不参与", () => {
    expect(resolveExternalStrategy({ enable: false, value: { exclude: ["a"] } })).toBeNull();
  });

  it("数组简写 = 排除并安装（install）", () => {
    const s = resolveExternalStrategy(["picomatch"]);
    expect(s).not.toBeNull();
    expect(s!.exclude).toEqual([]);
    expect(s!.install).toEqual(["picomatch"]);
  });

  it("enable 缺省视为开；exclude/install 与透传参数都从 value 取", () => {
    const s = resolveExternalStrategy({
      value: { exclude: ["a"], install: ["b"], deps: true, except: ["c"] },
    });
    expect(s!.exclude).toEqual(["a"]);
    expect(s!.install).toEqual(["b"]);
    expect(s!.pluginOptions.deps).toBe(true);
    expect(s!.pluginOptions.except).toEqual(["c"]);
    // undefined 的键不会带进去（避免盖掉插件默认值）
    expect(Object.keys(s!.pluginOptions).sort()).toEqual(["deps", "except"]);
  });
});

describe("nodeExternalizeDepsPlugin（直接作为 vite 插件使用的产物）", () => {
  let dir: string;
  let external: (id: string) => boolean;

  /** 像 vite 那样调用插件的 config 钩子，取它生成的 external 判定。 */
  function externalFor(strategy: ExternalStrategy, root: string): (id: string) => boolean {
    const plugin: Plugin = nodeExternalizeDepsPlugin(strategy, root);
    const fragment = (
      plugin.config as unknown as (
        config: object,
        env: object,
      ) => { build: { rollupOptions: { external: (id: string) => boolean } } }
    )({}, { command: "build", mode: "production" });
    return fragment.build.rollupOptions.external;
  }

  beforeAll(() => {
    // 插件读 root/package.json 取依赖清单（useFile），缺了会在 config 钩子里直接报错
    dir = mkdtempSync(join(tmpdir(), "node-external-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", version: "0.0.0", dependencies: { "dep-in-manifest": "^1.0.0" } }),
    );
    external = externalFor(resolveExternalStrategy(["picomatch", "@scope/pkg"])!, dir);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("Node 内置模块外部：裸名、node: 前缀、带斜杠的子路径模块", () => {
    expect(external("fs")).toBe(true);
    expect(external("node:os")).toBe(true);
    expect(external("node:path")).toBe(true);
    expect(external("fs/promises")).toBe(true);
    expect(external("node:sqlite")).toBe(true);
  });

  it("两列按说明符精确匹配：写什么外部什么，子路径要单独写", () => {
    expect(external("picomatch")).toBe(true);
    expect(external("picomatch/lib/x.js")).toBe(false);
    expect(external("@scope/pkg")).toBe(true);
    const ext = externalFor(resolveExternalStrategy(["@scope/pkg/deep/thing"])!, dir);
    expect(ext("@scope/pkg/deep/thing")).toBe(true);
    expect(ext("@scope/pkg")).toBe(false);
  });

  it("exclude 与 install 的包都被排除（排除面是并集）", () => {
    const ext = externalFor(resolveExternalStrategy({ value: { exclude: ["only-exclude"], install: ["also-install"] } })!, dir);
    expect(ext("only-exclude")).toBe(true);
    expect(ext("also-install")).toBe(true);
  });

  it("引擎自带模块外部，且与 isGodotBuiltinModule 的判定逐条一致", () => {
    const samples = [
      "godot",
      "godot-jsb",
      "godot/core",
      "godot.annotations",
      "godot.worker",
      "jsb.foo",
      "godotangular",
      "godotx",
      "jsbx",
      "virtual:godot-angular/polyfill-entry",
      "res://src/main.mjs",
      "./godot",
    ];
    for (const id of samples) {
      expect(external(id)).toBe(isGodotBuiltinModule(id));
    }
  });

  it("两列为空的默认策略（= 开关关闭时装载的形态）：引擎模块与内置模块仍然外部，工程依赖照常打包", () => {
    const ext = externalFor({ exclude: [], install: [], pluginOptions: {} }, dir);
    expect(ext("godot.annotations")).toBe(true);
    expect(ext("fs")).toBe(true);
    expect(ext("dep-in-manifest")).toBe(false);
  });

  it("Angular / rxjs 没有特殊待遇：写进排除列就正常外部（external 按说明符全局生效，peer 依赖不会裂成两份）", () => {
    const ext = externalFor(resolveExternalStrategy(["@angular/core", "rxjs"])!, dir);
    expect(ext("@angular/core")).toBe(true);
    expect(ext("rxjs")).toBe(true);
  });

  it("其余包一律打包：前缀相似名、清单里的依赖、相对路径、虚拟模块", () => {
    expect(external("picomatchx")).toBe(false);
    expect(external("@scope/pkggy")).toBe(false);
    expect(external("dep-in-manifest")).toBe(false);
    expect(external("./fs")).toBe(false);
  });

  it("workspace 缺 package.json 时明确报错而不是静默", () => {
    const empty = mkdtempSync(join(tmpdir(), "no-pkgjson-"));
    try {
      expect(() => externalFor(resolveExternalStrategy([])!, empty)).toThrow(/does not exist/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("透传参数改变判定：value.deps: true 时清单里的依赖也外部", () => {
    const ext = externalFor(resolveExternalStrategy({ value: { deps: true } })!, dir);
    expect(ext("dep-in-manifest")).toBe(true);
  });

  it("nodeBuiltins: false（进阶写法）：内置模块不再外部，交给用户自己负责", () => {
    const ext = externalFor(resolveExternalStrategy({ value: { nodeBuiltins: false } })!, dir);
    expect(ext("fs")).toBe(false);
  });

  it("用户的 except 可以豁免 include 命中的包", () => {
    const ext = externalFor(resolveExternalStrategy({ value: { exclude: ["picomatch"], except: ["picomatch"] } })!, dir);
    expect(ext("picomatch")).toBe(false);
  });
});
