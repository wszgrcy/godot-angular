// 标签注册表 fixture：注册后模板里写 <tag-node-card> 就渲染本类实例。
// 放 src/fixtures 下由 angular.json entries 编到 res://.godot/GodotJS/（脚本类路径约束）。
//
// 信号用运行时 API 声明：构造函数里 `add_user_signal`，与 `@bind.signal()` 装饰器注册出的
// 引擎信号等价（has_signal / 按名 connect 表现一致，已实测），且不需要构建器降级装饰器语法。
// 计数用字段初始化。
import { Control } from "godot";

export default class TagNodeCard extends Control {
  /** `[title]` 绑定落点：普通字段，不在 ClassDB 属性表里 */
  title = "untitled";
  /** `_ready` 触发次数：Angular appendChild（add_child）时应 +1 */
  readyCalls = 0;

  override _ready(): void {
    this.readyCalls++;
  }

  constructor(identifier?: unknown) {
    super(identifier as never);
    // 节点名由类自己定（渲染器不会再拿标签名覆盖）
    this.name = "TagNodeCard";
    // 每个实例登记一次；引擎侧 has_signal("changed") 从此为 true
    this.add_user_signal("changed");
  }

  /** 从类内部发信号，验证模板事件收得到（参数原样递达回调） */
  fireChanged(): void {
    this.emit_signal("changed", this.title);
  }
}
