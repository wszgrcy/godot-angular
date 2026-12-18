/// <reference types="vitest" />
import { Component, ElementRef, NO_ERRORS_SCHEMA, Type, provideZonelessChangeDetection, signal, viewChild } from "@angular/core";
import { ComponentFixture, ComponentFixtureAutoDetect, TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { GodotRenderer, provideGodotNodeTags, tryConnectGodotSignal } from "godot-angular/core";
import { Vector2 } from "godot";
import { awaitFrames, initGodotTestEnvironment } from "godot-angular/testing";
import TagNodeCard from "../../fixtures/tag-node-card";
// 说明：spec 里的 TagNodeCard 是打包后的同一模块（共享 chunk），instanceof 断言验的就是这一点

/**
 * 标签注册表（provideGodotNodeTags）：模板里的 `<xxx>` 渲染成 GodotJS 脚本类实例。
 *
 * 与 app.spec 同一套 TestBed 写法，额外在 providers 里注册标签 → 类。
 * 断言全部走节点与字段（不截图）：节点类名、节点名、字段绑定、引擎用户信号
 * （fixture 用 add_user_signal 声明，与 @bind.signal() 注册结果等价）、撤销回写、销毁移除。
 */

async function render<T>(component: Type<T>): Promise<ComponentFixture<T>> {
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [
      { provide: ComponentFixtureAutoDetect, useValue: true },
      provideZonelessChangeDetection(),
      provideGodotNodeTags({ "tag-node-card": TagNodeCard }),
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(component);
  await fixture.whenStable();
  return fixture;
}

describe("注册标签渲染自定义节点类", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("<tag-node-card> 得到注册类实例：instanceof、节点名、_ready 已触发", async () => {
    @Component({
      selector: "t-tags-basic",
      schemas: [NO_ERRORS_SCHEMA],
      template: `<tag-node-card #card></tag-node-card>`,
    })
    class Basic {
      card = viewChild.required<ElementRef>("card");
    }

    const fixture = await render(Basic);
    const node = fixture.componentInstance.card().nativeElement as TagNodeCard;
    expect(node instanceof TagNodeCard).toBe(true);
    expect(node.get_class()).toBe("Control");
    // 名字是类在构造函数里自己设的；渲染器不用标签名覆盖（删除 `node.name = tagName` 的回归断言）
    expect(node.name).toBe("TagNodeCard");
    expect(node.readyCalls).toBe(1);
  });

  it("[title] 写入脚本字段（不在 ClassDB 里），变更后重写", async () => {
    @Component({
      selector: "t-tags-prop",
      schemas: [NO_ERRORS_SCHEMA],
      template: `<tag-node-card #card [title]="t()"></tag-node-card>`,
    })
    class Prop {
      t = signal("hello");
      card = viewChild.required<ElementRef>("card");
    }

    const fixture = await render(Prop);
    const node = fixture.componentInstance.card().nativeElement as TagNodeCard;
    expect(node.title).toBe("hello");
    fixture.componentInstance.t.set("again");
    await fixture.whenStable();
    expect(node.title).toBe("again");
  });

  it("(changed) 接到引擎用户信号，$event 是发信参数", async () => {
    @Component({
      selector: "t-tags-event",
      schemas: [NO_ERRORS_SCHEMA],
      template: `<tag-node-card #card [title]="'sig'" (changed)="onChanged($event)"></tag-node-card>`,
    })
    class Evt {
      received: unknown[] = [];
      card = viewChild.required<ElementRef>("card");
      onChanged(v: unknown): void {
        this.received.push(v);
      }
    }

    const fixture = await render(Evt);
    const node = fixture.componentInstance.card().nativeElement as TagNodeCard;
    node.fireChanged();
    expect(fixture.componentInstance.received).toEqual(["sig"]);
  });

  it('[title]="null" 对 JS 成员不做变更（无默认值可回，现值保留）', async () => {
    @Component({
      selector: "t-tags-revert",
      schemas: [NO_ERRORS_SCHEMA],
      template: `<tag-node-card #card [title]="t()"></tag-node-card>`,
    })
    class Rev {
      t = signal<string | null>("first");
      card = viewChild.required<ElementRef>("card");
    }

    const fixture = await render(Rev);
    const node = fixture.componentInstance.card().nativeElement as TagNodeCard;
    expect(node.title).toBe("first");
    fixture.componentInstance.t.set(null);
    await fixture.whenStable();
    // 脚本类字段不在 ClassDB，没有“类默认值”可还原；不为撤销维护额外记录（见 revertProperty）
    expect(node.title).toBe("first");
  });

  it("@if 关闭后节点销毁（queue_free 入队）", async () => {
    @Component({
      selector: "t-tags-if",
      schemas: [NO_ERRORS_SCHEMA],
      template: `@if (show()) { <tag-node-card #card></tag-node-card> }`,
    })
    class IfBlock {
      show = signal(true);
      card = viewChild<ElementRef>("card");
    }

    const fixture = await render(IfBlock);
    const node = fixture.componentInstance.card()!.nativeElement as TagNodeCard;
    // 先拿住父节点：销毁后 node 本体在帧末被引擎释放，对它调任何方法都会抱 “Bad this”，
    // 而“从父节点移除”是 destroyNode 里先于 queue_free 发生的动作，用父节点的子级数断言最稳
    const parent = node.get_parent()!;
    const before = parent.get_child_count();
    fixture.componentInstance.show.set(false);
    await fixture.whenStable();
    await awaitFrames(2);
    expect(parent.get_child_count()).toBe(before - 1);
    expect(fixture.componentInstance.card()).toBeUndefined();
  });

  it("未注册的标签仍降级为容器（回归）", async () => {
    @Component({
      selector: "t-tags-unknown",
      schemas: [NO_ERRORS_SCHEMA],
      template: `<not-registered></not-registered>`,
    })
    class Unknown {}

    const fixture = await render(Unknown);
    const node = fixture.nativeElement as { get_child(i: number): { get_class(): string } };
    expect(node.get_child(0).get_class()).toBe("VBoxContainer");
  });
});

  describe("标签与组件 / 指令选择器冲突", () => {
    it("开发模式直接抛错，不猜哪个生效（CUJ-3012）", async () => {
      initGodotTestEnvironment();
      @Component({
        selector: "tag-conflict",
        template: `<Label text="inner"></Label>`,
      })
      class ConflictComp {}
      @Component({
        selector: "t-tags-clash-parent",
        schemas: [NO_ERRORS_SCHEMA],
        imports: [ConflictComp],
        template: `<tag-conflict></tag-conflict>`,
      })
      class Parent {}

      await TestBed.configureTestingModule({
        imports: [Parent],
        providers: [
          provideZonelessChangeDetection(),
          provideGodotNodeTags({ "tag-conflict": TagNodeCard }),
        ],
      }).compileComponents();

      let err: unknown = null;
      try {
        const fixture = TestBed.createComponent(Parent);
        await fixture.whenStable();
      } catch (e) {
        err = e;
      }
      expect(String(err)).toMatch(/标签冲突/);
      expect(String(err)).toMatch(/CUJ-3012/);
    });
  });

  describe("注册了非 Node 类", () => {
    it("构造前就检查，直接抛错不降级（开发模式）", () => {
      const root = initGodotTestEnvironment();
      const renderer = new GodotRenderer(root, undefined, null, "", undefined,
        { "bad-tag": Vector2 as never });
      // 抛错且带诊断码；不是“默默变成 VBoxContainer”
      expect(() => renderer.createElement("bad-tag")).toThrowError(/不是 Node 子类/);
      expect(() => renderer.createElement("bad-tag")).toThrowError(/CUJ-3013/);
    });
  });

describe("tryConnectGodotSignal 对手写脚本信号", () => {
  it("能按名接上并随卸载断开", async () => {
    const root = initGodotTestEnvironment();
    const card = new TagNodeCard();
    root.add_child(card);
    await awaitFrames(1);

    const got: string[] = [];
    const off = tryConnectGodotSignal(card, "changed", (v) => got.push(String(v)));
    expect(off).not.toBeNull();
    card.fireChanged();
    expect(got).toEqual(["untitled"]);
    off!();
    card.fireChanged();
    expect(got).toEqual(["untitled"]);
  });
});
