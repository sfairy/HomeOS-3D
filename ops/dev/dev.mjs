#!/usr/bin/env bun
/** 本地开发启动器：bun run dev / dev:backend 入口。默认拉起主应用+商店后端 uvicorn --reload、Vite HMR（8805/8806）、dist 自动重建。 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { isPortListening } from '../shared/net.mjs'
import { REPO_ROOT as ROOT } from '../shared/repo.mjs'
import { BACKEND_PORT_LIST, DEBUG_PORT_LIST, FRONTEND_PORT_LIST, port as portOf, waitForPort } from './ports.mjs'

const HOMEOS_APP = path.join(ROOT, 'homeos')
const HOMEOS_STORE = path.join(ROOT, 'homeos-store')
const APP_BACKEND = path.join(HOMEOS_APP, 'backend')
const STORE_BACKEND = path.join(HOMEOS_STORE, 'backend')
const DIST_ROOT = path.join(ROOT, 'dist')
const APP_FRONTEND = path.join(DIST_ROOT, 'homeos', 'frontend')
const STORE_FRONTEND = path.join(DIST_ROOT, 'homeos-store', 'frontend')
// 入户场景真源（两个前端 public 的副本由 sync:scene 生成、不入库）
const SCENE_STATIC_SRC = path.join(ROOT, 'packages', 'shared', 'assets', 'scene', 'static')

/** sync:scene 生成物路径，监听时排除避免同一份改动触发两轮重建。fonts 前缀同时覆盖目录与 fonts.css。 */
const APP_SCENE_GENERATED = [
  'static/auth/scene/fonts',
  'static/auth/scene/page.css',
  'static/auth/scene/panel.css',
  'static/auth/scene/scene.css',
]
const STORE_SCENE_GENERATED = [
  'static/scene/fonts',
  'static/scene/page.css',
  'static/scene/panel.css',
  'static/scene/scene.css',
]

const IS_WINDOWS = process.platform === 'win32'

// 端口全部来自 ops/dev/ports.mjs（唯一真源，须与 compose / 镜像启动器 / vite 配置一致）
const APP_PORT = String(portOf('appApi'))
const STORE_PORT = String(portOf('storeApi'))
const VITE_3D_PORT = String(portOf('viteApp'))
const VITE_STORE_PORT = String(portOf('viteStore'))
const DEBUG_APP_PORT = String(portOf('debugApp'))
const DEBUG_STORE_PORT = String(portOf('debugStore'))
const BACKEND_PORTS = BACKEND_PORT_LIST
const FRONTEND_PORTS = FRONTEND_PORT_LIST
const DEBUG_PORTS = DEBUG_PORT_LIST
const HOST = '127.0.0.1'
const LAN_HOST = '0.0.0.0'
const LOOPBACK_BIND_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

const LAN_FLAG = '--lan'
const BACKEND_ONLY_FLAG = '--backend-only'
const DEBUG_FLAG = '--debug'
const PREPARE_FLAG = '--prepare'
const NO_WATCH_FLAG = '--no-watch-build'
const KNOWN_FLAGS = new Set([LAN_FLAG, BACKEND_ONLY_FLAG, DEBUG_FLAG, PREPARE_FLAG, NO_WATCH_FLAG])

const VENV_DIR = path.join(ROOT, '.venv-store')
const VENV_PYTHON = IS_WINDOWS ? path.join(VENV_DIR, 'Scripts', 'python.exe') : path.join(VENV_DIR, 'bin', 'python')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Bun 可执行文件，避免依赖 PATH 里的 bun */
const BUN_BIN = process.execPath

/**
 * Vite 必须用 Node 运行（不能用 Bun）：@vue/compiler-sfc 解析 defineProps 的导入类型时会通过 TypeScript 7
 * 同步 API spawn 原生 `tsc --api` 子进程，其 SyncRpcChannel 依赖 Node 流的 `stdout._handle.fd`。Bun 下构造
 * 抛错并被吞掉，每次解析泄漏一个永不退出的 tsc 子进程，拖住 Vite 进程（构建打出 `✓ built` 后卡死 / dev 挂起）。
 * 从根 package.json 解析 vite 入口，不依赖 PATH 里的 `vite`。
 */
