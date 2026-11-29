#!/usr/bin/env node
/**
 * 注释审计入口：抽取全仓注释、按 classify.mjs 打标、生成可逐文件复核的报告。
 *
 * 这一阶段**只读源码**，不会改动任何文件 —— 目的是拿出一份能被人逐项确认的清单，
 * 而不是先改再解释。落盘位置默认按当天日期建目录（`docs/analysis/comment-audit-<YYYY-MM-DD>/`），
 * 可以用 `--out-dir` 覆盖。
 *
 * 完整流程（设计上分三步，每步都要人看一眼再进下一步）：
 *
 *   1. `bun ops/checks/comments/audit_comments.mjs`          → 生成 report.jsonl 与 inventory.json
 *   2. 逐文件复核 `review/*.md`，把确认要删的写进 `approvals.json`（格式见 apply 的注释）
 *   3. `bun ops/checks/comments/apply_comment_cleanup.mjs --report <dir>/report.jsonl \
 *         --approvals <dir>/approvals.json [--write]`
 *
 * 注意：
 * - `docs/` 整体在 `.gitignore` 里，所以第 1 步的产物**不入库**。换台机器就要重跑第 1 步；
 * - 第 3 步默认 dry-run，只有显式 `--write` 才落盘，且逐文件校验报告记录的哈希 ——
 *   报告生成后源码又被改过就跳过该文件，避免行号漂移删错内容。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { areaOf, classifyItem, DEFAULT_VERSION_PATTERN } from './classify.mjs'
import { extractCss, extractScript, extractVue } from './extract-js.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

const SOURCE_EXT = new Map([
  ['.py', 'python'],
  ['.ts', 'ts'],
  ['.mts', 'ts'],
  ['.cts', 'ts'],
  ['.js', 'js'],
  ['.mjs', 'js'],
  ['.cjs', 'js'],
  ['.vue', 'vue'],
  ['.css', 'css'],
])

const EXCLUDE_PATTERNS = [
  /(?:^|\/)node_modules\//,
  /(?:^|\/)vendor\//,
  /(?:^|\/)dist\//,
  /(?:^|\/)__pycache__\//,
  /(?:^|\/)\.venv[^/]*\//,
  /(?:^|\/)\.git\//,
  /^data\//,
  /^backups\//,
  /^homeos\/data\//,
  /^homeos-store\/data\//,
  /(?:^|\/)ops\/cleanup-reports\//,
  /\.min\.(?:js|css)$/,
  /(?:^|\/)public\/static\/models\//,
]

const GENERATED_MARKERS = [/自动生成/, /勿手改/, /不要编辑/, /DO NOT EDIT/i, /@generated/, /此文件由/]

const MERGEABLE_KINDS = new Set(['line-comment', 'field-doc'])

/**
 * 默认输出目录按**当天**日期生成。
 *
 * 这里原先写死 `comment-audit-2026-11-29`（那一次审计的日期），于是第二次运行时
 * 要么覆盖上次的报告、要么得记得手写 `--out-dir`；而 `apply_comment_cleanup.mjs`
 * 的默认输入目录也是同一个硬编码值 —— 两边都不改就只能对着旧报告干活。
 * 改成按日期派生后，两处默认值天然指向同一次审计。
 */
function defaultOutDir() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const dateStamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return path.join(REPO_ROOT, 'docs/analysis', `comment-audit-${dateStamp}`)
}

function parseArgs(argv) {
  const options = {
    outDir: defaultOutDir(),
    versions: DEFAULT_VERSION_PATTERN,
    only: [],
    limit: 0,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法：bun run comments:audit [选项]',
          '',
          '  --out-dir <dir>   报告落盘目录（默认 docs/analysis/comment-audit-<今天>）',
          '  --versions <re>   视为「版本号标注」的正则（默认内置）',
          '  --only <area>     只扫某个区域，可重复（area 见 classify.mjs 的 areaOf）',
          '  --limit <n>       只扫前 n 个文件（冒烟用）',
          '',
          '本命令只读源码，不改任何文件。生成的 report.jsonl 交给',
          '`bun run comments:apply` 才是唯一会写源码的一步（且默认 dry-run）。',
        ].join('\n'),
      )
      process.exit(0)
    }
    if (arg === '--out-dir') options.outDir = path.resolve(argv[(index += 1)])
    else if (arg === '--versions') options.versions = argv[(index += 1)]
    else if (arg === '--only') options.only.push(argv[(index += 1)])
    else if (arg === '--limit') options.limit = Number(argv[(index += 1)])
    else throw new Error(`未知参数：${arg}（--help 查看用法）`)
  }
  return options
}

