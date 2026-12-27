/** 性能档位固定为华丽模式（high）：不再提供档位切换，也不随设备能力或帧率自动降档。 */
type PerfMode = 'high' | 'medium' | 'low'

/** 当前终端实际生效的档位：固定为华丽模式（high） */
export function resolveEffectivePerformanceMode(_saved?: string | null): PerfMode {
  return 'high'
}
