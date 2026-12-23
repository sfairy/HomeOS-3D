#!/usr/bin/env node
/** 构建期预压缩：为前端产物生成 `.br` / `.gz` sidecar（同目录、同 basename；`.glb` 模型类只生成 `.br`，见 `BR_ONLY_EXTENSIONS`）。sidecar 的 mtime 保持**等于源文件 mtime**：幂等判断只看「sidecar 是否与源同 mtime」，源文件没变就一个字节都不重写（`--check` 用同一口径校验缺失 / 过期）。 */

import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { basename, extname, relative, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib'

import { NO_SKIP_DIRS, walkFiles, writeFileAtomic } from '../../shared/fs.mjs'
import { MTIME_TOLERANCE_MS, SIDECAR_PATTERN, SIDECAR_SUFFIXES } from '../../shared/dist-sidecar.mjs'
import { REPO_ROOT } from '../../shared/repo.mjs'

/** 可压缩类型（小写扩展名）。与 Caddy encode / 服务端 sidecar 口径保持一致。 */
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.htm',
  '.svg',
  '.json',
  '.webmanifest',
  '.txt',
  '.xml',
  '.wasm',
  '.woff',
  '.ttf',
  '.otf',
  // GLB 里是**未压缩的 f32 几何**，不是已压缩容器：实测全库 660 个模型27.24MB → zstd 11.37MB（省 58.3%）/ gzip 11.93MB（省 56.2%）。放在这里让构建期生成 sidecar，运行时由 `PrecompressedStaticFiles` 直出，既省带宽也省掉 Caddy/后端每个请求现压的 CPU。
  '.glb',
])

/** 已压缩格式：列出来是为了让「为什么跳过」在代码里可查，而不是只靠 include 列表兜底。 */
const SKIP_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.gif',
  '.ico',
  '.mp4',
  '.webm',
  '.mp3',
  '.ogg',
  '.woff2',
  '.zip',
  '.gz',
  '.br',
  '.map',
])

/** 只生成 `.br` 一种 sidecar（不再产出 `.gz`）的扩展名。GLB 容器内常已是 Draco 压缩的几何，gzip 再压收益有限（约 20%），而全库 694 个模型的 `.gz` 副本要在 dist 与 Docker 构建上下文里各占约 11.5MB。服务端 `PrecompressedStaticFiles` / `fresh_sidecar` 在客户端不接受 br 时回退**原文件**（而非 404），所以弃 `.gz` 不影响任何客户端取到模型；遗留的 `.glb.gz` 由孤儿 sidecar 清理逻辑删除。 */
const BR_ONLY_EXTENSIONS = new Set(['.glb'])

/** 某源文件应保留的 sidecar 后缀全集（模型类只保留 `.br`，其余维持 `.br` + `.gz`）。 */
function expectedSidecarSuffixes(filePath) {
  return BR_ONLY_EXTENSIONS.has(extname(filePath).toLowerCase()) ? ['.br'] : SIDECAR_SUFFIXES
}

/** 按**文件名**跳过的产物。`frontend-integrity.json` / `frontend.sha256` 是构建收尾才生成的指纹清单，它们本身不在清单的 ``files`` 里，也不能带 sidecar：生成顺序是「先预压缩、后算清单」，清单永远拿不到 sidecar，`--check` 就会把它们当成「缺 sidecar」报红（而给它们加 sidecar 又会让「校验清单」读到一份被压缩过的清单）。 */
const SKIP_FILE_NAMES = new Set(['frontend-integrity.json', 'frontend.sha256'])

/** 默认产物目录（vite 的真实输出，见 homeos/frontend/vite.config.ts 与 homeos-store/frontend/vite.config.ts）。 */
const DEFAULT_DIRS = ['dist/homeos/frontend', 'dist/homeos-store/frontend']

