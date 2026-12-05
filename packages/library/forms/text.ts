import { Directive, forwardRef } from "@angular/core";
import { NG_VALUE_ACCESSOR } from "@angular/forms";
import type { LineEdit, TextEdit } from "godot";
import { GodotValueAccessorBase } from "./base";

/**
 * `<LineEdit [(ngModel)]="x">` —— 单行文本。
 *
 * `text_changed(new_text: String)` 每敲一个字符发一次，`$event` 就是新值，负责连续推值。
 * touched 只挂在“这一步改完了”的两个时机上：
 *
 *   text_submitted  按下回车
 *   focus_exited    焦点离开（LineEdit 自身 focus_mode 为 ALL，它会拿到焦点）
 *
 * 这与 Angular 内置单行输入框在 blur 时标 touched 的约定一致，好处是校验错误不会在用户
 * 刚敲第一个字符时就弹出来。
 *
 * `text_submitted` 同时也是“按下回车”这个动作的信号：模板里要另写
 * `(text_submitted)="..."` 照常写即可，同一个信号允许多个监听者，互不影响。
 */
@Directive({
  selector: `LineEdit[ngModel],LineEdit[formControl],LineEdit[formControlName]`,
  // $any：编译器的 host 监听默认将 $event 视为 DOM Event，而 Godot 信号递来的就是值本身。
  host: {
    "(text_changed)": "valueChange($any($event))",
    "(text_submitted)": "touchedChange()",
    "(focus_exited)": "touchedChange()",
  },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotLineEditValueAccessor), multi: true },
  ],
})
export class GodotLineEditValueAccessor extends GodotValueAccessorBase<string, LineEdit> {
  override writeValue(value: string | null): void {
    super.writeValue(value);
    // Forms 初始化一定会调用 writeValue(null)，而将 null 写入 text 会中断 ngOnChanges，
    // 后续的真实值无法再写入。
    this.setNodeProperty("text", value ?? "");
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    this.setNodeProperty("editable", !isDisabled);
  }
}

/**
 * `<TextEdit [(ngModel)]="x">` —— 多行文本。两点与 LineEdit 不同，都得自己兜住：
 *
 *   text_changed() 不带参数（Godot 里它就是个无参信号），值只能回读节点的 text；
 *                  把 $event 当值用会推入 undefined
 *   多行文本没有“回车提交”（回车就是换行），所以 touched 只有 focus_exited 一个时机
 */
@Directive({
  selector: `TextEdit[ngModel],TextEdit[formControl],TextEdit[formControlName]`,
  host: {
    "(text_changed)": "pushText()",
    "(focus_exited)": "touchedChange()",
  },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => GodotTextEditValueAccessor), multi: true },
  ],
})
export class GodotTextEditValueAccessor extends GodotValueAccessorBase<string, TextEdit> {
  /** 视图中的文本 → 模型：信号不携带值，回读 text */
  pushText(): void {
    this.valueChange(this.node.text);
  }

  override writeValue(value: string | null): void {
    super.writeValue(value);
    this.setNodeProperty("text", value ?? "");
  }

  override setDisabledState(isDisabled: boolean): void {
    super.setDisabledState(isDisabled);
    this.setNodeProperty("editable", !isDisabled);
  }
}
