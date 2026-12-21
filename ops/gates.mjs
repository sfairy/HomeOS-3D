#!/usr/bin/env node
/** 门禁编排器：执行清单 + 并发调度 + 分组输出，CI 与本地共用同一份清单。 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { isPortListening } from './shared/net.mjs'
import { REPO_ROOT } from './shared/repo.mjs'

const CONTEXT = process.env.HOMEOS_GATE_CONTEXT === 'ci' ? 'ci' : 'local'
const IS_CI = CONTEXT === 'ci'

/** compose-public.yml 临时产物：每次独立目录（防并发互相覆盖），进程退出清理。 */
const COMPOSE_PUBLIC_DIR = mkdtempSync(path.join(os.tmpdir(), 'homeos-gate-'))
const COMPOSE_PUBLIC_PATH = path.join(COMPOSE_PUBLIC_DIR, 'compose-public.yml')
const cleanupComposePublicDir = () => {
  rmSync(COMPOSE_PUBLIC_DIR, { recursive: true, force: true })
}
process.on('exit', cleanupComposePublicDir)
// Node 默认 SIGINT/SIGTERM 不跑 exit 钩子 —— Ctrl-C 会留 homeos-gate-* 残留目录。
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.on(signal, () => {
    cleanupComposePublicDir()
    process.exit(code)
  })
}

/** `bun run <script>`：门禁命令一律走 package.json，避免编排器里长出第二份实现。 */
const bun = (...args) => ({ cmd: 'bun', args })