const DEFAULT_BR_QUALITY = 11 // brotli 11（构建期一次性成本换线上每个请求的带宽）
const DEFAULT_GZ_LEVEL = 9
const DEFAULT_CONCURRENCY = 4
/** 只处理 ≥1KiB 的文件：更小的响应动态 gzip 成本很低，而 7k+ 个 MDI 图标的 sidecar 会把构建时间与产物体积放大一个数量级；这也与运行时 GZipMiddleware 的 minimum_size=1024 对齐（更小的 body 本来就不会被压缩）。 */
const MIN_COMPRESS_BYTES = 1024

const brotliCompressAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)
const args = process.argv.slice(2)

function usage(exitCode) {
  const text = `用法：node ops/scripts/build/precompress-static.mjs [选项]

为前端构建产物生成 .br / .gz sidecar（同目录、同 basename），供后端按 Accept-Encoding 直出。.glb 模型只生成 .br（见脚本内 BR_ONLY_EXTENSIONS）。

选项：
  --dir <路径>        要处理的目录，可重复；默认 ${DEFAULT_DIRS.join('、')}
  --check             只校验 sidecar 是否存在且与源文件同 mtime，不做任何写入
  --br-quality <n>    brotli 质量，默认 ${DEFAULT_BR_QUALITY}
  --gz-level <n>      gzip 级别，默认 ${DEFAULT_GZ_LEVEL}
  --concurrency <n>   并行压缩文件数，默认 ${DEFAULT_CONCURRENCY}
  --verbose           逐个文件打印原始 / sidecar 体积与压缩比
  --help, -h          打印本帮助
`
  ;(exitCode === 0 ? console.log : console.error)(text)
  process.exit(exitCode)
}

function parsePositiveInt(name, value, { min, max }) {
  const number = Number.parseInt(value, 10)
  if (!Number.isInteger(number) || number < min || number > max) {
    console.error(`${name} 需要 ${min}..${max} 之间的整数，收到：${value}`)
    process.exit(2)
  }
  return number
}

const options = {
  dirs: [],
  check: false,
  brQuality: DEFAULT_BR_QUALITY,
  gzLevel: DEFAULT_GZ_LEVEL,
  concurrency: DEFAULT_CONCURRENCY,
  verbose: false,
}

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--dir') {
    const value = args[i + 1]
    if (!value) usage(2)
    options.dirs.push(value)
    i += 1
  } else if (arg === '--check') {
    options.check = true
  } else if (arg === '--br-quality') {
    options.brQuality = parsePositiveInt('--br-quality', args[i + 1], { min: 0, max: 11 })
    i += 1
  } else if (arg === '--gz-level') {
    options.gzLevel = parsePositiveInt('--gz-level', args[i + 1], { min: 0, max: 9 })
    i += 1
  } else if (arg === '--concurrency') {
    options.concurrency = parsePositiveInt('--concurrency', args[i + 1], { min: 1, max: 16 })
    i += 1
  } else if (arg === '--verbose' || arg === '-v') {
    options.verbose = true
  } else if (arg === '--help' || arg === '-h') {
    usage(0)
  } else {
    console.error(`未知参数：${arg}`)
    usage(2)
  }
}

const explicitDirs = options.dirs.length > 0
const dirs = (explicitDirs ? options.dirs : DEFAULT_DIRS).map((dir) => resolve(REPO_ROOT, dir))

/* 扫描与 sidecar 判定 */

/**
 * 一趟遍历同时收集可压缩文件与全部 sidecar；不跟随符号链接（避免把 dist 外的文件压进产物目录）。为什么合并：原先「可压缩文件」走 walkFiles、「孤儿 sidecar」另写一份 readdirSync 递归，同一棵树被 stat 两遍；遍历语义（符号链接、隐藏目录、顺序）也靠两处代码保持同步。
 * @param {string} dir 产物目录
 * @param {string[]} files 可压缩文件追加目标
 * @param {string[]} sidecars sidecar（.br/.gz）追加目标
 */
function collectFiles(dir, files, sidecars) {
  files.push(
    ...walkFiles(dir, {
      skipDirs: NO_SKIP_DIRS,
      includeHiddenDirs: true,
      filter: isCompressibleFile,
      // onFile 在 exts/filter 之前触发：sidecar 本身不可压缩，但也必须进清单。
      onFile: (filePath) => {
        if (SIDECAR_PATTERN.test(basename(filePath))) sidecars.push(filePath)
      },
    }),
  )
}

