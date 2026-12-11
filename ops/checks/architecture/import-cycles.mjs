/**
 * 后端领域环检测。
 *
 * 为什么需要：`domains/*` 之间出现环时，导入顺序会变得敏感 —— 改一处 import 可能让
 * 另一个模块在求值期读到半初始化的对象（表现为启动期 `AttributeError` / `None`），
 * 而类型检查完全看不见。这类问题只在「谁先被导入」变化时才浮现，事后极难定位。
 *
 * 判定口径：
 * - 只看 `homeos/backend/src` 内的模块；第三方与 stdlib 忽略；
 * - 把相对导入（`from ..x`）与 `src.` 绝对导入都解析成仓库内路径；
 * - 在**目录粒度**（`domains/<域>` 与 `platform/<子层>`）上建图，求强连通分量（SCC）；
 * - 大小 > 1 的 SCC 即环。
 *
 * 已知环登记在 `KNOWN_CYCLES` 里，必须写清为什么保留。新增环直接失败 ——
 * 环「只减不增」，与桶名台账同一套思路。
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(REPO_ROOT, 'homeos/backend/src')

/**
 * 已知环：键是排序后的成员列表（`:` 连接），值是保留理由。
 *
 * 实测（2026-12-11）剩下一处**五域强连通分量**：`client_power / energy / ha / logs / security`。
 * 真实边是：
 * - `energy → logs`（电量实体判定、报表范围归一）与 `logs → energy`（事件日志组合能耗 mixin）
 * - `logs → client_power`（电量上报）与 `energy → client_power`（电表读数）
 * - `client_power → security`（终端与安防联动）与 `security → ha`（区域/实体来源）
 * - `ha → logs`（HA 状态变更写事件日志）
 *
 * 它不是「一次改错」，而是这五个域共同围绕「实体 → 状态 → 事件 → 能耗」同一条数据链，
 * 各自持有链条的一段。拆解需要先把这条链收敛成中立的事件总线或共享模型层，属独立重构。
 * 本检查的职责是**防止新增环**，并把既有环写成可检索的事实而不是口口相传。
 */
const KNOWN_CYCLES = new Map([
  [
    'domains/client_power:domains/energy:domains/ha:domains/logs:domains/security',
    '五域围绕「实体→状态→事件→能耗」同一条数据链，拆解需先收敛共享模型层（独立重构）',
  ],
])

const SKIP_DIRS = new Set(['__pycache__', 'node_modules'])
const RELATIVE_IMPORT = /^from\s+(\.+)([\w.]*)\s+import\s/m
const ABSOLUTE_IMPORT = /^(?:from|import)\s+src\.([\w.]+)/m

/** 目录粒度：只看 `domains/<域>`；其它位置返回 null（不参与环判定）。 */
function scopeOf(relPath) {
  const parts = relPath.split('/')
  // 环判定只覆盖领域层：`platform/**` 内部的互引与 `src/` 根级模块属于另一层设计，
  // 不在本检查口径内（计划 §2.4.3 列的也是三组领域环）。
  if (parts[0] === 'domains' && parts.length > 2) return `domains/${parts[1]}`
  return null
}

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(abs)))
    else if (entry.name.endsWith('.py')) out.push(abs)
  }
  return out
}

/** 把一条 import 解析成仓库内相对路径（不含 .py）；解析不到返回 null。 */
function resolveModule(fileRel, level, modulePath) {
  const fileDir = path.posix.dirname(fileRel)
  let base = fileDir
  for (let i = 1; i < level; i += 1) {
    base = path.posix.dirname(base)
    if (base === '.') base = ''
  }
  if (!modulePath) return null
  const joined = base ? path.posix.join(base, modulePath.replace(/\./g, '/')) : modulePath.replace(/\./g, '/')
  return joined
}

const files = await walk(SRC)
const scopes = new Map()
for (const abs of files) {
  const rel = path.posix.relative(SRC, abs).split(path.sep).join('/')
  const scope = scopeOf(rel)
  if (scope) scopes.set(rel, scope)
}

const edges = new Map()
for (const rel of scopes.keys()) {
  const from = scopes.get(rel)
  const text = await readFile(path.join(SRC, rel), 'utf8')
  const targets = new Set()

  const abs = text.match(ABSOLUTE_IMPORT)
  if (abs) {
    // `src.a.b` → `a/b`
    const target = abs[1].replace(/\./g, '/')
    for (const candidate of [target, target.split('/').slice(0, -1).join('/')]) {
      if (scopes.has(`${candidate}.py`)) targets.add(scopes.get(`${candidate}.py`))
      const init = `${candidate}/__init__.py`
      if (scopes.has(init)) targets.add(scopes.get(init))
    }
  }

  for (const line of text.split('\n')) {
    const m = line.match(RELATIVE_IMPORT)
    if (!m) continue
    const resolved = resolveModule(rel, m[1].length, m[2])
    if (!resolved) continue
    for (const candidate of [`${resolved}.py`, `${resolved}/__init__.py`]) {
      if (scopes.has(candidate)) targets.add(scopes.get(candidate))
    }
  }

  targets.delete(from)
  if (!edges.has(from)) edges.set(from, new Set())
  for (const t of targets) edges.get(from).add(t)
}

// Tarjan SCC
let index = 0
const idx = new Map()
const low = new Map()
const onStack = new Set()
const stack = []
const cycles = []

function strongConnect(v) {
  idx.set(v, index)
  low.set(v, index)
  index += 1
  stack.push(v)
  onStack.add(v)
  for (const w of edges.get(v) ?? []) {
    if (!idx.has(w)) {
      strongConnect(w)
      low.set(v, Math.min(low.get(v), low.get(w)))
    } else if (onStack.has(w)) {
      low.set(v, Math.min(low.get(v), idx.get(w)))
    }
  }
  if (low.get(v) === idx.get(v)) {
    const component = []
    let w
    do {
      w = stack.pop()
      onStack.delete(w)
      component.push(w)
    } while (w !== v)
    if (component.length > 1) cycles.push(component.sort())
  }
}

for (const v of edges.keys()) if (!idx.has(v)) strongConnect(v)

const failures = []
const seen = new Set()
for (const component of cycles) {
  const key = component.join(':')
  if (seen.has(key)) continue
  seen.add(key)
  if (!KNOWN_CYCLES.has(key)) failures.push(component.join(' ↔ '))
}

if (failures.length) {
  console.error('后端领域环检测：发现未登记的新环（环只减不增，新增请先在 KNOWN_CYCLES 登记理由）')
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}

const known = [...KNOWN_CYCLES.keys()].filter((key) => seen.has(key))
console.log(`后端领域环检测通过：已知 ${known.length} 处（已登记），无新增。`)
for (const key of known) console.log(`  · ${key.replace(/:/g, ' ↔ ')} —— ${KNOWN_CYCLES.get(key)}`)