/** 门禁清单：顺序即执行顺序（快而确定在前，构建类最后）。 */
const GATE_GROUPS = {
  static: [
    // types
    { name: 'typecheck', ...bun('run', 'typecheck'), serial: true },
    { name: 'typecheck:node', ...bun('run', 'typecheck:node') },
    // lint
    { name: 'lint:biome', ...bun('run', 'format:check') },
    // 固定路径样式产物是生成物、不入库：先按源码重建，后续 CSS/审计类检查才有文件可读
    { name: 'build:static-css', ...bun('run', 'build:static-css') },
    // CSS 语法用 esbuild（Biome 不认 Tailwind `@config` / Vue `:deep()`，会与真实产物脱节）
    { name: 'check:css-syntax', ...bun('run', 'check:css-syntax') },
    { name: 'lint:py', ...bun('run', 'lint:py') },
    // contract 入户场景静态资源：真源在 packages/shared/assets/scene/static，两个前端只是 sync 产物
    { name: 'check:scene', ...bun('run', 'check:scene') },
    // 手抄兜底件 scene-depth.js 与真源漂移会造成开发态/线上动效档位不一致
    { name: 'check:scene-depth-drift', ...bun('run', 'check:scene-depth-drift') },
    // runtime 文件名 = 公开 URL、shared exports、biome 分层守卫 —— 三者改名漂移不被 typecheck/lint 发现
    { name: 'check:contract-guards', ...bun('run', 'check:contract-guards'), skipExitCodes: [3] },
    // studio 依赖边界（根代码只能 import "@/studio"）+ 工程台账断言
    { name: 'check:studio-deps', ...bun('run', 'check:studio-deps') },
    { name: 'check:ledgers', ...bun('run', 'check:ledgers') },
    // 后端领域环检测：环会让导入顺序敏感，类型检查看不见；已知环登记理由，新增直接失败
    { name: 'check:import-cycles', ...bun('run', 'check:import-cycles') },
    // 目录结构守卫：深度上限 / 命名 / 同名冲突 / 旧路径残留 / 运行时公开 URL 清单
    { name: 'check:structure', ...bun('run', 'check:structure') },
    // 事件循环同步 IO 门禁：async def 内不得直接查库/读文件/同步 HTTP（含同文件同步助手传递调用）
    { name: 'check:backend-async-io', ...bun('run', 'check:backend-async-io') },
    // 已迁 EditorResources 的模块不得退回 document/window 注册 —— 跨路由存活泄漏 typecheck 看不见
    { name: 'check:lifecycle-listeners', ...bun('run', 'check:lifecycle-listeners') },
    // Vue PascalCase 未解析标签只打运行期 warning —— 组件改名漏改模板时 typecheck/lint 全绿
    { name: 'check:component-tags', ...bun('run', 'check:component-tags') },
    // 装饰素材库 bound 复位 + document 监听 dispose 解除
    { name: 'check:decoration-library', ...bun('run', 'check:decoration-library') },
    // artifact-versions.json 生成物必须一致 —— 改一处写进用户数据的数字不会有人发现
    { name: 'check:artifact-versions', ...bun('run', 'check:artifact-versions') },
    // embed 规则跨端真源 + TS/Python fixture 行为一致（静态资源扩展名/兜底重定向）
    { name: 'check:embed-rules', ...bun('run', 'check:embed-rules') },
    // HTTP 错误文案/正则双端真源生成物校验
    { name: 'check:http-messages', ...bun('run', 'check:http-messages') },
    // feature_codes.json 生成物必须一致 —— Python 内嵌目录 / 前端展示表漂移会让授权展示与后端判定对不上
    { name: 'check:feature-codes', ...bun('run', 'check:feature-codes') },
    // go2rtc 地址前后端共享样例：预校验与后端白名单接受/拒绝集合不能分叉
    { name: 'check:go2rtc-validation', ...bun('run', 'check:go2rtc-validation') },
    // EditorResources 释放契约（监听/定时器/帧回调/观察器/挂载节点）
    { name: 'check:editor-resources', ...bun('run', 'check:editor-resources') },
    // legacy-scope 泄漏基线 + 窗口语义断言（拆 bootEditor 闭包前必须钉住）
    { name: 'check:legacy-scope', ...bun('run', 'check:legacy-scope') },
    // boot/teardown.ts 显式回收的顺序与幂等
    { name: 'check:editor-teardown', ...bun('run', 'check:editor-teardown') },
    // Studio/Editor/Display 共享引导控制器：epoch / 并发挂载 / 失败回收 / 串行 teardown 链
    { name: 'check:boot-controller', ...bun('run', 'check:boot-controller') },
    // 派生 Worker 增量协议：投影裁剪 / 新增删除修改 / 失步 / deferSecondary
    { name: 'check:entity-derived', ...bun('run', 'check:entity-derived') },
    // WS delta 属性合并：纯状态复用引用 / 属性单遍拷贝 / 时间戳语义
    { name: 'check:entity-state-merge', ...bun('run', 'check:entity-state-merge') },
    // keep-alive 停用与标签页隐藏双暂停源互不覆盖
    { name: 'check:pausable-listener', ...bun('run', 'check:pausable-listener') },
    // JSON 叶子 diff：容器结构化等价比 JSON.stringify 快路，对拍旧实现
    { name: 'check:count-json-leaf-diff', ...bun('run', 'check:count-json-leaf-diff') },
    // 面板图片缓存：淘汰/移除/停止释放 src，effect loadedSources 有界
    { name: 'check:panel-image-cache', ...bun('run', 'check:panel-image-cache') },
    // 性能生命周期：可见性定时器 / 共享时钟 / client-log 防抖落盘 / 舞台 dispose 握手 / WebGL 释放
    { name: 'check:perf-lifecycle', ...bun('run', 'check:perf-lifecycle') },
    // 性能回归门禁：关键帧重滤镜/大阴影、常驻 will-change 等结构问题
    { name: 'check:perf-audit', ...bun('run', 'check:perf-audit') },
    // 材质链：审计快照/槽位契约/模型规格三份生成物必须与磁盘 GLB 一致
    { name: 'check:model-artifacts', ...bun('run', 'check:model-artifacts') },
    // 材质覆盖：主题槽覆盖率、角色表→主题映射同步（改角色忘同步时画面"选了没反应"）
    { name: 'check:material-coverage', ...bun('run', 'check:material-coverage') },
    // requirements.txt 指纹漂移时镜像里装的包与代码假设不一致
    { name: 'check:python-lock', ...bun('run', 'check:python-lock') },
    // 源码绝对 src. 导入在镜像里不存在
    { name: 'check:image-imports', ...bun('run', 'check:image-imports') },
    // 后端 emit 事件必须有订阅方（安防进入延时就是"事件发了没人接"的实例）
    { name: 'check:event-contract', ...bun('run', 'check:event-contract') },
    // 相机 frameSize/zoom 往返 + validate_camera 区间漂移（自动导图丢缩放就靠这条）
    { name: 'check:camera-frame', ...bun('run', 'check:camera-frame') },
    // 扫地机轨迹：viewBox/形状/uv/flipY + stale 中断回报（画歪不报错）
    { name: 'check:vacuum-trace', ...bun('run', 'check:vacuum-trace') },
    // 3D 授权状态机：抖动/临时失败/重试递进（行为契约，typecheck 看不见）
    { name: 'check:display-recovery', ...bun('run', 'check:display-recovery') },
    // business 语义正确性自检（该告警的告警、该静默的静默）
    { name: 'check:selftests', ...bun('run', 'check:selftests') },
    // 实机验收（服务不可达时 exit 3，显式跳过）
    { name: 'check:acceptance', ...bun('run', 'check:acceptance'), skipExitCodes: [3] },
  ],
  build: [
    {
      name: 'clean dist',
      // 必须可复现：本地残留 dist 是「本地绿、CI 红」经典来源
      fn: async () => {
        const dist = path.join(REPO_ROOT, 'dist')
        // 先确认 dev 没在服务 dist —— 清空会把前端中断 20~32 秒（watch-build 重建窗口）
        const dev = await devServerServing()
        if (dev.serving && process.env.HOMEOS_GATE_FORCE_CLEAN !== '1') {
          console.error(`  拒绝清空 dist/：${dev.reason}`)
          console.error('  `bun run gate:build` 会先删 dist 再重建；dev 正在服务它时这会中断前端 20~32 秒。')
          console.error('  做法：先停掉 `bun run dev` 再跑构建门禁（CI 上不存在这个问题）。')
          console.error('  确需在 dev 运行时清空：HOMEOS_GATE_FORCE_CLEAN=1 bun run gate:build')
          return 1
        }
        if (existsSync(dist)) {
          try {
            rmSync(dist, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
          } catch (removeError) {
            // ENOTEMPTY/EBUSY：并发写入窗口（dev 首轮构建还没监听端口，守卫放行 → rm 与构建互撞）
            if (removeError?.code === 'ENOTEMPTY' || removeError?.code === 'EBUSY') {
              console.error('  清空 dist/ 失败：有进程正在往 dist/ 写入（多半是 `bun run dev` 的首轮构建）。')
              console.error('  做法：等那次构建结束，或停掉 `bun run dev` 后重跑本组门禁。')
              return 1
            }
            throw removeError
          }
        }
        console.log(dev.serving ? '  已清空 dist/（HOMEOS_GATE_FORCE_CLEAN=1 强制）' : '  已清空 dist/')
        return 0
      },
    },
    {
      name: 'build_frontend_verify',
      cmd: 'bash',
      args: ['ops/ci/build_frontend_verify.sh'],
    },
    { name: 'check:font-subset', ...bun('run', 'check:font-subset') },
    // 内置字体 catalog size/sha256 必须与实际文件一致
    { name: 'check:default-fonts', ...bun('run', 'check:default-fonts') },
    // public/static CSS 压缩 + .br/.gz sidecar（Vite 只压 assets/）
    { name: 'check:dist-assets', ...bun('run', 'check:dist-assets') },
    // 产物字节预算（chunkSizeWarningLimit 已把 1.2MB chunk 提示挡住，直接对产物下阈值）
    { name: 'dist-budget', cmd: 'node', args: ['ops/checks/frontend/dist-budget.mjs', '--check'] },
  ],
  infra: [
    {
      name: 'shellcheck',
      cmd: 'shellcheck',
      args: [
        'ops/deploy/run-backend.sh',
        'ops/ci/build_frontend_verify.sh',
        'ops/ci/caddy_validate.sh',
        'ops/deploy/preflight.sh',
      ],
      tools: ['shellcheck'],
      hint: 'brew install shellcheck（CI 由 lint-infra job 安装）',
    },
    {
      name: 'actionlint',
      cmd: 'actionlint',
      args: ['-color'],
      tools: ['actionlint'],
      hint: 'brew install actionlint（CI 由 lint-infra job 安装）',
    },
    {
      // 两份交付 compose 合并解析（分两步会多一段重复日志）
      name: 'compose config',
      covers: ['compose config (docker-compose.yml)', 'compose config (docker-compose.app.yml)'],
      fn: () => {
        for (const file of ['docker-compose.yml', 'docker-compose.app.yml']) {
          const result = spawnSync('docker', ['compose', '-f', file, 'config', '-q'], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
          })
          if (result.status !== 0) {
            console.error(result.stderr || `docker compose -f ${file} config 失败`)
            return result.status ?? 1
          }
        }
        return 0
      },
      tools: ['docker'],
      hint: '装 Docker Desktop / colima；CI runner 自带',
    },
    {
      // 注释态 Caddy 入口段 —— 只取消注释，正确性交给下一步 compose 解析
      name: 'compose public: uncomment',
      cmd: 'node',
      args: ['ops/shared/py.mjs', 'ops/ci/compose_public.py', '--out', COMPOSE_PUBLIC_PATH],
    },
    {
      name: 'compose config (public snippet)',
      cmd: 'docker',
      args: ['compose', '-f', COMPOSE_PUBLIC_PATH, 'config', '-q'],
      // ACME_EMAIL 必填占位符：不注入会在插值阶段先失败，掩盖缩进问题
      env: { ACME_EMAIL: 'ops@example.com' },
      tools: ['docker'],
      hint: '装 Docker Desktop / colima；CI runner 自带',
    },
    {
      // 还要确认 caddy-public 落在 services 下（没被顶成顶层键）
      name: 'compose public: services',
      fn: () => {
        const result = spawnSync('docker', ['compose', '-f', COMPOSE_PUBLIC_PATH, 'config', '--services'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: { ...process.env, ACME_EMAIL: 'ops@example.com' },
        })
        if (result.status !== 0) {
          console.error(result.stderr || 'docker compose config --services 失败')
          return result.status ?? 1
        }
        const services = result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
        if (!services.includes('caddy-public')) {
          console.error('caddy-public 不在 services 下 —— 取消注释时缩进掉了（被顶成顶层键）。')
          return 1
        }
        console.log(`  services: ${services.join(', ')}`)
        return 0
      },
      tools: ['docker'],
      hint: '装 Docker Desktop / colima；CI runner 自带',
    },
    {
      name: 'caddy validate',
      cmd: 'bash',
      args: ['ops/ci/caddy_validate.sh'],
      skipExitCodes: [3],
    },
    {
      name: 'check:cython',
      ...bun('run', 'check:cython'),
      // Cython 版本由 Dockerfile ARG 决定，CI 会按版本 pip install；本机声明 ciOnly 比让用户自装更诚实
      ciOnly: true,
    },
  ],
}

