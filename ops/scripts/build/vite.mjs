/** 直接解析工作区提升安装的 vite 入口并执行，避免嵌套 bun 脚本在精简 PATH 下找不到 `vite` 命令。 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'))
const viteManifestPath = requireFromRoot.resolve('vite/package.json')
const viteManifest = requireFromRoot('vite/package.json')
const viteBinField = typeof viteManifest.bin === 'string' ? viteManifest.bin : (viteManifest.bin?.vite ?? 'bin/vite.js')
const viteBin = path.resolve(path.dirname(viteManifestPath), viteBinField)

// Vite 必须用 Node 运行：TypeScript 7 的同步 API（@vue/compiler-sfc 解析 defineProps 导入类型时调用）会 spawn
// 原生 `tsc --api` 子进程，其 SyncRpcChannel 直接读取 `stdout._handle.fd`。Bun 的 child_process 流没有 `_handle`，
// 构造即抛错并被 compiler-sfc 吞掉，导致每次解析都泄漏一个永不退出的 tsc 子进程，拖住宿主的 Vite 构建进程
// （输出 `✓ built in ...` 后卡死）。Node 下该同步 RPC 正常关闭，构建可正常退出。
const runtime = process.versions.bun ? 'node' : process.execPath

const result = spawnSync(runtime, [viteBin, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: process.env,
})

if (result.error) {
  console.error(`[vite] 无法执行：${result.error.code ?? ''} ${result.error.message}`.trim())
  process.exit(1)
}
process.exit(result.status ?? 1)
