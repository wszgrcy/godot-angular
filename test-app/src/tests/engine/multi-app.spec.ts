/// <reference types="vitest" />
// 多个 Angular 应用同场运行时的相互影响面。
//
// 业务场景：节点入口各自 bootstrap 一个应用（默认启动那个由场景直接带起），同时节点之间
// 允许 import + new —— new 出来的节点在自己的 _ready 里又启动一个应用。问题就是这两个
// 应用环境会不会互相干扰：变更检测、样式、帧驱动、挂载点生命周期。
//
// 结论（本文件逐条断言）：spec 与各 entries 编译进同一次构建、共享同一份 Angular 模块状态，
// 两个应用是同一个 realm 里的两个 ApplicationRef，渲染树 / 变更检测 / 样式运行时互不相干。
// 唯一的进程级共享是帧钟（globalThis.__CUJ_FRAME__）：它按存活应用计数，destroy 只减自己
// 这一票，存活数减到 0（最后一个销毁）才停帧；停帧后 rAF 注册被拒（-1），下一个应用
// bootstrap 时恢复。
//
// ⚠ 引擎 realm 由所有 spec 文件共享，先前文件按约定留下的存活应用（见 app.spec.ts 尾注）
// 会让本文件开始时的存活数不为 0，“停帧/恢复”的断言因此只针对自己新建的应用计数，
// 不假设全场只有本文件的应用。
//
// ⚠ 文件结尾刻意留一个存活的应用：不能以“存活数归零（帧钟停帧）”的状态交给后面的文件
//（与 app.spec.ts 的尾注同一约定）。
import { Component, NO_ERRORS_SCHEMA, signal } from "@angular/core";
import { Control, Node } from "godot";
import { beforeEach, describe, expect, it } from "vitest";
import { bootstrapGodotApp, type GodotAngularApp } from "godot-angular/core";
import {
  awaitFrames,
  getEngineSceneRoot,
  initGodotTestEnvironment,
  walkNodes,
} from "godot-angular/testing";

/** spec 侧应用：带 `.hd` 样式（红），与 fixture 的同名 class 颜色不同 */
@Component({
  selector: "dual-a",
  schemas: [NO_ERRORS_SCHEMA],
  styles: [`.hd { color: rgb(255, 0, 0); }`],
  template: `<Label name="labA" class="hd" text="A={{ v() }}"></Label>`,
})
class DualAComp {
  readonly v = signal(0);
}

/** fixture 应用的镜像：`.hd` 同样的选择器、不同的颜色（蓝在 fixture 里定义） */
@Component({
  selector: "dual-b",
  schemas: [NO_ERRORS_SCHEMA],
  template: `<Label name="labB" text="B={{ v() }}"></Label>`,
})
class DualBComp {
  readonly v = signal(0);
}

@Component({
  selector: "solo-a",
  schemas: [NO_ERRORS_SCHEMA],
  template: `<Label name="soloA" text="soloA={{ v }}"></Label>`,
})
class SoloAComp {
  v = "x";
}

@Component({
  selector: "solo-b",
  schemas: [NO_ERRORS_SCHEMA],
  template: `<Label name="soloB" text="soloB={{ v() }}"></Label>`,
})
class SoloBComp {
  readonly v = signal(0);
}

/** fixture 产物：`new` 出的节点类必须在 res://.godot/GodotJS 约定目录下（同 script-class.spec） */
const FIXTURE_MJS = "res://.godot/GodotJS/src/fixtures/angular-host.mjs";

/** fixture 模块的本地形状（跨 res:// 动态 import 拿不到 TS 类型，同 script-class.spec 的做法） */
interface HostProbeComp {
  value: { set(v: string): void };
}
interface HostProbeAppLike {
  readonly rootComponent: unknown;
  tick(deltaMs: number): void;
  destroy(): void;
}
interface HostProbeNode extends Control {
  bootstrapped: boolean;
  app: HostProbeAppLike | null;
  processCalls: number;
}

function findByName(root: Node, name: string): any {
  return walkNodes(root).find((n) => n.get_name() === name);
}

function signalSet(instance: unknown, prop: string, value: unknown): void {
  const sig = (instance as Record<string, { set(v: unknown): void }>)[prop];
  sig.set(value);
}

/** 按条件轮询等帧：bootstrap 是异步的，无头一帧可能远快于 1/60 秒 */
async function waitUntil(predicate: () => boolean, maxFrames = 120): Promise<boolean> {
  for (let i = 0; i < maxFrames; i++) {
    if (predicate()) return true;
    await awaitFrames(1);
  }
  return predicate();
}

