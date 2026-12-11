/**
 * 工程台账断言：把 `docs/engineering/*.md` 里「已处理 / 已消除 / 已强制」的结论
 * 变成可执行断言。
 *
 * 背景：`bucket-filename-sweep.md` 曾把四项未执行的改名写成「已处理」，而它的证据
 * 文件是 0 行；`studio/index.ts` 声称「由 scripts/check-studio-deps.mjs 强制」但该脚本
 * 不存在。台账不可信时，任何按台账验收的动作都会误判为完成 —— 这条检查就是防止
 * 「文档说做了、代码没做」再次发生。
 *
 * 只做**可机械验证**的断言（路径存在性 / 目录形态 / 桶名集合）。语义类结论不在这里。
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const FRONTEND_SRC = 'homeos/frontend/src'
const BACKEND_SRC = 'homeos/backend/src'
const STORE_BACKEND_SRC = 'homeos-store/backend/src'
const STORE_FRONTEND_SRC = 'homeos-store/frontend/src'
const SHARED_SRC = 'packages/shared/src'

/** 允许存在的 `X.ts|X.py` + `X/` 并存（URL 契约双入口，见 STRUCTURE-DECISIONS §2.4）。 */
const ALLOWED_FILE_DIR_PAIRS = new Set([
  'homeos/frontend/src/studio/runtime/core/stage.ts',
  'homeos/frontend/src/studio/runtime/config-ui/config-editor.ts',
])

/**
 * 已知未豁免桶名（`support` / `parts` / `wiring` / `services` / `shared` / `helpers` / `tools`）。
 * 目标是 0；每新增一个都必须改这里 —— 让「新增」在检查里暴露，而不是在评审里靠肉眼。
 *
 * 当前为 0：`authoring/interaction/tools.ts` 已拆为 `tool-selection.ts` + `floor-region-tools.ts`，
 * 旧条目躺在集合里却指向不存在的文件 —— 这类「台账指向已删除路径」本身就是本检查要防的事。
 */
const KNOWN_BUCKET_FILES = new Set()

const BUCKET_RE =
  /(^|\/)(helpers|support|parts|shared|wiring|services|utils|tools)\.(ts|py|mjs|css)$|_(support|parts|helpers)\.py$|-(support|parts|wiring|helpers)\.(ts|py)$/

const results = []

function record(ok, label, detail = '') {
  results.push({ ok, label, detail })
}

async function exists(relPath) {
  try {
    await stat(path.join(REPO_ROOT, relPath))
    return true
  } catch {
    return false
  }
}

