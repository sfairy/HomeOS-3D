#!/usr/bin/env node
/**
 * 按审计报告与 approvals.json 应用注释清理。
 *
 * 三步里最后一步（前两步见 `audit-comments.mjs` 的头部注释）。默认 dry-run：
 * 只有在显式 `--write` 时才落盘。每个文件在改动前校验报告记录的哈希，报告生成后
 * 源码又被改过就跳过该文件 —— 报告里的行号一旦漂移，按行号删除会删错内容。
 *
 * `--audit-dir` 可以一次性指定当次审计目录（报告与批准清单都在里面）；
 * 不给时按**当天**日期派生，与 `audit-comments.mjs` 的默认输出同源。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

/**
 * 默认审计目录：与 `audit-comments.mjs` 的 `defaultOutDir()` 保持同一派生规则。
 *
 * 两处曾经都写死 `comment-audit-2026-11-29`（那一次审计的日期），于是第二次审计
 * 必须手动给 `--report` / `--approvals` 才能对上新报告。改成按日期派生后，
 * 「今天跑的审计」和「今天应用的清理」默认就对得上。
 */
function defaultAuditDir() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const dateStamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return path.join(REPO_ROOT, 'docs/analysis', `comment-audit-${dateStamp}`)
}

function parseArgs(argv) {
  const auditDir = (() => {
    const index = argv.indexOf('--audit-dir')
    return index === -1 ? defaultAuditDir() : path.resolve(argv[index + 1])
  })()
  const options = {
    report: path.join(auditDir, 'report.jsonl'),
    approvals: path.join(auditDir, 'approvals.json'),
    write: false,
    areas: [],
    categories: [],
    limit: 0,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法：bun run comments:apply [选项]',
          '',
          '  --audit-dir <dir>  一次指定当次审计目录（含 report.jsonl 与 approvals.json）',
          '  --report <file>    单独指定报告（覆盖 --audit-dir 的推导）',
          '  --approvals <file> 单独指定批准清单',
          '  --area <area>      只处理某个区域，可重复',
          '  --category <cat>   只处理某类注释，可重复',
          '  --limit <n>        最多处理 n 项（冒烟用）',
          '  --write            真正落盘（默认 dry-run，只打印汇总）',
          '',
          '默认按今天日期推导审计目录，与 `comments:audit` 的输出同源。',
        ].join('\n'),
      )
      process.exit(0)
    }
    if (arg === '--write') options.write = true
    else if (arg === '--audit-dir') index += 1
    else if (arg === '--report') options.report = path.resolve(argv[(index += 1)])
    else if (arg === '--approvals') options.approvals = path.resolve(argv[(index += 1)])
    else if (arg === '--area') options.areas.push(argv[(index += 1)])
    else if (arg === '--category') options.categories.push(argv[(index += 1)])
    else if (arg === '--limit') options.limit = Number(argv[(index += 1)])
    else throw new Error(`未知参数：${arg}（--help 查看用法）`)
  }
  return options
}

function hashOf(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function ruleIndex(approvals) {
  const map = new Map()
  for (const rule of approvals.rules ?? []) map.set(`${rule.category}\u0000${rule.action}`, Boolean(rule.approved))
  return map
}

/** 只有 delete 与带 proposed 的 rewrite 可执行；review 必须由人给出 override。 */
function decide(item, approvals, rules) {
  const override = approvals.itemOverrides?.[item.id]
  if (override === 'reject') return null
  if (override === 'approve') return { action: item.action, proposed: item.proposed, proposedKind: item.proposedKind }
  if (override && typeof override === 'object') {
    return {
      action: override.action,
      proposed: override.proposed ?? item.proposed,
      proposedKind: override.proposedKind ?? item.proposedKind,
    }
  }
  if (approvals.excludeAreas?.includes(item.area)) return null
  if (approvals.excludeFiles?.includes(item.file)) return null
  if ((approvals.includeFiles?.length ?? 0) > 0 && !approvals.includeFiles.includes(item.file)) return null
  if (rules.get(`${item.category}\u0000${item.action}`) !== true) {
    // 总闸：把「历史叙述 + 约束」这类混合注释整条删掉（默认关闭，需显式打开）。
    // 字段注释 `#:` 不在此列：它承载字段语义，删掉等于把文档变成裸代码。
    if (approvals.deleteMixedHistory === true && item.category === 'history' && item.kind !== 'field-doc') {
      return { action: 'delete', proposed: null, proposedKind: null }
    }
    return null
  }
  return { action: item.action, proposed: item.proposed, proposedKind: item.proposedKind }
}

function renderDocstring(original, text) {
  const trimmed = original.trimStart()
  const quote = trimmed.startsWith("'''") ? "'''" : '"""'
  return `${quote}${text}${quote}`
}

function collapseAround(lines, index, maxBlank) {
  // 删掉文件头注释后会留下开头的空行：文件不该以空行开始，这里直接清掉。
  if (index === 0) {
    while (lines.length > 0 && lines[0] === '') lines.shift()
    return
  }
  let start = Math.min(index, lines.length)
  while (start > 0 && lines[start - 1] === '') start -= 1
  let end = Math.min(index, lines.length)
  while (end < lines.length && lines[end] === '') end += 1
  const run = end - start
  if (run > maxBlank) lines.splice(start + maxBlank, run - maxBlank)
}

function indentOf(line) {
  const match = line.match(/^\s*/)
  return match ? match[0] : ''
}

/** 文档串后面是否还有同层语句；后一行缩进没有变浅，说明它后面还有语句。 */
function isSoleStatement(lines, start, count, indent) {
  for (let index = start + count; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim()) continue
    return indentOf(line).length < indent.length
  }
  return true
}

