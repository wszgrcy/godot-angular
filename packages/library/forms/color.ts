import { Directive, forwardRef } from "@angular/core";
import { NG_VALUE_ACCESSOR } from "@angular/forms";
import type { Color, ColorPicker } from "godot";
import { GodotMouseDisabledBase } from "./base";

/**
 * `<ColorPicker [(ngModel)]="c">` —— 值是 Godot `Color` 对象，空值是 null。
 *
 * 指令只整体读写 `color` 属性，不访问它的分量：Color 是不可透明拆解的值，
 * 写入 `{ r,g,b,a }` 这种结构类型反而会放入一个普通对象，而 GodotJS 只接受 Color 实例。
 *
 * 色块与滑块都是拖着的：`color_changed(color: Color)` 在拖动过程中连续发。ColorPicker
 * 自有信号只有 `color_changed` / `preset_added` / `preset_removed`，没有松手信号可挂，
 * 而它自身是 VBoxContainer（focus_mode 为 NONE，拿不到焦点），focus_exited 也不会发。
 * 引擎为这种情况提供了开关：`deferred_mode = true` 时拖拽期间不发 `color_changed`，
 * 改为松手时发一次，需要“松手才同步、才标 touched”的就在模板上写
 * `[deferred_mode]="true"`（或在场景里打开），而不是在这里改信号接线。
 *
 * 按钮形态（点击后弹出色板）是 `ColorPickerButton`：它的值属性同名，变更信号也是
 * `color_changed`，将标签加入 selector 即可一并接入——但它的禁用走 `disabled` 而不是
 * mouse_filter，两个节点形状不同，因此未合并。它比 ColorPicker 多一个 `popup_closed`，
 * 将来接入时可以用它标 touched。
 */
@Directive({
  selector: `ColorPicker[ngModel],ColorPicker[formControl],ColorPicker[formControlName]`,
  host: { "(color_changed)": "valueAndTouchedChange($any($event))" },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotColorPickerValueAccessor), multi: true },
  ],
})
export class GodotColorPickerValueAccessor extends GodotMouseDisabledBase<Color | null, ColorPicker> {
  /** 没有“空颜色”可写，null 保持节点当前颜色 */
  protected override emptyValue(): Color | null {
    return null;
  }

  override writeValue(value: Color | null): void {
    super.writeValue(value);
    if (value) this.setNodeProperty("color", value);
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    // ColorPicker 没有 editable / disabled，只能使其不接收鼠标输入
    this.setNodeInteractive(!isDisabled);
  }
}
