// 场景：入口脚本类被别的节点 import 进来 new 出实例后，它在自己的 _ready 里再 bootstrap
// 一个独立的 Angular 应用（挂载在自身上），与场景里已经启动的应用同场运行。
// 本文件是 fixture：由 angular.json 的 entries（src/fixtures/**）编译到 res://.godot/GodotJS
// 下，spec 动态 import 该产物并 new。与生产入口同形态：_ready 建应用、_process 驱动帧。
import { Component, NO_ERRORS_SCHEMA, signal } from "@angular/core";
import { Control } from "godot";
import { bootstrapGodotApp, type GodotAngularApp } from "godot-angular/core";

@Component({
  selector: "host-probe",
  schemas: [NO_ERRORS_SCHEMA],
  // 与 spec 侧应用的同名 class（.hd）用不同颜色：两个应用样式各归各时，这里才会保持蓝色
  styles: [`.hd { color: rgb(0, 0, 255); }`],
  template: `<Label name="hostLabel" class="hd" text="host={{ value() }}"></Label>`,
})
export class HostProbeComponent {
  readonly value = signal("init");
}

export default class AngularHostProbe extends Control {
  /** bootstrap 是异步的，spec 轮询这个标记等待完成（用字段初始化，不写 constructor） */
  bootstrapped = false;
  /** 本节点自己 bootstrap 出来的第二个应用 */
  app: GodotAngularApp | null = null;
  processCalls = 0;

  override _ready(): void {
    void bootstrapGodotApp(HostProbeComponent, this).then((app) => {
      this.app = app;
      this.bootstrapped = true;
    });
  }

  override _process(delta: number): void {
    this.processCalls++;
    this.app?.tick(delta * 1000);
  }
}