function listFiles(options) {
  const raw = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, maxBuffer: 256 * 1024 * 1024 })
  const untracked = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024,
  })
  const files = `${raw.toString('utf8')}\0${untracked.toString('utf8')}`
    .split('\0')
    .filter(Boolean)
    .filter((file) => SOURCE_EXT.has(path.extname(file)))
    .filter((file) => !EXCLUDE_PATTERNS.some((pattern) => pattern.test(file)))
    .filter((file) => existsSync(path.join(REPO_ROOT, file)))
    .filter((file) => options.only.length === 0 || options.only.some((prefix) => file.startsWith(prefix)))
    .sort()
  return options.limit > 0 ? files.slice(0, options.limit) : files
}

function isGenerated(source) {
  const head = source.slice(0, 2000)
  return GENERATED_MARKERS.some((pattern) => pattern.test(head))
}

function hashOf(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function runPythonExtractor(pyFiles, workDir) {
  if (pyFiles.length === 0) return []
  const listPath = path.join(workDir, '.py-files.txt')
  const outPath = path.join(workDir, '.py-comments.jsonl')
  writeFileSync(listPath, `${pyFiles.join('\n')}\n`)
  const result = spawnSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'ops/lib/py.mjs'),
      path.join(REPO_ROOT, 'ops/checks/comments/audit_comments.py'),
      '--files',
      listPath,
      '--out',
      outPath,
    ],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  )
  if (result.status !== 0) throw new Error(`Python 抽取端退出码 ${result.status}`)
  const lines = readFileSync(outPath, 'utf8').split('\n').filter(Boolean)
  // 中间产物只在本次运行里有意义，留在报告目录会变成仓库里的垃圾文件。
  rmSync(listPath, { force: true })
  rmSync(outPath, { force: true })
  return lines.map((line) => JSON.parse(line))
}

/** 相邻且同标记的整行注释合成一块：分段读和整段读给的结论可能不同。 */
function mergeBlocks(items) {
  const sorted = [...items].sort((a, b) => a.startLine - b.startLine || a.startCol - b.startCol)
  const merged = []
  for (const item of sorted) {
    const prev = merged[merged.length - 1]
    const canMerge =
      prev &&
      MERGEABLE_KINDS.has(prev.kind) &&
      MERGEABLE_KINDS.has(item.kind) &&
      prev.placement === 'own-line' &&
      item.placement === 'own-line' &&
      prev.marker === item.marker &&
      prev.scope === item.scope &&
      item.startLine === prev.endLine + 1
    if (canMerge) {
      prev.endLine = item.endLine
      prev.text = `${prev.text}\n${item.text}`
      prev.logical = `${prev.logical}\n${item.logical}`
      continue
    }
    merged.push({ ...item })
  }
  return merged
}

function collect(itemsByFile, metaByFile, options) {
  const results = []
  const fileStats = []
  for (const [file, rawItems] of itemsByFile) {
    const meta = metaByFile.get(file)
    const source = readFileSync(path.join(REPO_ROOT, file), 'utf8')
    const lines = source.split('\n')
    const area = areaOf(file)
    const seen = new Set()
    const items = mergeBlocks(rawItems).map((item, index) => ({
      ...item,
      area,
      id: `${file}#${item.startLine}-${item.endLine}-${index}`,
    }))
    let candidates = 0
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      const classified = classifyItem(item, {
        lines,
        versions: options.versions,
        file,
        source,
        firstCodeLine: meta?.firstCodeLine ?? 0,
        usesDoc: Boolean(meta?.usesDoc),
      })
      classified.area = area
      classified.fileHash = hashOf(source)
      if (classified.action !== 'keep') candidates += 1
      results.push(classified)
    }
    fileStats.push({
      file,
      area,
      lang: meta?.lang ?? path.extname(file).slice(1),
      items: items.length,
      candidates,
      parseError: Boolean(meta?.parseError),
      generated: isGenerated(source),
      firstCodeLine: meta?.firstCodeLine ?? 0,
    })
  }
  return { results, fileStats }
}

const ACTION_ORDER = ['delete', 'rewrite', 'review', 'keep']

function table(rows, headers) {
  const head = `| ${headers.join(' | ')} |`
  const sep = `| ${headers.map(() => '---').join(' | ')} |`
  return [head, sep, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n')
}

function clip(text, max = 180) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function inline(text) {
  return `\`${text.replace(/`/g, 'ˋ')}\``
}

