#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

import { pythonCandidates, resolvePython } from './python.mjs'
import { REPO_ROOT } from './repo.mjs'

const args = process.argv.slice(2)
if (args.includes('--which')) {
  const python = resolvePython()
  if (!python) {
    console.error('找不到 Python 解释器。')
    process.exit(127)
  }
  console.log(python)
  process.exit(0)
}

if (args.length === 0) {
  console.error('用法：node ops/shared/py.mjs <script.py| -m module> [args...]')
  process.exit(2)
}

const python = resolvePython()
if (!python) {
  console.error('[py] 找不到 Python 解释器。')
  console.error(`[py] 试过：${pythonCandidates().join('、')}`)
  console.error('[py] 修法：在仓库根跑 `bun run dev:prepare` 建共享 venv `.venv-store`，')
  console.error('[py]       或用 HOMEOS_PYTHON=/path/to/python 指定解释器。')
  process.exit(127)
}

/** 注入 PYTHONPATH：仓库根 + packages（shared_python）+ ops + 各 checks 子目录。脚本统一经本入口运行，避免每个脚本各写 sys.path.insert 造成重复样板。 */
function pythonPath() {
  const dirs = [
    REPO_ROOT,
    path.join(REPO_ROOT, 'packages'),
    path.join(REPO_ROOT, 'ops'),
    path.join(REPO_ROOT, 'ops', 'checks'),
    ...['selftests', 'contract', 'architecture', 'frontend', 'live'].map((name) =>
      path.join(REPO_ROOT, 'ops', 'checks', name),
    ),
  ]
  const existing = process.env.PYTHONPATH
  return existing ? `${dirs.join(path.delimiter)}${path.delimiter}${existing}` : dirs.join(path.delimiter)
}

const result = spawnSync(python, args, {
  cwd: REPO_ROOT,
  stdio: 'inherit',
  env: { ...process.env, PYTHONPATH: pythonPath() },
})

// `status === null` 只有「进程压根没起来」一种情况：和「脚本自己退出 1」必须区分开，否则工具链缺失会伪装成门禁失败，排查方向完全不同（见 homeos/scripts/run.mjs 的同款处理）。
if (result.error || result.status === null) {
  const why = result.error ? `${result.error.code ?? ''} ${result.error.message}`.trim() : '被信号中断'
  console.error(`[py] 无法执行：${python} ${args.join(' ')}`)
  console.error(`[py] 原因：${why}`)
  process.exit(result.status ?? 1)
}

process.exit(result.status)
