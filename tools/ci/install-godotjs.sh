#!/usr/bin/env bash
# 下载 GodotJS 引擎并放到 bin/<平台>-<运行时>/ 下，路径要和 packages/builder/shared/godot-bin.ts
# 的 BIN_TABLE 对上。CI 与本地共用这一份实现，版本号不在别处重复。
#
# 版本号由环境变量给出（CI 在 workflow 的 env 里集中设置，本地临时指定即可）：
#   GODOTJS_REPO     发布仓库，上游 godotjs/GodotJS 或 fork wszgrcy/GodotJS，资产名规则一致
#   GODOTJS_TAG      release 标签；本项目要对齐的那一个只写在
#                    .github/workflows/publish.yml 的 env 里，本地临时指定即可覆盖
#   GODOT_VERSION    资产名里的 Godot 版本，例如 4.7.2
#   GODOT_RUNTIME    运行时，决定资产名后缀与放置目录 bin/<平台>-<运行时>/：
#                    node（GodotJS 1.4.6 起，内嵌 Node.js）；v8（1.4.5 及之前的独立 V8）
#
# 用法：
#   tools/ci/install-godotjs.sh [linux|windows]     # 不给参数按当前系统推断
#   GODOTJS_ZIP=/path/to.zip tools/ci/install-godotjs.sh linux   # 用本地包，跳过下载（调试用）
set -euo pipefail

platform="${1-}"
if [ -z "$platform" ]; then
  case "$(uname -s)" in
    Linux) platform=linux ;;
    MINGW* | MSYS* | CYGWIN*) platform=windows ;;
    *)
      echo "[godotjs] 无法从 $(uname -s) 推断平台，请显式传 linux 或 windows" >&2
      exit 1
      ;;
  esac
fi

case "$platform" in
  linux) exe="godot.linuxbsd.editor.x86_64" ;;
  windows) exe="godot.windows.editor.x86_64.exe" ;;
  *)
    echo "[godotjs] 未知平台：$platform（支持 linux / windows）" >&2
    exit 1
    ;;
esac

missing=()
for name in GODOTJS_REPO GODOTJS_TAG GODOT_VERSION GODOT_RUNTIME; do
  [ -n "${!name-}" ] || missing+=("$name")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "[godotjs] 缺少环境变量：${missing[*]}（见脚本开头说明）" >&2
  exit 1
fi

asset="${platform}-editor-${GODOT_VERSION}-${GODOT_RUNTIME}.zip"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin_dir="$repo_root/bin/${platform}-${GODOT_RUNTIME}"

if [ -n "${GODOTJS_ZIP-}" ]; then
  echo "[godotjs] 用本地包 $GODOTJS_ZIP"
  zip="$GODOTJS_ZIP"
else
  zip="$(mktemp)"
  trap 'rm -f "$zip"' EXIT
  url="https://github.com/${GODOTJS_REPO}/releases/download/${GODOTJS_TAG}/${asset}"
  echo "[godotjs] 下载 $url"
  curl -fsSL --retry 3 -o "$zip" "$url"
fi

# zip 里不带目录，解到 bin/<平台>-<运行时>/ 下才和 BIN_TABLE 一致（目录由解压脚本创建）。
# 不用 unzip 命令解压：GitHub Actions 的 Windows runner 镜像已移除 unzip。
# 解压脚本依赖 extract-zip（根 package.json 的 devDependency），workflow 里
# pnpm install 排在本步骤之前；本地直接跑本脚本时同样要先 pnpm install。
node "$repo_root/tools/ci/extract-zip.mjs" "$zip" "$bin_dir"
chmod +x "$bin_dir/$exe"

# ICU 数据怎么带，两套运行时不一样：
# - v8（GodotJS 1.4.5 及之前）：zip 里附一份 icudtl.dat，引擎启动时按「可执行文件旁边」
#   找它。缺了不会报错退出，而是 Intl.* 抛 "Icu error"、Date.prototype.toLocale* 与
#   Intl.Segmenter 直接终止进程，症状离根因很远，在这里就挡住。
# - node（GodotJS 1.4.6 起）：ICU 编在 Node 库里，release 包不带这个文件。
#   1.4.6 实测：旁边没有 icudtl.dat 时 Intl.Collator / NumberFormat / Segmenter 与
#   Date.prototype.toLocaleDateString 全部正常。目录里残留旧版落下的 icudtl.dat 无害，
#   引擎不读它。
if [ "$GODOT_RUNTIME" != "node" ] && [ ! -f "$bin_dir/icudtl.dat" ]; then
  echo "[godotjs] 解包后没找到 $bin_dir/icudtl.dat：这个 release 包没带 ICU 数据，" >&2
  echo "[godotjs] 引擎里的 Intl.* 与 Date.prototype.toLocale* 会坏掉（后者直接崩进程）。" >&2
  exit 1
fi

# 拉错包（标签与资产对不上）在这里就挡住，别等测试跑到一半才发现引擎不对
version="$("$bin_dir/$exe" --headless --version | head -n1)"
case "$version" in
  "$GODOT_VERSION."*) echo "[godotjs] $version -> ${bin_dir#"$repo_root"/}/$exe" ;;
  *)
    echo "[godotjs] 引擎版本 $version 与 GODOT_VERSION=$GODOT_VERSION 不符" >&2
    exit 1
    ;;
esac
