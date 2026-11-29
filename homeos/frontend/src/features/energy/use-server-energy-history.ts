/**
 * 服务端能耗聚合（日/月表）→ 弹窗列表的数据源。
 *
 * 为什么需要：能耗弹窗原本只读 HA 属性里的 `daylist` / `monthlist`。一旦集成只暴露
 * 余额实体、或属性列表只有几天，弹窗就是空白 —— 而服务端日/月聚合表里其实有完整数据
 * （含国网 30 天日列表、回填补的历史）。这里按 `M`（30 天）/ `Y`（12 个月）各拉一次，
 * 转成与属性列表相同的条目形状，交给原有解析器复用，避免两套渲染逻辑。
 *
 * 口径取舍：
 * - 服务端除了「用量」，还会按 ``pricing`` 分区给电（``unit == kWh``）逐点算出费用；
 *   这里必须把 ``cost`` 一起带进条目，否则月视图的「费用」列/曲线恒为 0。燃气与水
 *   服务端不给费用（按电价算会得到看似合理的错数），条目里不写 ``cost`` —— 用属性条目
 *   合并时 ``undefined`` 会盖掉属性里的费用字段。
 * - 服务端不可用（未登录 / 未授权 / 表还没数据）时保持空数组，弹窗继续用 HA 属性，
 *   不抛错、不阻塞弹窗打开。
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { getEnergyHistory, type EnergyHistoryPoint } from '@/domain/api/energy'

/** 与属性列表同形状的原始条目（交给 parseDayItem / parseMonthItem 解析）。 */
export type ServerListItems = Record<string, unknown>[]

/**
 * 服务端曲线点 → 弹窗条目。
 *
 * ``cost`` 只在服务端给出有限数值时写入：非电（燃气/水）的 ``cost`` 是 ``null``，若写成
 * ``cost: undefined``，``preferServerList`` 的 ``{...属性, ...服务端}`` 会把它盖到属性条目
 * 原有的费用字段上，列表会重新变回 ``--``。
 */
function toServerItem(point: EnergyHistoryPoint, dateKey: 'day' | 'month'): Record<string, unknown> {
  const item: Record<string, unknown> = { [dateKey]: point.date, usage: point.value }
  if (typeof point.cost === 'number' && Number.isFinite(point.cost)) item.cost = point.cost
  return item
}

export interface ServerEnergyLists {
  dayItems: Ref<ServerListItems>
  monthItems: Ref<ServerListItems>
  /** 近 30 天费用（元）：服务端按 pricing 分区算出；无电价/非电时为 null */
  cost: Ref<number | null>
  /** 费用的数据来源是估算（峰谷模式按段时长占比拆分，日粒度无法精算） */
  costEstimated: Ref<boolean>
  /** 用能单位（电 kWh / 燃气、水 m³） */
  unit: Ref<string>
  reload: () => Promise<void>
}

/**
 * 拉取服务端日/月聚合，产出弹窗可直接消费的条目数组。
 *
 * @param enabled 电 / 燃气 / 水务账户都启用。报表按 ``unit`` 分组，因此不同单位不会串味。
 * @param unit 该能源卡要的单位（``kWh`` 电 / ``m³`` 气与水）。**必须传**：聚合表里
 *   电与气的行并存，不声明就等于求混合和 —— 电力卡会凭空多出燃气的数字。
 */
export function useServerEnergyHistory(enabled: Ref<boolean>, unit: Ref<string>): ServerEnergyLists {
  const dayItems = ref<ServerListItems>([])
  const monthItems = ref<ServerListItems>([])
  const cost = ref<number | null>(null)
  const costEstimated = ref(false)
  const unitLabel = ref('kWh')
  let loading = false
  let disposed = false

  async function reload() {
    if (!enabled.value || loading || disposed) return
    loading = true
    try {
      const requestedUnit = unit.value
      const [monthlyResponse, yearlyResponse] = await Promise.all([
        getEnergyHistory('M', undefined, requestedUnit),
        getEnergyHistory('Y', undefined, requestedUnit),
      ])
      if (disposed) return
      const monthly = monthlyResponse.data
      const yearly = yearlyResponse.data
      // `empty` 表示服务端这张表还没有该家庭的数据：保持空数组，让弹窗回退到属性列表。
      //
      // 字段名必须用**中性**的 `usage`，不能沿用电力专有的 `dayEleNum` / `monthEleNum`：
      // 燃气与水的解析器只认 `usage` / `cycleTotalVolume`，拿电名字写进去等于让燃气卡
      // 把每一天都解析成 0（日历重新变回整片 `--`）。合并属性条目时另一个后果更隐蔽 ——
      // 属性里那份 `usage` 会盖住同一条目的服务端数值，日期来自服务端、用量来自上个月。
      dayItems.value = monthly.source === 'empty' ? [] : monthly.series.map((point) => toServerItem(point, 'day'))
      monthItems.value = yearly.source === 'empty' ? [] : yearly.series.map((point) => toServerItem(point, 'month'))
      // 费用与单位只在服务端有数据时采用：空表时保持 null，弹窗回退到属性里的单价。
      cost.value = monthly.cost ?? null
      costEstimated.value = monthly.costEstimated === true
      unitLabel.value = monthly.unit || requestedUnit
    } catch {
      // 服务端不可用属正常降级路径：清空，弹窗继续读 HA 属性。
      dayItems.value = []
      monthItems.value = []
      cost.value = null
      costEstimated.value = false
    } finally {
      loading = false
    }
  }

  onMounted(() => {
    void reload()
  })
  onBeforeUnmount(() => {
    disposed = true
  })

  return { dayItems, monthItems, cost, costEstimated, unit: unitLabel, reload }
}