const DEFAULT_GROUPS = ['static']

/** 判定 dist 是否被服务：优先 .dev-server.json pid 标记，其次 8801/8805 端口探测。 */
async function devServerServing() {
  const marker = path.join(REPO_ROOT, '.dev-server.json')
  if (existsSync(marker)) {
    try {
      const payload = JSON.parse(readFileSync(marker, 'utf8'))
      const pid = Number(payload?.pid)
      if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) {
        return {
          serving: true,
          reason: `\`bun run dev\`（pid ${pid}，启动于 ${payload?.startedAt ?? '未知'}）正在服务 dist/`,
        }
      }
    } catch {
      // 标记损坏：当作不存在，继续走端口探测。
    }
  }
  for (const [port, label] of [
    [8801, '主应用 API'],
    [8805, '主应用 Vite'],
  ]) {
    if (await isPortListening(port, { timeoutMs: 1000 })) {
      return { serving: true, reason: `${label}（127.0.0.1:${port}）有响应，dist/ 可能正被服务` }
    }
  }
  return { serving: false, reason: '' }
}

/** 进程是否还活着：`kill(pid, 0)` 只做存在性检查，不发信号。 */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/* 分类（标签） */

/** static 组的标签分类（供 --tag 过滤/--list 展示），同时是完备性约束（每条步骤必须恰好一类）。 */
const TAG_GROUPS = {
  types: ['typecheck', 'typecheck:node'],
  lint: ['lint:biome', 'build:static-css', 'check:css-syntax', 'lint:py'],
  contract: [
    'check:scene',
    'check:scene-depth-drift',
    'check:contract-guards',
    'check:studio-deps',
    'check:ledgers',
    'check:import-cycles',
    'check:structure',
    'check:backend-async-io',
    'check:lifecycle-listeners',
    'check:component-tags',
    'check:decoration-library',
    'check:artifact-versions',
    'check:embed-rules',
    'check:http-messages',
    'check:feature-codes',
    'check:go2rtc-validation',
    'check:editor-resources',
    'check:legacy-scope',
    'check:editor-teardown',
    'check:boot-controller',
    'check:entity-derived',
    'check:entity-state-merge',
    'check:pausable-listener',
    'check:count-json-leaf-diff',
    'check:panel-image-cache',
    'check:perf-lifecycle',
    'check:perf-audit',
    'check:model-artifacts',
    'check:material-coverage',
    'check:python-lock',
    'check:image-imports',
    'check:event-contract',
    'check:camera-frame',
    'check:vacuum-trace',
    'check:display-recovery',
  ],
  business: ['check:selftests', 'check:acceptance'],
}

