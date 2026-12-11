/**
 * 面板编辑器的引导入口。
 *
 * 目录里放引导期的实现（`teardown.ts` 等），本文件只做再导出。
 * 历史上它是与目录同名的 `boot.ts`，那构成了 `X.ts` + `X/` 并存；并入目录入口后
 * 调用方写法不变（`@/studio/dashboard-editor/boot` 自动解析到本文件）。
 */
export { bootEditor, teardownEditor } from '../home/lifecycle-boot'
