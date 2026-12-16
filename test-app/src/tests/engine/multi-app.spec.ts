/// <reference types="vitest" />
// 多个 Angular 应用同场运行时的相互影响面。
//
// 业务场景：节点入口各自 bootstrap 一个应用（默认启动那个由场景直接带起），同时节点之间
// 允许 import + new —— new 出来的节点在自己的 _ready 里又启动一个应用。问题就是这两个
// 应用环境会不会互相干扰：变更检测、样式、帧驱动、挂载点生命周期。
//
// 结论（本文件逐条断言）：spec 与各 entries 编译进同一次构建、共享同一份 Angular 模块状态，
// 两个应用是同一个 realm 里的两个 ApplicationRef，渲染树 / 变更检测 / 样式运行时互不相干；
// 唯一的全局耦合是进程级帧钟——任一应用 destroy 会停帧钟（zoneless 变更检测有宏任务兜底，
// 幸存应用照常刷新，但直接 rAF 被拒），直到下一个应用 bootstrap 才恢复。
//
// ⚠ 文件结尾刻意留一个存活的应用：destroy 会停全局帧钟，不能让本文件以“泵已停帧”的状态
// 交给后面的文件（与 app.spec.ts 的尾注同一约定）。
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

describe("destroy 的一个应用对另一个应用的影响面（帧钟是进程级）", () => {
  it("幸存应用变更检测照常（zoneless 有宏任务兜底），rAF 停摆直到新应用启动", async () => {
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

    // 帧钟全局停摆：任何应用 destroy 都停帧，幸存应用的 rAF 注册被拒
    expect(globalThis.requestAnimationFrame(() => {})).toBe(-1);

    // 但幸存应用的变更检测不受牵连：zoneless 调度赛跑 rAF 与宏任务，宏任务腿不依赖帧钟
    signalSet(app2.rootComponent, "v", 9);
    await awaitFrames(4);
    expect(findByName(root2, "soloB").text).toBe("soloB=9");

    // 下一个应用 bootstrap 时 start() 把帧钟开回来，rAF 恢复放行
    const root3 = initGodotTestEnvironment();
    const app3 = await bootstrapGodotApp(SoloAComp, root3);
    let ranAfter = false;
    globalThis.requestAnimationFrame(() => (ranAfter = true));
    await awaitFrames(3);
    expect(ranAfter, "新应用没有恢复帧钟").toBe(true);

    // 文件结尾约定：app3 与 app2 保持存活（destroy 全部应用会停全局帧钟，影响后续文件）
    void app2;
    void app3;
  });
});
