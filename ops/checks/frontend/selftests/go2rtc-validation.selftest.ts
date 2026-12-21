#!/usr/bin/env bun
/** go2rtc 地址校验前后端共享样例：前端预校验必须与后端白名单判定接受/拒绝同一批输入。 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../../../shared/repo.mjs'
import { validateGo2rtcUrl } from '../../../../homeos/frontend/src/studio/platform/go2rtc-url.ts'

const samplesPath = path.join(REPO_ROOT, 'ops/contracts/go2rtc_samples.json')
const samples = JSON.parse(fs.readFileSync(samplesPath, 'utf8')) as { valid: string[]; invalid: string[] }

const failures: string[] = []
for (const value of samples.valid) {
  try {
    validateGo2rtcUrl(value)
  } catch (error) {
    failures.push(
      `应放行但被拒绝：${JSON.stringify(value)}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
}
for (const value of samples.invalid) {
  try {
    validateGo2rtcUrl(value)
    failures.push(`应拒绝但被放行：${JSON.stringify(value)}`)
  } catch {
    // 预期抛错
  }
}

if (failures.length) {
  console.error('go2rtc 校验样例不一致：')
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
console.log(`go2rtc 校验样例一致（有效 ${samples.valid.length} 条 / 无效 ${samples.invalid.length} 条）。`)