/** 把标签挂到步骤上，并校验「每个 static 步骤恰好一类」。 */
function attachTags() {
  const tagOf = new Map()
  for (const [tag, names] of Object.entries(TAG_GROUPS)) {
    for (const name of names) {
      if (tagOf.has(name)) fail(`步骤 \`${name}\` 被登记在多个标签下（${tagOf.get(name)} / ${tag}）`)
      tagOf.set(name, tag)
    }
  }
  const staticSteps = GATE_GROUPS.static
  const known = new Set(staticSteps.map((item) => item.name))
  for (const name of tagOf.keys()) {
    if (!known.has(name)) fail(`TAG_GROUPS 里的 \`${name}\` 不在 static 清单中（改名后忘了同步）`)
  }
  for (const step of staticSteps) {
    const tag = tagOf.get(step.name)
    if (!tag) fail(`static 步骤 \`${step.name}\` 没有标签：请在 TAG_GROUPS 里归入一类`)
    step.tag = tag
  }
}

attachTags()

/* 参数 */

/** 逗号分隔的参数值 → 去空数组（`--tag a,b` 与重复 `--tag a --tag b` 等价）。 */
function splitList(value) {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseArgs(argv) {
  const options = {
    groups: [],
    tags: [],
    steps: [],
    jobs: null,
    all: false,
    list: false,
    json: false,
    failFast: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') options.list = true
    else if (arg === '--json') options.json = true
    else if (arg === '--all') options.all = true
    else if (arg === '--fail-fast') options.failFast = true
    else if (arg === '--serial') options.jobs = 1
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--group' || arg === '-g' || arg === '--only' || arg === '-o') {
      const value = argv[i + 1]
      if (!value) fail(`${arg} 需要一个值`)
      options.groups.push(...splitList(value))
      i += 1
    } else if (arg.startsWith('--group=')) {
      options.groups.push(...splitList(arg.slice('--group='.length)))
    } else if (arg.startsWith('--only=')) {
      options.groups.push(...splitList(arg.slice('--only='.length)))
    } else if (arg === '--tag' || arg === '-t') {
      const value = argv[i + 1]
      if (!value) fail(`${arg} 需要一个值`)
      options.tags.push(...splitList(value))
      i += 1
    } else if (arg.startsWith('--tag=')) {
      options.tags.push(...splitList(arg.slice('--tag='.length)))
    } else if (arg === '--step' || arg === '-s') {
      const value = argv[i + 1]
      if (!value) fail(`${arg} 需要一个值`)
      options.steps.push(...splitList(value))
      i += 1
    } else if (arg.startsWith('--step=')) {
      options.steps.push(...splitList(arg.slice('--step='.length)))
    } else if (arg === '--jobs' || arg === '-j') {
      if (argv[i + 1] === undefined) fail(`${arg} 需要一个值`)
      options.jobs = parseJobs(argv[i + 1])
      i += 1
    } else if (arg.startsWith('--jobs=')) {
      options.jobs = parseJobs(arg.slice('--jobs='.length))
    } else {
      fail(`未知参数：${arg}`)
    }
  }
  return options
}