/** 文件是否值得压 sidecar：扩展名白名单 + 体积阈值。 */
function isCompressibleFile(filePath) {
  const name = basename(filePath)
  if (SKIP_FILE_NAMES.has(name)) return false
  const extension = extname(name).toLowerCase()
  if (SKIP_EXTENSIONS.has(extension) || !COMPRESSIBLE_EXTENSIONS.has(extension)) return false
  return statSync(filePath).size >= MIN_COMPRESS_BYTES
}

/** 收集孤儿 sidecar：源文件已删除、已缩小到压缩阈值以下，或该源文件类型已不再产出这种 sidecar（如 `.glb` 遗留的 `.gz`）。阈值同时用于「生成」和「检查」时，文件一旦变小就再也不会进 ``files``：旧 ``.br`` / ``.gz`` 既不会被重写也不会被删除，而静态服务对非空 sidecar 不看 mtime，直接发给 ``Accept-Encoding: br/gzip`` 的客户端 —— CSS/JS 改完「不生效」，检查却打印「均有最新」。 */
function resolveOrphanSidecar(sidecarPath) {
  const match = SIDECAR_PATTERN.exec(basename(sidecarPath))
  if (!match) return null
  const sourcePath = sidecarPath.slice(0, -(match[1].length + 1))
  if (!existsSync(sourcePath)) return { sidecar: sidecarPath, source: sourcePath, reason: '源文件不存在' }
  if (statSync(sourcePath).size < MIN_COMPRESS_BYTES) {
    return { sidecar: sidecarPath, source: sourcePath, reason: `源文件已小于 ${MIN_COMPRESS_BYTES} B 阈值` }
  }
  // 源文件类型已不再产出这种 sidecar（如 .glb 遗留的 .gz）：同样按孤儿删除，否则静态服务会继续把陈旧内容发给 Accept-Encoding: gzip 的客户端。
  const expected = expectedSidecarSuffixes(sourcePath)
  const suffix = `.${match[1].toLowerCase()}`
  if (!expected.includes(suffix)) {
    return {
      sidecar: sidecarPath,
      source: sourcePath,
      reason: `${extname(sourcePath).toLowerCase()} 只保留 ${expected.join(' / ')} sidecar`,
    }
  }
  return null
}

