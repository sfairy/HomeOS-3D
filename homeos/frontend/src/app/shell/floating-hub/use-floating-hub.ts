import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { formatLocaleTime } from '@/core/format/text'
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { viewportPointToPopupAnchor } from '@/core/ui/popup/use-popup-position'
import { activeCanvasWidth, activeCanvasHeight } from '@/core/ui/use-scaling'
import { usePerfClock } from '@/modules/dashboard/model/layout/use-perf-clock'
import { useEntityDisplayEpoch } from '@/modules/entities/composables/entity'
import {
  isElectricityEntity,
  isGasEntity,
  isWaterEntity,
  isCommEntity,
  isUtilityEntity,
} from '@/modules/entities/model/state'
import { isFloatingPanelType, FLOATING_HUB_WIDTH_MAP } from '@/core/registry/widget-registry-meta'
import type { FloatingWidget } from '@/modules/dashboard/model/layout-config'
import type { FloatingHubContext } from '@/modules/dashboard/model/floating-hub'
import {
  getPanelEdgeAnchorFromRect,
  getWidgetAnchorTransform,
  anchorPctFromPointer,
  popupAnchorFromWidgetRect,
  rectCenterPct,
  sanitizeWidgetPct,
  isValidRootRect,
} from '@/modules/dashboard/model/floating-hub-layout'
import { buildAfhAccentStyle, resolveAfhWidgetTheme } from '@/modules/entities/model/floating-entity-colors'
import { resolveAqiSensorId, collectSensorEntityIds } from '@/modules/weather/model/metrics'

const AsyncUtilityMeterInfoPopup = defineAsyncComponent(
  () => import('@/modules/entities/components/popups/UtilityMeterInfoPopup.vue'),
)
const AsyncCommInfoPopup = defineAsyncComponent(() => import('@/modules/entities/components/popups/CommInfoPopup.vue'))

const HUB_CLOCK_TIME_OPTS = {
  hour: '2-digit',
  minute: '2-digit',
} as const satisfies Intl.DateTimeFormatOptions
const FLOATING_DRAG_THRESHOLD_PX = 4

