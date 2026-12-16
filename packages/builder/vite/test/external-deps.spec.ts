import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  externalPackageJsonText,
  finalizeExternalDependencies,
  packageNameOf,
  resolveInstallPlan,
  resolvePackageVersion,
  writeExternalPackageJson,
  type ExternalLogger,
} from "../external-deps";

function makeLog() {
  const records = { info: [] as string[], warn: [] as string[], error: [] as string[] };
  return {
    records,
    info: (...m: string[]) => void records.info.push(m.join(" ")),
    warn: (...m: string[]) => void records.warn.push(m.join(" ")),
    error: (...m: string[]) => void records.error.push(m.join(" ")),
  };
}
const asLogger = (log: ReturnType<typeof makeLog>) => log as unknown as ExternalLogger;

let ws: string;
let out: string;
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "ext-deps-ws-"));
  out = mkdtempSync(join(tmpdir(), "ext-deps-out-"));
});
afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

/** 在临时工作区里装一个假包 */
function fakePackage(name: string, version: string) {
  const dir = join(ws, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
}

describe("packageNameOf", () => {
  it("剥掉子路径，保留 scope；非包名返回 null", () => {
    expect(packageNameOf("a")).toBe("a");
    expect(packageNameOf("a/b")).toBe("a");
    expect(packageNameOf("@scope/name/deep/path")).toBe("@scope/name");
    expect(packageNameOf("./x")).toBeNull();
    expect(packageNameOf("/x/y")).toBeNull();
    expect(packageNameOf("res://a/b.node")).toBeNull();
    expect(packageNameOf("@scope")).toBeNull();
    expect(packageNameOf("")).toBeNull();
  });
});

describe("resolvePackageVersion", () => {
  it("读工作区 node_modules 里实际安装的版本；找不到返回 null", () => {
    fakePackage("foo", "1.2.3");
    expect(resolvePackageVersion(ws, "foo")).toBe("1.2.3");
    expect(resolvePackageVersion(ws, "missing")).toBeNull();
  });
});

describe("writeExternalPackageJson", () => {
  it("首次写入，内容一致时不重写；scope 排序稳定", () => {
    const deps = { zz: "2.0.0", foo: "1.0.0", "@scope/a": "0.1.0" };
    expect(writeExternalPackageJson(out, deps, asLogger(makeLog()))).toBe(true);
    const text = readFileSync(join(out, "package.json"), "utf8");
    expect(text).toContain(`"@scope/a": "0.1.0"`);
    expect(text.indexOf(`"@scope/a"`)).toBeLessThan(text.indexOf(`"foo"`));
    expect(writeExternalPackageJson(out, deps, asLogger(makeLog()))).toBe(false);
    expect(writeExternalPackageJson(out, { ...deps, foo: "1.0.1" }, asLogger(makeLog()))).toBe(true);
  });

  it("已存在非构建器的 package.json：不动它并警告", () => {
    writeFileSync(join(out, "package.json"), JSON.stringify({ name: "mine" }));
    const log = makeLog();
    expect(writeExternalPackageJson(out, { foo: "1.0.0" }, asLogger(log))).toBe(false);
    expect(readFileSync(join(out, "package.json"), "utf8")).toContain("mine");
    expect(log.records.warn.join()).toContain("package.json");
  });
});

describe("resolveInstallPlan（自动判定工程包管理器）", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pm-detect-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", version: "0.0.0" }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("pnpm-lock.yaml → pnpm，并带 --ignore-workspace（产物目录在工程内，避免被上层 workspace 接管）", async () => {
    writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'");
    const plan = await resolveInstallPlan(dir, asLogger(makeLog()));
    expect(plan.command).toBe("pnpm");
    expect(plan.args).toContain("--ignore-workspace");
    expect(plan.args).toContain("--prod");
  });

  it("package-lock.json → npm", async () => {
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const plan = await resolveInstallPlan(dir, asLogger(makeLog()));
    expect(plan.command).toBe("npm");
    expect(plan.args).toContain("--omit=dev");
  });

  it("yarn.lock → yarn（经典版），带 --production", async () => {
    writeFileSync(join(dir, "yarn.lock"), "# yarn lockfile v1");
    const plan = await resolveInstallPlan(dir, asLogger(makeLog()));
    expect(plan.command).toBe("yarn");
    expect(plan.args).toContain("--production");
  });

  it("packageManager yarn@3 → berry：不能带 --production（berry 不认，会报错）", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", version: "0.0.0", packageManager: "yarn@3.6.4" }),
    );
    const plan = await resolveInstallPlan(dir, asLogger(makeLog()));
    expect(plan.command).toBe("yarn");
    expect(plan.args).not.toContain("--production");
  });

  it("表里没有的包管理器（如 deno）：警告并退回 npm", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", version: "0.0.0", packageManager: "deno@1.44.0" }),
    );
    const log = makeLog();
    const plan = await resolveInstallPlan(dir, asLogger(log));
    expect(plan.command).toBe("npm");
    expect(log.records.warn.join()).toContain("deno");
  });

  it("没有任何线索时退回 npm（不警告）", async () => {
    const log = makeLog();
    const plan = await resolveInstallPlan(dir, asLogger(log));
    expect(plan.command).toBe("npm");
    expect(log.records.warn).toEqual([]);
  });
});

