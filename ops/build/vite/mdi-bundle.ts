import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

interface MdiMetaEntry {
  name?: string
  aliases?: string[]
  tags?: string[]
  deprecated?: boolean
}

/**
 * 把 MDI 源目录（`homeos/frontend/public/static/vendor/mdi/<version>`）打包成单个 gzip JSON 放入构建产物，
 * 由后端 `/api/v1/icons` 按需检索与直出 SVG，前端不再分发数千个 SVG 与 2 MB meta.json。
 */
export function writeMdiBundle(outDir: string, sourceRoot: string): void {
  if (!fs.existsSync(sourceRoot)) return
  const metaPath = path.join(sourceRoot, 'meta.json')
  if (!fs.existsSync(metaPath)) return
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as MdiMetaEntry[]
  const svgDir = path.join(sourceRoot, 'svg')
  const icons = []
  for (const entry of meta) {
    const name = typeof entry.name === 'string' ? entry.name : ''
    if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) continue
    const svgPath = path.join(svgDir, `${name}.svg`)
    if (!fs.existsSync(svgPath)) continue
    icons.push({
      name,
      aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      tags: Array.isArray(entry.tags) ? entry.tags : [],
      deprecated: Boolean(entry.deprecated),
      svg: fs.readFileSync(svgPath, 'utf8'),
    })
  }
  const version = path.basename(sourceRoot)
  const targetDir = path.join(outDir, 'static', 'vendor', 'mdi', version)
  fs.mkdirSync(targetDir, { recursive: true })
  const bundle = { version, icons }
  fs.writeFileSync(path.join(targetDir, 'mdi-bundle.pack'), gzipSync(Buffer.from(JSON.stringify(bundle)), { level: 9 }))
  console.log(`[mdi-bundle] ${version}: ${icons.length} icons → static/vendor/mdi/${version}/mdi-bundle.pack`)
}