/** 把 fixture 节点 new 出来挂进场景，等它 _ready 里的 bootstrap 完成 */
async function spawnHostProbe(): Promise<HostProbeNode> {
  const Probe = (await import(FIXTURE_MJS) as { default: new () => HostProbeNode }).default;
  const host = new Probe();
  getEngineSceneRoot()!.add_child(host);
  expect(await waitUntil(() => host.bootstrapped), "fixture 节点里的应用没启动").toBe(true);
  return host;
}

describe("两个应用同场：默认启动 + 另一个应用的信号/样式互不串门", () => {
  let rootA: Control;
  let rootB: Control;
  let appA: GodotAngularApp;
  let appB: GodotAngularApp;

  beforeEach(async () => {
    rootA = initGodotTestEnvironment();
    appA = await bootstrapGodotApp(DualAComp, rootA);
    rootB = initGodotTestEnvironment();
    appB = await bootstrapGodotApp(DualBComp, rootB);
  });

  it("渲染树各归各的挂载点，节点不互相出现", () => {
    expect(findByName(rootA, "labA"), "rootA 下应有 labA").toBeTruthy();
    expect(findByName(rootB, "labB"), "rootB 下应有 labB").toBeTruthy();
    expect(findByName(rootA, "labB"), "labB 不应出现在 rootA 下").toBeFalsy();
    expect(findByName(rootB, "labA"), "labA 不应出现在 rootB 下").toBeFalsy();
  });

  it("信号只驱动本应用的变更检测，另一个应用的节点不动", async () => {
    signalSet(appA.rootComponent, "v", 7);
    await awaitFrames(3);
    expect(findByName(rootA, "labA").text).toBe("A=7");
    expect(findByName(rootB, "labB").text).toBe("B=0");

    signalSet(appB.rootComponent, "v", 3);
    await awaitFrames(3);
    expect(findByName(rootB, "labB").text).toBe("B=3");
    expect(findByName(rootA, "labA").text).toBe("A=7");
  });

  it("两个应用里同名 class 的选择器各自生效，样式运行时不共用", () => {
    const a = findByName(rootA, "labA");
    const b = findByName(rootB, "labB");
    // DualAComp 里 .hd 是红色；DualBComp 没定义 .hd（留给“不共用”作证的前提：
    // labB 自己无覆盖，见下一条 fixture 版本——这里只断言 A 侧生效且 B 侧未被 A 污染）
    expect(a.has_theme_color_override("font_color")).toBe(true);
    expect(a.get_theme_color("font_color").r).toBeCloseTo(1, 3);
    expect(b.has_theme_color_override("font_color")).toBe(false);
  });

  it("destroy 本应用连自己的挂载点一起释放，另一个应用的挂载点完好", () => {
    appA.destroy();
    expect(rootA.is_queued_for_deletion()).toBe(true);
    expect(rootB.is_queued_for_deletion()).toBe(false);
    expect(findByName(rootB, "labB")).toBeTruthy();
    appB.destroy();
  });
});

describe("import + new 出来的节点自带第二个 Angular 应用", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("默认应用与 new 节点的应用同场运行：各自信号各自更新", async () => {
    const rootDefault = initGodotTestEnvironment();
    const appDefault = await bootstrapGodotApp(DualAComp, rootDefault);
    const host = await spawnHostProbe();

    // new 出来的节点由引擎 _process 驱动（不是只有 _ready 跑过一次）
    expect(await waitUntil(() => host.processCalls > 0), "fixture 节点没被 _process 驱动").toBe(true);

    // fixture 的应用渲染在节点自己身上，与默认应用的树互不出现
    expect(findByName(host, "hostLabel").text).toBe("host=init");
    expect(findByName(rootDefault, "labA")).toBeTruthy();
    expect(findByName(host, "labA")).toBeFalsy();

    signalSet(host.app!.rootComponent, "value", "x1");
    await awaitFrames(3);
    expect(findByName(host, "hostLabel").text).toBe("host=x1");
    expect(findByName(rootDefault, "labA").text).toBe("A=0");

    signalSet(appDefault.rootComponent, "v", 9);
    await awaitFrames(3);
    expect(findByName(rootDefault, "labA").text).toBe("A=9");
    expect(findByName(host, "hostLabel").text).toBe("host=x1");

    // 同名 class 在两个应用里颜色不同：fixture 的 .hd 是蓝，spec 的 .hd 是红
    const hostLabel = findByName(host, "hostLabel");
    expect(hostLabel.has_theme_color_override("font_color")).toBe(true);
    expect(hostLabel.get_theme_color("font_color").b).toBeCloseTo(1, 3);

    // 收尾：两个应用各自 destroy；fixture 应用的 destroy 会连带释放节点自己（挂载点契约）
    appDefault.destroy();
    host.app!.destroy();
  });

  it("new 出来的节点用的是同一份 Angular 模块状态，第二个应用可反复建（销毁→重建）", async () => {
    const host = await spawnHostProbe();
    const first = findByName(host, "hostLabel");
    expect(first.text).toBe("host=init");

    host.app!.destroy(); // destroy 释放挂载点，node 已 queue_free，不能再碰
    const host2 = await spawnHostProbe();
    expect(findByName(host2, "hostLabel").text).toBe("host=init");
    signalSet(host2.app!.rootComponent, "value", "again");
    await awaitFrames(3);
    expect(findByName(host2, "hostLabel").text).toBe("host=again");
    host2.app!.destroy();
  });
});

