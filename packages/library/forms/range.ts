import { Directive, forwardRef } from "@angular/core";
import { NG_VALUE_ACCESSOR } from "@angular/forms";
import type { ScrollBar, Slider, SpinBox } from "godot";
import { GodotMouseDisabledBase, GodotValueAccessorBase } from "./base";

/**
 * `<HSlider>` / `<VSlider>` —— 连续数值。两个选择器共用 `Slider` 这个基类。
 *
 * 值的推送与“用户说完了”分属两个信号，必须分开接：
 *
 *   value_changed(value: float)      拖拽中每移动一步发一次，负责连续推值
 *   drag_ended(value_changed: bool)  松手时发一次，参数是“这段拖拽里值变过没有”的布尔，
 *                                    不是值本身，只能用来标 touched
 *
 * 拖拽中途就标 touched 会让未通过的校验提前报错（用户还没松手，错误提示已经弹出来），
 * 因此 touched 只挂在松手信号上。
 *
 * focus_exited 补的是键盘这条路：方向键 / Home / End 改值是引擎在 gui_input 里直接
 * `set_value`，不发 drag_ended，只挂松手信号的话键盘用户永远标不上 touched。离开控件
 * 时补标，与 Angular 内置表单控件在 blur 时标 touched 的约定一致（能这么做的前提是
 * Slider 自身 focus_mode 为 ALL，它会拿到焦点）。
 */
@Directive({
  selector: `HSlider[ngModel],VSlider[ngModel],HSlider[formControl],VSlider[formControl],HSlider[formControlName],VSlider[formControlName]`,
  host: {
    "(value_changed)": "valueChange($any($event))",
    "(drag_ended)": "touchedChange()",
    "(focus_exited)": "touchedChange()",
  },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotSliderValueAccessor), multi: true },
  ],
})
export class GodotSliderValueAccessor extends GodotValueAccessorBase<number, Slider> {
  override writeValue(value: number | null): void {
    super.writeValue(value);
    this.setNodeProperty("value", value ?? 0);
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    this.setNodeProperty("editable", !isDisabled);
  }
}

/**
 * `<SpinBox>` —— 步进数值（没有 HSpinBox / VSpinBox，它们不是本引擎的类名）。
 *
 * 它没有任何自有信号，能接的只有继承自 Range 的 `value_changed`，没有“松手”可挂。
 * 好在它本身就是提交式的：`update_on_text_changed` 默认 false，逐字符输入不发信号，
 * 只在箭头点一下（或按住连发一步）、文本框回车、文本框失焦这几个时机发一次，
 * 因此值与 touched 一并标记即可。
 *
 * 不要在这里补 focus_exited：焦点在内部的 LineEdit 上，SpinBox 自己是个 focus_mode 为 NONE
 * 的容器，那个信号它永远不会发。
 */
@Directive({
  selector: `SpinBox[ngModel],SpinBox[formControl],SpinBox[formControlName]`,
  host: { "(value_changed)": "valueAndTouchedChange($any($event))" },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotSpinBoxValueAccessor), multi: true },
  ],
})
export class GodotSpinBoxValueAccessor extends GodotValueAccessorBase<number, SpinBox> {
  override writeValue(value: number | null): void {
    super.writeValue(value);
    // Range::set_value 会将值对齐到 step（写入 7.5、step=1 → 存储 8），而 value_changed
    // 发出的也是对齐后的值，因此模型得到的就是对齐后的值。这是引擎的行为，适配器不干预。
    this.setNodeProperty("value", value ?? 0);
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    this.setNodeProperty("editable", !isDisabled);
  }
}

/**
 * `<HScrollBar>` / `<VScrollBar>` —— 滚动条**本体**（Range 系列），不是滚动容器。
 * 值是滚动偏移（min_value ~ max_value - page），容器是 ScrollContainer，
 * 它的滚动条通过 get_h_scroll_bar() / get_v_scroll_bar() 获取。
 *
 * ScrollBar 自有信号只有 `scrolling()`（不带参数，滚动过程中连续发），加上继承自 Range 的
 * `value_changed`，没有“松手”信号可挂，因此 touched 只能随值一并标记。
 * focus_exited 在这里也用不上：ScrollBar 默认 focus_mode 是 ACCESSIBILITY，滚它不会拿到焦点。
 */
@Directive({
  selector: `HScrollBar[ngModel],VScrollBar[ngModel],HScrollBar[formControl],VScrollBar[formControl],HScrollBar[formControlName],VScrollBar[formControlName]`,
  host: { "(value_changed)": "valueAndTouchedChange($any($event))" },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotScrollBarValueAccessor), multi: true },
  ],
})
export class GodotScrollBarValueAccessor extends GodotMouseDisabledBase<number, ScrollBar> {
  override writeValue(value: number | null): void {
    super.writeValue(value);
    this.setNodeProperty("value", value ?? 0);
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    // ScrollBar 既没有 editable 也没有 disabled，只能使其不接收鼠标输入
    this.setNodeInteractive(!isDisabled);
  }
}
