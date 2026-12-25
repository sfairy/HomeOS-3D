/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - overview-actions.ts
 *   - overview-hazard.ts
 */
import type { useChromeStore } from '../../../core/state/chrome-store'
import type { SecurityOverviewSensor } from './overview-sensors'
import type { useReduceSecuritySensitivity } from '../composables/use-reduce-security-sensitivity'
import { callService } from '@/modules/entities/api/entities'
import {
  acknowledgeAlert,
  fetchActiveAlerts,
  fetchNotifications,
  markNotificationRead,
} from '@/modules/notifications/api/notifications'
import {
  fetchPresenceSummary,
  runHazardDrill as runHazardDrillApi,
  triggerSecurityEmergency,
} from '@/modules/security/api/security'
import { sceneEntityIdFromRecord } from '@/modules/entities/model/scene-script'
import { normalizeSecurityEmergency } from '@/modules/layout/security-emergency'
import type { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { loadPresenceHome } from '@/modules/presence/model/load-presence-home'
import { executeSecurityPanelArm } from '@/modules/security/model/panel-arm'
import { interpretSecurityArmResult } from '@/modules/security/model/panel-arm-result'
import type { useSecurityPanelStatus } from '@/modules/security/composables/use-security-data'
import { configEpoch, getConfigSection, getMaxRemoteNotifications } from '@/core/config/frontend-config.store.ts'
import { getApiErrorMessage } from '@/core/base/error-message'
import { logger } from '@/core/base/logger'
import type { SecurityMode } from '@/modules/layout/layout-config'
import { hapticAlert } from '@/core/ui/haptics'
import { formatHazardBindingSummaryText, hasAnyHazardSensorBinding } from '@homeos/shared/setup'
import { AlertTriangle, Shield, ShieldCheck } from '@lucide/vue'
import { type Component, computed, onMounted, ref, type ComputedRef, type Ref, watch } from 'vue'
import { useRouter } from 'vue-router'

/**
 * @file security-overview-actions.internals.ts
 * @module frontend/src/features/security/composables
 */

type LayoutStore = ReturnType<typeof useLayoutStore>
type ChromeStore = ReturnType<typeof useChromeStore>
/** WebSocket 模式变更补丁回调（与安防面板 composable 同源） */
type PatchModeFromSocket = ReturnType<typeof useSecurityPanelStatus>['patchModeFromSocket']
/** 降低灵敏度触发器（与向导共用 composable 同源） */
type ReduceSensitivity = ReturnType<typeof useReduceSecuritySensitivity>['reduceSensitivity']

/** 布防 / 紧急 / 告警确认与会话事件同步 */
export function createSecurityOverviewActions(opts: {
  layoutStore: LayoutStore
  chrome: ChromeStore
  securityModes: ComputedRef<SecurityMode[]>
  secCurrentMode: Ref<string>
  zones: Ref<Array<{ id: string; sensors?: string[] }>>
  allSensors: ComputedRef<SecurityOverviewSensor[]>
  boundSensorCount: ComputedRef<number>
  boundOnly: Ref<boolean>
  patchModeFromSocket: PatchModeFromSocket
  reduceSensitivity: ReduceSensitivity
  acknowledgeAllAlerts: () => void
  addSecEvent: (icon: Component, text: string, css: string, extra?: { zoneIds?: string[] }) => void
  fetchSecAuditEvents: () => Promise<void> | void
  refreshSecPanel: () => void
}) {
  const {
    layoutStore,
    chrome,
    securityModes,
    secCurrentMode,
    zones,
    allSensors,
    boundSensorCount,
    boundOnly,
    patchModeFromSocket,
    reduceSensitivity,
    acknowledgeAllAlerts,
    addSecEvent,
    fetchSecAuditEvents,
    refreshSecPanel,
  } = opts

  const router = useRouter()
  const secArming = ref<string | null>(null)
  const armZoneSelection = ref<string[]>([])
  const emergencyBusy = ref(false)
  const lastEmergencyAt = ref(0)

  // 区域被删除 / 重建后，残留的选择项会让布防请求带上不存在的 id（后端会明确报错）。
  // 以区域 id 串作为依赖，避免数组身份变化导致每次刷新都重算。
  watch(
    () => (zones.value || []).map((zone) => zone.id).join('\0'),
    () => {
      const known = new Set((zones.value || []).map((zone) => zone.id))
      const pruned = armZoneSelection.value.filter((id) => known.has(id))
      if (pruned.length !== armZoneSelection.value.length) {
        armZoneSelection.value = pruned
      }
    },
  )
  const sensorCooldownSec = ref<number | null>(null)
  const presenceSummary = ref('')

  function loadSecurityParams() {
    void configEpoch.value
    const sec = getConfigSection('security')
    if (sec?.sensorAlertCooldownSec != null) {
      sensorCooldownSec.value = sec.sensorAlertCooldownSec
    }
  }

  function goSecurityParams() {
    router.push({ path: '/settings', query: { tab: 'params', section: 'security' } })
  }

  function goSecurityModes() {
    router.push({ path: '/settings', query: { tab: 'security-modes' } })
  }

  async function handleFalseAlarmFeedback() {
    const data = await reduceSensitivity({ recordFeedback: true, source: 'security_overview' })
    if (data?.sensorAlertCooldownSec != null) sensorCooldownSec.value = data.sensorAlertCooldownSec
    await fetchSecAuditEvents()
  }

  async function handleAcknowledgeAlerts() {
    acknowledgeAllAlerts()
    try {
      const active = await fetchActiveAlerts()
      const alerts = Array.isArray(active.data?.alerts) ? active.data.alerts : []
      for (const alert of alerts) {
        if (alert?.acknowledged || !alert?.ruleId || !alert?.entityId) continue
        await acknowledgeAlert({ ruleId: alert.ruleId, entityId: alert.entityId })
      }
      const res = await fetchNotifications({ limit: getMaxRemoteNotifications() })
      const list = Array.isArray(res.data) ? res.data : []
      for (const notification of list) {
        const src = notification.source || ''
        if (!notification.read && (src.includes('security') || src.includes('anomaly') || src === 'sensor-alert')) {
          await markNotificationRead(notification.id)
        }
      }
    } catch (error) {
      logger.debug('确认安全通知失败', error)
    }
    addSecEvent(ShieldCheck, '用户确认了所有告警', 'sec-event-item--mode')
  }

  async function handleSecurityArm(mode: string) {
    if (secArming.value) return
    const isDisarm = mode === 'disarmed'
    const armModeName = securityModes.value.find((modeEntry: SecurityMode) => modeEntry.key === mode)?.name
    const ok = await chrome.confirm(
      isDisarm ? '确定撤防？撤防后监控将关闭' : `确定布防${armModeName || mode}？布防期间将联动安防设备`,
      isDisarm ? '撤防确认' : '布防确认',
      { type: 'danger', confirmText: isDisarm ? '确认撤防' : '确认布防' },
    )
    if (!ok) return
    secArming.value = mode
    try {
      const zoneIds = armZoneSelection.value.length ? armZoneSelection.value : []
      const data = await executeSecurityPanelArm(mode, zoneIds, zones.value, patchModeFromSocket)
      const selectedMode = securityModes.value.find((modeEntry: SecurityMode) => modeEntry.key === mode)
      const label = selectedMode?.name || mode
      const outcome = interpretSecurityArmResult(mode, label, data)
      if (outcome.kind === 'failed') {
        chrome.notify(outcome.message, 'error')
        await fetchSecAuditEvents()
        return
      }
      if (outcome.kind === 'partial') {
        chrome.notify(outcome.message, 'warning')
        addSecEvent(Shield, `手动${label}（联动降级）`, 'sec-event-item--mode')
        await fetchSecAuditEvents()
        return
      }
      if (outcome.kind === 'skipped') {
        addSecEvent(ShieldCheck, `已是${label}，跳过重复联动`, 'sec-event-item--mode')
      } else {
        addSecEvent(Shield, `手动${label}`, 'sec-event-item--mode')
        hapticAlert()
      }
      await fetchSecAuditEvents()
    } catch (requestError: unknown) {
      const status = (requestError as { response?: { status?: number } })?.response?.status
      chrome.notify(status === 403 ? '权限不足，需管理员账号' : '安防操作失败', 'error')
      logger.error('安防操作失败:', requestError)
    } finally {
      secArming.value = null
    }
  }

  function emergencySummaryText() {
    const cfg = normalizeSecurityEmergency(layoutStore.layoutConfig.securityEmergency || {})
    if (cfg.mode === 'notify_only') return '已触发静默通知（不控设备）'
    if (cfg.mode === 'key_areas') return '已触发重点区域声光联动'
    if (cfg.mode === 'custom') return '已触发自定义求救联动'
    return '已触发全屋声光联动'
  }

  async function handleEmergency() {
    if (emergencyBusy.value) return
    const cooldownMs = 60_000
    if (Date.now() - lastEmergencyAt.value < cooldownMs) {
      chrome.notify('紧急求助冷却中，请稍后再试', 'warning')
      return
    }
    emergencyBusy.value = true
    try {
      const { data } = await triggerSecurityEmergency()
      if (data?.success === false) {
        const msg = data.reason === 'cooldown' ? '紧急求助冷却中，请稍后再试' : '紧急求助进行中'
        chrome.notify(msg, 'warning')
        return
      }
      lastEmergencyAt.value = Date.now()
      addSecEvent(AlertTriangle, '紧急求助已触发', 'sec-event-item--danger')
      chrome.notify(emergencySummaryText(), 'warning')
      await fetchSecAuditEvents()
      refreshSecPanel()
    } catch (emergencyError: unknown) {
      const status = (emergencyError as { response?: { status?: number } })?.response?.status
      chrome.notify(status === 403 ? '权限不足，需管理员账号' : '紧急求助失败，请重试', 'error')
      logger.error('紧急求助失败:', emergencyError)
    } finally {
      emergencyBusy.value = false
    }
  }

  let prevSecMode = 'disarmed'
  watch(secCurrentMode, (mode) => {
    if (prevSecMode !== mode) {
      const selectedMode = securityModes.value.find((modeEntry: SecurityMode) => modeEntry.key === mode)
      addSecEvent(ShieldCheck, `安防模式: ${selectedMode?.name || mode}`, 'sec-event-item--mode')
      prevSecMode = mode
    }
  })

  let prevSensorStates: Record<string, boolean> = {}
  let sensorStatesSeeded = false

  function zoneIdsForSensor(entityId: string) {
    return (zones.value || []).filter((z) => Array.isArray(z.sensors) && z.sensors.includes(entityId)).map((z) => z.id)
  }

  function syncSensorStateEvents(sensors: SecurityOverviewSensor[]) {
    if (!sensorStatesSeeded) {
      for (const sensor of sensors) prevSensorStates[sensor.entity_id] = sensor.alert
      sensorStatesSeeded = true
      return
    }
    for (const sensor of sensors) {
      const prev = prevSensorStates[sensor.entity_id]
      if (prev !== undefined && prev !== sensor.alert) {
        addSecEvent(
          sensor.iconComp,
          sensor.alert ? `${sensor.name} 告警` : `${sensor.name} 恢复`,
          sensor.alert ? 'sec-event-item--danger' : 'sec-event-item--ok',
          { zoneIds: zoneIdsForSensor(sensor.entity_id) },
        )
      }
    }
    prevSensorStates = {}
    for (const sensor of sensors) prevSensorStates[sensor.entity_id] = sensor.alert
  }

  watch(
    () => {
      const list = allSensors.value
      let sig = String(list.length)
      for (let i = 0; i < list.length; i++) {
        const sensor = list[i]
        sig += `\0${sensor.entity_id}:${sensor.alert ? 1 : 0}`
      }
      return sig
    },
    () => syncSensorStateEvents(allSensors.value),
  )

  onMounted(() => {
    prevSecMode = secCurrentMode.value
    syncSensorStateEvents(allSensors.value)
    fetchSecAuditEvents()
    loadSecurityParams()
    if (boundSensorCount.value > 0) boundOnly.value = true
    Promise.all([loadPresenceHome(), fetchPresenceSummary().catch(() => ({ data: null }))])
      .then(([data, mmRes]) => {
        const parts: string[] = []
        const atHome = data?.atHomeCount ?? 0
        const total = data?.totalPersons ?? 0
        if (total > 0) parts.push(`在家 ${atHome}/${total} 人`)
        const presenceData = mmRes.data
        if (presenceData?.totalRooms > 0) {
          parts.push(`毫米波 ${presenceData.occupiedRooms}/${presenceData.totalRooms} 间有人`)
        }
        presenceSummary.value = parts.join(' · ')
      })
      .catch(() => {
        presenceSummary.value = ''
      })
  })

  return {
    secArming,
    armZoneSelection,
    emergencyBusy,
    sensorCooldownSec,
    presenceSummary,
    goSecurityParams,
    goSecurityModes,
    handleFalseAlarmFeedback,
    handleAcknowledgeAlerts,
    handleSecurityArm,
    handleEmergency,
  }
}

/**
 * @file security-overview-hazard.internals.ts
 * @module frontend/src/features/security/composables
 */

/** 危险传感器 / 紧急场景配置与测试 */
export function createSecurityOverviewHazard(opts: { layoutStore: LayoutStore; chrome: ChromeStore }) {
  const { layoutStore, chrome } = opts
  const router = useRouter()
  const hazardTesting = ref(false)
  const hazardDrillBusy = ref(false)

  const hazardConfigured = computed(() => {
    const hc = layoutStore.layoutConfig.haConfig || {}
    return Boolean(hc.hazardEmergencySceneId?.trim() || hasAnyHazardSensorBinding(hc))
  })

  const hazardSummary = computed(() => {
    const hc = layoutStore.layoutConfig.haConfig || {}
    const bindingText = formatHazardBindingSummaryText(hc)
    const parts: string[] = []
    if (bindingText) parts.push(`已绑定 ${bindingText}`)
    if (hc.hazardEmergencySceneId?.trim()) parts.push('紧急场景')
    return parts.length ? parts.join(' · ') : '可在集成绑定中配置烟/燃气/水浸传感器与紧急场景'
  })

  const hazardBarTitle = computed(() => {
    const hc = layoutStore.layoutConfig.haConfig || {}
    const hasScene = Boolean(hc.hazardEmergencySceneId?.trim())
    const hasBinding = hasAnyHazardSensorBinding(hc)
    if (hasScene && hasBinding) return '安全传感器联动已配置'
    if (hasBinding) return '危险传感器已绑定'
    if (hasScene) return '紧急场景已配置'
    return '安全传感器'
  })

  const hazardSceneConfigured = computed(() =>
    Boolean(layoutStore.layoutConfig.haConfig?.hazardEmergencySceneId?.trim()),
  )

  function goHazardBindings() {
    router.push({ path: '/settings', query: { tab: 'bindings', section: 'security' } })
  }

  async function testHazardLinkage() {
    const raw = layoutStore.layoutConfig.haConfig?.hazardEmergencySceneId?.trim()
    const sceneIds = raw
      ? raw
          .split(/[,;\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : []
    if (!sceneIds.length) {
      chrome.notify('请先在集成绑定中配置紧急场景 ID', 'warning')
      goHazardBindings()
      return
    }
    hazardTesting.value = true
    try {
      for (const sceneId of sceneIds) {
        const entityId = sceneEntityIdFromRecord({ haConfigId: sceneId }) || sceneId
        await callService({ domain: 'scene', service: 'turn_on', entity_id: entityId })
      }
      chrome.notify(
        sceneIds.length > 1 ? `已触发 ${sceneIds.length} 个紧急场景（测试）` : '已触发紧急场景（测试）',
        'success',
      )
    } catch (e) {
      chrome.notify(getApiErrorMessage(e, '场景执行失败'), 'error')
    } finally {
      hazardTesting.value = false
    }
  }

  async function runHazardDrill(kind = 'smoke') {
    hazardDrillBusy.value = true
    try {
      const { data } = await runHazardDrillApi(kind)
      chrome.notify(data?.message || '演习已触发', data?.success !== false ? 'success' : 'warning')
    } catch (e) {
      chrome.notify(getApiErrorMessage(e, '演习失败'), 'error')
    } finally {
      hazardDrillBusy.value = false
    }
  }

  return {
    hazardTesting,
    hazardDrillBusy,
    hazardConfigured,
    hazardSummary,
    hazardBarTitle,
    hazardSceneConfigured,
    goHazardBindings,
    testHazardLinkage,
    runHazardDrill,
  }
}
