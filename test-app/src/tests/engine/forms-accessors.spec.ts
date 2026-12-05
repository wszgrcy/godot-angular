/// <reference types="vitest" />
import { Component, NO_ERRORS_SCHEMA, provideZonelessChangeDetection, signal, viewChild } from "@angular/core";
import { ComponentFixtureAutoDetect, TestBed } from "@angular/core/testing";
import { FormsModule, NgModel } from "@angular/forms";
import { Color, Control, ItemList, Range } from "godot";
import {
  GodotColorPickerValueAccessor,
  GodotItemListValueAccessor,
  GodotLineEditValueAccessor,
  GodotOptionButtonValueAccessor,
  GodotScrollBarValueAccessor,
  GodotSliderValueAccessor,
  GodotSpinBoxValueAccessor,
  GodotTextEditValueAccessor,
} from "godot-angular/forms";
import { beforeEach, describe, expect, it } from "vitest";
import { findAllNodes, initGodotTestEnvironment } from "godot-angular/testing";


/** 标准形状：configureTestingModule(+autoDetect/zoneless) → createComponent → whenStable */
async function render<T>(component: any): Promise<any> {
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [
      { provide: ComponentFixtureAutoDetect, useValue: true },
      provideZonelessChangeDetection(),
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(component);
  await fixture.whenStable();
  return fixture;
}

describe("节点 → 模型：host 里绑的信号对不对", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("TextEdit 走 text_changed（它是无参信号，值只能从节点回读）", async () => {
    @Component({
      selector: "t-fa-textedit",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotTextEditValueAccessor],
      template: `<TextEdit [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></TextEdit>`,
    })
    class C {
      v = signal("");
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "TextEdit")[0];
    node.text = "多行\n内容";
    // 不发参数：Godot 的 TextEdit.text_changed() 就是无参信号，$event 拿不到值
    node.emit_signal("text_changed");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("多行\n内容");
  });

  it("HSlider 走 value_changed（drag_ended 递来的是布尔不是值，不能用它推值）", async () => {
    @Component({
      selector: "t-fa-slider",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotSliderValueAccessor],
      template: `<HSlider [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HSlider>`,
    })
    class C {
      v = signal(0);
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "HSlider")[0];
    node.value = 42;
    node.emit_signal("value_changed", 42);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(42);
  });

  it("SpinBox 走 value_changed", async () => {
    @Component({
      selector: "t-fa-spinbox",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotSpinBoxValueAccessor],
      template: `<SpinBox [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></SpinBox>`,
    })
    class C {
      v = signal(0);
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "SpinBox")[0];
    // 使用整数：SpinBox 的 step 缺省 1.0，Godot 的 Range::set_value 会将值对齐到
    // step 上（写 7.5 实际存储的是 8）。accessor 重读属性而不是采信 $event，
    // 因此模型拿到的是对齐后的值——本条验证的就是这个真实行为。
    node.value = 7;
    node.emit_signal("value_changed", 7);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(7);
  });

  it("HScrollBar 走 value_changed（不是 scrolled）", async () => {
    @Component({
      selector: "t-fa-scrollbar",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotScrollBarValueAccessor],
      template: `<HScrollBar [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HScrollBar>`,
    })
    class C {
      v = signal(0);
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "HScrollBar")[0];
    node.value = 30;
    node.emit_signal("value_changed", 30);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(30);
  });

  it("OptionButton 走 item_selected，值是下标", async () => {
    @Component({
      selector: "t-fa-option",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotOptionButtonValueAccessor],
      template: `<OptionButton [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></OptionButton>`,
    })
    class C {
      v = signal(-1);
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "OptionButton")[0];
    node.add_item("甲");
    node.add_item("乙");
    node.add_item("丙");
    // 故意发送 item_selected。发送 toggled 也会命中继承自 Button 的那个信号，
    // 但那时读取不到下标。
    node.selected = 2;
    node.emit_signal("item_selected", 2);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(2);
  });

  it("ColorPicker 走 color_changed", async () => {
    @Component({
      selector: "t-fa-color",
      schemas: [NO_ERRORS_SCHEMA],
      imports: [FormsModule, GodotColorPickerValueAccessor],
      template: `<ColorPicker [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></ColorPicker>`,
    })
    class C {
      v = signal<unknown>(null);
    }
    const fixture = await render(C);
    const node = findAllNodes(fixture.nativeElement, "ColorPicker")[0];
    const red = new Color(1, 0, 0, 1);
    node.color = red;
    node.emit_signal("color_changed", red);
    await fixture.whenStable();
    const got = fixture.componentInstance.v() as { r: number; g: number; b: number };
    expect([got.r, got.g, got.b]).toEqual([1, 0, 0]);
  });
});