/** --tag/--step 过滤：--step 是子串匹配；--tag 只对起了标签的组生效。 */
function matchesFilters(step, group) {
  if (options.tags.length) {
    if (!step.tag) return false
    if (!options.tags.includes(step.tag)) return false
  }
  if (options.steps.length) {
    const haystack = [step.name, ...(step.covers ?? [])].map((item) => item.toLowerCase())
    if (!options.steps.some((needle) => haystack.some((item) => item.includes(needle.toLowerCase())))) return false
  }
  return true
}

function fail(message) {
  console.error(`gates: ${message}`)
  process.exit(2)
}

function printHelp() {
  console.log(`门禁编排器（分组见文件头注释）

用法：
  node ops/gates.mjs [--group|--only <组>[,<组>] ...] [--all] [--fail-fast] [--list [--json]]
                     [--tag <类>[,<类>]] [--step <名字子串>[,<名字子串>]] [--jobs <n|auto>] [--serial]

组：${Object.keys(GATE_GROUPS).join(' / ')}
默认组：${DEFAULT_GROUPS.join(' + ')}
标签（仅 static）：${Object.keys(TAG_GROUPS).join(' / ')}
并行：默认 auto（最多 4）；build / infra 恒为串行；HOMEOS_GATE_JOBS 可改默认值
上下文：HOMEOS_GATE_CONTEXT=ci 时执行 ciOnly 步骤、缺工具即失败（当前：${CONTEXT}）

示例：
  node ops/gates.mjs --tag business --jobs 1     # 只跑业务自检
  node ops/gates.mjs --step selftests            # 按名字子串命中
  bun run gate:fast                              # 日常快检：types + lint（其余留给 pre-push / CI）
`)
}

