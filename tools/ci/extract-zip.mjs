// 把一个 zip 全量解到指定目录（用法：node tools/ci/extract-zip.mjs <zip 文件> <目标目录>）。
// 只给 install-godotjs.sh 用：GitHub Actions 的 Windows runner 镜像不再预装 unzip，
// 改用 node（workflow 本来就用 setup-node 装了）+ extract-zip 这个 devDependency 解压。
// 选 extract-zip 而不是 unzipper：这里只需要「整包解到目录」，extract-zip 一次调用完成
// （自动建目录、保留 zip 里的 unix 权限、拒绝解出目标目录之外的路径条目）；unzipper 是
// 流式 API，要自己逐条目建目录、写文件、设权限。
import { resolve } from "node:path";

const [zipPath, destDir] = process.argv.slice(2);
if (!zipPath || !destDir) {
  console.error("用法: node tools/ci/extract-zip.mjs <zip 文件> <目标目录>");
  process.exit(1);
}

let extractZip;
try {
  ({ default: extractZip } = await import("extract-zip"));
} catch {
  console.error("[extract-zip] 加载不到 extract-zip：先在仓库根执行 pnpm install");
  process.exit(1);
}

await extractZip(resolve(zipPath), { dir: resolve(destDir) });
