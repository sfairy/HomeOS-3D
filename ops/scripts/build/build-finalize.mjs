#!/usr/bin/env node
/**
 * 前端产物统一收尾脚本。
 *
 * 顺序固定：minify-dist-assets → resource-version → precompress-static → frontend-integrity。
 * 根 `build:frontend`（--target all）与 `homeos` / `homeos-store` 独立构建（--target app|store）
 * 共用同一份实现，避免某条路径漏跑收尾或重复计算商店资源版本。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../../shared/repo.mjs'

const TARGETS = {
  app: { dir: 'dist/homeos/frontend' },
  store: { dir: 'dist/homeos-store/frontend' },
}

function parseArgs(argv) {
  let target = null
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--target') {
      const value = argv[(index += 1)]
      if (!value || !['app', 'store', 'all'].includes(value)) {
        console.error('--target 需要 app / store / all')
        process.exit(2)
      }
      target = value
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node ops/scripts/build/build-finalize.mjs --target app|store|all')
      process.exit(0)
    } else {
      console.error(`未知参数：${arg}`)
      process.exit(2)
    }
  }
  if (!target) {
    console.error('缺少 --target app|store|all')
    process.exit(2)
  }
  return target
}

const target = parseArgs(process.argv.slice(2))
const names = target === 'all' ? ['app', 'store'] : [target]

function runScript(script, args) {
  const result = spawnSync(process.execPath, [path.join(REPO_ROOT, 'ops/scripts/build', script), ...args], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: process.env,
  })
  if (result.error) {
    console.error(`[build-finalize] 无法执行 ${script}：${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

for (const name of names) {
  const { dir } = TARGETS[name]
  const absDir = path.join(REPO_ROOT, dir)
  runScript('minify-dist-assets.mjs', ['--dir', dir])
  runScript('resource-version.mjs', ['--target', name])
  runScript('precompress-static.mjs', ['--dir', dir])
  runScript('frontend-integrity.mjs', ['--dir', absDir])
}
