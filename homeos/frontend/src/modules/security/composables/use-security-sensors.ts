import { ref, computed, watch, toRaw } from 'vue'
import { Activity, Flame, Droplets, Wind, DoorOpen } from '@lucide/vue'
import { getEntityDomain } from '@homeos/shared/entity'
import { buildHazardBindingMap, type HazardSensorKind } from '@homeos/shared/setup'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { isSecurityUtilityNoise } from '@/modules/security/model/sensor-filter'
import {
  CO_KEYS,
  DOOR_KEYS,
  GAS_KEYS,
  LEAK_KEYS,
  MOTION_KEYS,
  SENSOR_TYPE_LABELS,
  SMOKE_KEYS,
} from '../model/zone-room'
import { isSensorAlertState } from '@/modules/security/model/zone-mode'

/* 原 useSecuritySensors.ts 的实现 */

// 传感器关键词表与类型标签的**唯一真源**在 `zone-room.ts`（见文件顶部的 import）：
// 此前本文件抄了一份同样的数组，两处各自维护会让「哪些名字算烟感」在不同面板里不一致。

/** 危险传感器种类到内部类型字符串的映射 */
const HAZARD_KIND_TO_TYPE: Record<HazardSensorKind, string> = {
  smoke: 'smoke',
  gas: 'gas',
  leak: 'leak',
}

/**
 * 获取传感器类型标签
 * @param type 传感器类型
 * @returns 中文标签，未知类型原样返回
 */
function sensorLabel(type: string) {
  return SENSOR_TYPE_LABELS[type] ?? type
}

/**
 * 判断实体 ID 或名称是否包含任一关键字
 * @param id 实体 ID
 * @param name 实体名称
 * @param keys 关键字列表
 * @returns 是否匹配
 */
function matchAny(id: string, name: string, keys: string[]) {
  const lowerId = id.toLowerCase()
  const lowerName = (name || '').toLowerCase()
  return keys.some((k) => lowerId.includes(k) || lowerName.includes(k))
}

/**
 * 按关键字对未绑定传感器分类
 * @param id 实体 ID
 * @param name 实体名称
 * @returns 分类结果（含类型、排序、图标、颜色、CSS）；非安全传感器返回 null
 */
function classifySensor(id: string, name: string) {
  // 工具噪声（如空调状态）不归入安全传感器
  if (isSecurityUtilityNoise(id, name)) return null
  if (matchAny(id, name, SMOKE_KEYS))
    return {
      type: 'smoke',
      order: 0,
      iconComp: Flame,
      iconColor: 'text-red-400',
      css: 'sec-event-item--danger',
    }
  if (matchAny(id, name, GAS_KEYS))
    return {
      type: 'gas',
      order: 1,
      iconComp: Wind,
      iconColor: 'text-orange-400',
      css: 'sec-event-item--danger',
    }
  if (matchAny(id, name, CO_KEYS))
    return {
      type: 'co',
      order: 2,
      iconComp: Wind,
      iconColor: 'text-amber-400',
      css: 'sec-event-item--danger',
    }
  if (matchAny(id, name, LEAK_KEYS))
    return {
      type: 'leak',
      order: 3,
      iconComp: Droplets,
      iconColor: 'text-blue-400',
      css: 'sec-event-item--danger',
    }
  if (matchAny(id, name, DOOR_KEYS))
    return {
      type: 'door',
      order: 4,
      iconComp: DoorOpen,
      iconColor: 'text-sky-400',
      css: 'sec-event-item--sensor',
    }
  if (matchAny(id, name, MOTION_KEYS))
    return {
      type: 'motion',
      order: 5,
      iconComp: Activity,
      iconColor: 'text-yellow-400',
      css: 'sec-event-item--sensor',
    }
  return null
}
/**
 * 对已绑定的危险传感器分类（基于 HazardSensorKind）
 * @param kind 危险传感器种类
 * @returns 分类结果（含类型、排序、图标、颜色、CSS）
 */
function classifyBoundHazard(kind: HazardSensorKind) {
  const type = HAZARD_KIND_TO_TYPE[kind]
  if (type === 'smoke')
    return {
      type,
      order: 0,
      iconComp: Flame,
      iconColor: 'text-red-400',
      css: 'sec-event-item--danger',
    }
  if (type === 'gas')
    return {
      type,
      order: 1,
      iconComp: Wind,
      iconColor: 'text-orange-400',
      css: 'sec-event-item--danger',
    }
  // 水浸类型
  return {
    type,
    order: 3,
    iconComp: Droplets,
    iconColor: 'text-blue-400',
    css: 'sec-event-item--danger',
  }
}

