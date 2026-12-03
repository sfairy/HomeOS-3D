#!/usr/bin/env node
/**
 * 生成前端完整性清单（对应上游 0.9.2 的 `frontend-integrity.json` + `frontend.sha256`）。
 *
 * ## 为什么需要
 *
 * `resource-version.json` 只给「稳定 URL」补 `?v=`，解决的是缓存混用；它**证明不了**
 * 浏览器真正拿到的字节就是构建时那一份 —— 中间层换包、磁盘被改、镜像半更新，都会让
 * 页面在旧代码上跑新外壳。上游的做法是给产物算一份逐文件指纹清单，外壳 HTML 的
 * `<script>` / `<link>` 带 `integrity=`，后端在注入运行时资源时也校验一遍。
 *
 * ## 产物
 *
 * - `frontend-integrity.json`
 *   - `files`：`相对路径 → sha256(hex)`，覆盖 `static/**` 与 `modules/**`；
 *   - `sri`：后端注入用到的几个入口 `名称 → sha384-base64`（`stage` / `stageStyle` / `entry`）。
 * - `frontend.sha256`：`{"manifestSha256": sha256(清单原始字节)}`，给镜像与部署校验用。
 *
 * ## 口径
 *
 * - **包含**：`static/**`、`modules/**`（运行时产物）下的所有文件，含 `.br`/`.gz` sidecar；
 * - **排除**：`static/assets/**`（Vite 内容哈希 chunk，名字即指纹，逐文件登记会让清单
 *   随构建抖动且没有消费方）、`*.map`、以及本脚本自己的两个产物；
 * - `--check` 只校验已有清单与磁盘一致（不是「重新生成再比」，避免因遍历顺序变化误报）。
 *
 * 用法：
 *   node ops/scripts/frontend-integrity.mjs [--dir dist/homeos/frontend] [--check]
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..')

const MANIFEST_NAME = 'frontend-integrity.json'
const CHECKSUM_NAME = 'frontend.sha256'

/** 参与逐文件登记的两个根目录（相对产物根）。 */
const INTEGRITY_ROOTS = ['static', 'modules']
/** 名字自带内容哈希、且没有消费方的目录（不登记，减少清单抖动）。 */
const SKIP_PREFIXES = ['static/assets/', 'static/vendor/']
/** 不登记的后缀：sourcemap 与预压缩 sidecar（后者由 precompress --check 单独把关）。 */
const SKIP_SUFFIXES = ['.map', '.br', '.gz']
/** 后端注入 HTML 的运行时资源 → 清单里的 `sri` 名称。 */
const SRI_TARGETS = [
  ['stage', 'modules/runtime/core/stage.js'],
  ['stageStyle', 'modules/runtime/core/stage.css'],
]

function parseArgs(argv) {
  const options = { dir: path.join(REPO_ROOT, 'dist', 'homeos', 'frontend'), check: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dir') options.dir = path.resolve(argv[(index += 1)])
    else if (arg === '--check') options.check = true
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('用法：node ops/scripts/frontend-integrity.mjs [--dir <产物根>] [--check]\n')
      process.exit(0)
    } else {
      process.stderr.write(`未知参数：${arg}\n`)
      process.exit(2)
    }
  }
  return options
}

/** 递归列出相对路径（统一 `/`，排序后返回，保证清单稳定）。 */
function walk(root) {
  const collected = []
  const stack = ['']
  while (stack.length > 0) {
    const relDir = stack.pop()
    const absDir = relDir ? path.join(root, relDir) : root
    let entries
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) stack.push(relPath)
      else if (entry.isFile()) collected.push(relPath)
    }
  }
  return collected.sort()
}

function hashFile(filePath, algorithm, encoding) {
  return crypto.createHash(algorithm).update(fs.readFileSync(filePath)).digest(encoding)
}

function shouldInclude(relPath) {
  if (SKIP_SUFFIXES.some((suffix) => relPath.endsWith(suffix))) return false
  if (SKIP_PREFIXES.some((prefix) => relPath.startsWith(prefix))) return false
  return relPath !== MANIFEST_NAME && relPath !== CHECKSUM_NAME
}

/** 计算清单对象（不含副产物自身）。 */
function buildManifest(frontendDir) {
  const files = {}
  for (const rootName of INTEGRITY_ROOTS) {
    const root = path.join(frontendDir, rootName)
    for (const relPath of walk(root)) {
      const manifestPath = `${rootName}/${relPath}`
      if (!shouldInclude(manifestPath)) continue
      files[manifestPath] = hashFile(path.join(root, relPath), 'sha256', 'hex')
    }
  }
  const sri = {}
  for (const [name, relPath] of SRI_TARGETS) {
    const absolute = path.join(frontendDir, relPath)
    if (!fs.existsSync(absolute)) continue
    sri[name] = `sha384-${hashFile(absolute, 'sha384', 'base64')}`
  }
  return { files, sri }
}

function readManifest(frontendDir) {
  const manifestPath = path.join(frontendDir, MANIFEST_NAME)
  if (!fs.existsSync(manifestPath)) return null
  try {
    const payload = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!payload || typeof payload.files !== 'object') return null
    return payload
  } catch {
    return null
  }
}

function check(frontendDir) {
  const existing = readManifest(frontendDir)
  if (!existing) {
    process.stderr.write(`清单不存在或不可读：${path.join(frontendDir, MANIFEST_NAME)}\n`)
    return 1
  }
  const expected = buildManifest(frontendDir)
  const missing = []
  const changed = []
  for (const [relPath, digest] of Object.entries(existing.files || {})) {
    const absolute = path.join(frontendDir, relPath)
    if (!fs.existsSync(absolute)) {
      missing.push(relPath)
      continue
    }
    if (hashFile(absolute, 'sha256', 'hex') !== digest) changed.push(relPath)
  }
  const added = Object.keys(expected.files).filter((relPath) => !(relPath in (existing.files || {})))
  if (missing.length || changed.length || added.length) {
    process.stderr.write(
      `前端完整性清单与磁盘不一致：缺失 ${missing.length}，内容变化 ${changed.length}，未登记 ${added.length}\n`,
    )
    for (const relPath of [...missing, ...changed, ...added].slice(0, 20)) {
      process.stderr.write(`  - ${relPath}\n`)
    }
    return 1
  }
  process.stdout.write(`前端完整性清单一致：${Object.keys(existing.files).length} 个文件。\n`)
  return 0
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const frontendDir = options.dir
  if (!fs.existsSync(frontendDir)) {
    process.stderr.write(`产物目录不存在：${frontendDir}\n`)
    process.exit(2)
  }
  if (options.check) process.exit(check(frontendDir))

  const manifest = buildManifest(frontendDir)
  const body = `${JSON.stringify(manifest, null, 2)}\n`
  fs.writeFileSync(path.join(frontendDir, MANIFEST_NAME), body, 'utf8')
  const manifestSha256 = crypto.createHash('sha256').update(body).digest('hex')
  fs.writeFileSync(path.join(frontendDir, CHECKSUM_NAME), `${JSON.stringify({ manifestSha256 }, null, 2)}\n`, 'utf8')
  process.stdout.write(
    `已生成 ${MANIFEST_NAME}：${Object.keys(manifest.files).length} 个文件，` +
      `sri ${Object.keys(manifest.sri).length} 项。\n`,
  )
}

main()
