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

const result = spawnSync(process.execPath, [viteBin, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: process.env,
})

if (result.error) {
  console.error(`[vite] 无法执行：${result.error.code ?? ''} ${result.error.message}`.trim())
  process.exit(1)
}
process.exit(result.status ?? 1)
