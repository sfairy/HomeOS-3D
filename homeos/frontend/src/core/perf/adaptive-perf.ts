/**
 * 按实体规模自动调节前端性能参数
 */
import { ref } from 'vue'
import type { FrontendSection } from '@/core/config/frontend-config.types.ts'
import {
  getFrontendConfig,
  getLargeEntityThreshold,
  getWorkerDerivedThreshold,
  onConfigChange,
} from '@/core/config/frontend-config.store.ts'

type AdaptiveConfigKey = 'rebuildDebounceMs' | 'rebuildChunkSize'
type AdaptiveConfigBaseline = Pick<FrontendSection, AdaptiveConfigKey>

let lastAppliedCount = 0
let adaptiveConfigBaseline: AdaptiveConfigBaseline | null = null

const ADAPTIVE_KEYS: readonly AdaptiveConfigKey[] = ['rebuildDebounceMs', 'rebuildChunkSize']

const adaptiveTier = ref('high')

/**
 * @returns {{ tier: 'high'|'medium'|'low', reason: string, deviceMemory: number|null, cores: number }}
 */
export function probeDeviceProfile() {
  const cores = navigator.hardwareConcurrency || 4
  const mem = typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null
  let tier = 'high'
  const reasons: string[] = []

  if (mem != null && mem <= 4) {
    tier = 'medium'
    reasons.push(`deviceMemory=${mem}GB`)
  }
  if (cores <= 4) {
    tier = tier === 'high' ? 'medium' : 'low'
    reasons.push(`cores=${cores}`)
  }
  if (/Mobi|Android/i.test(navigator.userAgent) && cores <= 6) {
    tier = tier === 'high' ? 'medium' : tier
    reasons.push('mobile-tablet')
  }

  return { tier, reason: reasons.join(', ') || 'capable', deviceMemory: mem, cores }
}

/**
 * @returns {{ applied: boolean, suggestions: string[] }}
 */
export function applyAdaptiveFrontendPerf(entityCount: number) {
  if (!entityCount || entityCount === lastAppliedCount) {
    return { applied: false, suggestions: buildPerfSuggestions(entityCount) }
  }

  const cfg = getFrontendConfig()
  const largeEntityThreshold = getLargeEntityThreshold()
  const xlargeEntityThreshold = getWorkerDerivedThreshold()

  if (entityCount < largeEntityThreshold) {
    if (lastAppliedCount >= largeEntityThreshold && adaptiveConfigBaseline) {
      for (const key of ADAPTIVE_KEYS) {
        const baseline = adaptiveConfigBaseline[key]
        if (baseline != null) {
          cfg[key] = baseline
        }
      }
      adaptiveConfigBaseline = null
    }
    lastAppliedCount = entityCount
    return { applied: true, suggestions: buildPerfSuggestions(entityCount) }
  }

  lastAppliedCount = entityCount

  if (!adaptiveConfigBaseline) {
    adaptiveConfigBaseline = {} as AdaptiveConfigBaseline
    for (const key of ADAPTIVE_KEYS) {
      adaptiveConfigBaseline[key] = cfg[key]
    }
  }

  // 分级降级策略：按实体规模收紧派生索引重建的防抖与分块参数
  // - large 级（超过大实体阈值）：防抖 80ms 合并相邻变更，分块 600 条避免单任务阻塞主线程
  // - xlarge 级（超过 Worker 阈值）：进一步放大到防抖 180ms / 分块 1000 条，以实时性换流畅度
  const tier = entityCount >= xlargeEntityThreshold ? 'xlarge' : 'large'
  const targets: AdaptiveConfigBaseline =
    tier === 'xlarge'
      ? { rebuildDebounceMs: 180, rebuildChunkSize: 1000 } // 毫秒/条：超大实体规模目标
      : { rebuildDebounceMs: 80, rebuildChunkSize: 600 } // 毫秒/条：大实体规模目标

  let applied = false
  for (const key of ADAPTIVE_KEYS) {
    const value = targets[key]
    if ((cfg[key] ?? 0) < value) {
      cfg[key] = value
      applied = true
    }
  }

  return { applied, suggestions: buildPerfSuggestions(entityCount) }
}

function buildPerfSuggestions(entityCount: number): string[] {
  if (!entityCount) return []
  const largeEntityThreshold = getLargeEntityThreshold()
  const xlargeEntityThreshold = getWorkerDerivedThreshold()
  const tips: string[] = []
  if (entityCount >= largeEntityThreshold) {
    tips.push('实体数较多：已自动抬高 rebuildDebounceMs（可在专家配置覆盖）')
    tips.push(
      '实体数≥2000：确认「冷实体按需 WS」(wsPush.coldEntityOnDemand) 已开启，非可见实体不推、列表页 REST 按需补全',
    )
  }
  if (entityCount >= xlargeEntityThreshold) {
    tips.push('超大规模：保持 wsPush.coldEntityOnDemand，避免冷实体全量首推')
  }
  if (entityCount >= largeEntityThreshold) {
    tips.push('可在「系统诊断」启动基线采样，对比 derivedRebuilds / wsBatchCount / listenerCount')
  }
  return tips
}

export function resolvePerfShellClass(): string {
  return 'perf-high'
}

export { adaptiveTier }

onConfigChange(() => {
  lastAppliedCount = 0
  adaptiveConfigBaseline = null
})
