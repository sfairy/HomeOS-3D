/**
 * 「长生命周期监听」登记守卫。
 *
 * 背景：`studio/**` 里有大量 `document.addEventListener` / `window.addEventListener`。
 * 挂在元素上的监听随元素一起被回收（无需特殊处理），但挂在 **document / window** 上的
 * 监听会跨路由存活 —— 不显式解除就是泄漏。这类泄漏在 typecheck 里完全看不见，
 * 只在「进出路由 N 次后」表现为越来越慢。
 *
 * 判定口径（只查**已迁移**的目录，避免一次性要求全仓整改）：
 * - 在 `MIGRATED_SCOPES` 里列出的文件，**不得**直接对 document / window 调
 *   `addEventListener`，必须经注入的 `EditorResources`（`resources.on(...)`）；
 * - 其它文件暂不检查 —— 它们由 `legacy-scope` 的窗口改写兜底，属渐进迁移的剩余部分。
 *
 * 每迁移一个模块，就把它加进 `MIGRATED_SCOPES`；这份清单只增不减，
 * 于是「已迁移的模块退回直接注册」会立刻失败。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const STUDIO = 'homeos/frontend/src/studio'

/**
 * 已迁到 `EditorResources` 的文件（相对 studio 根）。只增不减。
 *
 * 只收「长生命周期注册已全部改走 resources」的文件。元素级监听（`someButton.addEventListener`）
 * 随元素一起回收，不算在内 —— `boot/lifecycle.ts` 因此暂不列入：它是混合体，
 * 需要先把它那批 document/window 注册逐个迁完。
 */
const MIGRATED_SCOPES = new Map([
  ['authoring/app-runtime/keyboard-shortcuts.ts', '经 deps.resources 登记（window 键盘/网络/页面生命周期事件共 9 处）'],
])

/** 直接对 document / window / globalThis 注册的写法。 */
const DIRECT_LONG_LIVED = /\b(?:document|window|globalThis)\s*\.\s*addEventListener\s*\(/g

const failures = []
for (const [relPath, reason] of MIGRATED_SCOPES) {
  const abs = path.join(REPO_ROOT, STUDIO, relPath)
  let text
  try {
    text = await readFile(abs, 'utf8')
  } catch {
    failures.push(`${relPath} 不存在（清单过期）`)
    continue
  }
  // 允许的例外：`legacy-scope` 适配层自己、以及注释里的说明文字。
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
    .join('\n')
  const hits = [...code.matchAll(DIRECT_LONG_LIVED)].length
  if (hits > 0) {
    failures.push(`${relPath} 仍有 ${hits} 处直接注册（${reason}；应改为 resources.on(...)）`)
  }
}

if (failures.length) {
  console.error('长生命周期监听守卫：已迁移模块不得退回直接注册。')
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}

console.log(`长生命周期监听守卫通过：已迁移 ${MIGRATED_SCOPES.size} 个模块均经 EditorResources 登记。`)
for (const [relPath, reason] of MIGRATED_SCOPES) console.log(`  · ${relPath} —— ${reason}`)