const NODE_BIN = process.env.HOMEOS_NODE_BIN ?? 'node'
const requireFromRoot = createRequire(path.join(ROOT, 'package.json'))
const viteManifest = requireFromRoot('vite/package.json')
const viteBinField = typeof viteManifest.bin === 'string' ? viteManifest.bin : (viteManifest.bin?.vite ?? 'bin/vite.js')
const VITE_BIN = path.resolve(path.dirname(requireFromRoot.resolve('vite/package.json')), viteBinField)

// Python 下限须与 README / Dockerfile / CI 对齐；只比主次版本号
const MIN_PYTHON = [3, 15]
const MIN_PYTHON_TEXT = MIN_PYTHON.join('.') + '+'

/** 探测解释器版本；跑不起来或输出不合预期返回 null。 */
function pythonVersionOf(executable) {
  const probe = spawnSync(executable, ['-c', 'import sys; print(*sys.version_info[:2])'], {
    encoding: 'utf8',
  })
  if (probe.error || probe.status !== 0) return null
  const [major, minor] = String(probe.stdout).trim().split(/\s+/).map(Number)
  return Number.isInteger(major) && Number.isInteger(minor) ? [major, minor] : null
}

function meetsMinPython(version) {
  if (!version) return false
  const [major, minor] = version
  return major > MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor >= MIN_PYTHON[1])
}

function resolveSystemPython() {
  const candidates = process.env.HOMEOS_DEV_PYTHON
    ? [process.env.HOMEOS_DEV_PYTHON]
    : IS_WINDOWS
      ? ['python', 'py']
      : ['python3', 'python']
  const tooOld = []
  for (const candidate of candidates) {
    const version = pythonVersionOf(candidate)
    if (meetsMinPython(version)) return candidate
    if (version) tooOld.push(`${candidate} ${version.join('.')}`)
  }
  const detail = tooOld.length ? `（已找到但版本过低：${tooOld.join('、')}）` : ''
  throw new Error(`未找到 Python ${MIN_PYTHON_TEXT}${detail}；请安装，或用 HOMEOS_DEV_PYTHON 指定解释器路径。`)
}

function runSync(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    stdio: options.stdio ?? 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`命令失败（退出码 ${result.status}）：${command} ${args.join(' ')}`)
  }
  return result
}

function installRequirements() {
  runSync(VENV_PYTHON, [
    '-m',
    'pip',
    'install',
    '-r',
    path.join(APP_BACKEND, 'requirements.txt'),
    '-r',
    path.join(STORE_BACKEND, 'requirements.txt'),
  ])
}

/** venv 目录在、依赖却可能是空的（裸环境）。 */
function venvDependenciesReady() {
  const probe = spawnSync(VENV_PYTHON, ['-c', 'import uvicorn, watchfiles'], {
    stdio: 'ignore',
  })
  return !probe.error && probe.status === 0
}

/** 返回用于启动两个服务的 Python 解释器。 */
function ensureVenv() {
  if (fs.existsSync(VENV_PYTHON)) {
    const venvVersion = pythonVersionOf(VENV_PYTHON)
    if (meetsMinPython(venvVersion)) {
      if (venvDependenciesReady()) return VENV_PYTHON
      console.log('共享 venv 缺少依赖，正在补装…')
      installRequirements()
      return VENV_PYTHON
    }
    const text = venvVersion ? venvVersion.join('.') : '版本未知'
    console.log(`共享 venv 的 Python ${text} 低于要求的 ${MIN_PYTHON_TEXT}，正在重建…`)
    fs.rmSync(VENV_DIR, { recursive: true, force: true })
  }
  runSync(resolveSystemPython(), ['-m', 'venv', VENV_DIR])
  installRequirements()
  return VENV_PYTHON
}

/** --debug 用：debugpy 故意不写进 requirements.txt，只服务本地调试。 */
function ensureDebugpy(python) {
  const probe = spawnSync(python, ['-c', 'import debugpy'], { stdio: 'ignore' })
  if (!probe.error && probe.status === 0) return
  console.log('--debug 需要 debugpy，正在装入共享 venv…')
  runSync(python, ['-m', 'pip', 'install', 'debugpy'])
}