/** sidecar 状态：该源文件应保留的后缀（见 `expectedSidecarSuffixes`）都存在、非空，且 mtime 与源文件一致。返回 `{ problem, brSize, gzSize }`（problem = null 表示最新）；顺带带回体积，调用方统计「已最新」的体积与 verbose 日志都不必再 stat 一遍。 */
function sidecarState(sourcePath, sourceStat) {
  let brSize = 0
  let gzSize = 0
  for (const suffix of expectedSidecarSuffixes(sourcePath)) {
    const sidecarPath = sourcePath + suffix
    if (!existsSync(sidecarPath)) return { problem: `缺 ${suffix}`, brSize, gzSize }
    const sidecarStat = statSync(sidecarPath)
    if (suffix === '.br') brSize = sidecarStat.size
    else gzSize = sidecarStat.size
    if (sidecarStat.size === 0) return { problem: `${suffix} 为空`, brSize, gzSize }
    if (Math.abs(sidecarStat.mtimeMs - sourceStat.mtimeMs) > MTIME_TOLERANCE_MS) {
      return { problem: `${suffix} 已过期`, brSize, gzSize }
    }
  }
  return { problem: null, brSize, gzSize }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function formatRatio(compressed, original) {
  if (!original) return '—'
  return `${((1 - compressed / original) * 100).toFixed(1)}%`
}

function displayPath(path) {
  const rel = relative(REPO_ROOT, path)
  // 仓库外的临时目录（自测时用 --dir /tmp/...）直接给绝对路径，不要一串 ../。
  return rel && !rel.startsWith('..') ? rel : path
}

/* 主流程 */

const existingDirs = []
for (const dir of dirs) {
  if (existsSync(dir)) {
    existingDirs.push(dir)
    continue
  }
  if (explicitDirs) {
    console.error(`预压缩：目录不存在（--dir 显式指定，不静默跳过）：${displayPath(dir)}`)
    process.exit(1)
  }
  // 默认目录：允许只构建了一半（例如单独的 build:app），不存在就跳过并在汇总里说明。
  console.log(`预压缩：跳过不存在的产物目录 ${displayPath(dir)}（尚未构建？）`)
}

const files = []
const sidecars = []
for (const dir of existingDirs) {
  collectFiles(dir, files, sidecars)
}
const orphanSidecars = sidecars.map(resolveOrphanSidecar).filter((item) => item !== null)

if (files.length === 0 && orphanSidecars.length === 0) {
  if (options.check) {
    console.error('预压缩检查未通过：没有找到任何可压缩产物文件（先跑 bun run build:frontend）。')
    process.exit(1)
  }
  console.log('预压缩：没有找到可压缩产物文件，跳过。')
  process.exit(0)
}

// --check：只报告，不写盘。CI 可以用它确认构建产物里 sidecar 齐全且最新。
if (options.check) {
  const stale = []
  for (const file of files) {
    const { problem } = sidecarState(file, statSync(file))
    if (problem) stale.push({ file, problem })
  }
  if (stale.length > 0 || orphanSidecars.length > 0) {
    console.error(
      `预压缩检查未通过：${stale.length}/${files.length} 个文件缺少或过期的 sidecar` +
        (orphanSidecars.length > 0 ? `，另有 ${orphanSidecars.length} 个孤儿 sidecar` : '') +
        '。',
    )
    for (const item of stale.slice(0, 20)) console.error(`  ${item.problem}：${displayPath(item.file)}`)
    if (stale.length > 20) console.error(`  …… 另有 ${stale.length - 20} 个`)
    for (const item of orphanSidecars.slice(0, 20)) {
      console.error(`  ${item.reason}，sidecar 应删除：${displayPath(item.sidecar)}`)
    }
    if (orphanSidecars.length > 20) console.error(`  …… 另有 ${orphanSidecars.length - 20} 个孤儿 sidecar`)
    console.error('先跑 bun run build:frontend（或 node ops/scripts/build/precompress-static.mjs）重新生成 sidecar。')
    process.exit(1)
  }
  console.log(`预压缩检查通过：${files.length} 个可压缩文件均有最新 .br / .gz。`)
  process.exit(0)
}

// 写盘模式：删掉孤儿 sidecar，否则它们会继续被静态服务当成最新内容发出去。
for (const item of orphanSidecars) {
  try {
    unlinkSync(item.sidecar)
    console.log(`  - 删除孤儿 sidecar（${item.reason}）：${displayPath(item.sidecar)}`)
  } catch (error) {
    console.error(`删除孤儿 sidecar 失败：${displayPath(item.sidecar)}：${error.message}`)
  }
}

const stats = {
  files: 0,
  /** 列举后、处理前被并行构建删掉的文件（watch 模式下的正常竞态）。 */
  skipped: 0,
  written: 0,
  current: 0,
  originalBytes: 0,
  brBytes: 0,
  gzBytes: 0,
  errors: [],
}

async function processFile(file) {
  let sourceStat
  try {
    sourceStat = statSync(file)
  } catch (error) {
    // 竞态：`bun run dev` 的 watch-build 与我们并行跑，`files` 是**列举时**的快照，真正处理到某个 chunk 时它可能已经被新一轮构建替换/删除。把这种情况记成「跳过」而不是错误，否则每次保存代码都会在控制台喷一条红字。
    if (error?.code === 'ENOENT') {
      stats.skipped += 1
      return
    }
    throw error
  }
  stats.files += 1
  stats.originalBytes += sourceStat.size

  const { problem, brSize, gzSize } = sidecarState(file, sourceStat)
  const isBrOnly = BR_ONLY_EXTENSIONS.has(extname(file).toLowerCase())
  if (!problem) {
    // 源文件没变：只做统计（sidecarState 已带回体积），不重新压缩。
    stats.current += 1
    stats.brBytes += brSize
    stats.gzBytes += gzSize
    if (options.verbose) {
      // br-only 资产没有 gz 副本，日志里不出现 gz 一栏，避免「gz 0 B」的误导。
      const gzNote = isBrOnly ? '' : ` / gz ${formatBytes(gzSize)}（${formatRatio(gzSize, sourceStat.size)}）`
      console.log(
        `  = ${displayPath(file)}  ${formatBytes(sourceStat.size)} → br ${formatBytes(brSize)}（${formatRatio(brSize, sourceStat.size)}）${gzNote}`,
      )
    }
    return
  }

  const source = readFileSync(file)
  // GLB 用**较低的压缩强度**：brotli q11 对 27MB 的 f32 几何要跑几十秒（构建期一次性，但会明显拖慢发版且几乎全在 q9 以上收益递减）。模型的文件量占大头，单独降档。
  const [brotli, gzipped] = await Promise.all([
    brotliCompressAsync(source, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: isBrOnly ? Math.min(options.brQuality, 6) : options.brQuality,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    }),
    // br-only 资产不产 gz：省构建时间与产物体积（见 BR_ONLY_EXTENSIONS）；能走到 gzip 的都是要维持双份的类型，无需再按类型降档。
    isBrOnly ? Promise.resolve(null) : gzipAsync(source, { level: options.gzLevel }),
  ])
  // 先对齐 mtime 再 rename：sidecar 一出现就带源文件时间戳，幂等判断无需额外元数据。
  writeFileAtomic(`${file}.br`, brotli, { mtime: sourceStat })
  if (gzipped !== null) writeFileAtomic(`${file}.gz`, gzipped, { mtime: sourceStat })

  stats.written += 1
  stats.brBytes += brotli.length
  stats.gzBytes += gzipped?.length ?? 0
  if (options.verbose) {
    const gzNote =
      gzipped === null ? '' : ` / gz ${formatBytes(gzipped.length)}（${formatRatio(gzipped.length, source.length)}）`
    console.log(
      `  + ${displayPath(file)}  ${formatBytes(source.length)} → br ${formatBytes(brotli.length)}（${formatRatio(brotli.length, source.length)}）${gzNote}`,
    )
  }
}