/* 执行 */

/** 工具是否存在：`<tool> --version` 能起来即算（比 which 跨平台更省事）。 */
function commandExists(command) {
  const probe = spawnSync(command, ['--version'], { stdio: 'ignore' })
  return !probe.error
}

/** 步骤「能不能跑」判定：缺工具/仅 CI。返回 null 可执行；串行/并行共用避免口径分叉。 */
function precheck(step) {
  for (const tool of step.tools ?? []) {
    if (commandExists(tool)) continue
    if (IS_CI) {
      return {
        status: 'fail',
        note: `FAIL 缺少工具 \`${tool}\`（CI 上不允许跳过）${step.hint ? `\n        安装：${step.hint}` : ''}`,
      }
    }
    return {
      status: 'skip',
      note: `SKIP 本机没有 \`${tool}\`${step.hint ? `\n        安装后即可纳入本地门禁：${step.hint}` : ''}`,
    }
  }
  if (step.ciOnly && !IS_CI) {
    return { status: 'skip', note: 'SKIP 仅 CI 执行（本机缺少该步骤所需的环境）' }
  }
  return null
}

/** --jobs 解析：auto/0 按 CPU 数，其余必须正整数。 */
function parseJobs(raw) {
  const text = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (text === '' || text === 'auto' || text === '0') return 0
  const value = Number.parseInt(text, 10)
  if (!Number.isFinite(value) || value < 1) fail(`--jobs 需要一个正整数或 auto：收到 \`${raw}\``)
  return value
}

/** 本组实际并行度：build/infra 有组内先后依赖，恒为 1。 */
function resolveJobs(group) {
  if (group === 'build' || group === 'infra') return 1
  if (options.jobs !== null) return options.jobs === 0 ? defaultJobs() : options.jobs
  const fromEnv = process.env.HOMEOS_GATE_JOBS
  if (fromEnv !== undefined && fromEnv !== '') {
    const parsed = parseJobs(fromEnv)
    return parsed === 0 ? defaultJobs() : parsed
  }
  return defaultJobs()
}

/** 并行默认值：留一个核给系统，最多 4；单核机器退回串行。 */
function defaultJobs() {
  return Math.max(1, Math.min(4, os.cpus().length - 1))
}

/** 执行步骤：并行模式 capture=true 收 stdout/stderr 进缓冲区（多进程同时 inherit 会揉成一团）。 */
async function runStep(step, capture) {
  const startedAt = Date.now()
  const elapsed = () => Number(((Date.now() - startedAt) / 1000).toFixed(1))

  const blocked = precheck(step)
  if (blocked) return { ...blocked, seconds: elapsed() }

  if (step.fn) {
    // step.fn 允许 async（如 clean dist 的 dev 探测走 TCP，需 await）
    const code = await step.fn()
    return { status: code === 0 ? 'pass' : 'fail', seconds: elapsed() }
  }

  if (!capture) {
    const result = spawnSync(step.cmd, step.args, {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...(step.env ?? {}) },
    })
    return { status: exitStatus(result, step, step.cmd), seconds: elapsed() }
  }

  return await new Promise((resolve) => {
    const child = spawn(step.cmd, step.args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(step.env ?? {}) },
    })
    const chunks = []
    child.stdout.on('data', (chunk) => chunks.push(chunk))
    child.stderr.on('data', (chunk) => chunks.push(chunk))
    child.on('error', (error) => {
      chunks.push(Buffer.from(`  无法执行 ${step.cmd}：${error.code ?? ''} ${error.message}\n`))
      resolve({ status: 'fail', output: Buffer.concat(chunks).toString('utf8'), seconds: elapsed() })
    })
    child.on('close', (code, signal) => {
      const output = Buffer.concat(chunks).toString('utf8')
      const status =
        code === null ? 'fail' : (step.skipExitCodes ?? []).includes(code) ? 'skip' : code === 0 ? 'pass' : 'fail'
      resolve({ status, output, seconds: elapsed(), signal })
    })
  })
}

/** spawnSync 结果 → 步骤状态（错误码 / 跳过码 / 退出码三种口径）。 */
function exitStatus(result, step, command) {
  if (result.error || result.status === null) {
    const why = result.error ? `${result.error.code ?? ''} ${result.error.message}`.trim() : '被信号中断'
    console.error(`  无法执行 ${command}：${why}`)
    return 'fail'
  }
  if ((step.skipExitCodes ?? []).includes(result.status)) {
    console.log(`  SKIP 退出码 ${result.status}（环境不具备，已在脚本里打印原因）`)
    return 'skip'
  }
  return result.status === 0 ? 'pass' : 'fail'
}

