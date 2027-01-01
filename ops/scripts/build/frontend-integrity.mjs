#!/usr/bin/env node
/** 生成前端完整性清单（对应上游 `frontend-integrity.json` + `frontend.sha256`）。`--check` 只校验已有清单与磁盘一致（不是「重新生成再比」，避免因遍历顺序变化误报）。 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { NO_SKIP_DIRS, walkFiles } from '../../shared/fs.mjs'
import { REPO_ROOT } from '../../shared/repo.mjs'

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
      process.stdout.write('用法：node ops/scripts/build/frontend-integrity.mjs [--dir <产物根>] [--check]\n')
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
  return walkFiles(root, { skipDirs: NO_SKIP_DIRS, includeHiddenDirs: true, relativeTo: root }).sort()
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
  const existingFiles = existing.files || {}
  const missing = []
  const changed = []
  const added = []
  // expected 已对磁盘逐文件算过一遍哈希：直接与清单比较，不再对每个文件二次 hashFile。
  for (const [relPath, digest] of Object.entries(expected.files)) {
    if (!(relPath in existingFiles)) added.push(relPath)
    else if (digest !== existingFiles[relPath]) changed.push(relPath)
  }
  for (const relPath of Object.keys(existingFiles)) {
    if (!(relPath in expected.files)) missing.push(relPath)
  }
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
