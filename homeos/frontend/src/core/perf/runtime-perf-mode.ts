/** 性能档位固定为华丽模式（high）：不再提供档位切换，也不随设备能力或帧率自动降档。 */
import { removeLocalStorage } from '@/core/base/local-storage'

type PerfMode = 'high' | 'medium' | 'low'

/** 旧版「用户手动选过性能档位」标记的存储键（已退役，启动时清理） */
const LEGACY_USER_SET_KEY = 'homeos:performanceMode:userSet'

/** 清理旧版性能档位遗留的本地存储标记 */
export function clearLegacyPerformanceModeStorage(): void {
  try {
    removeLocalStorage(LEGACY_USER_SET_KEY)
  } catch {
    /* 隐私模式下 localStorage 可能抛错，忽略即可 */
  }
}

/** 归一化性能档位：统一按华丽模式（high）处理 */
export function normalizePerfMode(_value: unknown): PerfMode {
  return 'high'
}

/** 当前终端实际生效的档位：固定为华丽模式（high） */
export function resolveEffectivePerformanceMode(_saved?: string | null): PerfMode {
  return 'high'
}