/** 确保授权密钥存在并镜像公钥；走 `python -m ops.build.license_keys dev-env`，不在此重复逻辑。 */
function ensureLicenseKeys(python) {
  const result = spawnSync(python, ['-m', 'ops.build.license_keys', 'dev-env'], {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`生成 / 同步授权公钥失败（退出码 ${result.status}）。`)
  }
  const line = (result.stdout ?? '')
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .pop()
  if (!line) throw new Error('授权公钥同步没有返回 JSON。')
  try {
    return JSON.parse(line)
  } catch {
    throw new Error(`授权公钥同步返回的不是 JSON：${line}`)
  }
}

// dist 产物新鲜度预检

/** root 下最新文件修改时间（纳秒 BigInt）；目录不存在时回 0。 */
function newestMtimeNs(root) {
  let newest = 0n
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      let stat
      try {
        stat = fs.statSync(full, { bigint: true })
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!stat.isFile()) continue
      if (stat.mtimeNs > newest) newest = stat.mtimeNs
    }
  }
  return newest
}

/** 构建产物 marker 是否不早于 sources 里最新改动。dist 被 git 忽略，换分支后可能留自洽但过时的产物。 */
function buildCoversSources(marker, ...sources) {
  let builtAt
  try {
    builtAt = fs.statSync(marker, { bigint: true }).mtimeNs
  } catch {
    return false
  }
  return sources.every((root) => newestMtimeNs(root) <= builtAt)
}