// 固定大小 worker 池：zlib 是同步 CPU 活，异步 API 只负责把多核用起来（构建机通常 4-8 核）。
let cursor = 0
async function worker() {
  while (cursor < files.length) {
    const file = files[cursor]
    cursor += 1
    try {
      await processFile(file)
    } catch (error) {
      stats.errors.push({ file, error })
    }
  }
}

await Promise.all(Array.from({ length: Math.min(options.concurrency, files.length) }, worker))

const dirsLabel = existingDirs.map(displayPath).join('、') || '（无）'
console.log(`预压缩：扫描 ${stats.files} 个可压缩文件（${dirsLabel}）`)
console.log(
  `  已最新 ${stats.current}，新生成 ${stats.written}` +
    (stats.skipped > 0 ? `，跳过 ${stats.skipped}（已被并行构建替换）` : ''),
)
console.log(
  `  原始 ${formatBytes(stats.originalBytes)} → br ${formatBytes(stats.brBytes)}（省 ${formatRatio(stats.brBytes, stats.originalBytes)}）/ ` +
    `gz ${formatBytes(stats.gzBytes)}（省 ${formatRatio(stats.gzBytes, stats.originalBytes)}）`,
)

if (stats.errors.length > 0) {
  console.error(`预压缩：${stats.errors.length} 个文件处理失败：`)
  for (const item of stats.errors.slice(0, 10)) {
    console.error(`  ${displayPath(item.file)}：${item.error instanceof Error ? item.error.message : item.error}`)
  }
  process.exit(1)
}
