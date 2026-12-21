#!/usr/bin/env bash
# 前端产物构建 + 结构断言：装依赖 → 校验 three 运行时副本 → `bun run build:frontend` → 校验 dist/ 的关键产物。为什么抽成脚本：它是「构建能不能过」这件事的**唯一**实现，调用方有两个
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

bun install --frozen-lockfile

# three 运行时副本的漂移检查：副本（public/static/vendor/three/<版本>/）由`homeos/frontend/scripts/build-three-vendor.mjs` 从 node_modules/three 单向生成，但它是提交进仓库的静态资源，npm 侧升级后不会自动跟着变。
bun run --cwd homeos/frontend sync:three:check

# hls.js 运行时副本的漂移检查：public/static/vendor/hls.js/<版本>/ 由`homeos/frontend/scripts/sync-hls-vendor.mjs` 从 node_modules/hls.js 单向生成。同样放在 build 之前：npm 侧升了 hls.js 而副本/源码常量没跟上时，这里直接报出是哪个文件、哪个版本不一致；等到构建后再发现只会在浏览器里表现为「HLS 播放器加载失败」。
bun run --cwd homeos/frontend sync:hls:check

bun run build:frontend

# 前端产物是 Vite 压缩产物（**不混淆**）。这条断言防止 `_0x` 标识符重新出现：混淆对体积的代价是 5.6x、且线上堆栈会彻底失去可读性。
if grep -q '_0x' dist/homeos/frontend/static/assets/index-*.js; then
    echo "主应用产物出现了 _0x 标识符：前端构建不应再走混淆。" >&2
    exit 1
fi
# 3D 外置运行时（three）必须同时满足两件事，缺一件都会让 studio 白屏：① 文件真的在产物里；② 每个文件都进了匿名白名单 —— studio chunk 用根绝对 URL 静态 import 它们，白名单之外一律走登录门禁，未登录 / 会话失效时整条 import 图失败，浏览器只报「Failed to fetch dynamically imported module: shared-xxxx.js」，指不到真正的原因。
three_vendor_root=dist/homeos/frontend/static/vendor/three
# 目录名取第一层子目录（形如 0.187.0）。用 find 而不是 ls：ls 的输出要再经 head 才能取一个，且对非字母数字文件名不安全（SC2012）；find -print -quit 天然只给一个、无管道。
three_vendor_version=$(find "$three_vendor_root" -mindepth 1 -maxdepth 1 -type d -print -quit)
test -n "$three_vendor_version"
three_vendor_version=${three_vendor_version##*/}
three_vendor_dir="${three_vendor_root}/${three_vendor_version}/"
three_vendor_rel="/static/vendor/three/${three_vendor_version}/"
for addon in \
    three.module.min.js \
    three.core.min.js \
    OrbitControls.js \
    RoundedBoxGeometry.js \
    BufferGeometryUtils.js \
    GLTFLoader.js \
    DRACOLoader.js; do
    test -f "${three_vendor_dir}${addon}"
    if ! grep -q "\"${three_vendor_rel}${addon}\"" dist/homeos/frontend/public-static.json; then
        echo "匿名白名单漏了 ${three_vendor_rel}${addon}：3D 外置运行时未登录时会被门禁挡下。" >&2
        exit 1
    fi
done
# 哈希 chunk 与商店同构地落在 /static/assets/ 这一层（扁平，不建 js/ css/ 子目录）：根级 dist/homeos/frontend/assets 必须不存在 —— 后端已不再挂载 /assets，留在这里只会得到一堆「文件在、线上 404」的产物。
test ! -e dist/homeos/frontend/assets
test ! -e dist/homeos/frontend/static/assets/js
test ! -e dist/homeos/frontend/static/assets/css
test -f dist/homeos/frontend/static/assets/index-*.js
test -f dist/homeos/frontend/static/assets/index-*.css
# 构建期预压缩（性能报告 B5）：入口 chunk 与外壳必须带 .br / .gz sidecar，且与原文件同目录、同 basename —— 后端 PrecompressedStaticFiles 只按这个约定直出（见 ops/scripts/build/precompress-static.mjs）。
test -f dist/homeos/frontend/static/assets/index-*.js.br
test -f dist/homeos/frontend/static/assets/index-*.js.gz
test -f dist/homeos/frontend/static/assets/index-*.css.br
test -f dist/homeos/frontend/index.html.br
test -f dist/homeos-store/frontend/index.html.gz
# 外壳必须真的引用新路径；否则说明 output 模板与 assetsDir 有一处没改。
grep -q '/static/assets/index-' dist/homeos/frontend/index.html
# 第三方插件整棵子树原样复制：public/static/vendor 由构建期逐字节搬进产物，不经任何改写。排除构建期预压缩生成的 .br / .gz sidecar（只属于 dist），以及 mdi 源目录（它是 mdi-bundle.pack 的构建输入，产物里只保留打包文件）。
if ! diff -rq -x '*.br' -x '*.gz' -x 'mdi' homeos/frontend/public/static/vendor dist/homeos/frontend/static/vendor; then
    echo "static/vendor 与源不一致：第三方插件目录必须原样复制。" >&2
    exit 1
fi
test -f dist/homeos/frontend/static/vendor/mdi/7.4.47/mdi-bundle.pack
test -f dist/homeos-store/frontend/static/store.css
test -f dist/homeos-store/frontend/static/store-home.css
# 首页样式（store-home.css）不再无条件挂在模板里：只有服务端按请求路径注入（见`homeos-store/backend/api/bootstrap/page_shell.py` 的 `inject_route_styles`）。
store_line=$(grep -n '<link[^>]*href="/store-static/store.css' dist/homeos-store/frontend/index.html | head -1 | cut -d: -f1)
route_styles_line=$(grep -n 'ROUTE_STYLES' dist/homeos-store/frontend/index.html | head -1 | cut -d: -f1)
test -n "$store_line"
test -n "$route_styles_line"
test "$store_line" -lt "$route_styles_line"
# 商店外壳的稳定样式 URL 与主应用同口径：构建期逐文件内容哈希 + `<meta name="homeos-asset-hashes">`，后端据此对带正确 `?v=` 的请求下发 immutable。
grep -q 'href="/store-static/store.css?v=' dist/homeos-store/frontend/index.html
grep -q 'href="/store-static/theme.css?v=' dist/homeos-store/frontend/index.html
grep -q 'name="homeos-asset-hashes"' dist/homeos-store/frontend/index.html
test -f dist/homeos-store/frontend/resource-version.json
if grep -Eq '<link[^>]*store-home\.css' dist/homeos-store/frontend/index.html; then
    echo "产物模板里又出现了无条件的 store-home.css：首页专属样式必须由服务端按路径注入。" >&2
    exit 1
fi
test -f dist/homeos/frontend/index.html
test -f dist/homeos-store/frontend/index.html

echo "前端产物构建与结构断言通过。"