function buildSummary({ results, fileStats, options, head }) {
  const candidates = results.filter((item) => item.action !== 'keep')
  const areas = [...new Set(fileStats.map((stat) => stat.area))].sort()
  const catRows = areas.map((area) => {
    const items = results.filter((item) => item.area === area)
    const files = fileStats.filter((stat) => stat.area === area)
    const pick = (predicate) => items.filter(predicate).length
    return [
      area,
      files.length,
      items.length,
      pick((item) => item.category === 'version' || item.category === 'mixed'),
      pick((item) => item.category === 'history'),
      pick((item) => item.category === 'restatement'),
      pick((item) => item.category === 'module-header'),
      pick((item) => item.action !== 'keep'),
    ]
  })

  const pairs = new Map()
  for (const item of candidates) {
    const key = `${item.category}:${item.action}`
    pairs.set(key, (pairs.get(key) ?? 0) + 1)
  }
  const pairRows = [...pairs.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => {
      const [category, action] = key.split(':')
      return [
        category,
        action,
        count,
        category === 'version' || (category === 'mixed' && action === 'rewrite') ? '默认批准' : '待确认',
      ]
    })

  const topFiles = [...fileStats]
    .filter((stat) => stat.candidates > 0)
    .sort((a, b) => b.candidates - a.candidates)
    .slice(0, 30)
    .map((stat) => [inline(stat.file), stat.candidates, stat.items])

  const samples = candidates
    .filter((item) => item.confidence === 'high')
    .slice(0, 24)
    .map((item, index) => {
      const lines = [`### ${index + 1}. ${inline(`${item.file}:${item.startLine}`)}`, '']
      lines.push(`- 类别：${item.category} / 动作：${item.action} / 置信：${item.confidence}`)
      lines.push(`- 原文：${inline(clip(item.text, 260))}`)
      if (item.proposed) lines.push(`- 建议：${inline(clip(item.proposed, 260))}`)
      return lines.join('\n')
    })

  const protectedCount = results.filter((item) => item.protected).length
  const docCount = results.filter((item) => item.category === 'api-doc').length
  const fieldCount = results.filter((item) => item.category === 'field-doc').length
  const directiveCount = results.filter((item) => item.category === 'directive').length

  return [
    '# 注释审计报告',
    '',
    `- 基线提交：\`${head}\``,
    `- 扫描文件：${fileStats.length}（Python ${fileStats.filter((s) => s.lang === 'python').length}、TS/JS ${fileStats.filter((s) => s.lang === 'ts' || s.lang === 'js').length}、Vue ${fileStats.filter((s) => s.lang === 'vue').length}、CSS ${fileStats.filter((s) => s.lang === 'css').length}）`,
    `- 注释条目：${results.length}（保留 ${results.length - candidates.length}，候选 ${candidates.length}）`,
    `- 版本号模式：\`${options.versions}\``,
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '## 按区域',
    '',
    table(catRows, ['区域', '文件', '条目', '版本类', '历史类', '复述类', '模块头', '候选']),
    '',
    '## 候选：类别 × 建议动作',
    '',
    table(pairRows, ['类别', '动作', '条数', '批准状态']),
    '',
    '## 受保护条目',
    '',
    `- 指令类（\`@ts-expect-error\` / \`noqa\` / \`fmt:\` / pragma）${directiveCount}`,
    `- 接口与公共 API 文档串 ${docCount}`,
    `- 字段注释 \`#:\` ${fieldCount}`,
    `- 合计 ${protectedCount}`,
    '',
    '## 候选最多的文件',
    '',
    table(topFiles, ['文件', '候选', '条目']),
    '',
    '## 代表样本（高置信）',
    '',
    samples.length > 0 ? samples.join('\n\n') : '_无高置信候选_',
    '',
    '## 解析异常',
    '',
    ...(fileStats.filter((stat) => stat.parseError).length === 0
      ? ['_无_']
      : fileStats.filter((stat) => stat.parseError).map((stat) => `- ${inline(stat.file)}`)),
    '',
  ].join('\n')
}