async function walk(relDir, out = []) {
  let entries
  try {
    entries = await readdir(path.join(REPO_ROOT, relDir), { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue
    const rel = path.posix.join(relDir, entry.name)
    if (entry.isDirectory()) await walk(rel, out)
    else out.push(rel)
  }
  return out
}

// 1) 不得再出现指向已删除路径 `app/editor/` 的引用（注释也算：后人会照着去找）。
{
  const suspects = []
  for (const dir of [FRONTEND_SRC]) {
    for (const file of await walk(dir)) {
      if (!/\.(ts|vue)$/.test(file)) continue
      const text = await readFile(path.join(REPO_ROOT, file), 'utf8')
      if (text.includes('app/editor/')) suspects.push(file)
    }
  }
  record(suspects.length === 0, '无 stale `app/editor/**` 引用', suspects.join(', '))
}

// 2) 每个 domains/* 顶层目录都必须有 __init__.py（避免唯一一个命名空间包）。
{
  const domainsDir = path.join(REPO_ROOT, BACKEND_SRC, 'domains')
  const missing = []
  for (const entry of await readdir(domainsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '__pycache__') continue
    if (!(await exists(`${BACKEND_SRC}/domains/${entry.name}/__init__.py`))) missing.push(entry.name)
  }
  record(missing.length === 0, 'domains/* 均有 __init__.py', missing.join(', '))
}

// 2b) 商店后端的每个「含 .py 的包目录」都必须有 `__init__.py`（避免命名空间包与导入歧义）。
{
  const missing = []
  const stack = [STORE_BACKEND_SRC]
  while (stack.length) {
    const rel = stack.pop()
    let entries
    try {
      entries = await readdir(path.join(REPO_ROOT, rel), { withFileTypes: true })
    } catch {
      continue
    }
    const dirs = entries.filter((e) => e.isDirectory() && e.name !== '__pycache__')
    const files = entries.filter((e) => !e.isDirectory())
    const hasPy = files.some((e) => e.name.endsWith('.py'))
    if (hasPy && files.some((e) => e.name === '__init__.py') === false) missing.push(rel)
    for (const dir of dirs) stack.push(path.posix.join(rel, dir.name))
  }
  record(missing.length === 0, '商店后端每个包均有 __init__.py', missing.join(', '))
}

// 3) 源码树里不得有空目录（数据目录与缓存不在此列）。
{
  const emptyDirs = []
  const scanRoots = [FRONTEND_SRC, BACKEND_SRC, STORE_BACKEND_SRC, STORE_FRONTEND_SRC, SHARED_SRC, 'ops']
  for (const root of scanRoots) {
    const stack = [root]
    while (stack.length) {
      const rel = stack.pop()
      let entries
      try {
        entries = await readdir(path.join(REPO_ROOT, rel), { withFileTypes: true })
      } catch {
        continue
      }
      const dirs = entries.filter((e) => e.isDirectory() && e.name !== '__pycache__' && e.name !== 'node_modules')
      const files = entries.filter((e) => !e.isDirectory())
      if (rel !== root && dirs.length === 0 && files.length === 0) emptyDirs.push(rel)
      for (const dir of dirs) stack.push(path.posix.join(rel, dir.name))
    }
  }
  record(emptyDirs.length === 0, '源码树无空目录', emptyDirs.join(', '))
}

// 4) `X.ts|X.py` + `X/` 并存只允许登记的契约双入口。
{
  const unexpected = []
  for (const root of [FRONTEND_SRC, BACKEND_SRC, STORE_BACKEND_SRC, STORE_FRONTEND_SRC, SHARED_SRC]) {
    for (const file of await walk(root)) {
      if (!/\.(ts|py)$/.test(file)) continue
      const stem = file.replace(/\.(ts|py)$/, '')
      if (file.endsWith('/index.ts') || file.endsWith('/__init__.py')) continue
      if (await exists(stem)) {
        if (!ALLOWED_FILE_DIR_PAIRS.has(file)) unexpected.push(file)
      }
    }
  }
  record(unexpected.length === 0, 'X.ts/X.py 与 X/ 并存仅限已登记处', unexpected.join(', '))
}

// 5) 桶名文件只能减少不能增加：新增即失败，删掉后请同步缩小已知集合。
{
  const found = new Set()
  // `homeos/frontend/scripts` 与 `ops` 也要扫：`scripts/models/lib/parts.mjs` 曾因
  // 「只扫 src」且「正则只认 .ts/.py」两条同时漏掉，存活了很久。
  const scanRoots = [
    FRONTEND_SRC,
    BACKEND_SRC,
    STORE_BACKEND_SRC,
    STORE_FRONTEND_SRC,
    SHARED_SRC,
    'homeos/frontend/scripts',
    'homeos-store/frontend/scripts',
    'ops',
  ]
  for (const root of scanRoots) {
    for (const file of await walk(root)) {
      if (BUCKET_RE.test(file)) found.add(file)
    }
  }
  const added = [...found].filter((file) => !KNOWN_BUCKET_FILES.has(file))
  record(added.length === 0, `无新增桶名文件（已知 ${KNOWN_BUCKET_FILES.size} 个待改）`, added.join(', '))
}

// 5b) 合并残留的分段横幅必须清零（`/* ===== 以下来自 x.ts ===== */` 与 `# ===== x.py =====`）。
// 这些横幅指向的文件在第二轮合并后已不存在；留着会把读者引到不存在的模块。
{
  const BANNER_TS = /=====\s*以下来自\s/
  const BANNER_PY = /#\s*=====\s*[\w.]+\.py\s*=====/
  const hits = []
  for (const root of [FRONTEND_SRC, BACKEND_SRC, STORE_BACKEND_SRC, STORE_FRONTEND_SRC, SHARED_SRC]) {
    for (const file of await walk(root)) {
      if (!/\.(ts|vue|py)$/.test(file)) continue
      const text = await readFile(path.join(REPO_ROOT, file), 'utf8')
      const re = file.endsWith('.py') ? BANNER_PY : BANNER_TS
      if (re.test(text)) hits.push(file)
    }
  }
  record(hits.length === 0, '无合并残留分段横幅', hits.join(', '))
}

// 5c) 本轮已溶解的两处语义桶目录不得复活（复活通常意味着有人把改名又抄回来了）。
record(
  !(await exists(`${FRONTEND_SRC}/studio/dashboard-editor/home`)),
  'dashboard-editor/home 已拆为 canvas/ + boot/（不得复活）',
)
record(!(await exists(`${STORE_BACKEND_SRC}/payments/common`)), 'payments/common 已扁平化到 payments/（不得复活）')

// 6) 平台层不再有根级散落的 http 工具（已下沉到 core/http）。
record(!(await exists(`${BACKEND_SRC}/platform/http_cache.py`)), 'platform/http_cache.py 已下沉到 core/http')

// 7) 声明「由脚本强制」的路径必须真实存在（当前解除该声明；若重新声明则必须落地）。
record(
  !(await exists(`${FRONTEND_SRC}/studio/index.ts`)) ||
    !(await readFile(path.join(REPO_ROOT, `${FRONTEND_SRC}/studio/index.ts`), 'utf8')).includes(
      'check-studio-deps.mjs',
    ) ||
    (await exists('homeos/frontend/scripts/check-studio-deps.mjs')),
  'studio/index.ts 声明的强制脚本存在（若仍声明）',
)

let failed = 0
for (const { ok, label, detail } of results) {
  if (ok) console.log(`  ✓ ${label}`)
  else {
    failed += 1
    console.error(`  ✗ ${label}${detail ? `：${detail}` : ''}`)
  }
}

if (failed) {
  console.error(`\n工程台账断言失败 ${failed} 项。`)
  process.exit(1)
}
console.log(`\n工程台账断言通过（${results.length} 项）。`)