/** 按整段打印并行步骤的输出：只在失败 / 跳过时可见，避免绿色日志淹没失败原因。 */
function printBuffered(outcome) {
  const lines = (outcome.output ?? '').replace(/\s+$/, '').split('\n')
  const shown =
    lines.length > 60 ? [...lines.slice(0, 30), `  ⋯ 省略 ${lines.length - 60} 行 ⋯`, ...lines.slice(-30)] : lines
  for (const line of shown) if (line !== '') console.log(`  │ ${line}`)
}

/** 并发跑互不依赖的步骤；--fail-fast 时不再派发新步骤（已在跑的会跑完）。 */
async function runSegment(segment, jobs, progress, results) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(jobs, segment.length) }, async () => {
    while (cursor < segment.length) {
      if (options.failFast && results.some((item) => item.status === 'fail')) return
      const item = segment[cursor]
      cursor += 1
      const outcome = await runStep(item.step, true)
      progress.done += 1
      reportOutcome(outcome, item.step.name, progress)
      results.push({ name: item.step.name, ...outcome })
    }
  })
  await Promise.all(workers)
}

/** 一行结果 + 失败/跳过的输出。串行与并行共用同一套措辞。 */
function reportOutcome(outcome, name, progress) {
  const label = `${String(progress.done).padStart(2, ' ')}/${progress.total}`
  console.log(`[${label}] ${outcome.status.toUpperCase()} ${outcome.seconds.toFixed(1)}s  ${name}`)
  printNote(outcome)
  if (outcome.status !== 'pass' && outcome.output) printBuffered(outcome)
}

/** 跳过原因说明（串行模式也必须打印，否则 SKIP 成了无解释的成功）。 */
function printNote(outcome) {
  if (!outcome.note) return
  for (const line of outcome.note.split('\n')) console.log(`  ${line.trim()}`)
}

async function runGroup(group) {
  const all = GATE_GROUPS[group]
  const steps = all.filter((step) => matchesFilters(step, group))
  if (steps.length === 0) {
    const why = options.tags.length && group !== 'static' ? '（--tag 只对 static 生效）' : '（筛选后无步骤）'
    console.log(`\n=== gate:${group}${why}，跳过 ===`)
    return true
  }
  const jobs = resolveJobs(group)
  // 串行时不写「并行 1」：那是实现细节，不是使用者需要读的信息。
  const parallelNote = jobs > 1 ? `，并行 ${jobs}` : ''
  console.log(
    `\n=== gate:${group}（${steps.length} 项${steps.length !== all.length ? ` / 共 ${all.length}` : ''}${parallelNote}）===`,
  )

  const startedAt = Date.now()
  const progress = { done: 0, total: steps.length }
  const results = []

  if (jobs === 1) {
    for (const step of steps) {
      console.log(`[${progress.done + 1}/${progress.total}] ${step.name}`)
      const outcome = await runStep(step, false)
      progress.done += 1
      // 串行模式已经把输出留在终端上，这里只补结果行。
      console.log(`  ${outcome.status.toUpperCase()} ${outcome.seconds.toFixed(1)}s`)
      printNote(outcome)
      if (outcome.status === 'fail') console.log(`  ↳ 复跑：node ops/gates.mjs --group ${group} --step ${step.name}`)
      results.push({ name: step.name, ...outcome })
      if (outcome.status === 'fail' && options.failFast) {
        console.log('  （--fail-fast：本组剩余步骤跳过）')
        break
      }
    }
  } else {
    // serial 步骤（写共享产物）单独成段，前后各跑并行段
    let index = 0
    while (index < steps.length) {
      const step = steps[index]
      if (step.serial) {
        console.log(`[${progress.done + 1}/${progress.total}] ${step.name}（串行）`)
        const outcome = await runStep(step, false)
        progress.done += 1
        console.log(`  ${outcome.status.toUpperCase()} ${outcome.seconds.toFixed(1)}s`)
        printNote(outcome)
        if (outcome.status === 'fail') console.log(`  ↳ 复跑：node ops/gates.mjs --group ${group} --step ${step.name}`)
        results.push({ name: step.name, ...outcome })
        index += 1
        continue
      }
      const segment = []
      while (index < steps.length && !steps[index].serial) {
        segment.push({ step: steps[index] })
        index += 1
      }
      await runSegment(segment, jobs, progress, results)
    }
  }

  const tally = { pass: 0, fail: 0, skip: 0 }
  for (const item of results) tally[item.status] += 1
  const total = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`--- gate:${group}：${tally.pass} PASS / ${tally.fail} FAIL / ${tally.skip} SKIP（${total}s）`)
  const failures = results.filter((item) => item.status === 'fail')
  if (results.length < steps.length) {
    console.log(`    提前停止：--fail-fast 生效，剩余 ${steps.length - results.length} 项未执行`)
  }
  if (failures.length) {
    console.log(`    失败：${failures.map((item) => item.name).join('、')}`)
    console.log(
      `    复跑失败项：node ops/gates.mjs --group ${group} ${failures.map((item) => `--step ${item.name}`).join(' ')}`,
    )
  }
  const slowest = [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 5)
  if (slowest.length > 1) {
    console.log(`    最慢：${slowest.map((item) => `${item.name} ${item.seconds.toFixed(1)}s`).join('、')}`)
  }
  return tally.fail === 0
}