function hasJsAssets(directory) {
  try {
    return fs.readdirSync(directory).some((name) => name.endsWith('.js'))
  } catch {
    return false
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 匿名静态资源白名单是否覆盖了 public 里真实存在的种子条目。中途失败的构建会留半成品。 */
function anonymousWhitelistComplete() {
  const seed = readJson(path.join(HOMEOS_APP, 'frontend', 'public-static.seed.json'))
  const manifest = readJson(path.join(APP_FRONTEND, 'public-static.json'))
  if (!seed || !manifest) return false

  const generated = new Set()
  for (const entry of manifest.files ?? []) {
    const candidate = typeof entry === 'string' ? entry : entry?.path
    if (typeof candidate === 'string') generated.add(candidate)
  }

  const publicRoot = path.join(HOMEOS_APP, 'frontend', 'public')
  for (const item of seed.files ?? []) {
    const candidate = typeof item === 'string' ? item : item?.path
    if (typeof candidate !== 'string' || !candidate.startsWith('/static/')) continue
    if (!fs.existsSync(path.join(publicRoot, candidate.replace(/^\//, '')))) continue
    if (!generated.has(candidate)) return false
  }
  return true
}

/** 商店前端产物是否覆盖了 frontend/src 的最新改动。 */
function storeFrontendBuildCurrent() {
  return buildCoversSources(path.join(STORE_FRONTEND, 'index.html'), path.join(HOMEOS_STORE, 'frontend', 'src'))
}

/** 主应用产物是否覆盖 frontend/{index.html,src,public} 的最新改动（public CSS 也是后端下发的）。 */
function appFrontendBuildCurrent() {
  return buildCoversSources(
    path.join(APP_FRONTEND, 'public-static.json'),
    path.join(HOMEOS_APP, 'frontend', 'index.html'),
    path.join(HOMEOS_APP, 'frontend', 'src'),
    path.join(HOMEOS_APP, 'frontend', 'public'),
  )
}

/** 入户场景静态资源是生成物不入库，dev 启动就要补。每次都跑（毫秒级），不判断新鲜度。 */
function ensureSceneStatic() {
  runSync(BUN_BIN, ['run', '--cwd', path.join(ROOT, 'packages/shared'), 'sync:scene'])
}

/** 固定路径样式产物同样是生成物不入库（见 .gitignore）：dev 启动前按模块 styles/ 源码重建。 */
function ensureGeneratedCss() {
  runSync(process.execPath, [path.join(ROOT, 'ops', 'scripts', 'css', 'build-static-css.mjs'), '--write'])
}

/** 前端构建产物缺失或落后时，跑一次 bun run build:vite。 */
function ensureFrontendBuild() {
  const ready =
    hasJsAssets(path.join(APP_FRONTEND, 'static', 'assets')) &&
    fs.existsSync(path.join(APP_FRONTEND, 'modules', 'runtime', 'manifest.json')) &&
    fs.existsSync(path.join(APP_FRONTEND, 'resource-version.json')) &&
    fs.existsSync(path.join(APP_FRONTEND, 'frontend-integrity.json')) &&
    anonymousWhitelistComplete() &&
    hasJsAssets(path.join(STORE_FRONTEND, 'static', 'assets')) &&
    fs.existsSync(path.join(STORE_FRONTEND, 'resource-version.json')) &&
    appFrontendBuildCurrent() &&
    storeFrontendBuildCurrent()
  if (ready) return

  console.log('前端构建产物缺失或落后于源码，正在执行 bun run build:vite:assets …')
  runSync(BUN_BIN, ['install'])
  runSync(BUN_BIN, ['run', 'build:vite:assets'])
  finalizeDistInBackground(APP_FRONTEND)
  finalizeDistInBackground(STORE_FRONTEND)
}

/** 构建产物收尾：先 minify 再补 .br/.gz sidecar（sidecar 按源文件字节生成，顺序不能反）。后台串行（并发写会互相踩到半压缩状态）。 */
let finalizeChain = Promise.resolve()

function finalizeDistInBackground(dir) {
  finalizeChain = finalizeChain.then(
    () =>
      new Promise((done) => {
        // 主应用 / 商店产物共用：minify → 逐文件资源版本 → 预压缩（主应用再加完整性清单）。
        const versionTarget = dir === APP_FRONTEND ? 'app' : 'store'
        const steps = [
          [path.join(ROOT, 'ops', 'scripts', 'build', 'minify-dist-assets.mjs'), ['--dir', dir]],
          [path.join(ROOT, 'ops', 'scripts', 'build', 'resource-version.mjs'), ['--target', versionTarget]],
          [path.join(ROOT, 'ops', 'scripts', 'build', 'precompress-static.mjs'), ['--dir', dir]],
          ...(dir === APP_FRONTEND
            ? [[path.join(ROOT, 'ops', 'scripts', 'build', 'frontend-integrity.mjs'), ['--dir', dir]]]
            : []),
        ]
        const runStep = (stepIndex) => {
          if (stepIndex >= steps.length) {
            done()
            return
          }
          const [script, args] = steps[stepIndex]
          const child = spawn(process.execPath, [script, ...args], {
            cwd: ROOT,
            env: process.env,
            stdio: ['ignore', 'ignore', 'pipe'],
          })
          let errorOutput = ''
          child.stderr?.on('data', (chunk) => {
            errorOutput = (errorOutput + chunk.toString()).slice(-2000)
          })
          child.on('exit', (code) => {
            if (code !== 0)
              console.log(`[${path.basename(script)}] ${dir} 失败（退出码 ${code}）：${errorOutput.trim()}`)
            runStep(stepIndex + 1)
          })
        }
        runStep(0)
      }),
  )
}

/** 源码改动自动重建 dist（后端 8801 直接下发 dist）。fs.watch + 400ms 防抖，构建期间到达的改动合并。 */
function startFrontendWatchBuild() {
  // 三个 watch 组各自负责自己的 dist，互不牵连
  const studioRuntimeSrc = path.join(HOMEOS_APP, 'frontend', 'src', 'studio', 'runtime')
  const watchGroups = [
    {
      label: '主应用',
      sources: [
        path.join(HOMEOS_APP, 'frontend', 'src'),
        path.join(HOMEOS_APP, 'frontend', 'public'),
        SCENE_STATIC_SRC,
      ],
      ignoreRelativePrefixes: ['studio/runtime' + path.sep, 'studio/runtime/', ...APP_SCENE_GENERATED],
      // build:app / build:runtime / build 均自带 build-finalize（资源版本 → 预压缩 → 完整性清单）。
      buildArgs: ['run', '--cwd', path.join(HOMEOS_APP, 'frontend'), 'build:app'],
      refreshPort: APP_PORT,
    },
    {
      label: '3D runtime',
      sources: [studioRuntimeSrc],
      buildArgs: ['run', '--cwd', path.join(HOMEOS_APP, 'frontend'), 'build:runtime'],
      refreshPort: APP_PORT,
    },
    {
      label: '授权商店',
      sources: [
        path.join(HOMEOS_STORE, 'frontend', 'src'),
        path.join(HOMEOS_STORE, 'frontend', 'public'),
        SCENE_STATIC_SRC,
      ],
      buildArgs: ['run', '--cwd', path.join(HOMEOS_STORE, 'frontend'), 'build'],
      refreshPort: STORE_PORT,
      ignoreRelativePrefixes: [...STORE_SCENE_GENERATED],
    },
  ]

  let watchedCount = 0
  for (const group of watchGroups) {
    let debounceTimer = null
    let building = false
    let pendingRebuild = false

    const rebuild = () => {
      if (building) {
        pendingRebuild = true
        return
      }
      building = true
      const startedAt = Date.now()
      const child = spawn(BUN_BIN, group.buildArgs, {
        cwd: ROOT,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      const collectOutput = (chunk) => {
        output = (output + chunk.toString()).slice(-4000)
      }
      child.stdout?.on('data', collectOutput)
      child.stderr?.on('data', collectOutput)
      child.on('exit', (code) => {
        building = false
        const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
        if (code === 0) {
          console.log(
            `[watch-build] ${group.label} dist 已重建（${seconds}s）—— 刷新 ${group.refreshPort} 即可看到改动。`,
          )
        } else {
          console.log(`[watch-build] ${group.label} 重建失败（退出码 ${code}），最后一次输出：\n${output.trim()}`)
        }
        if (pendingRebuild) {
          pendingRebuild = false
          rebuild()
        }
      })
    }

    // Bun 在 macOS 上执行 Vite 构建时，`fs.cpSync` 复制 public 里的大文件会向源文件补发 FSEvents
    // 「change」（stat 的 mtime/size/inode 都不变）。不校验签名会让 watch-build 每轮构建触发下一轮，
    // 陷入无限重建。只有签名真的变化（新建/修改/删除）才排期重建。
    const sourceSignatures = new Map()
    const watcherStartedAt = Date.now()
    const statFile = (fullPath) => {
      try {
        return fs.statSync(fullPath, { throwIfNoEntry: false }) ?? null
      } catch {
        return null
      }
    }
    const makeSourceHandler = (target) => (_eventType, filename) => {
      const relative = String(filename || '').replace(/\\/g, '/')
      const ignored = group.ignoreRelativePrefixes?.some(
        (prefix) =>
          relative === prefix.replace(/\\/g, '/').replace(/\/$/, '') || relative.startsWith(prefix.replace(/\\/g, '/')),
      )
      if (ignored) return
      if (!filename) {
        // 没有相对路径的事件无法判断签名，按改动处理（极少数平台会省略 filename）。
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          debounceTimer = null
          rebuild()
        }, 400)
        return
      }
      const fullPath = path.join(target, relative)
      const stat = statFile(fullPath)
      const signature = stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}` : 'missing'
      const previous = sourceSignatures.get(fullPath)
      if (previous === signature) return
      sourceSignatures.set(fullPath, signature)
      // 监听启动前就存在的文件首次收到的事件（含上面那种复制补发的伪事件）视为基线：
      // 启动前 ensureFrontendBuild 已覆盖它们的改动，不需要再排一轮重建。
      if (previous === undefined && stat && stat.mtimeMs < watcherStartedAt) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        rebuild()
      }, 400)
    }

    for (const target of group.sources) {
      try {
        fs.watch(target, { recursive: true, persistent: false }, makeSourceHandler(target))
        watchedCount += 1
      } catch (error) {
        console.log(`[watch-build] 无法监听 ${target}：${error?.message ?? error}`)
      }
    }
  }

  if (watchedCount > 0) {
    console.log(
      '[watch-build] 已开启：改 frontend/{src,public} 与 studio/runtime 会自动重建 dist（加 --no-watch-build 可关闭）。',
    )
  }
}

// 端口预检 / 局域网地址 / .env

/** 启动前预检端口；已被占用时立刻中止，不拉起任何子进程。 */
async function ensurePortsAvailable({ frontend, debug }) {
  const ports = [...BACKEND_PORTS]
  if (frontend) ports.push(...FRONTEND_PORTS)
  if (debug) ports.push(...DEBUG_PORTS)

  const results = await Promise.all(ports.map(async ([port, name]) => [port, name, await isPortListening(port)]))
  const occupied = results.filter(([, , listening]) => listening)
  if (occupied.length === 0) return

  console.log('⚠ 检测到服务端口已被占用，本次启动已中止（未拉起任何进程）：')
  for (const [port, name] of occupied) console.log(`  - ${port}（${name}）已有服务在监听`)
  console.log('  最常见的原因是上一份 ops/dev/dev.mjs 还没退出，或已在另一个终端里运行 Vite。')
  console.log('  请先停掉已有实例再启动：关闭它所在的终端，或执行 `pkill -f ops/dev/dev.mjs`。')
  process.exit(1)
}

function primaryLanAddress() {
  const candidates = []
  let interfaces
  try {
    interfaces = os.networkInterfaces()
  } catch {
    return ''
  }
  for (const entries of Object.values(interfaces ?? {})) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' && entry.family !== 4) continue
      if (entry.internal) continue
      if (entry.address.startsWith('169.254.')) continue
      candidates.push(entry.address)
    }
  }
  const isPrivate = (address) =>
    address.startsWith('192.168.') || address.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(address)
  return candidates.find(isPrivate) ?? candidates[0] ?? ''
}

/** 极简 .env 加载：真实环境变量优先。 */
function loadDotenv() {
  const file = path.join(ROOT, '.env')
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return
  }
  for (const rawLine of text.split('\n')) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice('export '.length).trim()
    const index = line.indexOf('=')
    if (index < 0) continue
    const key = line.slice(0, index).trim()
    if (!key || key in process.env) continue
    let value = line.slice(index + 1).trim()
    if (value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1)
    } else {
      value = value.split(' #', 1)[0].trim()
    }
    process.env[key] = value
  }
}

// 启动

function viteDevCommand(configRel, host) {
  const command = [NODE_BIN, VITE_BIN, '--config', configRel]
  if (!LOOPBACK_BIND_HOSTS.has(host)) command.push('--host', host)
  return command
}

/** 包进 debugpy 监听模式，断点与热重载同时成立。subProcess=True + -Xfrozen_modules=off（Python 3.11+ 必需）。 */
function debugpyPrefix(python, debugPort) {
  return [python, '-Xfrozen_modules=off', '-m', 'debugpy', '--listen', debugPort, '-m']
}

function parseOptions(arguments_) {
  const unknown = arguments_.filter((item) => !KNOWN_FLAGS.has(item))
  if (unknown.length > 0) {
    console.log(`⚠ 忽略了无法识别的参数：${unknown.join(' ')}`)
    console.log(`  本脚本只认 ${[...KNOWN_FLAGS].sort().join(' / ')}。`)
  }
  return {
    host: arguments_.includes(LAN_FLAG) ? LAN_HOST : HOST,
    backendOnly: arguments_.includes(BACKEND_ONLY_FLAG),
    debug: arguments_.includes(DEBUG_FLAG),
  }
}

function spawnChild(command, environment, cwd) {
  return spawn(command[0], command.slice(1), {
    cwd,
    env: environment,
    stdio: 'inherit',
  })
}

function childAlive(child) {
  return child.exitCode === null && child.signalCode === null
}

function terminate(child) {
  if (!childAlive(child)) return
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  child.kill('SIGTERM')
}

async function shutdown(children) {
  for (const child of children) terminate(child)
  const deadline = Date.now() + 5000
  for (const child of children) {
    while (childAlive(child) && Date.now() < deadline) await sleep(100)
    if (!childAlive(child)) continue
    try {
      child.kill('SIGKILL')
    } catch {
      /* 进程已退出 */
    }
  }
  clearServingMarker()
}

/** .dev-server.json 标记：gate:build 会 rm -rf dist，若 dev 正在跑会把正在被伺服的产物删掉。带 pid 避免陈旧标记。 */
const SERVING_MARKER = path.join(ROOT, '.dev-server.json')

function writeServingMarker(ports) {
  try {
    fs.writeFileSync(
      SERVING_MARKER,
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), ports }, null, 2)}\n`,
    )
  } catch (error) {
    console.log(`[dev] 无法写入 ${SERVING_MARKER}：${error instanceof Error ? error.message : error}`)
  }
}

function clearServingMarker() {
  try {
    fs.rmSync(SERVING_MARKER, { force: true })
  } catch {}
}

async function main() {
  const arguments_ = process.argv.slice(2)

  if (arguments_.includes(PREPARE_FLAG)) {
    console.log(`Python 环境就绪：${ensureVenv()}`)
    return 0
  }

  const options = parseOptions(arguments_)
  await ensurePortsAvailable({ frontend: !options.backendOnly, debug: options.debug })
  const python = ensureVenv()
  if (options.debug) ensureDebugpy(python)
  ensureSceneStatic()
  ensureGeneratedCss()
  ensureFrontendBuild()
  if (!options.backendOnly && !arguments_.includes(NO_WATCH_FLAG)) startFrontendWatchBuild()

  const licenseOverrides = ensureLicenseKeys(python)
  loadDotenv()

  // 子进程剔除 PYTHONHOME 与代理，避免宿主环境干扰后端
  const baseEnvironment = { ...process.env }
  delete baseEnvironment.PYTHONHOME
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'SOCKS_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'socks_proxy',
    'NO_PROXY',
    'no_proxy',
  ]) {
    delete baseEnvironment[key]
  }

  // 商店首次初始化管理员时通过这枚令牌把账号同步到同机主应用（8801/8805 可直接登录）。
  const storeSyncToken = process.env.HOMEOS_STORE_SYNC_TOKEN?.trim() || randomBytes(24).toString('hex')

  const appEnvironment = {
    ...baseEnvironment,
    HOMEOS_DATA_DIR: path.join(HOMEOS_APP, 'data'),
    HOMEOS_FRONTEND_DIR: APP_FRONTEND,
    HOMEOS_PORT: APP_PORT,
    HOMEOS_HOST: options.host,
    HOMEOS_RELOAD: '1',
    HOMEOS_STORE_SYNC_TOKEN: storeSyncToken,
    PYTHONPATH: APP_BACKEND,
    ...licenseOverrides,
  }

  const storeEnvironment = {
    ...baseEnvironment,
    STORE_DATA_DIR: path.join(HOMEOS_STORE, 'data'),
    STORE_LICENSE_KEYS_DIR: path.join(HOMEOS_STORE, 'keys', 'local'),
    STORE_HOST: options.host,
    STORE_PORT,
    STORE_HOMEOS_APP_URL: `http://127.0.0.1:${APP_PORT}`,
    STORE_HOMEOS_SYNC_TOKEN: storeSyncToken,
    PYTHONPATH: STORE_BACKEND,
    STORE_RELOAD: process.env.STORE_RELOAD ?? '1',
    STORE_MAIL_MODE: process.env.STORE_MAIL_MODE ?? 'log',
  }

  const baseStoreCommand = [python, '-m', 'api.run']
  const baseAppCommand = [python, '-m', 'api.run']
  const withDebugger = (command, debugPort) =>
    options.debug ? [...debugpyPrefix(python, debugPort), ...command.slice(2)] : command
  const storeCommand = withDebugger(baseStoreCommand, DEBUG_STORE_PORT)
  const appCommand = withDebugger(baseAppCommand, DEBUG_APP_PORT)

  console.log(`HomeOS 本地启动（${options.debug ? 'debug' : options.backendOnly ? 'backend-only' : 'dev'}）`)

  const children = [
    spawnChild(storeCommand, storeEnvironment, HOMEOS_STORE),
    spawnChild(appCommand, appEnvironment, APP_BACKEND),
  ]

  if (!options.backendOnly) {
    const frontendEnvironment = { ...baseEnvironment }
    children.push(
      spawnChild(viteDevCommand('frontend/vite.config.ts', options.host), frontendEnvironment, HOMEOS_APP),
      spawnChild(viteDevCommand('frontend/vite.config.ts', options.host), frontendEnvironment, HOMEOS_STORE),
    )
  }

  let exitCode = 0
  for (const child of children) {
    child.on('exit', (code, signal) => {
      if (signal) return
      if (typeof code === 'number' && code !== 0) exitCode = code
    })
  }
  try {
    let interrupted = false
    const onSignal = () => {
      interrupted = true
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)

    if (!options.backendOnly) {
      console.log(`前端 HMR  主应用   http://${HOST}:${VITE_3D_PORT}/`)
      console.log(`          授权商店 http://${HOST}:${VITE_STORE_PORT}/`)
    }
    console.log(`后端 API  主应用   http://${HOST}:${APP_PORT}/login`)
    console.log(`          授权商店 http://${HOST}:${STORE_PORT}/`)
    if (options.debug) {
      console.log(`调试器    主应用   ${DEBUG_APP_PORT}（IDE attach，热重载保留）`)
      console.log(`          授权商店 ${DEBUG_STORE_PORT}（IDE attach，热重载保留）`)
    }
    // 就绪确认：端口进入监听态即返回，比固定 sleep 更可靠
    {
      const expected = [
        [Number(APP_PORT), '主应用 API'],
        [Number(STORE_PORT), '授权商店 API'],
      ]
      if (!options.backendOnly) {
        expected.push([Number(VITE_3D_PORT), '主应用 Vite'], [Number(VITE_STORE_PORT), '授权商店 Vite'])
      }
      const ready = await Promise.all(
        expected.map(async ([portNumber, name]) => [
          portNumber,
          name,
          await waitForPort(portNumber, { timeoutMs: 20_000, shouldStop: () => interrupted }),
        ]),
      )
      const pending = ready.filter(([, , ok]) => !ok)
      if (interrupted) {
        // 用户按了 Ctrl-C
      } else if (pending.length) {
        if (!exitCode) exitCode = 1
        console.log(`⚠ 20 秒内未进入监听态：${pending.map(([p, name]) => `${p}（${name}）`).join('、')}`)
        console.log('  子进程日志在上面；常见原因是依赖未装全或端口被上一次的残留进程占住。')
      } else {
        console.log('✓ 服务已就绪。')
      }
    }
    if (!options.backendOnly) {
      console.log('改页面走 HMR 地址。改 runtime 另开：bun run --cwd homeos dev:runtime')
    }
    writeServingMarker({ app: Number(APP_PORT), store: Number(STORE_PORT) })
    if (!LOOPBACK_BIND_HOSTS.has(options.host)) {
      const lanAddress = primaryLanAddress()
      console.log('')
      console.log(`已绑定 ${options.host}，同网段设备用下面的地址访问（Host 与 Origin 会随之校验，无需额外配置）：`)
      if (lanAddress) {
        if (!options.backendOnly) {
          console.log(`局域网 HMR  主应用   http://${lanAddress}:${VITE_3D_PORT}/`)
          console.log(`            授权商店 http://${lanAddress}:${VITE_STORE_PORT}/`)
        }
        console.log(`局域网 API  主应用   http://${lanAddress}:${APP_PORT}/`)
        console.log(`            授权商店 http://${lanAddress}:${STORE_PORT}/`)
      } else {
        const ports = options.backendOnly
          ? `${APP_PORT}/${STORE_PORT}`
          : `${APP_PORT}/${STORE_PORT}/${VITE_3D_PORT}/${VITE_STORE_PORT}`
        console.log(`  （没探到局域网地址，请自行查看本机 IP；端口 ${ports}）`)
      }
      console.log(
        '  支付渠道需要真实凭据（支付宝沙箱凭据见 homeos-store/backend/api/modules/payments/providers/alipay/）；未配置时下单会 503。',
      )
    }

    while (!interrupted && children.every(childAlive)) {
      await sleep(400)
    }

    for (const child of children) {
      if (typeof child.exitCode === 'number' && child.exitCode !== 0 && !exitCode) exitCode = child.exitCode
    }
    return exitCode
  } finally {
    await shutdown(children)
  }
}

main().then(
  (code) => process.exit(code ?? 0),
  (error) => {
    console.error(`⚠ ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  },
)