function applyFile(file, entries, content) {
  const lines = content.split('\n')
  const maxBlank = file.endsWith('.py') ? 2 : 1
  const applied = []
  const ordered = [...entries].sort((a, b) => b.startLine - a.startLine)
  for (const entry of ordered) {
    const start = entry.startLine - 1
    const count = entry.endLine - entry.startLine + 1
    if (start < 0 || start + count > lines.length) {
      applied.push({ id: entry.id, status: 'out-of-range' })
      continue
    }
    // 行尾注释只占一行的一截：直接整行替换会把 `?` 这类前置代码一起吃掉。
    if (entry.placement === 'trailing' && count === 1 && Number.isInteger(entry.startCol)) {
      const original = lines[start]
      const code = original.slice(0, entry.startCol)
      if (entry.action === 'delete') {
        lines[start] = code.trimEnd()
        applied.push({ id: entry.id, status: 'deleted' })
        continue
      }
      lines[start] = code + entry.proposed
      applied.push({ id: entry.id, status: 'rewritten' })
      continue
    }
    const indent = indentOf(lines[start])
    if (entry.action === 'delete') {
      // 函数体里只有文档串一条语句时不能删：删完会留下空函数体，语法直接坏掉。
      if (entry.kind === 'docstring' && isSoleStatement(lines, start, count, indent)) {
        applied.push({ id: entry.id, status: 'keep-sole-docstring' })
        continue
      }
      lines.splice(start, count)
      collapseAround(lines, start, maxBlank)
      applied.push({ id: entry.id, status: 'deleted' })
      continue
    }
    if (!entry.proposed) {
      applied.push({ id: entry.id, status: 'no-proposal' })
      continue
    }
    const replacement =
      entry.proposedKind === 'docstring'
        ? `${indent}${renderDocstring(lines[start], entry.proposed)}`
        : entry.proposed
            .split('\n')
            .map((line) => (line ? indent + line : line))
            .join('\n')
    lines.splice(start, count, ...replacement.split('\n'))
    applied.push({ id: entry.id, status: 'rewritten' })
  }
  return { content: lines.join('\n'), applied }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const approvals = JSON.parse(readFileSync(options.approvals, 'utf8'))
  const rules = ruleIndex(approvals)
  const items = readFileSync(options.report, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

  const selected = items.filter(
    (item) =>
      (options.areas.length === 0 || options.areas.includes(item.area)) &&
      (options.categories.length === 0 || options.categories.includes(item.category)),
  )

  const byFile = new Map()
  for (const item of selected) {
    const decision = decide(item, approvals, rules)
    if (!decision) continue
    if (decision.action !== 'delete' && !decision.proposed) continue
    if (!byFile.has(item.file)) byFile.set(item.file, [])
    byFile.get(item.file).push({ ...item, ...decision })
  }

  let filesChanged = 0
  let edits = 0
  let skipped = 0
  const log = []
  const report = []
  for (const [file, entries] of byFile) {
    const absolute = path.join(REPO_ROOT, file)
    if (!existsSync(absolute)) {
      log.push(`skip(missing) ${file}`)
      skipped += entries.length
      continue
    }
    const content = readFileSync(absolute, 'utf8')
    const expected = entries[0].fileHash
    if (expected && hashOf(content) !== expected) {
      log.push(`skip(hash) ${file}`)
      skipped += entries.length
      continue
    }
    const result = applyFile(file, entries, content)
    const changed = result.applied.filter((entry) => entry.status === 'deleted' || entry.status === 'rewritten')
    for (const entry of result.applied) report.push({ file, ...entry })
    if (changed.length === 0) continue
    filesChanged += 1
    edits += changed.length
    if (options.write) writeFileSync(absolute, result.content)
  }

  const summary = {
    dryRun: !options.write,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT }).toString().trim(),
    filesChanged,
    edits,
    skipped,
    generatedAt: new Date().toISOString(),
  }
  if (options.write) {
    // 落到**本次**审计目录（`--audit-dir` 或按日期派生），不是硬编码的那一次。
    writeFileSync(
      path.join(path.dirname(options.report), 'apply-report.json'),
      `${JSON.stringify({ summary, log, report }, null, 2)}\n`,
    )
  }
  console.log(JSON.stringify(summary, null, 2))
  for (const line of log.slice(0, 40)) console.log(line)
}

main()
