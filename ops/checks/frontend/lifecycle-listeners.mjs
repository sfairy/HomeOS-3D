/** 「长生命周期监听」登记守卫。判定口径（只查**已迁移**的目录，避免一次性要求全仓整改）。 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { REPO_ROOT } from '../../shared/repo.mjs'

const STUDIO = 'homeos/frontend/src/studio'

/** 已迁到 `EditorResources` 的文件（相对 studio 根）。 */
const MIGRATED_SCOPES = new Map([
  ['authoring/app/runtime/keyboard-shortcuts.ts', '经 deps.resources 登记（window 键盘/网络/页面生命周期事件共 9 处）'],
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