function buildReview(results, fileStats, options) {
  const byArea = new Map()
  for (const item of results) {
    if (item.action === 'keep') continue
    if (!byArea.has(item.area)) byArea.set(item.area, [])
    byArea.get(item.area).push(item)
  }
  const docs = new Map()
  for (const [area, items] of byArea) {
    const grouped = new Map()
    for (const item of items) {
      if (!grouped.has(item.file)) grouped.set(item.file, [])
      grouped.get(item.file).push(item)
    }
    const body = [`# ${area} 注释清单`, '', `文件 ${grouped.size} 个，候选 ${items.length} 条。`, '']
    for (const [file, list] of [...grouped.entries()].sort()) {
      body.push(`## ${inline(file)}`, '')
      for (const item of list.sort((a, b) => a.startLine - b.startLine)) {
        body.push(
          `- L${item.startLine}-L${item.endLine} [${item.category}/${item.action} ${item.confidence}] ${item.reason}`,
        )
        body.push(`  - 原文：${inline(clip(item.text, 200))}`)
        if (item.proposed) body.push(`  - 建议：${inline(clip(item.proposed, 200))}`)
      }
      body.push('')
    }
    docs.set(area, body.join('\n'))
  }
  return docs
}

function buildApprovals(results, options, head) {
  const pairs = new Set()
  for (const item of results) {
    if (item.action === 'keep') continue
    pairs.add(`${item.category}\u0000${item.action}`)
  }
  const rules = [...pairs]
    .map((key) => key.split('\u0000'))
    .sort((a, b) => a[0].localeCompare(b[0]) || ACTION_ORDER.indexOf(a[1]) - ACTION_ORDER.indexOf(b[1]))
    .map(([category, action]) => ({
      category,
      action,
      approved: action !== 'review',
    }))
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    head,
    versionPattern: options.versions,
    rules,
    deleteMixedHistory: false,
    excludeAreas: [],
    excludeFiles: [],
    includeFiles: [],
    itemOverrides: {},
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT }).toString().trim()
  const files = listFiles(options)
  mkdirSync(options.outDir, { recursive: true })

  const pyFiles = files.filter((file) => file.endsWith('.py'))
  const extracted = runPythonExtractor(pyFiles, options.outDir)

  const itemsByFile = new Map()
  const metaByFile = new Map()
  for (const entry of extracted) {
    if (entry.__file) {
      metaByFile.set(entry.__file, entry)
      continue
    }
    if (!itemsByFile.has(entry.file)) itemsByFile.set(entry.file, [])
    itemsByFile.get(entry.file).push(entry)
  }
  for (const file of pyFiles) {
    if (!itemsByFile.has(file)) itemsByFile.set(file, [])
  }

  for (const file of files) {
    if (file.endsWith('.py')) continue
    const source = readFileSync(path.join(REPO_ROOT, file), 'utf8')
    const extension = path.extname(file)
    const result = file.endsWith('.vue')
      ? extractVue(file, source)
      : extension === '.css'
        ? extractCss(file, source)
        : extractScript(file, source, SOURCE_EXT.get(extension))
    itemsByFile.set(file, result.items)
    metaByFile.set(file, result.meta)
  }

  const { results, fileStats } = collect(itemsByFile, metaByFile, options)

  const candidatesOnly = results.filter((item) => item.action !== 'keep')
  writeFileSync(
    path.join(options.outDir, 'report.jsonl'),
    `${candidatesOnly.map((item) => JSON.stringify(item)).join('\n')}\n`,
  )
  writeFileSync(
    path.join(options.outDir, 'inventory.json'),
    `${JSON.stringify(
      {
        files: fileStats.length,
        items: results.length,
        candidates: candidatesOnly.length,
        byCategory: results.reduce((acc, item) => {
          const key = `${item.category}/${item.action}`
          acc[key] = (acc[key] ?? 0) + 1
          return acc
        }, {}),
        fileStats,
      },
      null,
      2,
    )}\n`,
  )
  writeFileSync(path.join(options.outDir, 'SUMMARY.md'), buildSummary({ results, fileStats, options, head }))
  writeFileSync(
    path.join(options.outDir, 'approvals.json'),
    `${JSON.stringify(buildApprovals(results, options, head), null, 2)}\n`,
  )
  const reviewDir = path.join(options.outDir, 'review')
  mkdirSync(reviewDir, { recursive: true })
  for (const [area, markdown] of buildReview(results, fileStats, options)) {
    writeFileSync(path.join(reviewDir, `${area}.md`), markdown)
  }
  writeFileSync(
    path.join(options.outDir, 'manifest.json'),
    `${JSON.stringify({ head, files: fileStats.length, items: results.length, generatedAt: new Date().toISOString(), options }, null, 2)}\n`,
  )

  const candidates = results.filter((item) => item.action !== 'keep')
  console.log(`[audit] files=${fileStats.length} items=${results.length} candidates=${candidates.length}`)
  console.log(`[audit] out=${options.outDir}`)
}

main()
