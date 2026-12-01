#!/usr/bin/env node
/**
 * 构建期压缩 **Vite 覆盖不到的那部分 dist 产物**的 CSS 与 JS。
 *
 * 两类漏网文件：
 * 1. `static/**`：`public/static` 原样拷进来的固定路径样式与经典脚本；
 * 2. `modules/runtime` 下的 CSS：runtime 构建用自己的 `closeBundle` 直接写盘，绕过了
 *    Vite 的 CSS 管线（漏掉时 `core/stage.css` 以 210KB / 7986 行源码形态下发）。
 *
 * ## 为什么要单独一步
 *
 * 两个前端的 `public/static/**` 是**不经打包器**的固定路径文件：商店外壳引
 * `/store-static/theme.css`、`store.css`、`scene/*.css`；主应用引 `app.css`、
 * `3d-studio/studio.css`（124KB / 5694 行）、`boot-guard.js`、`3d-studio/studio-loading.js`。
 * 它们按 URL 交付、文件名不能带哈希，因此 Vite 的 minify 完全覆盖不到 —— 原样拷贝进产物。
 *
 * 实测未压缩合计约 1 MB。跑裸 `vite build` 会跳过本步：产物照常能跑，只是白传一倍字节，
 * 没有构建错误、没有类型错误、`check:precompress` 也照样通过（它只校验 sidecar 是否最新）。
 * 本仓库真实发生过：排查 chunk 体积时连跑几次裸 `vite build`，线上目录 CSS 全部退回未压缩。
 *
 * ## 处理方式
 *
 * - CSS 走 lightningcss（只 minify，不给 targets，不降级、不加前缀）；
 * - JS 走 esbuild `transform`，参数与 `ops/vite/build.ts` 的 `bundleClassicIife` 对齐
 *   （`platform: browser` / `target: es2022` / `minify: true`），`legalComments: 'none'`；
 * - 两者都跳过顶层 `assets/`（Vite 已压）与 `vendor/`（第三方原样分发，逐字段对齐其上游
 *   构建产物，重压只会让「上游更新时无法 diff」）。
 *
 * ## 判定「未压缩」的口径
 *
 * 不看「能否再省 1 字节」——已压缩文件再压也可能因归一化差几字节，直判会让 `--check`
 * 在刚压完的下一次运行里报红。改为**收益 ≥512 字节** 或 **换行 ≥10 行且仍有收益**：
 * 真实未压缩文件的收益是 40%+、单文件动辄上万字节，不会漏。
 *
 * ## 写入安全
 *
 * 走「临时文件 + rename」。`writeFileSync` 是先截断再写，构建在这一刻被打断就留下半截文件；
 * 而半截文件再压一次也省不掉字节，`--check` 会把它当成「已压缩」放过 —— 门禁全绿、
 * 镜像里却是残缺产物。CSS 另有一道花括号配平自检，专门抓这种截断。
 *
 * 用法
 * ----
 *   node ops/scripts/minify-dist-assets.mjs            # 就地压缩（构建链调用）
 *   node ops/scripts/minify-dist-assets.mjs --check    # 只校验：有未压缩项即 exit 1（CI）
 *   node ops/scripts/minify-dist-assets.mjs --dir <路径>  # 只处理指定目录（dev 增量重建）
 *
 * 回滚：从 `build:frontend` 去掉这一步。
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform as esbuildTransform } from 'esbuild'
import { transform as lightMinify } from 'lightningcss'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
/** 两棵前端产物树的静态目录；各自顶层再跳过 `assets/`（已打包压缩）与 `vendor/`（第三方）。 */
const ASSET_ROOTS = [
  join(REPO_ROOT, 'dist/homeos/frontend/static'),
  join(REPO_ROOT, 'dist/homeos-store/frontend/static'),
  // runtime 模块：由 vite.runtime.config.ts 的 closeBundle 直接写盘。它已在构建里压过
  // （`bundleRuntimeCss` 调 lightningcss），这里纳入扫描是为了让 `--check` 能抓到回归 ——
  // 只压不查的话，构建里那一处改漏了没有任何门禁会报。
  join(REPO_ROOT, 'dist/homeos/frontend/modules'),
]
const SKIP_DIRS = new Set(['assets', 'vendor'])
const HANDLED_EXTENSIONS = ['.css', '.js']
const CHECK_ONLY = process.argv.includes('--check')

/**
 * 可选 `--dir <路径>`：只处理指定目录（可重复），用于 dev 的增量重建 ——
 * 每个 watch 组只该压自己那棵树，否则「只重建了主应用」也会顺手改写商店产物。
 * 不给时仍扫描上面三棵默认根，`bun run minify:dist-assets` 的行为不变。
 */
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

/**
 * 「判定为未压缩」的最小收益：512 字节。
 *
 * 不用 `minified.length < code.length` 直判，是因为压过一轮的文件再压也可能因 BOM /
 * `@import` 归一化再省掉几个字节 —— 那种差值不是「没压过」。
 */
const MIN_SAVING_BYTES = 512
//: 换行数达到这个量级说明文件还带着源码格式（已压缩文件通常只有 0–4 个换行）。
const MIN_UNMINIFIED_NEWLINES = 10

/**
 * 结构自检：花括号必须配平，且不能停在注释 / 字符串中间。
 *
 * lightningcss 对**被截断**的 CSS 是宽容的（不闭合的块照样解析成功），所以
 * 「解析失败」抓不到「文件写了一半」。而半截文件再压一次也省不掉 512 字节，
 * 于是会被判成已压缩 —— 门禁全绿、产物残缺。配平扫描是这类损坏最直接的特征。
 *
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

/** 原子替换：先写临时文件再 rename，避免中途打断留下半截产物。 */
function writeAtomic(file, content) {
  const tmp = `${file}.minify-${process.pid}`
  try {
    writeFileSync(tmp, content)
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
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
        else writeAtomic(file, minified)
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
  // 解析失败**不能**在 --check 里被放过：这正是「产物被截断/写坏」的表现，
  // 而截断片段压不动、会被下面「已压缩」的判定当成功。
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
