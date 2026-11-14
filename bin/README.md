# bin/ —— GodotJS 引擎二进制放置目录

- <https://github.com/godotjs/GodotJS/releases>（上游）
- <https://github.com/wszgrcy/GodotJS/releases>（本项目维护者自编译）

这里**不写 GodotJS 版次，也不写 md5 / sha256 / V8 版本号**：写死就得每次升级回来改，
漏改一处就把下一个人带偏（本项目真出过事——校验值没跟着升级改，照着核对的人把对的
引擎当成放错的换掉了）。要装哪一份看配置里写死的那一个地方：CI 与本地下载都读
`.github/workflows/publish.yml` 的 `GODOTJS_TAG`，`tools/ci/install-godotjs.sh` 用它拼资产名，
版本号不在别处重复。资产名形如 `linux-editor-<Godot 版本>-v8.zip`，本项目要 Godot 4.7.2 那批。

目录名只区分平台与运行时，**不带引擎版本号**，换引擎时直接覆盖同一个文件。

```
bin/
├── linux-v8/
│   ├── godot.linuxbsd.editor.x86_64
│   └── icudtl.dat
└── windows-v8/
    ├── godot.windows.editor.x86_64.exe
    ├── godot.windows.editor.x86_64.console.exe
    └── icudtl.dat
```

## 引擎必须满足的两条能力（不提版本号）

1. **能把 `.ts` 源路径映射到 `.mjs` 产物**。本项目构建产物是原生 ESM 的 `.mjs`，脚本类
   产物也只有 `.mjs`。映射不生效时类能注册上，但 `new` 会让引擎 FATAL 崩进程。
2. **带 ICU 数据（随包发 `icudtl.dat`）**，见下一节。

## icudtl.dat 必须跟二进制放在一起

release 包里带一份 `icudtl.dat`（V8 的 ICU 语言资源，约 10 MB），解压后天然就在
可执行文件旁边，**别删也别挪**。引擎按这个顺序找它：项目设置
`GodotJS/runtime/intl/icu_data_path` > 环境变量 `GODOTJS_ICU_DATA` > 可执行文件旁边 >
`res://icudtl.dat`。

少了它不会安静降级，而是坏得很难看懂：

- `Intl.Collator` / `NumberFormat` / `PluralRules` 抛 `Internal error. Icu error.`
- `Date.prototype.toLocaleDateString`、`Intl.Segmenter` **直接终止进程**（V8 当成内存耗尽）
- 启动日志里有一条 `ICU data not loaded from ...` 的 WARNING，那是唯一说清根因的一行

`\p{...}` Unicode 属性正则**不需要**这个文件（用的是 V8 编译进去的字符属性表），
所以只有 `Intl.*` 与 `toLocale*` 这条路会受影响。

导出构建时同样要把 `icudtl.dat` 带到可执行文件旁边（或打进 pck 走 `res://icudtl.dat`，
Android 只能这么带）。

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

想确认 ICU 通了没有，带 `--verbose` 起引擎看日志：出现 `ICU data initialized` 是好的，
出现 `ICU data not loaded from ...` 说明没找到，`Intl.*` 那套就是坏的。

### 要核对下载包本身：向发布页现查，别把值抄进文档

GitHub 的 release API 直接给每个资产文件的 sha256，跟本地 zip 对一次即可：

```bash
curl -sS -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/wszgrcy/GodotJS/releases/latest \
  | python3 -c 'import json,sys;[print(a["name"],a["digest"].removeprefix("sha256:")) for a in json.load(sys.stdin)["assets"]]'
sha256sum linux-editor-4.7.2-v8.zip   # 与上面同名那一行的值相同即可
```

CI 下载走 `tools/ci/install-godotjs.sh`（它会顺带检查 `icudtl.dat` 有没有解出来），版本号集中在
`.github/workflows/publish.yml` 顶部的 `GODOTJS_REPO` / `GODOTJS_TAG` / `GODOT_VERSION` /
`GODOT_RUNTIME` 四个变量里。
