import {
  APP_ID,
  EnvironmentInjector,
  EnvironmentProviders,
  InjectionToken,
  makeEnvironmentProviders,
  Renderer2,
  RendererFactory2,
  RendererType2,
  inject,
  ɵɵgetCurrentView,
} from "@angular/core";
import { ClassDB, Control, Label, Node, VBoxContainer } from "godot";
import type { TrackingClassSet } from "godot-angular/css";
import { CssCode, CssError, CssWarning, PROPERTY_STATE_CLASSES } from "godot-angular/css";
import { godotClass, type GodotNodeCtor } from "./godot-host";
import { GODOT_NODE_TAGS, type GodotNodeTagMap } from "./node-tags";
import { reportWarning } from "./warn";
import { coerceToProperty, hasJsAccessor, isControlClass, isNodeClass, nodeHasProperty, resolveTag } from "./registry";
import { NOOP, tryConnectGodotSignal } from "./godot-events";
import { isGodotNode, markCssStructural } from "./godot-node";
import {
  defaultStyleRuntime,
  StyleRuntime,
  ViewEncapsulationKind,
} from "./css-runtime";
import { GODOT_ROOT, STYLE_RUNTIME } from "./tokens";

// ---------------------------------------------------------------------------
// 常量 → CSS_VAR_NAMESPACE token → provideCssVarNamespacing → shim* 三件套 → 工厂
// ---------------------------------------------------------------------------

const COMPONENT_REGEX = /%COMP%/g;

export const COMPONENT_VARIABLE = "%COMP%";
export const HOST_ATTR = `_nghost-${COMPONENT_VARIABLE}`;
export const CONTENT_ATTR = `_ngcontent-${COMPONENT_VARIABLE}`;

/**
 * CSS 变量命名空间前缀，由 `provideCssVarNamespacing()` 提供。
 * 同一个引擎进程可以运行多个应用，两个应用都定义 `--brand` 就会串扰，命名空间正是为了防止这种情况。
 */
export const CSS_VAR_NAMESPACE = new InjectionToken<string>("CSS_VAR_NAMESPACE");

/** 配置 CSS 变量命名空间。未传入时使用 APP_ID（本库默认 `"godot"`），末尾无条件拼接下划线。 */
export function provideCssVarNamespacing(namespace?: string): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: CSS_VAR_NAMESPACE,
      useFactory: (appId: string) => `${namespace ?? appId}_`,
      deps: [APP_ID],
    },
  ]);
}

export function shimContentAttribute(componentShortId: string): string {
  return CONTENT_ATTR.replace(COMPONENT_REGEX, componentShortId);
}

export function shimHostAttribute(componentShortId: string): string {
  return HOST_ATTR.replace(COMPONENT_REGEX, componentShortId);
}

export function shimStylesContent(compId: string, styles: string[]): string[] {
  return styles.map((s) => s.replace(COMPONENT_REGEX, compId));
}

/**
 * 归一化样式名：`[style.font-size]` 传入 CSS 名，`[style.fontSize]` 传入 camelCase，而注册表
 * 只识别 CSS 名。同时还原 `%NS%`（构建期已处理一道，此处作为兜底，避免插件被 viteConfig 替换时
 * 静默使用错误的名称）。
 */
