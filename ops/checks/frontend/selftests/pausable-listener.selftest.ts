/**
 * usePausableStateListener 双暂停源（keep-alive deactivated + document hidden）真值表回归。
 *
 * 背景：早期实现只用单一 `document.hidden` 判定暂停，keep-alive 停用中的页面仍持续订阅，
 * 或从隐藏恢复时误覆盖停用状态提前恢复订阅。这里锁定两个暂停源相互独立、任一为真即暂停。
 */
import { resolvePausableListenerPaused } from '../../../../homeos/frontend/src/modules/entities/composables/use-pausable-state-listener'

const failures: string[] = []
function check(label: string, condition: boolean, detail = '') {
  if (!condition) failures.push(detail ? `${label}（${detail}）` : label)
}

// ── 1. 真值表：任一暂停源为真都必须保持暂停
check('均未暂停 -> 运行', resolvePausableListenerPaused(false, false) === false)
check('仅 keep-alive 停用 -> 暂停', resolvePausableListenerPaused(true, false) === true)
check('仅标签页隐藏 -> 暂停', resolvePausableListenerPaused(false, true) === true)
check('两者同时为真 -> 暂停', resolvePausableListenerPaused(true, true) === true)

// ── 2. 状态序列模拟：hidden 与 deactivated 互相不能覆盖
{
  let deactivated = false
  let hidden = false
  let paused = resolvePausableListenerPaused(deactivated, hidden)
  const apply = () => {
    paused = resolvePausableListenerPaused(deactivated, hidden)
    return paused
  }
  deactivated = true
  check('停用后进入暂停', apply() === true)
  hidden = true
  check('停用且隐藏仍暂停', apply() === true)
  // 标签页重新可见，但 keep-alive 仍处于停用：不得恢复订阅
  hidden = false
  check('隐藏解除但停用未解除仍暂停', apply() === true)
  // keep-alive 重新激活，此时标签页可见：恢复订阅
  deactivated = false
  check('两个暂停源同时解除才恢复', apply() === false)
  // 运行中标签页隐藏：暂停
  hidden = true
  check('运行中标签页隐藏暂停', apply() === true)
  // 隐藏中 keep-alive 停用再激活：仍暂停
  deactivated = true
  check('隐藏中停用仍暂停', apply() === true)
  deactivated = false
  check('隐藏中激活仍暂停', apply() === true)
  hidden = false
  check('全部解除恢复运行', apply() === false)
  void paused
}

if (failures.length) {
  console.error(`pausable-listener 自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('pausable-listener 自检通过：双暂停源真值表与互不覆盖序列均通过。')
