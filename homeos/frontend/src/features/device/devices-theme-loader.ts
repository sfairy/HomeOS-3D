/**
 * 设备域主题样式的**唯一引入点**。
 *
 * 为什么要有这个文件：`devices-theme.css`（2235 行 / 约 51 KB）被列表页与详情页
 * 各自在 `<style>` 里 `@import`，于是构建后它在两个路由的异步 chunk 里**各存一份**
 * （实测 `shared-Dr8DcaNz.css` 56 KB + `shared-ZGnEFqa6.css` 52 KB，两侧 226 个类名
 * 完全一致）。用户从列表点进详情，同一份样式要再下载一次。
 *
 * 收敛做法：把「引入」这件事从两个组件的 `<style>` 里挪到这个模块，由两个页面各自
 * `import` 一次。两个懒 chunk 共用同一个模块，bundler 会把它（及其 CSS）提升到共同
 * chunk，只下载一次 —— 同时仍然满足原来那条约束「跳转 / 刷新任一页都能拿到完整样式」，
 * 因为模块与 CSS 一起被提升，谁先进入都已经被加载。
 *
 * 注意：新增设备域页面请 `import` 这里，不要再在 `<style>` 里 `@import`
 * `devices-theme.css` —— 那会把重复副本带回来（`perf-audit` 会报
 * `css-import-multi-importer`）。
 */
import './devices-theme.css'