function toCssName(style: string): string {
  return style.replace("--%NS%", "--").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/** `createRenderer` 递来的 ComponentDef 中本渲染器真正需要的几项（Angular 22 递的是 ComponentDef，不是 RendererType2） */
export interface ComponentDefLike {
  /** core 在 `ɵɵdefineComponent` 中计算得出，每个组件必有 */
  id: string;
  styles?: string[];
  encapsulation?: number;
}

/** 作用域标记（`_ngcontent-*` / `_nghost-*`）是纯 JS 键，引擎类上没有，只能按表写入。 */
function writeJsKey(node: Node, key: string): void {
  (node as unknown as Record<string, unknown>)[key] = "";
}

/**
 * 来源：无（由 css 包的 PROPERTY_STATE_CLASSES 推导）
 *
 * 哪些属性写入后需要标脏：它们驱动着 :checked / :disabled / :read-only 这几个伪类，
 * 而引擎不会为它们发任何信号。名单只有一份，就在级联那边，避免两边漂移。
 */
const STATE_PROPERTIES: ReadonlySet<string> = new Set(PROPERTY_STATE_CLASSES.map((entry) => entry.prop));


function isComponentTag(tagName: string): boolean {
  const lView = ɵɵgetCurrentView();
  if (!lView) return false;
  // LView 的 1 号槽位是 TView；组件没有任何指令依赖时这张表是 null
  const registry = (lView as any)[1].directiveRegistry as
    | readonly { selectors: readonly (readonly string[])[] }[]
    | null;
  return registry?.some((item) => item.selectors.some((sel) => sel.length === 1 && sel[0] === tagName)) ?? false;
}

export class GodotRenderer implements Renderer2 {
  data: Record<string, unknown> = {};

  /** 本组件的 CSS（已把 %COMP% / %NS% 展开） */
  private readonly styles: string[] = [];
  /** 组件 id，用来生成作用域标记（真正决定作用域的是选择器里的 [_ngcontent-*]） */
  private readonly compId?: string;
  /** 作用域标记（无 compId 时不构造） */
  private readonly contentAttr?: string;
  private readonly hostAttr?: string;
  /** 级联是全局状态，同一组件类型只登记一次 */
  private stylesApplied = false;

  constructor(
    private readonly root: Node,
    private readonly runtime: StyleRuntime = defaultStyleRuntime(),
    component: ComponentDefLike | null = null,
    cssVarNamespace = "",
    compId?: string,
    private readonly tagRegistry?: GodotNodeTagMap,
  ) {
    this.compId = compId;
    // compId 存在 = 作用域层，不存在 = 全局层；%COMP% 替换为 compId，%NS% 替换为命名空间
    const styles = component?.styles ?? [];
    const shimmed = compId ? shimStylesContent(compId, styles) : styles;
    this.styles = shimmed.map((s) => s.replace(/%NS%/g, cssVarNamespace));

    if (compId) {
      this.contentAttr = shimContentAttribute(compId);
      this.hostAttr = shimHostAttribute(compId);
    }
  }

  /**
   * 将本组件的 CSS 交给级联。级联是全局状态，重复登记就会重复构建索引，因此只在首次生效
   * （工厂按 compId 缓存 renderer，这个入口实际也只执行一次）。
   */
  applyStyles(): void {
    if (this.stylesApplied) return;
    this.stylesApplied = true;
    for (const css of this.styles) {
      this.runtime.addCss(css, { tier: this.compId ? 1 /* Local */ : 0 /* Application */ });
    }
  }

  /**
   * 将作用域标记写到宿主元素上并登记组件样式。不能走 `this.setAttribute`：它有意忽略
   * `_ng*` 属性，而作用域标记恰好就是 `_ngcontent-` / `_nghost-`，因此直接写入 JS 属性。
   */
  applyToHost(element: Node): void {
    this.applyStyles();
    if (this.hostAttr) writeJsKey(element, this.hostAttr);
  }

  /** 将节点纳入级联（未纳入的节点 class 变化不会重算样式），同时写入作用域标记 */
  private enroll(node: Node): void {
    // 先写入作用域标记再 attach：attach 会标脏并排一次重算，标记晚到就浪费一帧（中间态是错误的）
    if (this.contentAttr) writeJsKey(node, this.contentAttr);
    this.runtime.attach(node);
  }

  // ------------------------------------------------------------------ 创建

  createElement(tagName: string): Node {
    // 注册表优先：显式登记的标签压过 HTML 别名与 ClassDB 类名（口径同 customElements）
    const registered = this.tagRegistry?.[tagName];
    if (registered) return this.createRegisteredNode(tagName, registered);
    const className = resolveTag(tagName);
    // 按类名取构造函数。取不到、或取到的不是 Control（<Node>、<Color>）时降级为 VBoxContainer
    // 而不是 Control：裸 Control 不会跟随子节点调整尺寸（尺寸塌缩为 248x0），VBoxContainer 会
    // 自适应，语义上也最接近 CSS 块级流。
    let Ctor = godotClass(className);
    // 大写开头的标签按“作者点名了一个 Godot 类”处理：只要是 Node 子类就照建，
    // Node3D / Timer / AudioStreamPlayer 这类非 Control 节点也能用模板建与绑定。
    if (Ctor !== undefined && !isNodeClass(className)) Ctor = undefined;
    if (Ctor === undefined) {
      // 大写开头说明作者本意是某个 Godot 类，值得提醒；小写（div / ui-card）静默降级。
      // 自定义组件的宿主（`<UiCard>`）是例外：它的标签本来就不是引擎类，降级是设计而不是写错。
      if (ngDevMode && /^[A-Z]/.test(tagName) && !isComponentTag(tagName)) {
        this.warn(
          CssCode.NodeClassFallback,
          `<${tagName}> 不是可用的 Godot 节点类，当前模板里也没有叫这个名字的组件或指令，` +
            `已降级为 VBoxContainer`,
          { tag: tagName },
        );
      }
      Ctor = VBoxContainer;
    }
    const node = new Ctor();
    node.name = tagName;
    // 只有 Control 进 CSS 级联：theme / stylebox 那套写入 API 挂在 Control 上，非 Control 节点
    // 没有尺寸也没有主题，进级联只会在帧末重算时踩到不存在的 API。
    if (isControlClass(node.get_class())) this.enroll(node);
    return node;
  }

  /**
   * 用 `provideGodotNodeTags` 登记的类建节点。
   *
   * 脚本类实例的 `get_class()` 回基类，所以级联/布局判断照旧成立；字段与方法就在同一个
   * JS 对象上，绑定写入走 writeProperty 的 `prop in target` 分支，信号解析见 resolveSignalName 的
   * `has_signal` 兜底。类自己声明的 `_ready` 在 Angular `appendChild`（即 add_child）时触发。
   */
  private createRegisteredNode(tagName: string, Ctor: GodotNodeCtor): Node {
    // 开发模式：所有检查都在构造之前，有问题直接抛，不降级也不告警后继续——
    // 注册表是作者手写的配置，冲突/错类必须当场暴露，而不是猜一个意图继续跑。
    // 生产构建不检查（ngDevMode 为假，整段被剪）。
    if (ngDevMode) {
      if (isComponentTag(tagName)) {
        throw new CssError(
          CssCode.NodeTagCollidesComponent,
          `<${tagName}> 标签冲突：provideGodotNodeTags 登记了节点类，模板里又有同名组件 / 指令的选择器；两者只能留一个`,
          { tag: tagName },
        );
      }
      if (!(Ctor === Node || Ctor.prototype instanceof Node)) {
        throw new CssError(
          CssCode.NodeTagNotNode,
          `provideGodotNodeTags 给 <${tagName}> 登记的类不是 Node 子类，无法挂进节点树`,
          { tag: tagName },
        );
      }
    }
    // 不写 node.name（内建标签路径才会）：脚本类的名字归类自己（构造函数里设）与
    // [name] 绑定；未设时引擎在 add_child 自动给名（实测 "@Control@N"），渲染器不覆盖
    const node = new Ctor();
    if (isControlClass(node.get_class())) this.enroll(node);
    return node;
  }

  createText(value: string): Node {
    const node = new Label();
    node.name = "text";
    node.text = value
    return node;
  }

  createComment(value: string): Node {
    const node = new Node();
    node.name = "anchor";
    markCssStructural(node);
    return node;
  }

  /** 根组件的宿主就是入口传入的 Control（已在工厂构造时纳入级联） */
  selectRootElement(): Node {
    return this.root;
  }

  // ------------------------------------------------------------------ 结构
  // 结构变化需要标脏（祖先变化后，后代可能命中不同的后代选择器）。只标受影响的子树，
  // 否则一个大模板创建完就是 O(n²)。插入与移除另需标脏父节点的直接子级：`+` / `~` 匹配
  // 的是「邻居是谁」，邻居换人引擎不发任何通知。

  appendChild(parent: Node, newChild: Node): void {
    // 对已挂父节点的子节点再次 add_child，引擎只打错误不抛异常，必须自己先摘除
    const oldParent = newChild.get_parent();
    if (oldParent) oldParent.remove_child(newChild);
    parent.add_child(newChild);
    this.runtime.invalidateTree(newChild);
    this.runtime.invalidateSiblings(parent);
    if (oldParent && oldParent !== parent) this.runtime.invalidateSiblings(oldParent);
  }

  /**
   * 与 DOM 的 `insertBefore` 同语义：refChild 为空就是追加到末尾，有就插在它之前。
   *
   * Angular 递来的 newChild 一律处于未挂载状态（重排、ViewContainerRef.move 都是先 detach
   * 再 insert），因此先摘掉可能存在的旧父（引擎对重复 add_child 只打错误不抛异常），
   * 再入父。引擎没有 insert_at（`add_sibling` 要求目标无父且只能插在锚点之后），
   * add_child 只能追加到末尾，有参照时再 move_child 搬一次位——此时 newChild 已在末尾，
   * 参照的索引就是它该写入的位置，无需修正。
   */
  insertBefore(parent: Node, newChild: Node, refChild: Node | null): void {
    const oldParent = newChild.get_parent();
    if (oldParent) oldParent.remove_child(newChild);

    const ref = refChild && refChild.get_parent() === parent ? refChild : null;
    parent.add_child(newChild);
    if (ref) parent.move_child(newChild, ref.get_index());

    this.runtime.invalidateTree(newChild);
    this.runtime.invalidateSiblings(parent);
    if (oldParent && oldParent !== parent) this.runtime.invalidateSiblings(oldParent);
  }

  removeChild(_parent: Node | null, child: Node): void {
    const parent = child.get_parent();
    if (!parent) return;
    parent.remove_child(child);
    // 被摘掉的那个位置空了：它原来的左右邻居现在互为邻居，`+` / `~` 得重查
    this.runtime.invalidateSiblings(parent);
  }

  destroyNode(node: Node): void {
    const parent = node.get_parent();
    if (parent) {
      parent.remove_child(node);
      this.runtime.invalidateSiblings(parent);
    }
    // 必须在 queue_free 前断开级联登记：`attachedNodes()` 与反向索引是强引用，不 detach
    // 相当于每个销毁过的节点被永久保留，反向索引里还会留着指向已 free 节点的键。
    // removeChild 不 detach：节点可能只是被移动，下一帧还要依靠原状态重算。
    this.runtime.detach(node);
    node.queue_free();
  }

  parentNode(node: Node): Node | null {
    return node.get_parent();
  }

  nextSibling(node: Node): Node | null {
    const parent = node.get_parent();
    if (!parent) return null;
    const index = node.get_index();
    return index + 1 < parent.get_child_count() ? parent.get_child(index + 1) : null;
  }

  // ------------------------------------------------------------------ 属性

  /**
   * 属性名逐字使用，不做任何变形：模板里写 `size_flags` 就是 `size_flags`，写 `sizeFlags`
   * 就是 `sizeFlags`（后者会被存在性检查拦下并告警）。与事件名同一套口径：
   * 名字与引擎里看到的一致，调用方无需额外记一张转换表。
   *
   * 值也原样写入：Vector2 / Color 这类结构体由调用方给出引擎对象（`new Vector2(0, 40)`），
   * 渲染器不推断哪些属性需要构造。写入前只拦两件事：null 在 Godot 里不是合法值，只能按
   * 撤销处理（见 revertProperty）；静态属性永远是字符串（`min_value="0"`），需按声明类型转换。
   */
  setProperty(target: Node, name: string, value: unknown): void {
    // 唯一一名多属性的写法：Godot 把横竖两个属性合写成 size_flags，就地展开，不传染给其他名字
    if (name === "size_flags") {
      this.writeProperty(target, "size_flags_horizontal", value);
      this.writeProperty(target, "size_flags_vertical", value);
      return;
    }
    // name 单独处理有两个原因：一是引擎只接受字符串（ClassDB 里它声明为 StringName，
    // 不是 String，通用转换不会把数字转成字符串）；二是 null 在名字上没有合理语义，
    // 走通用撤销会把节点改成字面量 "null"，见 removeAttribute。
    if (name === "name") {
      if (value == null) return;
      target.name = String(value);
      return;
    }
    this.writeProperty(target, name, value);
  }

  /**
   * 撤销一条写入：名字与 setProperty 认同一样（写进去有效的名字必须同样撤得回来），
   * 值则写回该类新建时的默认值。
   */
  removeAttribute(target: Node, name: string): void {
    if (name === "class") {
      this.setClasses(target, "");
      return;
    }
    // 名字撤不回：引擎不接受空名（树内置空名会被直接忽略），而 ClassDB 给的默认值
    // 是 null（写回去会把节点改成字面量 "null"）。“回到未命名”在引擎里没有对应操作，
    // 只能保持现值；要改名只能再绑一个新值。
    if (name === "name") return;
    if (name === "size_flags") {
      this.revertProperty(target, "size_flags_horizontal");
      this.revertProperty(target, "size_flags_vertical");
      return;
    }
    this.revertProperty(target, name);
  }

  /** 写一个属性。anchors_preset 在属性表里只读，直接赋值引擎只记 preset 不搬锚点，只能转方法 */
  private writeProperty(target: Node, prop: string, value: unknown): void {
    // null / undefined 在 DOM 里的意思是“这条不要了”，Godot 属性不吃 null（preset 也只吃 int）
    if (value == null) {
      this.revertProperty(target, prop);
      return;
    }
    // anchors_preset 只存在于 Control 那一支。渲染器现在也建非 Control 节点（<Node3D> 等），
    // 它们没这个方法，先查类名，否则写 `[anchors_preset]` 会直接撞不存在的函数。
    if (prop === "anchors_preset") {
      if (!isControlClass(target.get_class())) {
        if (ngDevMode) this.warn(
          CssCode.CssOnNonControl,
          `${target.get_class()} 不是 Control，anchors_preset 已忽略`,
          { class: target.get_class() },
        );
        return;
      }
      (target as Control).set_anchors_preset(value as Control.LayoutPreset);
      return;
    }
    if (!nodeHasProperty(target, prop)) {
      // id 是“值需要特殊行为”的属性：落键后会被 CSS 的 #id 选择器读到（node.id），
      // 把文档明确不支持的单点选中意外点亮（单点选中走 class），所以丢弃
      if (prop === "id") return;
      (target as unknown as Record<string, unknown>)[prop] = value;
      return;
    }
    // ClassDB 有这条属性 ≠ JS 能写：绑定只为部分属性生成访问器。缺访问器时赋值只写出
    // JS 自有属性，引擎一点不变，开发期必须报出来，否则又是一条无人知晓的空写入。
    // 写入照旧执行（空写入无害），不在此处改变行为：万一某属性的暴露方式不走原型访问器，
    // 也不该被这条检查误拦。
    if (ngDevMode && !hasJsAccessor(target, prop)) {
      this.warn(
        CssCode.NodePropertyNoAccessor,
        `${target.get_class()}.${prop} 在 ClassDB 里存在，但这个 JS 绑定没为它生成属性访问器，` +
          `赋值不会进入引擎；请改用对应的 set_xxx() 方法（如 text_direction → set_text_direction()）`,
        { class: target.get_class(), prop },
      );
    }
    // 属性名是运行期字符串，而引擎类上没有“任意属性名”索引，只能按表写
    const next = coerceToProperty(target, prop, value);
    const drivesState = STATE_PROPERTIES.has(prop);
    // 状态属性没有变更信号，只能由这里标脏；而一次标脏会连带子树与兄弟（样式表含组合器
    // 时），所以先比一次现值：Forms 的 writeValue / setDisabledState 是无条件写的，
    // 重复写同一个值不该换一整轮重算
    if (drivesState && (target as unknown as Record<string, unknown>)[prop] === next) return;
    (target as unknown as Record<string, unknown>)[prop] = next;
    // 重算时会自行读取该属性以推导伪类（见 css 包 PROPERTY_STATE_CLASSES），此处不必再读一次
    if (drivesState) this.runtime.invalidate(target);
  }

  /**
   * 还原到该类新建时的默认值：Godot 属性强类型，写 null 会被引擎当场拒掉，撤销只能是还原。
   * JS 成员（脚本类字段）没有 ClassDB 默认值可回，`[x]="null"` 对它们是不做变更（走下方静默分支）。
   * 默认值由 ClassDB 直接给（引擎内部按需实例化一次并缓存，沿继承链）；`property_get_revert`
   * 用不了，它只回答脚本自己声明的自定义默认值，内建属性一律回 null。
   */
  private revertProperty(target: Node, prop: string): void {
    if (prop === "anchors_preset") {
      // preset 是命令不是状态（它改的是四个锚点与四个偏移），撤销只能回到默认 preset
      (target as Control).set_anchors_preset(0 /* PRESET_TOP_LEFT */);
      return;
    }
    // Angular 清理 attr 绑定会递来 Godot 不认的名字，撤一个没写过的东西无害，静默
    if (!nodeHasProperty(target, prop)) return;
    const value = ClassDB.class_get_property_default_value(target.get_class(), prop);
    if (value === undefined) return;
    // 引用型属性（theme / material）的默认就是 null，它们吃 null
    (target as unknown as Record<string, unknown>)[prop] = value;
    if (STATE_PROPERTIES.has(prop)) this.runtime.invalidate(target);
  }

  setAttribute(target: Node, name: string, value: unknown): void {
    // 静态 class 属性进入此处（`<Label class="a b">`）：它驱动 CSS 选择器，
    // 不能当噪声丢弃。ng- / _ng* 是 Angular 自己的记账属性，忽略。
    if (name === "class") {
      this.setClasses(target, value);
      return;
    }
    this.setProperty(target, name, value);
  }

  setValue(node: Node, value: string): void {
    // 文本节点由 createText 创建（Label），但 Angular 也会向宿主节点递 setValue，
    // 而 text 只存在于 Label / Button 那一支，因此先查属性是否真的存在。
    if (nodeHasProperty(node, "text")) (node).text = value
  }

  // ------------------------------------------------------------------ 样式
  // 内联样式进入级联的 inline 层，`[style.color]` 才能压过普通声明、输给 `!important`。
  // 但仍旧当场 apply：Angular 的既有行为是 setStyle 同步生效；改为进入刷新队列会静默地晚一次刷新。

  setStyle(el: Control, style: string, value: unknown): void {
    if (!this.cssTargetable(el)) return;
    const name = toCssName(style);
    const raw = value === null || value === undefined ? "" : String(value);
    if (!raw) {
      this.runtime.removeInline(el, name);
    } else {
      this.runtime.setInline(el, name, raw);
    }
    this.runtime.applyNow(el);
  }

  removeStyle(el: Control, style: string): void {
    if (!this.cssTargetable(el)) return;
    this.runtime.removeInline(el, toCssName(style));
    this.runtime.applyNow(el);
  }

  /** 非 Control 节点没有 CSS 可写（不进级联、没有 class 集合），遇到就跳过并提醒一次 */
  private cssTargetable(el: Node): boolean {
    if (isControlClass(el.get_class())) return true;
    if (ngDevMode) this.warn(
      CssCode.CssOnNonControl,
      `${el.get_class()} 不是 Control，样式（class / [style.*]）已忽略`,
      { class: el.get_class() },
    );
    return false;
  }

  /**
   * class 是 CSS 选择器的主要输入（`.card` / `.card.on .title`）：写入级联的会通知集合，
   * 改动会自动标记节点，重算由调度器统一安排。（class 同时也是 `ng-content select=".body"` 的投影标记，
   * 那个在编译期就被 Angular 消费掉了，不经过这里。）
   */
  addClass(el: Node, name: string): void {
    this.mutateClasses(el, name, true);
  }

  removeClass(el: Node, name: string): void {
    this.mutateClasses(el, name, false);
  }

  /**
   * 取回节点的 class 集合。返回的是 `TrackingClassSet` 而不是普通 Set：向其中 add / delete
   * 会直接标记节点并调用一次 `scheduler.request()`——因此下面两个方法里看不到任何“刷新”调用，样式却会更新。
   * 集合由 `Cascade.attach` 在节点入树时安装（全库唯一赋值点）。
   */
  private classesOf(el: Node): TrackingClassSet | null {
    const set = (el as unknown as { cssClasses?: TrackingClassSet }).cssClasses;
    if (set === undefined) {
      this.cssTargetable(el);
      return null;
    }
    return set;
  }

  private mutateClasses(el: Node, name: string, on: boolean): void {
    const set = this.classesOf(el);
    if (!set) return;
    for (const cls of name.split(/\s+/)) {
      if (!cls) continue;
      if (on) set.add(cls);
      else set.delete(cls);
    }
  }

  /** `class="a b"` 这种整串赋值：以新值为准，旧的全部替换 */
  private setClasses(el: Node, value: unknown): void {
    const set = this.classesOf(el);
    if (!set) return;
    set.clear();
    for (const cls of String(value ?? "").split(/\s+/)) {
      if (cls) set.add(cls);
    }
  }

  // ------------------------------------------------------------------ 事件

  listen(target: unknown, eventName: string, callback: (event: unknown) => void): () => void {
    // 接不到信号时静默忽略，与浏览器行为一致（addEventListener 对不认识的名字不报错）。
    // Angular 会把非 Godot 信号的名字（ngModelChange / ngSubmit 这类指令 output）递到
    // renderer.listen，也会按自己的约定递 'window' / 'document' / 'body' 这几个字符串目标，
    // 因此此处必须宽容；用户自行点名接信号也走 tryConnectGodotSignal。
    if (!isGodotNode(target)) return NOOP;
    return tryConnectGodotSignal(target, eventName, callback) ?? NOOP;
  }

  destroy(): void { }

  /** 同类问题只告警一次，避免每帧刷屏（去重口径全库共用 reportWarning） */
  private warn(code: CssCode, message: string, detail?: Record<string, string | number>): void {
    reportWarning(new CssWarning(code, message, "ignore", detail));
  }
}

export class GodotRendererFactory implements RendererFactory2 {
  private readonly root = inject(GODOT_ROOT);
  // 未提供 STYLE_RUNTIME 时也要有自动刷新，因此回退实例自己递一个 injector
  private readonly runtime: StyleRuntime =
    inject(STYLE_RUNTIME, { optional: true }) ?? new StyleRuntime({ injector: inject(EnvironmentInjector) });
  private readonly appId: string = inject(APP_ID);
  /** 按组件类型缓存渲染器，键是 `type.id` */
  private readonly rendererByCompId = new Map<string, GodotRenderer>();
  private readonly defaultRenderer: GodotRenderer;
  private readonly cssVarNamespace: string;
  /** `provideGodotNodeTags` 提供的标签注册表，递给每个渲染器；没提供时 undefined，查表走 `?.[tag]` */
  private readonly tagRegistry?: GodotNodeTagMap;
  private globalCssTaken = false;

  constructor() {
    this.cssVarNamespace = inject(CSS_VAR_NAMESPACE, { optional: true }) ?? "";
    this.tagRegistry = inject(GODOT_NODE_TAGS, { optional: true }) ?? undefined;
    this.defaultRenderer = new GodotRenderer(
      this.root, this.runtime, null, this.cssVarNamespace, undefined, this.tagRegistry,
    );

    this.runtime.attach(this.root);
  }

  /**
   * 每个组件类型复用一个渲染器（按 `type.id` 缓存），并为宿主元素写入作用域标记。
   * Godot 没有 shadow root，ShadowDom 只能按 None 处理。
   */
  createRenderer(element: Node | null, type: RendererType2 | null): Renderer2 {
    if (!element || !type) {
      return this.defaultRenderer;
    }
    const renderer = this.getOrCreateRenderer(type as unknown as ComponentDefLike);
    renderer.applyToHost(element);
    return renderer;
  }

  private getOrCreateRenderer(type: ComponentDefLike): GodotRenderer {
    const rendererByCompId = this.rendererByCompId;
    let renderer = rendererByCompId.get(type.id);

    if (!renderer) {
      // 全局样式表只取一次（浏览器没有这一步：它的全局 CSS 在 index.html 里）
      if (!this.globalCssTaken) {
        this.globalCssTaken = true;
        this.runtime.takeGlobalCss();
      }
      switch (type.encapsulation) {
        case ViewEncapsulationKind.None:
        case ViewEncapsulationKind.ShadowDom:
        case ViewEncapsulationKind.ShadowDomSsr:
          if (type.encapsulation !== ViewEncapsulationKind.None) {
            if (ngDevMode) reportWarning(new CssWarning(
              CssCode.ShadowDomUnsupported,
              "组件的 encapsulation 为 ShadowDom，Godot 无 shadow root，已按 None（全局）处理。",
            ));
          }
          // 不传 compId = 归入全局层
          renderer = new GodotRenderer(
            this.root, this.runtime, type, this.cssVarNamespace, undefined, this.tagRegistry,
          );
          break;
        default:
          renderer = new GodotRenderer(
            this.root,
            this.runtime,
            type,
            this.cssVarNamespace,
            this.appId + "-" + type.id,
            this.tagRegistry,
          );
      }
      rendererByCompId.set(type.id, renderer);
    }
    return renderer;
  }

  end(): void { }
}
