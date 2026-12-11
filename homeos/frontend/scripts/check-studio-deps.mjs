/**
 * studio 子系统的依赖边界：根（非 studio）代码只允许 `import ... from '@/studio'`。
 *
 * 这条规则此前只写在 `studio/index.ts` 的注释里，声称「由 scripts/check-studio-deps.mjs
 * 强制（白名单只减不增）」，但脚本从未落地 —— 于是 `features/**` 直接 import
 * `@/studio/panel-renderer/...` 内部实现，没有任何机制拦得住。
 *
 * 判定：
 * - 只扫 `homeos/frontend/src`（不含 `src/studio` 自身）；
 * - 命中 `from '@/studio/<非空>'` 即深度导入；
 * - `ALLOWLIST` 是既存欠债，只减不增：新增一条就必须先改这里，评审时可见。
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../src')
const STUDIO_DIR = path.join(SRC, 'studio')

/** 既存深度导入（只减不增）。修掉一条就删一行。 */
const ALLOWLIST = new Set([
  // features 直接引用面板渲染器的两处（见 STRUCTURE-DECISIONS「features 不得 import studio」）。
  'features/dashboard/shell/RightSidebar.vue: @/studio/panel-renderer/controls/page-background-layer',
  'features/dashboard/shell/RightSidebar.vue: @/studio/panel-renderer/registry/asset-state',
  // 入口需要自定义元素注册工厂；上提后可删。
  'main.ts: @/studio/shared/picker/choice-control',
])

const DEEP_STUDIO_IMPORT = /from\s+['"]@\/studio\/([^'"]+)['"]/g

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(abs)))
    else if (/\.(ts|tsx|vue)$/.test(entry.name)) out.push(abs)
  }
  return out
}

const violations = []
for (const file of await walk(SRC)) {
  if (file.startsWith(STUDIO_DIR + path.sep)) continue
  const rel = path.relative(SRC, file).split(path.sep).join('/')
  const text = await readFile(file, 'utf8')
  for (const match of text.matchAll(DEEP_STUDIO_IMPORT)) {
    // `@/studio/index` 等价于 barrel 入口 `@/studio`，不算深度导入。
    if (match[1] === 'index') continue
    const key = `${rel}: @/studio/${match[1]}`
    if (!ALLOWLIST.has(key)) violations.push(key)
  }
}

if (violations.length) {
  console.error('studio 依赖边界违规（根代码只允许 import "@/studio"）：')
  for (const item of violations) console.error(`  ✗ ${item}`)
  console.error(`\n共 ${violations.length} 处。修正后请同步缩小 scripts/check-studio-deps.mjs 的白名单。`)
  process.exit(1)
}

console.log(`studio 依赖边界通过（已知深度导入 ${ALLOWLIST.size} 处，只减不增）。`)