// —— 这批组件必须定义在下面那个 describe **之前**：
// describe 的回调在收集阶段就地执行，其中又要引用这些类型；写在后面就是 TDZ。
// AOT 也要求 template 是静态字符串，因此每个控件一个显式组件，不抽取工厂。


@Component({
  selector: "t-fa-w-slider",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotSliderValueAccessor],
  template: `<HSlider [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HSlider>`,
})
class SliderWidget {
  v = signal(0);
}

@Component({
  selector: "t-fa-w-spinbox",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotSpinBoxValueAccessor],
  template: `<SpinBox [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></SpinBox>`,
})
class SpinBoxWidget {
  v = signal(0);
}

@Component({
  selector: "t-fa-w-scrollbar",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotScrollBarValueAccessor],
  template: `<HScrollBar [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HScrollBar>`,
})
class ScrollBarWidget {
  v = signal(0);
}

@Component({
  selector: "t-fa-w-textedit",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotTextEditValueAccessor],
  template: `<TextEdit [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></TextEdit>`,
})
class WTextEdit {
  v = signal("");
}

@Component({
  selector: "t-fa-w-option",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotOptionButtonValueAccessor],
  template: `<OptionButton [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></OptionButton>`,
})
class WOption {
  v = signal(-1);
}

/**
 * touched 的时机。用 NgModel 的 control 直接读 touched，不靠样式类。
 * 宿主组件形状一致（[ngModel] + (ngModelChange) + standalone），只是控件不同。
 */
@Component({
  selector: "t-fa-touch-slider",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotSliderValueAccessor],
  template: `<HSlider [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HSlider>`,
})
class SliderTouch {
  v = signal(0);
  ng = viewChild.required(NgModel);
}

@Component({
  selector: "t-fa-touch-spinbox",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotSpinBoxValueAccessor],
  template: `<SpinBox [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></SpinBox>`,
})
class SpinBoxTouch {
  v = signal(0);
  ng = viewChild.required(NgModel);
}

@Component({
  selector: "t-fa-touch-scrollbar",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotScrollBarValueAccessor],
  template: `<HScrollBar [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></HScrollBar>`,
})
class ScrollBarTouch {
  v = signal(0);
  ng = viewChild.required(NgModel);
}

@Component({
  selector: "t-fa-touch-lineedit",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotLineEditValueAccessor],
  template: `<LineEdit [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></LineEdit>`,
})
class LineEditTouch {
  v = signal("");
  ng = viewChild.required(NgModel);
}

@Component({
  selector: "t-fa-touch-textedit",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotTextEditValueAccessor],
  template: `<TextEdit [ngModel]="v()" (ngModelChange)="v.set($event)" [ngModelOptions]="{ standalone: true }"></TextEdit>`,
})
class TextEditTouch {
  v = signal("");
  ng = viewChild.required(NgModel);
}

describe("文本：touched 什么时候标上", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("LineEdit 逐字符推值不标 touched，回车（text_submitted）标上", async () => {
    const fixture = await render(LineEditTouch);
    const node = findAllNodes(fixture.nativeElement, "LineEdit")[0];
    const ctrl = fixture.componentInstance.ng().control;

    node.text = "a";
    node.emit_signal("text_changed", "a");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("a");
    // 刚敲第一个字符，错误提示不该弹
    expect(ctrl.touched).toBe(false);

    node.text = "ab";
    node.emit_signal("text_changed", "ab");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("ab");
    expect(ctrl.touched).toBe(false);

    // 回车只标 touched，值仍是逐字符推进来的那一个
    node.emit_signal("text_submitted", "ab");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("ab");
    expect(ctrl.touched).toBe(true);
  });

  it("LineEdit 没按回车，离开焦点（focus_exited）也能标 touched", async () => {
    const fixture = await render(LineEditTouch);
    const node = findAllNodes(fixture.nativeElement, "LineEdit")[0];
    const ctrl = fixture.componentInstance.ng().control;

    node.text = "abc";
    node.emit_signal("text_changed", "abc");
    node.emit_signal("focus_exited");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("abc");
    expect(ctrl.touched).toBe(true);
  });

  it("TextEdit 无松手也无回车提交，touched 只在 focus_exited 标上", async () => {
    const fixture = await render(TextEditTouch);
    const node = findAllNodes(fixture.nativeElement, "TextEdit")[0];
    const ctrl = fixture.componentInstance.ng().control;

    node.text = "第一行\n第二行";
    node.emit_signal("text_changed");
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe("第一行\n第二行");
    expect(ctrl.touched).toBe(false);

    node.emit_signal("focus_exited");
    await fixture.whenStable();
    expect(ctrl.touched).toBe(true);
    // 回读不会把模型洗掉
    expect(fixture.componentInstance.v()).toBe("第一行\n第二行");
  });
});