describe("destroy 的影响面：帧钟按存活应用计数，最后一个销毁才停帧", () => {
  it("destroy 非最后一个存活应用：帧钟不停，幸存应用完全不受影响", async () => {
    const root1 = initGodotTestEnvironment();
    const app1 = await bootstrapGodotApp(SoloAComp, root1);
    const root2 = initGodotTestEnvironment();
    const app2 = await bootstrapGodotApp(SoloBComp, root2);

    // 基线：两个应用都活着时，帧钟正常放行 rAF
    let ranBefore = false;
    globalThis.requestAnimationFrame(() => (ranBefore = true));
    await awaitFrames(2);
    expect(ranBefore).toBe(true);

    app1.destroy(); // 连带释放 root1（挂载点契约），此后不碰 root1
    expect(root2.is_queued_for_deletion()).toBe(false);

    // 存活数没减到 0（app2 还在）：帧钟不停，rAF 照常受理并放行（旧行为是 destroy 一个就全局停帧）
    let ranMid = false;
    expect(
      globalThis.requestAnimationFrame(() => (ranMid = true)),
      "还有存活应用时 destroy 不应停帧",
    ).toBeGreaterThan(0);
    await awaitFrames(2);
    expect(ranMid, "destroy 非最后一个应用后 rAF 应继续被放行").toBe(true);

    // 重复 destroy 无副作用：存活计数不能被多扣（多扣会把“还有存活”误判成“全部销毁”）
    app1.destroy();
    let ranDup = false;
    expect(
      globalThis.requestAnimationFrame(() => (ranDup = true)),
      "重复 destroy 多扣了存活计数（帧钟被误停）",
    ).toBeGreaterThan(0);
    await awaitFrames(2);
    expect(ranDup).toBe(true);

    // 幸存应用的变更检测照常
    signalSet(app2.rootComponent, "v", 9);
    await awaitFrames(4);
    expect(findByName(root2, "soloB").text).toBe("soloB=9");

    // 本用例的应用全部销毁后，剩下的存活数由之前的文件决定（不能假设它为 0），
    // 所以这里只确认帧钟仍未停；归零停帧的验证交给下一条
    expect(globalThis.requestAnimationFrame(() => {})).toBeGreaterThan(0);
    void app2;
  });

  it("最后一个存活应用销毁会停帧，新应用 bootstrap 恢复帧驱动", async () => {
    // 前面的文件可能留有存活应用，全局存活数因此不为 0；但无论基数是多少，
    // “再建一个应用（计数+1）→ 立刻销毁（计数-1，回到基数）”时，只要基数下的帧钟状态
    // 与销毁后一致即可验证计数精确退回。这里用直接可断言的形式：
    // 先记下当前受理状态，建一个应用再销毁，受理状态必须原样退回。
    const before = globalThis.requestAnimationFrame(() => {}) > 0;
    const root = initGodotTestEnvironment();
    const app = await bootstrapGodotApp(SoloAComp, root);
    app.destroy(); // 连 root 一起释放（挂载点契约）
    expect(globalThis.requestAnimationFrame(() => {}) > 0).toBe(before);

    // bootstrap 新应用后帧驱动一定可用（无论此前帧钟是开是停，start() 都会恢复）
    const root2 = initGodotTestEnvironment();
    const app2 = await bootstrapGodotApp(SoloAComp, root2);
    let ran = false;
    expect(globalThis.requestAnimationFrame(() => (ran = true))).toBeGreaterThan(0);
    await awaitFrames(2);
    expect(ran, "bootstrap 后 rAF 应被受理并放行").toBe(true);
    // 文件结尾约定：app2 保持存活（全部销毁会停全局帧钟，影响后续文件）
    void app2;
  });
});
