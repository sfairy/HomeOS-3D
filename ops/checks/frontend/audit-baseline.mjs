#!/usr/bin/env node
/**
 * 审计基线快照：跑完三个审计器，把各自的 meta 汇总成一份 `baseline.json`。
 *
 * 用途只有一个：Phase 4/5 的优化要能拿出**前后对比**。没有基线，所谓「CSS 变小了」
 * 就只是感觉。这里固定记录体积、请求面、问题计数三类数字。
 *
 * 用法：
 *   node ops/checks/frontend/audit-baseline.mjs            # 采集
 *   node ops/checks/frontend/audit-baseline.mjs --diff     # 与上一次基线对比
 *
 * 注意：`docs/` 在 .gitignore 里，基线产物不入库；换机器需要重新采集一次。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, reportDir } from './audit-lib.mjs'

const AUDITS = ['style-audit', 'layout-audit', 'perf-audit', 'geometry-audit']
const diffMode = process.argv.includes('--diff')

if (!diffMode) {
  for (const name of AUDITS) {
    const result = spawnSync(process.execPath, [join(ROOT, 'ops/checks/frontend', `${name}.mjs`), '--json'], {
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (result.status !== 0) {
      console.error(`${name} 执行失败`)
      process.exit(1)
    }
  }
}

const dir = reportDir()
const baselinePath = join(dir, 'baseline.json')
const snapshot = { capturedAt: new Date().toISOString(), audits: {}, cssBytes: {} }

for (const name of AUDITS) {
  const file = join(dir, `${name}.json`)
  if (!existsSync(file)) {
    console.error(`缺少 ${name}.json，先跑一次 audit:frontend`)
    process.exit(1)
  }
  const report = JSON.parse(readFileSync(file, 'utf8'))
  snapshot.audits[name] = { summary: report.summary, meta: report.meta }
}

// 构建产物里的 CSS 体积：只在 dist 存在时记（干净检出不会有）。
const distCss = join(ROOT, 'dist/homeos/frontend/static/assets')
if (existsSync(distCss)) {
  for (const file of readdirSync(distCss)) {
    if (!file.endsWith('.css')) continue
    snapshot.cssBytes[file] = readFileSync(join(distCss, file)).length
  }
  snapshot.cssTotalBytes = Object.values(snapshot.cssBytes).reduce((a, b) => a + b, 0)
}

if (!diffMode) {
  writeFileSync(baselinePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  console.log(`基线已写入 ${baselinePath}`)
  console.log(
    `  CSS 产物：${Object.keys(snapshot.cssBytes).length} 个 / ${Math.round((snapshot.cssTotalBytes ?? 0) / 1024)} KB`,
  )
  for (const [name, entry] of Object.entries(snapshot.audits)) {
    console.log(
      `  ${name}: P0 ${entry.summary.bySeverity.P0} / P1 ${entry.summary.bySeverity.P1} / P2 ${entry.summary.bySeverity.P2}`,
    )
  }
  process.exit(0)
}

// --diff：与已有基线逐项对比
if (!existsSync(baselinePath)) {
  console.error('没有可对比的基线，先跑一次不带 --diff 的采集')
  process.exit(1)
}
const previous = JSON.parse(readFileSync(baselinePath, 'utf8'))
const rows = []
for (const [name, entry] of Object.entries(snapshot.audits)) {
  const before = previous.audits?.[name]?.summary
  if (!before) continue
  for (const severity of ['P0', 'P1', 'P2']) {
    const now = entry.summary.bySeverity[severity]
    const was = before.bySeverity[severity]
    if (now === was) continue
    rows.push(`${name} ${severity}: ${was} → ${now} (${now - was > 0 ? '+' : ''}${now - was})`)
  }
}
if (snapshot.cssTotalBytes != null && previous.cssTotalBytes != null) {
  const delta = snapshot.cssTotalBytes - previous.cssTotalBytes
  rows.push(`CSS 总字节: ${previous.cssTotalBytes} → ${snapshot.cssTotalBytes} (${delta > 0 ? '+' : ''}${delta})`)
}
console.log(rows.length ? rows.join('\n') : '与基线一致')