export function useFloatingHub(rootRef: Ref<HTMLElement | null>) {
  const layoutStore = useLayoutStore()
  const entitiesStore = useEntitiesStore()
  const entityDisplayEpoch = useEntityDisplayEpoch(['sensor', 'binary_sensor'])

  const { now: clockNow } = usePerfClock()
  const nowTime = computed(() => formatLocaleTime(clockNow.value, HUB_CLOCK_TIME_OPTS))

  const enabledWidgets = computed(() => {
    return (layoutStore.layoutConfig.floatingWidgets || []).filter((w) => w.enabled && w.visible !== false)
  })

  watch(
    () =>
      (layoutStore.layoutConfig.floatingWidgets || [])
        .map((widget) => `${widget.id}:${widget.xPct},${widget.yPct},${widget.enabled ? 1 : 0}`)
        .join('|'),
    () => {
      for (const widget of layoutStore.layoutConfig.floatingWidgets || []) {
        if (!widget.enabled || widget.visible === false) continue
        if (!Number.isFinite(widget.xPct) || !Number.isFinite(widget.yPct)) {
          sanitizeWidgetPct(widget)
        }
      }
    },
    { immediate: true },
  )

  function findWidgetElement(widgetId: string) {
    const root = rootRef.value
    if (!root) return null
    return root.querySelector<HTMLElement>(`[data-afh-id="${widgetId}"]`)
  }

  function recoverWidgetPctFromDom(widget: FloatingWidget) {
    const root = rootRef.value
    const element = findWidgetElement(widget.id)
    if (!root || !element) {
      sanitizeWidgetPct(widget)
      return
    }
    const rootRect = root.getBoundingClientRect()
    if (!isValidRootRect(rootRect)) {
      sanitizeWidgetPct(widget)
      return
    }
    const center = rectCenterPct(element.getBoundingClientRect(), rootRect)
    widget.xPct = center.xPct
    widget.yPct = center.yPct
  }

  function entityState(eid: string): string {
    void entityDisplayEpoch.value
    if (!eid) return '--'
    const entity = entitiesStore.getEntity(eid)
    return entity?.state ?? '--'
  }

  function unitLabel(eid: string): string {
    void entityDisplayEpoch.value
    if (!eid) return ''
    return String(entitiesStore.getEntity(eid)?.attributes?.unit_of_measurement ?? '')
  }

  function friendlyName(eid: string) {
    void entityDisplayEpoch.value
    if (!eid) return '未绑定实体'
    return getEntityDisplayName(eid, entitiesStore.getEntity(eid))
  }

  function sensorValue(eid: string, keywords: string | string[]) {
    void entityDisplayEpoch.value
    if (eid) {
      const state = entitiesStore.getEntity(eid)?.state
      if (state && state !== 'unknown' && state !== 'unavailable') return state
    }
    const kwList = Array.isArray(keywords) ? keywords : [keywords]
    const domains = ['sensor', 'binary_sensor']
    for (const kw of kwList) {
      const needle = String(kw).toLowerCase()
      for (const domain of domains) {
        const ids = entitiesStore.sensorIndex.get(domain) || []
        for (let i = 0; i < ids.length; i++) {
          const key = ids[i]
          if (!key.toLowerCase().includes(needle)) continue
          const state = entitiesStore.getEntity(key)?.state
          if (state && state !== 'unknown' && state !== 'unavailable') return state
        }
      }
    }
    return '--'
  }

  function aqiValue(eid: string) {
    void entityDisplayEpoch.value
    void entitiesStore.getDomainEpoch('sensor')
    if (eid) {
      const ent = entitiesStore.getEntity(eid)
      const state = ent?.state
      // 绑定覆盖：仍须排除误绑的 PM2.5 浓度实体
      if (
        state &&
        state !== 'unknown' &&
        state !== 'unavailable' &&
        !String(eid).toLowerCase().includes('pm25') &&
        !String(eid).toLowerCase().includes('pm2_5') &&
        String(ent?.attributes?.device_class || '').toLowerCase() !== 'pm25'
      ) {
        return String(state)
      }
    }
    const weatherEid = String(layoutStore.layoutConfig.haConfig?.weatherEntityId || '').trim()
    const loc = weatherEid.match(/^weather\.(.+)$/)
    if (loc) void entitiesStore.ensureEntity(`sensor.${loc[1]}_aqi`)
    const sensorIds = collectSensorEntityIds({
      sensorIndexIds: entitiesStore.sensorIndex.get('sensor'),
      domainSensorIds: entitiesStore.domainEntityIndex.get('sensor'),
      allEntityIds: Object.keys(entitiesStore.entities),
    })
    const resolved =
      resolveAqiSensorId((id) => entitiesStore.getEntity(id), weatherEid, sensorIds) ||
      resolveAqiSensorId((id) => entitiesStore.getEntity(id), '', sensorIds)
    if (!resolved) return '--'
    const state = entitiesStore.getEntity(resolved)?.state
    return state && state !== 'unknown' && state !== 'unavailable' ? String(state) : '--'
  }

  function aqiLevel(val: string) {
    if (!val || val === '--') return ''
    const v = parseFloat(val)
    if (v <= 50) return 'afh-value--good'
    if (v <= 100) return 'afh-value--moderate'
    return 'afh-value--bad'
  }

  function batteryColor(val: string) {
    if (!val || val === '--') return ''
    const v = parseFloat(val)
    if (v > 50) return 'afh-value--good'
    if (v > 20) return 'afh-value--moderate'
    return 'afh-value--bad'
  }

  function getWidgetTheme(widget: FloatingWidget) {
    return resolveAfhWidgetTheme(widget)
  }

  function getWidgetStyle(widget: FloatingWidget) {
    const xPct = Number.isFinite(widget.xPct) ? widget.xPct : 50
    const yPct = Number.isFinite(widget.yPct) ? widget.yPct : 50
    const isPanel = isFloatingPanelType(widget.type)
    const width = widget.config.width || (isPanel ? FLOATING_HUB_WIDTH_MAP[widget.type] : null) || 'auto'
    const transform =
      draggingId.value === widget.id && frozenTransform
        ? frozenTransform
        : getWidgetAnchorTransform({ ...widget, xPct, yPct })
    return {
      left: xPct + '%',
      top: yPct + '%',
      width,
      height: widget.config.height || 'auto',
      transform,
      ...buildAfhAccentStyle(widget),
    }
  }

  const activePopupId = ref<string | null>(null)
  const activePopupEntityId = ref('')
  const activePopupX = ref(50)
  const activePopupY = ref(50)

  /** 布局代数：窗口尺寸、缩放开关、右栏折叠、部件重排都会改变部件元素的位置，而 `getBoundingClientRect()` 读的是 DOM、不参与响应式。没有这个 tick，`activePopupAnchor` 只会在「打开部件」那一刻算一次 —— 之后 resize / 切缩放 / 折叠侧栏，弹窗与箭头会停在旧位置（看上去像弹窗飘在空白处）。 */
  const layoutEpoch = ref(0)
  let hubResizeObserver: ResizeObserver | null = null

  const activePopupAnchor = computed(() => {
    if (!activePopupId.value) return null
    // 建立响应式依赖：画布尺寸变化（缩放态 / 流式窗口）、以及下方 observer 的 tick。
    activeCanvasWidth.value
    activeCanvasHeight.value
    layoutEpoch.value
    const widget = enabledWidgets.value.find((w) => w.id === activePopupId.value)
    if (!widget) return null
    const element = findWidgetElement(widget.id)
    if (element) {
      const { rawX, rawY } = popupAnchorFromWidgetRect(element.getBoundingClientRect())
      return viewportPointToPopupAnchor(rawX, rawY)
    }
    const root = rootRef.value
    if (!root) return null
    const rect = root.getBoundingClientRect()
    const rawX = rect.left + (widget.xPct / 100) * rect.width
    const rawY = rect.top + (widget.yPct / 100) * rect.height + 30
    return viewportPointToPopupAnchor(rawX, rawY)
  })

  const activePopupComponent = computed(() => {
    if (!activePopupId.value) return null
    const eid = activePopupEntityId.value
    if (isElectricityEntity(eid) || isGasEntity(eid) || isWaterEntity(eid)) {
      return AsyncUtilityMeterInfoPopup
    }
    if (isCommEntity(eid)) return AsyncCommInfoPopup
    return null
  })

  function onWidgetClick(widget: FloatingWidget) {
    if (!widget.config?.entityId) return
    const eid = String(widget.config.entityId)
    if (!isUtilityEntity(eid)) return
    if (draggingId.value) return
    activePopupEntityId.value = eid
    activePopupX.value = widget.xPct
    activePopupY.value = widget.yPct
    activePopupId.value = activePopupId.value === widget.id ? null : widget.id
  }

  const draggingId = ref<string | null>(null)
  let startX = 0
  let startY = 0
  let grabOffsetPxX = 0
  let grabOffsetPxY = 0
  let frozenTransform = ''
  let dragCommitted = false

  function onDragStart(widget: FloatingWidget, event: MouseEvent | TouchEvent) {
    if (layoutStore.layoutConfig.isAfhLocked !== false) return
    const root = rootRef.value
    if (!root) return

    const rootRect = root.getBoundingClientRect()
    if (!isValidRootRect(rootRect)) return

    if (!Number.isFinite(widget.xPct) || !Number.isFinite(widget.yPct)) {
      recoverWidgetPctFromDom(widget)
    }

    const pos = 'touches' in event ? event.touches[0] : event
    const anchorX = rootRect.left + (widget.xPct / 100) * rootRect.width
    const anchorY = rootRect.top + (widget.yPct / 100) * rootRect.height

    frozenTransform = getWidgetAnchorTransform(widget)
    grabOffsetPxX = pos.clientX - anchorX
    grabOffsetPxY = pos.clientY - anchorY
    draggingId.value = widget.id
    dragCommitted = false
    startX = pos.clientX
    startY = pos.clientY

    if (event.cancelable) event.preventDefault()
  }

  function onDragMove(event: MouseEvent | TouchEvent) {
    if (!draggingId.value) return
    const widget = enabledWidgets.value.find((w) => w.id === draggingId.value)
    if (!widget) return

    const root = rootRef.value
    if (!root) return
    const pos = 'touches' in event ? event.touches[0] : event
    const rootRect = root.getBoundingClientRect()
    if (!isValidRootRect(rootRect)) return

    if (!dragCommitted) {
      if (Math.hypot(pos.clientX - startX, pos.clientY - startY) < FLOATING_DRAG_THRESHOLD_PX) return
      layoutStore.pushEditHistory(true, true)
      dragCommitted = true
    }

    const next = anchorPctFromPointer(pos.clientX, pos.clientY, rootRect, grabOffsetPxX, grabOffsetPxY, {
      xPct: widget.xPct,
      yPct: widget.yPct,
    })
    widget.xPct = next.xPct
    widget.yPct = next.yPct

    if (event.cancelable) event.preventDefault()
  }

  function onDragEnd() {
    if (!draggingId.value) return

    if (dragCommitted) {
      const widget = enabledWidgets.value.find((w) => w.id === draggingId.value)
      const element = findWidgetElement(draggingId.value)
      const root = rootRef.value
      if (widget && element && root && isFloatingPanelType(widget.type)) {
        const rootRect = root.getBoundingClientRect()
        if (isValidRootRect(rootRect)) {
          const anchor = getPanelEdgeAnchorFromRect(element.getBoundingClientRect(), rootRect)
          widget.xPct = anchor.xPct
          widget.yPct = anchor.yPct
        }
      }
      layoutStore.layoutDirty = true
    }

    dragCommitted = false
    draggingId.value = null
    frozenTransform = ''
  }

  onMounted(() => {
    window.addEventListener('mousemove', onDragMove)
    window.addEventListener('mouseup', onDragEnd)
    window.addEventListener('touchmove', onDragMove, { passive: false })
    window.addEventListener('touchend', onDragEnd)
    window.addEventListener('touchcancel', onDragEnd)
    window.addEventListener('pointercancel', onDragEnd)
    window.addEventListener('blur', onDragEnd)
    window.addEventListener('resize', bumpLayoutEpoch, { passive: true })
    window.addEventListener('homeos-scaling-change', bumpLayoutEpoch)
    // 侧栏折叠 / 部件增减 / 顶栏降级横幅出现都会改变内容区尺寸，但不会触发 window.resize。
    if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
      hubResizeObserver = new ResizeObserver(bumpLayoutEpoch)
      hubResizeObserver.observe(rootRef.value)
    }
  })

  /** 让 `activePopupAnchor` 重算一次（DOM 矩形不参与响应式，只能显式打点）。 */
  function bumpLayoutEpoch() {
    layoutEpoch.value += 1
  }

  onUnmounted(() => {
    window.removeEventListener('mousemove', onDragMove)
    window.removeEventListener('mouseup', onDragEnd)
    window.removeEventListener('touchmove', onDragMove)
    window.removeEventListener('touchend', onDragEnd)
    window.removeEventListener('touchcancel', onDragEnd)
    window.removeEventListener('pointercancel', onDragEnd)
    window.removeEventListener('blur', onDragEnd)
    window.removeEventListener('resize', bumpLayoutEpoch)
    window.removeEventListener('homeos-scaling-change', bumpLayoutEpoch)
    hubResizeObserver?.disconnect()
    hubResizeObserver = null
  })

  const context: FloatingHubContext = {
    layoutStore,
    enabledWidgets,
    draggingId,
    nowTime,
    onDragStart,
    onWidgetClick,
    getWidgetTheme,
    getWidgetStyle,
    entityState,
    unitLabel,
    friendlyName,
    sensorValue,
    aqiValue,
    aqiLevel,
    batteryColor,
    isGasEntity,
    isWaterEntity,
    isCommEntity,
    isUtilityEntity,
    isFloatingPanelType,
  }

  return {
    ...context,
    activePopupId,
    activePopupEntityId,
    activePopupX,
    activePopupY,
    activePopupAnchor,
    activePopupComponent,
    context,
  }
}
