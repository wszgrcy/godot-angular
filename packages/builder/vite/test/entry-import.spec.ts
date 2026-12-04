import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { entryImportLockPlugin } from "../entry-import-plugin";

/**
 * 两个入口共用一个模块，且 a 默认导入 b（b 也是入口）——这正是引擎里 `new` 出脚本类、
 * .tscn 又挂着 b 的那个形状。
 */
function makeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "cuj-entry-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/shared.ts"), `export const SHARED = "shared";\n`);
  writeFileSync(
    join(root, "src/b.ts"),
    `import { SHARED } from "./shared";\n` +
      `export default class B { hi() { return "hi B " + SHARED; } }\n` +
      `export function helperB() { return "helperB"; }\n`,
  );
  writeFileSync(
    join(root, "src/a.ts"),
    `import { SHARED } from "./shared";\nimport B from "./b";\n` +
      `export default class A { make() { return new B().hi() + SHARED; } }\n`,
  );
  writeFileSync(
    join(root, "src/c.ts"),
    `import B from "./b";\nexport default class C { go() { return new B().hi(); } }\n`,
  );
  return root;
}

/** 真实构建一次，返回 { 产物路径 -> 内容 } */
async function buildFixture(root: string, withPlugin: boolean): Promise<Record<string, string>> {
  const input: Record<string, string> = {
    "src/a": join(root, "src/a.ts"),
    "src/b": join(root, "src/b.ts"),
    "src/c": join(root, "src/c.ts"),
  };
  await build({
    root,
    logLevel: "silent",
    build: {
      outDir: "out",
      emptyOutDir: true,
      minify: false,
      rollupOptions: {
        input,
        preserveEntrySignatures: "strict",
        output: { format: "es", entryFileNames: "[name].mjs", chunkFileNames: "chunks/[name].mjs" },
      },
    },
    plugins: withPlugin ? [entryImportLockPlugin(input)] : [],
  });
  const files = ["src/a.mjs", "src/b.mjs", "src/c.mjs", "chunks/shared.mjs", "chunks/b.mjs"];
  const out: Record<string, string> = {};
  for (const f of files) {
    try {
      out[f] = readFileSync(join(root, "out", f), "utf8");
    } catch {
      out[f] = ""; // 该产物不存在
    }
  }
  return out;
}

/** 收集一个文件里所有 import 的说明符 */
const specifiers = (code: string): string[] =>
  [...code.matchAll(/from\s*(['"])(.*?)\1/g)].map((m) => m[2]);

describe("entryImportLockPlugin", () => {
  it("真实构建对照：默认导入的入口不再指向共享 chunk", async () => {
    const root = makeFixture();
    try {
      const off = await buildFixture(root, false);
      const on = await buildFixture(root, true);

      console.log("\n  ── 不开插件（rolldown 默认分块）");
      for (const [f, code] of Object.entries(off)) {
        if (code) console.log(`     ${f.padEnd(18)} ${specifiers(code).join(" ") || "-"}`);
      }
      console.log("  ── 开了插件");
      for (const [f, code] of Object.entries(on)) {
        if (code) console.log(`     ${f.padEnd(18)} ${specifiers(code).join(" ") || "-"}`);
      }

      // 对照：默认行为下 b 被切成共享 chunk，入口文件只剩转发壳
      expect(specifiers(off["src/a.mjs"])).toContain("../chunks/b.mjs");
      expect(off["chunks/b.mjs"]).toContain("hi()");
      expect(off["src/b.mjs"]).not.toContain("hi()");

      // 开启后：a、c 直接 import 入口文件，入口文件里就是类本体
      for (const f of ["src/a.mjs", "src/c.mjs"]) {
        expect(specifiers(on[f])).toContain("./b.mjs");
      }
      expect(on["chunks/b.mjs"]).toBe("");
      expect(on["src/b.mjs"]).toContain("hi()");
      expect(on["src/b.mjs"]).toMatch(/as default/);
      // 入口自己的具名导出仍在（preserveEntrySignatures: strict 之外还要防被 chunk 吞掉）
      expect(on["src/b.mjs"]).toContain("helperB");
      // 与入口无关的共享 chunk 照旧
      expect(specifiers(on["src/a.mjs"])).toContain("../chunks/shared.mjs");
      // 占位符不许残留
      for (const code of Object.values(on)) expect(code).not.toContain("godot-angular-entry:");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("路径算术：chunk 与入口不在同一层", () => {
    const plugin = entryImportLockPlugin({ "src/b": join("/abs", "src", "b.ts") });
    const render = plugin.generateBundle as unknown as (
      _i: unknown,
      b: Record<string, { type: string; code: string }>,
    ) => void;
    const token = (name: string) => `import x from "godot-angular-entry:${name}";`;
    const bundle: Record<string, { type: string; code: string }> = {
      // 同级：src/a.mjs → src/b.mjs
      "src/a.mjs": { type: "chunk", code: token("src/b") },
      // 上层目录：顶层入口 → src/b.mjs
      "top.mjs": { type: "chunk", code: token("src/b") },
      // 下层目录：chunks/x.mjs → src/b.mjs
      "chunks/x.mjs": { type: "chunk", code: token("src/b") },
      "deep/nested/x.mjs": { type: "chunk", code: token("src/b") },
      // 源码里出现同样的字样但不是完整说明符：不动
      "keep.mjs": { type: "chunk", code: `const s = "prefix godot-angular-entry:src/b suffix";` },
    };
    render({}, bundle);

    expect(bundle["src/a.mjs"].code).toBe(`import x from "./b.mjs";`);
    expect(bundle["top.mjs"].code).toBe(`import x from "./src/b.mjs";`);
    expect(bundle["chunks/x.mjs"].code).toBe(`import x from "../src/b.mjs";`);
    expect(bundle["deep/nested/x.mjs"].code).toBe(`import x from "../../src/b.mjs";`);
    expect(bundle["keep.mjs"].code).toContain("prefix godot-angular-entry:src/b suffix");
  });
});
