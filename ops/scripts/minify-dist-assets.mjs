#!/usr/bin/env node
/** 构建期压缩 **Vite 覆盖不到的那部分 dist 产物**的 CSS 与 JS。它们按 URL 交付、文件名不能带哈希，因此 Vite 的 minify 完全覆盖不到 —— 原样拷贝进产物。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { transform as esbuildTransform } from 'esbuild'
import { transform as lightMinify } from 'lightningcss'

import { writeFileAtomic } from '../lib/fs.mjs'
import { REPO_ROOT } from '../lib/repo.mjs'

/** 两棵前端产物树的静态目录；各自顶层再跳过 `assets/`（已打包压缩）与 `vendor/`（第三方）。 */
const ASSET_ROOTS = [
  join(REPO_ROOT, 'dist/homeos/frontend/static'),
  join(REPO_ROOT, 'dist/homeos-store/frontend/static'),
  // runtime 模块：由 vite.runtime.config.ts 的 closeBundle 直接写盘。它已在构建里压过（`bundleRuntimeCss` 调 lightningcss），这里纳入扫描是为了让 `--check` 能抓到回归 —— 只压不查的话，构建里那一处改漏了没有任何门禁会报。
  join(REPO_ROOT, 'dist/homeos/frontend/modules'),
]
const SKIP_DIRS = new Set(['assets', 'vendor'])
const HANDLED_EXTENSIONS = ['.css', '.js']
const CHECK_ONLY = process.argv.includes('--check')

/** 可选 `--dir <路径>`：只处理指定目录（可重复），用于 dev 的增量重建 —— 每个 watch 组只该压自己那棵树，否则「只重建了主应用」也会顺手改写商店产物。不给时仍扫描上面三棵默认根，`bun run minify:dist-assets` 的行为不变。 */
const EXPLICIT_DIRS = (() => {
  const dirs = []
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') {
      const value = argv[i + 1]
      if (!value) {
        console.error('--dir 需要一个路径参数')
        process.exit(2)
      }
      dirs.push(resolve(REPO_ROOT, value))
      i += 1
    }
  }
  return dirs
})()
const SCAN_ROOTS = EXPLICIT_DIRS.length ? EXPLICIT_DIRS : ASSET_ROOTS

/** 「判定为未压缩」的最小收益：512 字节。不用 `minified.length < code.length` 直判，是因为压过一轮的文件再压也可能因 BOM / `@import` 归一化再省掉几个字节 —— 那种差值不是「没压过」。 */
const MIN_SAVING_BYTES = 512
// : 换行数达到这个量级说明文件还带着源码格式（已压缩文件通常只有 0–4 个换行）。
const MIN_UNMINIFIED_NEWLINES = 10

/**
 * 结构自检：花括号必须配平，且不能停在注释 / 字符串中间。
 * @returns 描述问题的文本；正常返回 null
 */
function cssStructureError(code) {
  let depth = 0
  let i = 0
  let quote = null
  let inComment = false
  const text = code.toString('utf8')
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (quote) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inComment = true
      i += 2
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth < 0) return '出现多余的 }'
    }
    i += 1
  }
  if (inComment) return '文件停在未闭合的注释里'
  if (quote) return '文件停在未闭合的字符串里'
  if (depth !== 0) return `花括号不配平（缺少 ${depth} 个 }）`
  return null
}

function* staticFiles(dir, isRoot) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!(isRoot && SKIP_DIRS.has(entry.name))) yield* staticFiles(join(dir, entry.name), false)
      continue
    }
    if (HANDLED_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) yield join(dir, entry.name)
  }
}

/** CSS 走 lightningcss；JS 走 esbuild，参数与 `bundleClassicIife` 对齐。 */
async function minify(file, root, code) {
  if (file.endsWith('.css')) {
    const { code: minified } = lightMinify({ filename: relative(root, file), code, minify: true })
    return minified
  }
  const { code: minified } = await esbuildTransform(code.toString('utf8'), {
    loader: 'js',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
  })
  return Buffer.from(minified)
}

let before = 0
let after = 0
let skipped = 0
/** 未压缩文件（仅 --check 收集；写入模式会就地压掉）。 */
const unminified = []
/** 解析失败的文件：写入模式保留原文，校验模式直接失败。 */
const unparsable = []

for (const root of SCAN_ROOTS.filter((dir) => existsSync(dir))) {
  for (const file of staticFiles(root, true)) {
    const code = readFileSync(file)
    before += code.length

    if (CHECK_ONLY && file.endsWith('.css')) {
      const structureError = cssStructureError(code)
      if (structureError) {
        unparsable.push({ file, message: structureError })
        after += code.length
        skipped++
        continue
      }
    }

    try {
      const minified = await minify(file, root, code)
      const saving = code.length - minified.length
      const newlines = (code.toString('utf8').match(/\n/g) || []).length
      // 绝对字节阈值对「小但明显未压缩」的文件永远不成立，所以再叠一个内容信号。
      const looksUnminified = saving >= MIN_SAVING_BYTES || (saving > 0 && newlines >= MIN_UNMINIFIED_NEWLINES)
      if (looksUnminified) {
        if (CHECK_ONLY) unminified.push({ file, saved: saving })
        else writeFileAtomic(file, minified, { label: 'minify' })
      }
      after += Math.min(minified.length, code.length)
    } catch (error) {
      skipped++
      after += code.length
      unparsable.push({ file, message: error.message })
      console.warn(`[minify-dist-assets] 保留原文 ${relative(REPO_ROOT, file)}：${error.message}`)
    }
  }
}

const LABEL = '[minify-dist-assets]'

if (CHECK_ONLY) {
  // 解析失败**不能**在 --check 里被放过：这正是「产物被截断/写坏」的表现，而截断片段压不动、会被下面「已压缩」的判定当成功。
  if (unparsable.length) {
    console.error(`${LABEL} 有 ${unparsable.length} 个产物文件结构损坏：`)
    for (const item of unparsable.slice(0, 10)) {
      console.error(`  ${relative(REPO_ROOT, item.file)}：${item.message}`)
    }
    console.error('修法：重新跑 `bun run build:frontend`（会先重建 dist 再压缩）。')
    process.exit(1)
  }
  if (unminified.length) {
    const saved = unminified.reduce((total, item) => total + item.saved, 0)
    console.error(`${LABEL} 有 ${unminified.length} 个文件未压缩（可省 ${(saved / 1024).toFixed(0)} KB）：`)
    for (const item of unminified.slice(0, 10)) {
      console.error(`  ${relative(REPO_ROOT, item.file)}（可省 ${(item.saved / 1024).toFixed(0)} KB）`)
    }
    if (unminified.length > 10) console.error(`  …… 另有 ${unminified.length - 10} 个`)
    console.error(
      '产物很可能没走完整构建链：请跑 `bun run build:frontend`（含本步与预压缩）；' +
        '若刚跑过完整构建，说明该文件所在目录未被本脚本覆盖。',
    )
    process.exit(1)
  }
  console.log(`${LABEL} 校验通过：所有可压缩 CSS / JS 均已压缩（${skipped} 个无法解析已跳过）`)
  process.exit(0)
}

console.log(
  `${LABEL} ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB` +
    (skipped ? `（${skipped} 个文件解析失败已保留原文）` : ''),
)
