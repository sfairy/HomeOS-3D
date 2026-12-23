/** 毛玻璃渲染策略：native（实时 blur）| static（伪毛玻璃）| auto（触屏/static） */
import { applyPerfTierDocument } from '@/core/perf/tier-document'

/**
 * 检测当前环境是否为粗指针（触屏设备）。触屏通常不具备实时 blur 性能。
 * @returns 触屏返回 true
 */
function isCoarsePointer() {
  if (typeof matchMedia !== 'function') return false
  return matchMedia('(pointer: coarse)').matches
}

/**
 * @param {string} [override] layoutConfig.glassEffect
 * @returns {'native'|'static'}
 */
function resolveGlassEffect(override: string | null | undefined): 'native' | 'static' {
  const mode = override || 'auto'
  if (mode === 'native') return 'native'
  if (mode === 'static') return 'static'
  if (isCoarsePointer()) return 'static'
  return 'native'
}

/** 写入 documentElement data-glass-effect */
export function applyGlassEffectDocument(override: string | null | undefined) {
  if (typeof document === 'undefined') return
  // 性能档位固定为华丽模式，始终写入 high（幂等）。
  applyPerfTierDocument()
  const effect = resolveGlassEffect(override)
  // 档位没变就一个属性都不写：入户页会在挂载前后各调一次，写入同样的值仍会挂一次
  // attribute mutation —— 那是多余的一次样式失效判定，正是要避免的开销。
  if (document.documentElement.dataset.glassEffect === effect) return
  document.documentElement.dataset.glassEffect = effect
}

/**
 * 首帧之前先按**设备**定一次 glass 档位（不看配置）。
 *
 * 只靠配置到达后的 `setupGlassEffectSync()` 写属性是不够的：那在入户页是**挂载之后**，
 * 手机/平板上的第一帧会按「无属性 = native」渲染，真的跑一遍 `backdrop-filter: blur()`，
 * 配置回来瞬间又翻成 `static` 实底 —— 表单整体变一次色、变一次模糊，是入户页最刺眼的一下。
 *
 * 这里用的判定与 `resolveGlassEffect(undefined)` 完全一致（粗指针 → static），
 * 因此配置若说 `auto`，后续写入的值与本函数**相同**、不会产生任何翻转；
 * 只有用户显式选了 native/static 时才覆盖，那是配置意图，不是闪烁。
 */
export function primeGlassEffectDocument() {
  if (typeof document === 'undefined') return
  // 后端渲染已写过就不覆盖（保留服务端判定）。
  if (document.documentElement.dataset.glassEffect) return
  applyGlassEffectDocument(undefined)
}

/** 当前同步会话的销毁函数（重复启动时先回收旧的） */
let teardown: (() => void) | null = null

/** glass 同步所需的布局配置子集（glassEffect） */
type LayoutConfigForGlass = {
  glassEffect?: string
} | null

/** 启动全局 glass 策略同步 */
export function setupGlassEffectSync(getLayoutConfig: (() => LayoutConfigForGlass) | null | undefined) {
  teardown?.()
  const sync = () => {
    const layout = typeof getLayoutConfig === 'function' ? getLayoutConfig() : null
    applyGlassEffectDocument(layout?.glassEffect)
  }
  sync()
  teardown = () => {
    teardown = null
  }
  return teardown
}