/* 入口 */

const options = parseArgs(process.argv.slice(2))

if (options.help) {
  printHelp()
  process.exit(0)
}

const groups = options.all ? Object.keys(GATE_GROUPS) : options.groups.length ? options.groups : DEFAULT_GROUPS

for (const group of groups) {
  if (!GATE_GROUPS[group]) {
    fail(`未知组：${group}（可选：${Object.keys(GATE_GROUPS).join(' / ')}）`)
  }
}

function stepMarks(step) {
  return [step.ciOnly ? 'CI-only' : '', step.tools?.length ? `需要 ${step.tools.join('/')}` : '']
    .filter(Boolean)
    .join('，')
}

if (options.list) {
  // --list --json：供机器比对（脚本无需解析人类可读表格）
  if (options.json) {
    const payload = Object.fromEntries(
      Object.entries(GATE_GROUPS).map(([group, steps]) => [
        group,
        steps.map((step) => ({
          name: step.name,
          tag: step.tag ?? null,
          covers: step.covers ?? [],
          tools: step.tools ?? [],
          ciOnly: step.ciOnly === true,
        })),
      ]),
    )
    console.log(JSON.stringify({ context: CONTEXT, groups: payload }, null, 2))
    process.exit(0)
  }
  console.log(`上下文：${CONTEXT}`)
  for (const [group, steps] of Object.entries(GATE_GROUPS)) {
    console.log(`\n${group}（${steps.length}）`)
    // static 按标签分组打印（平铺清单看不出结构）
    if (group === 'static') {
      for (const [tag, names] of Object.entries(TAG_GROUPS)) {
        console.log(`  ${tag}（${names.length}）`)
        for (const name of names) {
          const step = steps.find((item) => item.name === name)
          const marks = stepMarks(step)
          console.log(`    - ${name}${marks ? `  [${marks}]` : ''}`)
        }
      }
      continue
    }
    for (const step of steps) {
      const marks = stepMarks(step)
      console.log(`  - ${step.name}${marks ? `  [${marks}]` : ''}`)
    }
  }
  process.exit(0)
}

console.log(`gates：上下文=${CONTEXT}，组=${groups.join(' + ')}`)
if (options.tags.length) console.log(`标签过滤：${options.tags.join('、')}`)
if (options.steps.length) console.log(`步骤过滤：${options.steps.join('、')}`)

// 过滤器一条都没命中必须报错：空结果按「全绿」退出会让人以为检查过了
if (options.tags.length || options.steps.length) {
  const matched = groups.reduce(
    (count, group) => count + GATE_GROUPS[group].filter((step) => matchesFilters(step, group)).length,
    0,
  )
  if (matched === 0) {
    const hints = [
      options.tags.length ? `标签 ${options.tags.join('、')}` : '',
      options.steps.length ? `步骤 ${options.steps.join('、')}` : '',
    ]
      .filter(Boolean)
      .join(' / ')
    fail(`筛选条件没有命中任何步骤（${hints}）。用 --list 查看可用名称；--tag 只对 static 生效。`)
  }
}

const results = []
for (const group of groups) results.push({ group, ok: await runGroup(group) })

console.log('\n===== 汇总 =====')
for (const { group, ok } of results) console.log(`  ${ok ? 'PASS' : 'FAIL'}  gate:${group}`)

const failed = results.filter((item) => !item.ok)
if (failed.length) {
  console.error(`\n${failed.length} 个组未通过：${failed.map((item) => item.group).join('、')}`)
  process.exit(1)
}
console.log('\n全部门禁通过。')
