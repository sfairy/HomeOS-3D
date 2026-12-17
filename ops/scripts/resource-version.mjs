#!/usr/bin/env node
/**
 * 生成 / 校验构建期资源版本清单（resource-version.json）。
 *
 * 构建链顺序：vite build → minify-dist-assets → resource-version → precompress-static → frontend-integrity。
 * 必须是「内容最终定稿后」再算逐文件哈希，否则压缩器改一个字节就会让 `?v=` 与文件内容错位。
 *
 * 主应用（`/static/**`）与商店（`/store-static/**`、`/fonts/**`）共用同一套逐文件内容哈希与
 * `<meta name="homeos-asset-hashes">` 注入，后端据此对带正确 `?v=` 的稳定 URL 下发 immutable。
 *
 * 用法：
 *   node ops/scripts/resource-version.mjs                       # 同时处理主应用与商店
 *   node ops/scripts/resource-version.mjs --target app|store|all
 *   node ops/scripts/resource-version.mjs --dir dist/homeos-store/frontend --target store
 *   node ops/scripts/resource-version.mjs --check               # 校验主应用与商店
 */
import path from 'node:path'

import { REPO_ROOT } from '../lib/repo.mjs'
import { checkResourceVersion, writeResourceVersion } from '../vite/resource-version.ts'

const TARGET_DIRS = {
  app: path.join(REPO_ROOT, 'dist', 'homeos', 'frontend'),
  store: path.join(REPO_ROOT, 'dist', 'homeos-store', 'frontend'),
}

const options = {
  target: null,
  dir: null,
  spaEntry: 'index.html',
  check: false,
}

const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--dir') {
    const value = argv[(index += 1)]
    if (!value) {
      process.stderr.write('--dir 需要一个路径参数\n')
      process.exit(2)
    }
    options.dir = path.resolve(REPO_ROOT, value)
  } else if (arg === '--target') {
    const value = argv[(index += 1)]
    if (!value || !['app', 'store', 'all'].includes(value)) {
      process.stderr.write('--target 需要 app / store / all\n')
      process.exit(2)
    }
    options.target = value
  } else if (arg === '--spa-entry') {
    const value = argv[(index += 1)]
    if (!value) {
      process.stderr.write('--spa-entry 需要一个路径参数\n')
      process.exit(2)
    }
    options.spaEntry = value
  } else if (arg === '--check') {
    options.check = true
  } else if (arg === '--help' || arg === '-h') {
    process.stdout.write(
      '用法：node ops/scripts/resource-version.mjs [--target app|store|all] [--dir <产物根>] [--spa-entry index.html] [--check]\n',
    )
    process.exit(0)
  } else {
    process.stderr.write(`未知参数：${arg}\n`)
    process.exit(2)
  }
}

/** 未显式给 --target 时：--dir 按路径推断（构建收尾只处理自己那棵树），否则两边一起。 */
function resolveTargets() {
  if (options.target === 'all') {
    if (options.dir) {
      process.stderr.write('--target all 不能与 --dir 同用\n')
      process.exit(2)
    }
    return ['app', 'store']
  }
  if (options.target) return [options.target]
  if (options.dir) return [options.dir.includes(`${path.sep}homeos-store${path.sep}`) ? 'store' : 'app']
  return ['app', 'store']
}

const targets = resolveTargets()

if (options.check) {
  let failed = false
  for (const target of targets) {
    const outDir = options.dir && targets.length === 1 ? options.dir : TARGET_DIRS[target]
    const result = checkResourceVersion({ outDir, spaEntry: options.spaEntry, target })
    if (!result.ok) {
      failed = true
      process.stderr.write(
        `资源版本清单校验失败（${target}）：\n${result.errors.map((item) => `  - ${item}`).join('\n')}\n`,
      )
    } else {
      process.stdout.write(`资源版本清单一致（${target}）。\n`)
    }
  }
  process.exit(failed ? 1 : 0)
}

for (const target of targets) {
  const outDir = options.dir && targets.length === 1 ? options.dir : TARGET_DIRS[target]
  await writeResourceVersion({ outDir, spaEntry: options.spaEntry, target })
  process.stdout.write(`已更新资源版本清单（${target}）：${path.join(outDir, 'resource-version.json')}\n`)
}
