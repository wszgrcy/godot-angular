import { InjectionToken, makeEnvironmentProviders } from "@angular/core";
import type { EnvironmentProviders } from "@angular/core";
import type { GodotNodeCtor } from "./godot-host";

/** 一张标签注册表：模板里的标签名 → 节点类的构造函数 */
export type GodotNodeTagMap = Readonly<Record<string, GodotNodeCtor>>;

/** `provideGodotNodeTags()` 提供的注册表（单值，一次提供整张表） */
export const GODOT_NODE_TAGS = new InjectionToken<GodotNodeTagMap>(
  "godot-angular GODOT_NODE_TAGS",
);

/**
 * 把模板标签映射到自定义节点类（GodotJS 脚本类，`export default class X extends Control` 那种）。
 *
 * 对标 Web Components 的 `customElements.define`：浏览器写 `<my-card>` 能出自定义元素，
 * 是因为 `document.createElement` 会查一张全局注册表；这里让 `GodotRenderer.createElement`
 * 查同一张表。注册表优先于 HTML 别名与 ClassDB 类名（显式登记压过内建映射）。
 *
 * ```ts
 * import UiCard from "./ui-card";
 * bootstrapGodotApp(App, root, [provideGodotNodeTags({ "ui-card": UiCard })]);
 * ```
 *
 * 模板里 `<ui-card [title]="x" (changed)="f($event)">` 的绑定直接落在类的字段与
 * 引擎信号上（见 renderer 的 JS 成员写入与 `has_signal` 信号解析）。
 */
export function provideGodotNodeTags(tags: GodotNodeTagMap): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: GODOT_NODE_TAGS, useValue: tags }]);
}