describe("Range：touched 什么时候标上", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("HSlider 拖拽中只推值，松手（drag_ended）才标 touched", async () => {
    const fixture = await render(SliderTouch);
    const node = findAllNodes(fixture.nativeElement, "HSlider")[0];
    const ctrl = fixture.componentInstance.ng().control;
    expect(ctrl.touched).toBe(false);

    node.value = 30;
    node.emit_signal("value_changed", 30);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(30);
    // 手还没抬，不能把 touched 标上（否则未通过的校验会提前弹出）
    expect(ctrl.touched).toBe(false);

    node.emit_signal("drag_ended", true);
    await fixture.whenStable();
    expect(ctrl.touched).toBe(true);
    // drag_ended 的 $event 是“期间值变过没有”的布尔，模型里仍是拖拽中推入的 30
    expect(fixture.componentInstance.v()).toBe(30);
  });

  it("HSlider 键盘改值不发 drag_ended，靠 focus_exited 补标 touched", async () => {
    const fixture = await render(SliderTouch);
    const node = findAllNodes(fixture.nativeElement, "HSlider")[0];
    const ctrl = fixture.componentInstance.ng().control;

    // 方向键改值在引擎里是直接 set_value，只会发 value_changed，没有松手信号
    node.value = 45;
    node.emit_signal("value_changed", 45);
    await fixture.whenStable();
    expect(fixture.componentInstance.v()).toBe(45);
    expect(ctrl.touched).toBe(false);

    node.emit_signal("focus_exited");
    await fixture.whenStable();
    expect(ctrl.touched).toBe(true);
  });

  /** SpinBox / ScrollBar 在 Godot 4.7 没有松手信号，touched 只能随值一并标上 */
  const commitTogether: [string, any][] = [
    ["SpinBox", SpinBoxTouch],
    ["HScrollBar", ScrollBarTouch],
  ];
  for (const [tag, Comp] of commitTogether) {
    it(`${tag} 没有松手信号：value_changed 同时推值与标 touched`, async () => {
      const fixture = await render(Comp);
      const node = findAllNodes(fixture.nativeElement, tag)[0] as Range;
      const ctrl = fixture.componentInstance.ng().control;

      node.value = 12;
      node.emit_signal("value_changed", 12);
      await fixture.whenStable();
      expect(fixture.componentInstance.v()).toBe(12);
      expect(ctrl.touched).toBe(true);
    });
  }
});

describe("模型 → 节点：writeValue 写的属性对不对", () => {
  beforeEach(() => initGodotTestEnvironment());

  /**
   * 一个用例一个控件：TestBed 的根 Control 就是组件宿主，
   * `fixture.destroy()` 会将其 queue_free，同一个用例里再建第二个组件就建在已
   * 释放的节点上（引擎报 `get_class. Bad this`）。拆成多个用例后每个都有自己的根。
   */
  const writeChecks: [string, any, number][] = [
    ["HSlider", SliderWidget, 20],
    ["SpinBox", SpinBoxWidget, 3],
    ["HScrollBar", ScrollBarWidget, 10],
  ];
  for (const [tag, Comp, want] of writeChecks) {
    it(`${tag} 写 value`, async () => {
      const fixture = await render(Comp);
      // 三个候选（HSlider / SpinBox / HScrollBar）都继承 Range，value 就在那里
      const node = findAllNodes(fixture.nativeElement, tag)[0] as Range;
      fixture.componentInstance.v.set(want);
      await fixture.whenStable();
      expect([tag, node.value]).toEqual([tag, want]);
    });
  }

  it("TextEdit 写 text", async () => {
    const fixture = await render(WTextEdit);
    fixture.componentInstance.v.set("hi");
    const edit = findAllNodes(fixture.nativeElement, "TextEdit")[0];
    await fixture.whenStable();
    expect(edit.text).toBe("hi");
  });

  it("OptionButton 写 selected", async () => {
    const fixture = await render(WOption);
    const ob = findAllNodes(fixture.nativeElement, "OptionButton")[0];
    // 无候选项时写 selected 会被 Godot 静默忽略（selected 仍为 -1），因此先添加两项再修改模型。
    ob.add_item("甲");
    ob.add_item("乙");
    fixture.componentInstance.v.set(1);
    await fixture.whenStable();
    expect(ob.selected).toBe(1);
  });
});


