import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

/**
 * 引擎 Node 运行时的模块行为，对应两条构建策略：
 * - Node 内置模块构建时不解析、产物原样保留 → 运行时由 Node 直接提供，不是浏览器桩；
 * - `externalDependencies` 整包排除的包 → 引擎从产物目录逐级向上的 node_modules 解析到。
 *   （test-app 把 picomatch 配成外部依赖，开发时从工程自身 node_modules 解析）
 */
describe("引擎 Node 运行时", () => {
  it("Node 内置模块直通：函数真实可用", () => {
    expect(typeof tmpdir).toBe("function");
    expect(typeof tmpdir()).toBe("string");
  });

  it("外部依赖包未打包：引擎按 node_modules 解析到真实包", async () => {
    const mod = await import("picomatch");
    const picomatch = (mod.default ?? mod) as unknown as (patterns: string | string[]) => (s: string) => boolean;
    expect(typeof picomatch).toBe("function");
    expect(picomatch("src/*.ts")("src/a.ts")).toBe(true);
    expect(picomatch("src/*.ts")("src/deep/a.ts")).toBe(false);
  });
});
