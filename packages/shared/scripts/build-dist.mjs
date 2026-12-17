import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outdir = resolve(root, '../../dist/packages/shared')

// 整棵重建：旧的哈希文件、声明与 map 不能留在产物里。
rmSync(outdir, { recursive: true, force: true })

async function bundle(format, dir) {
  mkdirSync(dir, { recursive: true })
  const result = await Bun.build({
    entrypoints: [resolve(root, 'src/index.ts')],
    outdir: dir,
    target: 'node',
    format,
    naming: 'index-[hash].[ext]',
    minify: true,
    sourcemap: 'none',
  })
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
  }
  return result.outputs[0]
}

const esm = await bundle('esm', outdir)
const cjsDir = resolve(outdir, 'cjs')
const cjs = await bundle('cjs', cjsDir)
writeFileSync(resolve(cjsDir, 'package.json'), `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`)

// 文件名带内容哈希，分发方通过清单定位入口，不靠硬编码路径。
const manifest = {
  name: '@homeos/shared',
  esm: relative(outdir, esm.path),
  cjs: relative(outdir, cjs.path),
}
writeFileSync(resolve(outdir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