describe("finalizeExternalDependencies", () => {
  async function run(opts: Partial<Parameters<typeof finalizeExternalDependencies>[0]> = {}) {
    const runners: string[] = [];
    const result = await finalizeExternalDependencies({
      installPackages: ["foo"],
      workspaceRoot: ws,
      outDir: out,
      log: asLogger(makeLog()),
      runner: () => {
        runners.push(out);
        return { ok: true, output: "" };
      },
      ...opts,
    });
    return { result, runners };
  }

  it("生成 package.json 并执行安装；再跑一次（清单未变、node_modules 在）跳过安装", async () => {
    fakePackage("foo", "1.2.3");
    const first = await run();
    expect(first.result).toBe(true);
    expect(first.runners).toEqual([out]);
    expect(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).dependencies).toEqual({ foo: "1.2.3" });

    // 模拟装出来的 node_modules 存在
    mkdirSync(join(out, "node_modules"), { recursive: true });
    const second = await run();
    expect(second.result).toBe(true);
    expect(second.runners).toEqual([]);
  });

  it("node_modules 被清空（deleteOutputPath 重新构建）后重新安装", async () => {
    fakePackage("foo", "1.2.3");
    await run();
    mkdirSync(join(out, "node_modules"), { recursive: true });
    rmSync(join(out, "node_modules"), { recursive: true, force: true });
    const again = await run();
    expect(again.runners).toEqual([out]);
  });

  it("工作区里找不到版本的包：警告并跳过，不影响其他包", async () => {
    fakePackage("foo", "1.0.0");
    const log = makeLog();
    const runners: string[] = [];
    const result = await finalizeExternalDependencies({
      installPackages: ["foo", "ghost"],
      workspaceRoot: ws,
      outDir: out,
      log: asLogger(log),
      runner: () => {
        runners.push(out);
        return { ok: true, output: "" };
      },
    });
    expect(result).toBe(true);
    expect(log.records.warn.join()).toContain("ghost");
    expect(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).dependencies).toEqual({ foo: "1.0.0" });
  });

  it("安装失败 → 返回 false（缺依赖的产物不能当成功放行）", async () => {
    fakePackage("foo", "1.0.0");
    const result = await finalizeExternalDependencies({
      installPackages: ["foo"],
      workspaceRoot: ws,
      outDir: out,
      log: asLogger(makeLog()),
      runner: () => ({ ok: false, output: "ERESOLVE could not resolve" }),
    });
    expect(result).toBe(false);
  });

  it("没有要安装的包时完全不写文件", async () => {
    const { result, runners } = await run({ installPackages: [] });
    expect(result).toBe(true);
    expect(runners).toEqual([]);
    expect(existsSync(join(out, "package.json"))).toBe(false);
  });
});

describe("externalPackageJsonText", () => {
  it("带 private 与构建器标识名", () => {
    const text = externalPackageJsonText({ foo: "1.0.0" });
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.private).toBe(true);
    expect(parsed.name).toBe("godot-angular-external");
  });
});