type SensorClassification = ReturnType<typeof classifySensor>

/** 实体名称与未绑定分类缓存（键为实体对象引用，见 sensorInfoFor 注释） */
type EntitySensorInfo = {
  name: string
  sensor: SensorClassification
}
const entitySensorInfoCache = new WeakMap<object, EntitySensorInfo>()

/** 模块级共享：告警确认状态在导航角标与总览间一致 */
const acknowledgedSensorIds = ref(new Set<string>())

/**
 * 安防传感器聚合 composable
 * @returns 全量传感器列表、告警数、告警 Chip、统计卡片、过滤器与操作方法
 */
export function useSecuritySensors() {
  const entitiesStore = useEntitiesStore()
  const layoutStore = useLayoutStore()

  // 危险传感器绑定映射：entity_id -> HazardSensorKind
  const hazardBindingMap = computed(() => buildHazardBindingMap(layoutStore.layoutConfig.haConfig || {}))

  type SecuritySensorItem = {
    entity_id: string
    name: string
    domain: string
    alert: boolean
    type: string
    label: string
    order: number
    iconComp: typeof Flame
    iconColor: string
    css: string
    bound: boolean
    offline: boolean
  }
  type SensorRowCacheEntry = {
    entity: unknown
    bound: boolean
    boundKind: HazardSensorKind | undefined
    row: SecuritySensorItem
  }

  // 候选 ID 集合缓存：仅随传感器域成员增删或危险绑定变更重建，状态批次不再扫描全量实体表。
  let lastCandidateMembershipKey = ''
  let lastCandidateBindingMap: Map<string, HazardSensorKind> | null = null
  let candidateIds: string[] = []
  let candidateExplicitBound = new Map<string, boolean>()
  // 排序缓存：成员/绑定/名称/分类稳定时复用上一轮顺序，避免每个状态批次 O(n log n)。
  const c_collator = new Intl.Collator('zh-CN')
  let cachedSortedIds: string[] = []
  let cachedSortMeta = new Map<string, { name: string; order: number; bound: boolean }>()
  const sensorRowCache = new Map<string, SensorRowCacheEntry>()

  // 全量传感器列表：绑定优先，未绑定按关键字分类
  const allSensors = computed(() => {
    // 触发传感器 domain 纪元、成员纪元与 haConfig 的响应式依赖
    void entitiesStore.getDomainEpoch('binary_sensor')
    void entitiesStore.getDomainEpoch('sensor')
    void entitiesStore.getDomainMembershipEpoch?.('binary_sensor')
    void entitiesStore.getDomainMembershipEpoch?.('sensor')
    void layoutStore.layoutConfig.haConfig

    const bindingMap = hazardBindingMap.value
    // toRaw 快照：避免对全量实体逐键建立响应式依赖；失效由显式域 epoch 承担
    const raw = toRaw(entitiesStore.entities)

    /**
     * 解析名称与未绑定分类，按实体对象引用缓存。
     * state-update 每次写入都以新对象整体替换实体，因此同一对象引用必然对应同一份
     * 名称与属性，不会读到旧值；分类/关键字匹配因此只在新实体对象上执行一次。
     */
    function sensorInfoFor(eid: string, entity: (typeof raw)[string]) {
      // 实体已不在目录里：给占位名，不把实体 ID 末段当名字印到安防列表上。
      if (!entity) return { name: '未命名实体', sensor: null }
      const cached = entitySensorInfoCache.get(entity)
      if (cached) return cached
      const name = getEntityDisplayName(eid, entity) || '未命名实体'
      const info: EntitySensorInfo = { name, sensor: classifySensor(eid.toLowerCase(), name) }
      entitySensorInfoCache.set(entity, info)
      return info
    }

    const membershipKey = `${entitiesStore.getDomainMembershipEpoch?.('binary_sensor') ?? 0}:${
      entitiesStore.getDomainMembershipEpoch?.('sensor') ?? 0
    }`
    if (membershipKey !== lastCandidateMembershipKey || lastCandidateBindingMap !== bindingMap) {
      lastCandidateMembershipKey = membershipKey
      lastCandidateBindingMap = bindingMap
      const seen = new Set<string>()
      const ids: string[] = []
      const explicitBound = new Map<string, boolean>()
      // 绑定传感器始终参与候选（即使实体离线/缺失），确保离线占位不下沉。
      for (const eid of bindingMap.keys()) {
        if (!eid || seen.has(eid)) continue
        seen.add(eid)
        ids.push(eid)
        explicitBound.set(eid, true)
      }
      // 未绑定候选包含该域全部实体 ID（含 unavailable），可用性变化由状态纪元触发重算时再过滤，
      // 避免实体从 unavailable 恢复可用却不在候选缓存里。
      for (const eid of Object.keys(raw)) {
        const domain = getEntityDomain(eid)
        if (domain !== 'binary_sensor' && domain !== 'sensor') continue
        if (seen.has(eid)) continue
        seen.add(eid)
        ids.push(eid)
        explicitBound.set(eid, false)
      }
      candidateIds = ids
      candidateExplicitBound = explicitBound
      for (const id of [...sensorRowCache.keys()]) {
        if (!seen.has(id)) sensorRowCache.delete(id)
      }
      cachedSortedIds = []
      cachedSortMeta = new Map()
    }

    const seen = new Set<string>()
    const resolved: Array<{
      entity_id: string
      entity: (typeof raw)[string]
      name: string
      domain: string
      alert: boolean
      type: string
      label: string
      order: number
      iconComp: typeof Flame
      iconColor: string
      css: string
      bound: boolean
      offline: boolean
      boundKind: HazardSensorKind | undefined
    }> = []

    /**
     * 解析一个传感器候选
     * @param eid 实体 ID
     * @param bound 是否显式绑定
     */
    function resolveSensor(eid: string, bound: boolean) {
      if (!eid || seen.has(eid)) return
      seen.add(eid)
      const entity = raw[eid]
      const offline = !entity || entity.state === 'unavailable'
      // 未绑定离线传感器跳过，避免列表过长
      if (!bound && offline) return
      const { name, sensor } = sensorInfoFor(eid, entity)
      const boundKind = bindingMap.get(eid)
      const cls = boundKind ? classifyBoundHazard(boundKind) : sensor
      // 未分类传感器跳过
      if (!cls) return
      resolved.push({
        entity_id: eid,
        entity,
        name,
        domain: getEntityDomain(eid),
        alert: entity ? isSensorAlertState(entity.state) : false,
        type: cls.type,
        label: sensorLabel(cls.type),
        order: cls.order,
        iconComp: cls.iconComp,
        iconColor: cls.iconColor,
        css: cls.css,
        bound: bound || !!boundKind,
        offline,
        boundKind,
      })
    }

    for (const eid of candidateIds) {
      resolveSensor(eid, candidateExplicitBound.get(eid) === true)
    }

    // 仅当成员/名称/分类/绑定排序键变化时才重新排序
    let orderDirty = resolved.length !== cachedSortedIds.length
    if (!orderDirty) {
      const cachedIdSet = new Set(cachedSortedIds)
      for (let i = 0; i < resolved.length; i++) {
        const item = resolved[i]
        const prev = cachedSortMeta.get(item.entity_id)
        if (
          !prev ||
          prev.name !== item.name ||
          prev.order !== item.order ||
          prev.bound !== item.bound ||
          !cachedIdSet.has(item.entity_id)
        ) {
          orderDirty = true
          break
        }
      }
    }
    if (orderDirty) {
      resolved.sort((a, b) => {
        if (a.bound !== b.bound) return a.bound ? -1 : 1
        if (a.order !== b.order) return a.order - b.order
        return c_collator.compare(a.name, b.name)
      })
      cachedSortedIds = resolved.map((item) => item.entity_id)
      const nextMeta = new Map<string, { name: string; order: number; bound: boolean }>()
      for (const item of resolved) {
        nextMeta.set(item.entity_id, { name: item.name, order: item.order, bound: item.bound })
      }
      cachedSortMeta = nextMeta
    } else {
      const byId = new Map(resolved.map((item) => [item.entity_id, item]))
      resolved.length = 0
      for (const id of cachedSortedIds) {
        const item = byId.get(id)
        if (item) resolved.push(item)
      }
    }

    const list: SecuritySensorItem[] = []
    for (const item of resolved) {
      const cached = sensorRowCache.get(item.entity_id)
      if (
        cached &&
        cached.entity === item.entity &&
        cached.bound === item.bound &&
        cached.boundKind === item.boundKind
      ) {
        list.push(cached.row)
        continue
      }
      const row: SecuritySensorItem = {
        entity_id: item.entity_id,
        name: item.name,
        domain: item.domain,
        alert: item.alert,
        type: item.type,
        label: item.label,
        order: item.order,
        iconComp: item.iconComp,
        iconColor: item.iconColor,
        css: item.css,
        bound: item.bound,
        offline: item.offline,
      }
      sensorRowCache.set(item.entity_id, {
        entity: item.entity,
        bound: item.bound,
        boundKind: item.boundKind,
        row,
      })
      list.push(row)
    }
    return list
  })
  // 告警数：排除已确认的告警
  const alertCount = computed(
    () =>
      allSensors.value.filter((sensor) => sensor.alert && !acknowledgedSensorIds.value.has(sensor.entity_id)).length,
  )
  // 告警 Chip：按类型聚合计数
  const activeAlertChips = computed(() => {
    const alerts = allSensors.value.filter(
      (sensor) => sensor.alert && !acknowledgedSensorIds.value.has(sensor.entity_id),
    )
    const byType: Record<string, number> = {}
    for (const alert of alerts) {
      byType[alert.label] = (byType[alert.label] || 0) + 1
    }
    return Object.entries(byType).map(([label, count]) => ({ label, count }))
  })
  // 统计卡片：按类型聚合总数与告警数
  const statCards = computed(() => {
    const cats: Record<
      string,
      {
        key: string
        label: string
        total: number
        alerts: number
        icon: typeof Flame
        color: string
      }
    > = {}
    for (const sensor of allSensors.value) {
      if (!cats[sensor.type]) {
        cats[sensor.type] = {
          key: sensor.type,
          label: sensor.label,
          total: 0,
          alerts: 0,
          icon: sensor.iconComp,
          color: sensor.iconColor,
        }
      }
      cats[sensor.type].total++
      if (sensor.alert) cats[sensor.type].alerts++
    }
    // 按预设类型顺序排序
    return Object.values(cats).sort((a, b) => {
      const order: Record<string, number> = {
        smoke: 0,
        gas: 1,
        co: 2,
        leak: 3,
        door: 4,
        motion: 5,
      }
      return (order[a.key] || 99) - (order[b.key] || 99)
    })
  })
  // 传感器过滤器：每类传感器的数量与告警数
  const sensorFilters = computed(() => {
    const counts: Record<string, { key: string; label: string; count: number; alertCount: number }> = {}
    for (const sensor of allSensors.value) {
      if (!counts[sensor.type]) {
        counts[sensor.type] = { key: sensor.type, label: sensor.label, count: 0, alertCount: 0 }
      }
      counts[sensor.type].count++
      if (sensor.alert) counts[sensor.type].alertCount++
    }
    return Object.values(counts)
  })

  /**
   * 查询单个传感器是否告警
   * @param eid 实体 ID
   * @returns 是否告警；实体不存在时返回 false
   */
  function getSensorAlert(eid: string) {
    const entity = entitiesStore.entities[eid]
    if (!entity) return false
    return isSensorAlertState(entity.state)
  }

  /**
   * 查询单个传感器显示名称
   * @param eid 实体 ID
   * @returns 显示名称
   */
  function getSensorName(eid: string) {
    return getEntityDisplayName(eid, entitiesStore.entities[eid])
  }

  /**
   * 确认全部告警：将当前告警实体 ID 加入已确认集合
   * @sideEffects 更新 acknowledgedSensorIds
   */
  function acknowledgeAllAlerts() {
    const ids = allSensors.value.filter((sensor) => sensor.alert).map((sensor) => sensor.entity_id)
    acknowledgedSensorIds.value = new Set([...acknowledgedSensorIds.value, ...ids])
  }

  // 告警恢复（非告警边沿）后清掉确认标记：否则同一传感器下一次真实告警会被永久静音。
  watch(
    () => allSensors.value.filter((sensor) => sensor.alert).map((sensor) => sensor.entity_id),
    (alertIds) => {
      if (acknowledgedSensorIds.value.size === 0) return
      const stillAlerting = new Set(alertIds)
      const pruned = [...acknowledgedSensorIds.value].filter((id) => stillAlerting.has(id))
      if (pruned.length !== acknowledgedSensorIds.value.size) {
        acknowledgedSensorIds.value = new Set(pruned)
      }
    },
  )

  return {
    allSensors,
    alertCount,
    activeAlertChips,
    statCards,
    sensorFilters,
    acknowledgedSensorIds,
    getSensorAlert,
    getSensorName,
    acknowledgeAllAlerts,
  }
}
