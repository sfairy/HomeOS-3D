import { computed, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { fetchEventStats, fetchEvents } from '@/modules/entities/api/entities'
import { createFetchSequence } from '@/core/base/browser'
import { readLocalStorage, writeLocalStorageJson } from '@/core/base/local-storage'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { countOfflineDevices } from '@/modules/entities/model/device-group-model'
import type { EventLogStats } from '@/modules/devices/model/device'

/**
 * 设备事件统计 Composable。
 * @param entityId 目标实体 ID（响应式）。
 * @param hours    统计时间窗口（小时），默认 168（7 天）。
 * @param visible  可选的可见性开关；为 false 时跳过请求。
 * @returns loading / error / stats / hourlyBuckets / refresh（refresh 等价于 fetchStats）。
 */
export function useDeviceEventStats(entityId: Ref<string>, hours: Ref<number> = ref(168), visible?: Ref<boolean>) {
  // 是否正在加载中
  const loading = ref(false)
  // 错误信息（空串表示无错误）
  const error = ref('')
  // 事件统计结果；无 entity_id 或加载失败时为 null
  const stats = ref<EventLogStats | null>(null)
  // 24 维小时分桶数组，索引 0~23 对应 0~23 点的事件数
  const hourlyBuckets = ref<number[]>([])
  // 请求序号守卫，确保只有最新一次请求的结果会写入状态
  const seqGuard = createFetchSequence()

  /**
   * 拉取事件统计数据并构建小时分桶。
   *
   * 副作用：会修改 loading / error / stats / hourlyBuckets；过期序号的响应会被丢弃。
   * 调用场景：
   *   - watch 监听 entityId / hours / visible 时自动调用。
   *   - 外部组件通过返回的 refresh 手动刷新。
   */
  async function fetchStats() {
    if (visible && !visible.value) return
    const id = entityId.value?.trim()
    const seq = seqGuard.next()
    if (!id) {
      stats.value = null
      hourlyBuckets.value = []
      return
    }
    loading.value = true
    error.value = ''
    try {
      // 并行拉取统计数据与原始事件，提升首屏速度
      const [statsRes, eventsRes] = await Promise.all([
        fetchEventStats({ hours: hours.value, entity_id: id }),
        fetchEvents({ entity_id: id, hours: hours.value, limit: 500 }),
      ])
      if (!seqGuard.isCurrent(seq)) return
      stats.value = statsRes.data as EventLogStats

      // 初始化 24 个桶为 0
      const buckets = new Array(24).fill(0)
      const events = eventsRes.data?.events || []
      for (const ev of events) {
        // 优先使用 createdAt，回退到 last_changed，再回退到当前时间
        const ts = new Date(ev.createdAt || ev.last_changed || Date.now())
        // 用事件发生时刻的小时数作为桶下标
        buckets[ts.getHours()]++
      }
      hourlyBuckets.value = buckets
    } catch {
      if (!seqGuard.isCurrent(seq)) return
      // 翻译：错误提示文案
      error.value = '加载事件统计失败'
      stats.value = null
      hourlyBuckets.value = []
    } finally {
      if (seqGuard.isCurrent(seq)) loading.value = false
    }
  }

  // 监听关键依赖：entityId、时间窗口、可见性，任一变化即重新加载
  watch(
    [entityId, hours, () => visible?.value],
    () => {
      if (visible && !visible.value) return
      void fetchStats()
    },
    { immediate: true },
  )

  return { loading, error, stats, hourlyBuckets, refresh: fetchStats }
}

// localStorage 中的存储 key
const STORAGE_KEY = 'homeos:device-health-trend'
// 最多保留的天数（窗口大小）
const MAX_DAYS = 14

/**
 * 单日健康快照结构。
 */
interface DeviceHealthSnapshot {
  // 日期 key，格式 YYYY-MM-DD
  day: string
  // 当日离线设备数（state 为 unavailable / unknown）
  offline: number
  // 当日低电量设备数（battery_level <= 20）
  lowBattery: number
  // 当日实体总数
  total: number
}

/**
 * 生成当天的日期 key（YYYY-MM-DD，本地时区）。
 *
 * @returns 形如 "2025-01-31" 的字符串。
 */
function todayKey() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 从 localStorage 读取历史快照。
 *
 * @returns 快照数组；读取或解析失败时返回空数组。
 */
function readTrend(): DeviceHealthSnapshot[] {
  try {
    const raw = readLocalStorage(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as DeviceHealthSnapshot[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * 将快照数组写入 localStorage（仅保留最近 MAX_DAYS 天）。
 *
 * @param rows 待持久化的快照数组。
 */
function writeTrend(rows: DeviceHealthSnapshot[]) {
  try {
    writeLocalStorageJson(STORAGE_KEY, rows.slice(-MAX_DAYS))
  } catch {
    // 容量超限或隐私模式等场景下静默忽略
  }
}

/**
 * 设备健康趋势 Composable。
 *
 * @returns trend（历史快照）/ current（当前快照）/ sampleToday / refresh（等价于 sampleToday）。
 */
export function useDeviceHealthTrend() {
  const entitiesStore = useEntitiesStore()
  // 初始化时立即从 localStorage 读取历史快照
  const trend = ref<DeviceHealthSnapshot[]>(readTrend())

  /**
   * 当前实体的健康快照（实时计算）。
   * 通过访问 entitiesStore.derivedEpoch 显式建立响应式依赖，
   * 一旦 store 中实体状态变化，computed 即自动重算。
   */
  const current = computed(() => {
    // 触碰 derivedEpoch 以建立响应式依赖
    void entitiesStore.derivedEpoch
    const devices = entitiesStore.entities
    const keys = Object.keys(devices)
    const offlineIds: string[] = []
    let lowBattery = 0
    for (const key of keys) {
      const d = devices[key]
      // 不可用 / 未知状态视为离线
      if (d.state === 'unavailable' || d.state === 'unknown') offlineIds.push(key)
      const level = d.attributes?.battery_level
      // battery_level 为数值且 <= 20 视为低电量
      if (typeof level === 'number' && level <= 20) lowBattery++
    }
    return {
      // 按**设备**计：趋势图的纵轴是「离线设备数」，按实体算会让一台多传感器设备
      // 贡献 5~10 个点，趋势看起来像整批掉线而实际只是几台。
      offline: countOfflineDevices(offlineIds, devices),
      lowBattery,
      total: keys.length,
    }
  })

  /**
   * 采集当天快照：用最新 current 覆盖同日记录，再截断到 MAX_DAYS 内。
   *
   * 副作用：会写入 localStorage 并更新 trend.value。
   */
  function sampleToday() {
    const day = todayKey()
    const snap = current.value
    const rows = readTrend().filter((r) => r.day !== day)
    rows.push({ day, ...snap })
    writeTrend(rows)
    trend.value = rows.slice(-MAX_DAYS)
  }

  // 组件挂载时立即采样一次，保证当天数据可用
  onMounted(() => {
    sampleToday()
  })

  return { trend, current, sampleToday, refresh: sampleToday }
}