/**
 * ItemList：ngModel 的值是“选中项的下标集合”（number[]），而不是候选项列表。
 * 候选项经 add_item 添加，不进入模型。单选模式发出 item_selected(index)，多选模式发出
 * multi_selected(index, selected)，两者均连接但值一律重读 get_selected_items()。
 */
@Component({
  selector: "t-fa-list",
  schemas: [NO_ERRORS_SCHEMA],
  imports: [FormsModule, GodotItemListValueAccessor],
  template: `<ItemList [ngModel]="selected()" (ngModelChange)="selected.set($event)" [disabled]="off()" [ngModelOptions]="{ standalone: true }"></ItemList>`,
})
class ListWidget {
  /** 选中项的下标集合：[1] = 选择了第二项，[] = 一个也未选 */
  selected = signal<number[]>([]);
  off = signal(false);
}

/** 三项候选 + 可选多选模式（select_mode 是数据层的开关，模板中配置不如测试中直接设置） */
function makeList(fixture: any, multi = false): any {
  const list = findAllNodes(fixture.nativeElement, "ItemList")[0];
  list.add_item("甲");
  list.add_item("乙");
  list.add_item("丙");
  if (multi) list.select_mode = ItemList.SelectMode.SELECT_MULTI;
  return list;
}

describe("ItemList：节点 → 模型", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("单选模式走 item_selected，模型拿到 [下标]", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture);
    list.select(1);
    list.emit_signal("item_selected", 1);
    await fixture.whenStable();
    expect(fixture.componentInstance.selected()).toEqual([1]);
  });

  it("多选模式走 multi_selected，模型拿到整个选中集", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture, true);
    list.select(0, false);
    list.select(2, false);
    list.emit_signal("multi_selected", 2, true);
    await fixture.whenStable();
    expect(fixture.componentInstance.selected()).toEqual([0, 2]);
  });

  it("取消选择后是空数组，不是 [-1] 也不是 null", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture, true);
    list.select(1, false);
    list.emit_signal("multi_selected", 1, true);
    await fixture.whenStable();
    expect(fixture.componentInstance.selected()).toEqual([1]);
    list.deselect(1);
    list.emit_signal("multi_selected", 1, false);
    await fixture.whenStable();
    expect(fixture.componentInstance.selected()).toEqual([]);
  });
});

describe("ItemList：模型 → 节点", () => {
  beforeEach(() => initGodotTestEnvironment());

  it("writeValue 重铺选中集，且不会反过来再触发信号", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture, true);
    fixture.componentInstance.selected.set([0, 2]);
    await fixture.whenStable();
    expect(list.is_selected(0)).toBe(true);
    expect(list.is_selected(1)).toBe(false);
    expect(list.is_selected(2)).toBe(true);
    // select() 不触发信号，因此重新赋值不会将模型冲掉
    expect(fixture.componentInstance.selected()).toEqual([0, 2]);
  });

  it("writeValue(null) 是清空选择", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture);
    list.select(1);
    fixture.componentInstance.selected.set(null);
    await fixture.whenStable();
    expect(list.is_anything_selected()).toBe(false);
  });

  it("ItemList 没有 editable / disabled，禁用走 mouse_filter", async () => {
    const fixture = await render(ListWidget);
    const list = makeList(fixture);
    fixture.componentInstance.off.set(true);
    await fixture.whenStable();
    expect(list.mouse_filter).toBe(Control.MouseFilter.MOUSE_FILTER_IGNORE);
  });
});
