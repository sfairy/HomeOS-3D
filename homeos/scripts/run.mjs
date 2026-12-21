/** homeos 项目任务入口：收敛 shared / typecheck / build。 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { REPO_ROOT } from '../../ops/shared/repo.mjs'

const task = String(process.argv[2] || '').trim()

/** `@homeos/shared` 契约包已上移到 monorepo 根（`packages/shared`），不再是 `homeos/` 的一部分：它的 build / lint / typecheck 调度归**根 package.json**，这里只委托（cwd 取仓库根）。 */
const MONOREPO_ROOT_CWD = '.'

/** 嵌套 spawn 时手动补齐各层 `node_modules/.bin`，避免在精简环境（PATH 未由外层 bun 注入）下找不到 vite/tsc。 */
const BIN_DIRS = [
  path.join(REPO_ROOT, 'homeos/frontend/node_modules/.bin'),
  path.join(REPO_ROOT, 'homeos/node_modules/.bin'),
  path.join(REPO_ROOT, 'node_modules/.bin'),
]

function childEnv() {
  const separator = path.delimiter
  const currentPath = process.env.PATH || ''
  const pathEntries = currentPath.split(separator).filter(Boolean)
  const missingBins = BIN_DIRS.filter((dir) => !pathEntries.includes(dir))
  return missingBins.length
    ? { ...process.env, PATH: [...missingBins, currentPath].filter(Boolean).join(separator) }
    : process.env
}

function run(command, args, cwd = REPO_ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: childEnv(),
  })
  // `status === null` 只有一种情况：进程压根没起来（ENOENT，工具链缺失）。现在把真实原因（哪个命令、什么错误）打出来，失败必须有名有姓。
  if (result.error || result.status === null) {
    const why = result.error ? `${result.error.code ?? ''} ${result.error.message}`.trim() : '被信号中断'
    console.error(`[run] 无法执行：${command} ${args.join(' ')}（cwd=${cwd}）`)
    console.error(`[run] 原因：${why}`)
    if (/python|\.venv/.test(command)) {
      console.error('[run] 缺少 Python 工具链：先在仓库根跑 `bun run dev:prepare` 建共享 venv `.venv-store`。')
    }
    process.exit(result.status ?? 1)
  }
  if (result.status !== 0) process.exit(result.status)
}

function bunRun(script, cwd) {
  run('bun', ['run', script], path.join(REPO_ROOT, cwd))
}

/** Python 静态检查入口已在 a70ed33d 随自定义门禁体系一起拆除（CI 只留语言级检查），这里不再保留 `typecheck:py` 空转壳：它只打印一句「已跳过」就返回 0，看日志的人却会以为 Python 侧已经检查过了 —— 比没有这条命令更危险。 */
function shared() {
  bunRun('build:shared', MONOREPO_ROOT_CWD)
}

function prep() {
  if (process.env.HOMEOS_PREP_DONE === '1') return
  shared()
  process.env.HOMEOS_PREP_DONE = '1'
}

const tasks = {
  shared,
  prep,
  typecheck() {
    prep()
    bunRun('typecheck:shared', MONOREPO_ROOT_CWD)
    bunRun('typecheck', 'homeos/frontend')
  },
  'build:frontend'() {
    bunRun('build', 'homeos/frontend')
  },
  build() {
    prep()
    bunRun('build', 'homeos/frontend')
  },
}

if (!tasks[task]) {
  console.error(`用法: bun scripts/run.mjs <${Object.keys(tasks).join('|')}>`)
  process.exit(1)
}

tasks[task]()
