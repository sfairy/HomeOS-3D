#!/usr/bin/env node
/** 前端行为自检统一入口：按文件名发现并并行运行本目录下的 `*.selftest.ts` 与往返/覆盖检查。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../../../shared/repo.mjs'

const HERE = import.meta.dirname
const CONCURRENCY = 4
const args = process.argv.slice(2)
const onlyIndex = args.indexOf('--only')
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null
const verbose = args.includes('--verbose')

const cases = fs
  .readdirSync(HERE)
  .filter(
    (file) => file.endsWith('.selftest.ts') || file.endsWith('-roundtrip.mjs') || file === 'material-coverage.mjs',
  )
  .filter((file) => !only || file.includes(only))
  .sort()
  .map((file) => ({
    name: file.replace(/\.selftest\.ts$/, '').replace(/\.mjs$/, ''),
    file: path.join(HERE, file),
    args: file === 'material-coverage.mjs' ? ['--check'] : [],
  }))

if (!cases.length) {
  console.error('没有匹配的前端自检文件。')
  process.exit(1)
}

function runCase(item) {
  return new Promise((resolve) => {
    const child = spawn('bun', [item.file, ...item.args], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    child.on('error', (error) => {
      resolve({ ...item, ok: false, output: `${output}无法启动 bun：${error.message}` })
    })
    child.on('close', (code, signal) => {
      const ok = code === 0 && !signal
      resolve({ ...item, ok, output, detail: signal ? `signal ${signal}` : `exit ${code}` })
    })
  })
}

const results = new Array(cases.length)
let next = 0
async function worker() {
  while (next < cases.length) {
    const index = next
    next += 1
    results[index] = await runCase(cases[index])
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cases.length) }, worker))

const failed = results.filter((result) => !result.ok)
for (const result of results) {
  const lastLine = result.output.trim().split('\n').filter(Boolean).at(-1) ?? ''
  if (result.ok) {
    console.log(`  ✓ ${result.name}${verbose && lastLine ? ` —— ${lastLine}` : ''}`)
  } else {
    console.error(`  ✗ ${result.name}（${result.detail}）`)
    if (result.output.trim()) {
      for (const line of result.output.trim().split('\n')) console.error(`      ${line}`)
    }
  }
}

if (failed.length) {
  console.error(
    `\n前端自检失败：${failed.length}/${results.length} 项（${failed.map((item) => item.name).join('、')}）`,
  )
  process.exit(1)
}
console.log(`\n前端自检通过：${results.length} 项`)
