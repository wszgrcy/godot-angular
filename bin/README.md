# bin/ —— GodotJS 引擎二进制放置目录

- <https://github.com/godotjs/GodotJS/releases>（上游）
- <https://github.com/wszgrcy/GodotJS/releases>（本项目维护者自编译）

这里**不写 GodotJS 版次，也不写 md5 / sha256 / V8 版本号**：写死就得每次升级回来改，
漏改一处就把下一个人带偏（本项目真出过事——校验值没跟着升级改，照着核对的人把对的
引擎当成放错的换掉了）。要装哪一份看配置里写死的那一个地方：CI 与本地下载都读
`.github/workflows/publish.yml` 的 `GODOTJS_TAG`，`tools/ci/install-godotjs.sh` 用它拼资产名，
版本号不在别处重复。资产名形如 `linux-editor-<Godot 版本>-<运行时>.zip`：GodotJS 1.4.6 起
运行时从独立 V8 换成了内嵌 Node.js，后缀也从 `v8` 变成了 `node`。本项目要 Godot 4.7.2 那批。

目录名只区分平台与运行时，**不带引擎版本号**，换引擎时直接覆盖同一个文件。

```
bin/
├── linux-node/
│   └── godot.linuxbsd.editor.x86_64
└── windows-node/
    ├── godot.windows.editor.x86_64.exe
    └── godot.windows.editor.x86_64.console.exe
```

## 引擎必须满足的两条能力（不提版本号）

1. **脚本类产物（`.mjs`）能被引擎加载并实例化**。本项目构建产物是原生 ESM 的 `.mjs`，
   产物按约定写到 `res://.godot/GodotJS/` 下。这条不过关时轻则脚本报“找不到模块”，
   重则实例化时崩进程。另外注意一个只在 1.4.6 上存在的坑：那一版把 ES 模块交给 Node
   加载器后丢了「求值完成就把默认导出登记成脚本类」这一步，`import` 进来的类直接 `new`
   会报 `unexpected 'new.target'`，需要先 `ResourceLoader.load` 一次当 workaround；
   1.4.7 起已修复，`import` 后直接 `new` 与 1.4.5 行为一致。
2. **带 ICU 语言数据**。node 运行时把它编进了 Node 库，release 包不再附 `icudtl.dat`，
   见下一节。

## ICU 数据：node 运行时已内置（1.4.5 及之前的 v8 批次才要 `icudtl.dat`）

GodotJS 1.4.6 起的 node 运行时把 ICU 编进了链接的 Node 静态库：release 包里没有
`icudtl.dat`，引擎也不读它。1.4.6 实测：二进制旁边没有这个文件时 `Intl.Collator` /
`NumberFormat` / `Segmenter` 与 `Date.prototype.toLocaleDateString` 全部正常。
想知道手上这份 Intl 通不通，直接在引擎里跑一句 `new Intl.NumberFormat("en-US").format(1234)`，
能出 `1,234` 就是通的（node 运行时的启动日志里没有 ICU 相关行）。

旧的历史包袱（只在换回 1.4.5 及之前的 v8 引擎时才用得上）：那批 release 包附一份
`icudtl.dat`（V8 的 ICU 语言资源，约 10 MB），引擎按“项目设置 `GodotJS/runtime/intl/icu_data_path`
> 环境变量 `GODOTJS_ICU_DATA` > 可执行文件旁边 > `res://icudtl.dat`”找它；缺了不报错退出，
而是 `Intl.Collator` / `NumberFormat` / `PluralRules` 抛 `Internal error. Icu error.`，
`Date.prototype.toLocaleDateString` 与 `Intl.Segmenter` 直接终止进程；启动日志里
`ICU data not loaded from ...` 的 WARNING 是唯一说清根因的一行。`\p{...}` Unicode 属性正则
不需要这个文件。v8 引擎做导出构建时要把 `icudtl.dat` 带到可执行文件旁边（或打进 pck，
Android 只能这么带）；node 引擎的导出构建不需要。

## 确认手上那份对不对：验行为，不比对校验值

`--version` 只记 Godot 内核（各版次都报同一个串），分不出 GodotJS 那一层；
`strings` 里的版本串来自手维护的 `jsb_version.h`，常年停在旧值，也不能用来判断。
本项目实际用这三条：

```bash
tools/ci/install-godotjs.sh linux            # 按 workflow 里写的那个 tag 下载并放好
pnpm run gen:typings                         # 由引擎自己导出 typings
pnpm run test                                # 引擎内测试跑通，才算这份引擎可用
```

`pnpm run gen:typings` 自带两道拦网：产物里没有 `.d.ts` 会报错；`.d.ts` 里没有 `Node.name`
属性会报错（那是引擎导出来的，缺了就说明放的不是本仓库要对齐的那份引擎）。

想确认 ICU 通了没有：node 运行时直接跑一句 `Intl.NumberFormat`（见上节，日志里没有
ICU 行可看）；只有旧 v8 引擎才看 `--verbose` 日志的 `ICU data initialized`。

### 要核对下载包本身：向发布页现查，别把值抄进文档

GitHub 的 release API 直接给每个资产文件的 sha256，跟本地 zip 对一次即可：

```bash
curl -sS -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/wszgrcy/GodotJS/releases/latest \
  | python3 -c 'import json,sys;[print(a["name"],a["digest"].removeprefix("sha256:")) for a in json.load(sys.stdin)["assets"]]'
sha256sum linux-editor-4.7.2-node.zip # 与上面同名那一行的值相同即可
```

CI 下载走 `tools/ci/install-godotjs.sh`（v8 批次的包它会顺带检查 `icudtl.dat` 有没有解出来，
node 批次不查），版本号集中在
`.github/workflows/publish.yml` 顶部的 `GODOTJS_REPO` / `GODOTJS_TAG` / `GODOT_VERSION` /
`GODOT_RUNTIME` 四个变量里。
