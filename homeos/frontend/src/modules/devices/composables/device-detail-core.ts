import { getEntityDomain, resolveEntityArea } from '@homeos/shared/entity'
import { computed, ref, toRaw, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { fetchEntity, fetchEntityReferences, unlinkEntityReference } from '@/modules/entities/api/entities'
import { getApiErrorMessage } from '@/core/base/error-message'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useChromeStore } from '@/core/state/chrome-store'
import { hasEntityControlPopup } from '@/modules/entities/model/popup-registry'
import { useRouteEntityProjection } from '@/modules/entities/composables/use-route-entity-projection'
import { useEntityProjection } from '@/modules/entities/composables/entity'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { copyTextToClipboard } from '@homeos/shared/utils/clipboard'
import { getDomainLabel } from '@/modules/devices/model/labels'
import { buildEntityAttrEntries, HVAC_ACTION_LABELS, HVAC_MODE_LABELS } from '@/modules/entities/model/attr-format'
import { displayClimateOperatingLabel, displayEntityStateLabel } from '@/modules/entities/model/entity-state'
import {
  ENTITY_REFERENCE_KIND_LABELS,
  LAYOUT_ENTITY_REFERENCE_KINDS,
  SYSTEM_CONFIG_ENTITY_REFERENCE_KINDS,
  UNLINKABLE_ENTITY_REFERENCE_KINDS,
  type EntityReferenceItem,
  type EntityReferencesResponse,
} from '@/modules/entities/model/entity'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useSystemConfig } from '@/modules/layout/composables/use-system-config'
import { createFetchSequence } from '@/core/base/browser'

/** 合法的详情 Tab（来自 query.tab，非法值回落 overview）。 */
const VALID_DETAIL_TABS = new Set(['overview', 'history', 'refs', 'usage', 'analytics', 'attrs'])

/**
 * 中文名称排序器：`localeCompare(name, 'zh')` 每比较一对都要重新解析 locale 规则，
 * 列表排序是 O(k log k) 次比较，必须复用同一个 Collator 实例。
 */
const zhNameCollator = new Intl.Collator('zh')

let deviceIndexEpoch = -1
let deviceIndexByDeviceId = new Map<string, Set<string>>()

function buildDeviceEntityIndex(raw: Record<string, { attributes?: Record<string, unknown> } | undefined>) {
  const nextIndex = new Map<string, Set<string>>()
  for (const key of Object.keys(raw)) {
    const deviceId = raw[key]?.attributes?.device_id
    if (typeof deviceId !== 'string' || !deviceId) continue
    let bucket = nextIndex.get(deviceId)
    if (!bucket) nextIndex.set(deviceId, (bucket = new Set()))
    bucket.add(key)
  }
  deviceIndexByDeviceId = nextIndex
  return nextIndex
}

/**
 * 桶里的 id 是否都还在实体表里。
 *
 * `derivedEpoch` 在登出 / 重置时会回到 0，若缓存恰好也停在 0，单看 epoch 会把上一账号的
 * 索引判成有效的 —— 桶只有几条到几十条，这一次校验比全表重建便宜三个数量级。
 */
function bucketIsCurrent(bucket: Set<string> | undefined, raw: Record<string, unknown>): boolean {
  if (!bucket) return false
  for (const entityId of bucket) if (!raw[entityId]) return false
  return true
}

/** 取某设备的归属实体集合（按 epoch 懒建索引，之后每批只走本设备那几条）。 */
function deviceEntityIndex(
  epoch: number,
  raw: Record<string, { attributes?: Record<string, unknown> } | undefined>,
  deviceId: string,
): Set<string> | undefined {
  if (deviceIndexEpoch !== epoch) {
    deviceIndexEpoch = epoch
    buildDeviceEntityIndex(raw)
  }
  const bucket = deviceIndexByDeviceId.get(deviceId)
  if (bucketIsCurrent(bucket, raw)) return bucket
  // 没有桶时以「本 epoch 的索引」为准（重建也不会多出来）；只有桶失效才是跨会话残留，需重建。
  return bucket ? buildDeviceEntityIndex(raw).get(deviceId) : undefined
}

/** 属性面板不展示的噪声字段。 */
const SKIP_ATTRS = new Set([
  'friendly_name',
  'entity_picture',
  'icon',
  'access_token',
  'area_id',
  'area_name',
  'device_id',
])

export function useDeviceDetailView() {
  const route = useRoute()
  const router = useRouter()
  const entitiesStore = useEntitiesStore()
  const chrome = useChromeStore()

  const entityLoading = ref(false)
  const entityFetchError = ref('')
  const detailTab = ref('overview')

  const entityId = computed(() => String(route.query.id || '').trim())
  useRouteEntityProjection(computed(() => (entityId.value ? [entityId.value] : [])))
  const entityProjection = useEntityProjection(entityId)
  const entity = computed(() => {
    if (!entityId.value) return null
    return entityProjection.value ?? entitiesStore.getEntity(entityId.value) ?? null
  })
  const domain = computed(() => getEntityDomain(entityId.value) || '')
  const domainLabel = computed(() => getDomainLabel(domain.value))
  const entityName = computed(() => getEntityDisplayName(entityId.value, entity.value) || '设备详情')
  const unavailable = computed(() => entity.value?.state === 'unavailable' || entity.value?.state === 'unknown')
  const displayState = computed(() => {
    const state = entity.value?.state
    if (domain.value === 'climate' || domain.value === 'water_heater') {
      return displayClimateOperatingLabel(
        state,
        entity.value?.attributes as Record<string, unknown> | undefined,
        HVAC_ACTION_LABELS,
        HVAC_MODE_LABELS,
      )
    }
    return displayEntityStateLabel(entityId.value, state)
  })
  const area = computed(() => resolveEntityArea(entity.value?.attributes)?.display ?? '')
  const controllable = computed(() => entityId.value && hasEntityControlPopup(entityId.value))

  const detailStatCells = computed(() => {
    const cells = [
      { key: 'domain', label: '域', value: domainLabel.value || '—', tone: 'sky' },
      {
        key: 'state',
        label: '状态',
        value: displayState.value,
        tone: unavailable.value ? 'red' : 'green',
      },
    ]
    if (area.value) {
      cells.push({ key: 'area', label: '房间', value: area.value, tone: 'muted' })
    }
    if (controllable.value) {
      cells.push({ key: 'ctrl', label: '控制', value: '可用', tone: 'amber' })
    }
    return cells
  })

  const deviceId = computed(() => {
    const id = entity.value?.attributes?.device_id
    return typeof id === 'string' ? id : null
  })

  const relatedEntitiesAll = computed(() => {
    // 显式订阅：任意实体写入（状态/属性）都会递增 revision，保证名称能刷新；
    // `membershipEpoch` 仅在实体增删/全量重建时递增，设备归属索引不再随每批状态更新全表重建。
    void entitiesStore.entityStateRevision
    void entitiesStore.membershipEpoch
    const device = deviceId.value
    if (!device) return [] as Array<{ id: string; name: string }>
    const raw = toRaw(entitiesStore.entities)
    const bucket = deviceEntityIndex(entitiesStore.membershipEpoch, raw, device)
    if (!bucket) return [] as Array<{ id: string; name: string }>
    const matches: Array<{ id: string; name: string }> = []
    for (const key of bucket) {
      if (key === entityId.value) continue
      const entity = raw[key]
      matches.push({
        id: key,
        // 只印实体名：解析不到给占位文案，不把实体 ID 当下拉标题。
        name: getEntityDisplayName(key, entity) || '未命名实体',
      })
    }
    return matches.sort((a, b) => zhNameCollator.compare(a.name, b.name))
  })

  const relatedEntities = computed(() => relatedEntitiesAll.value.slice(0, 8))
  const relatedEntitiesExtra = computed(() =>
    Math.max(0, relatedEntitiesAll.value.length - relatedEntities.value.length),
  )

  function buildAttrEntries(attrs: Record<string, unknown>) {
    return buildEntityAttrEntries(attrs, SKIP_ATTRS)
  }

  const attrTotalCount = computed(() => {
    const attrs = entity.value?.attributes
    if (!attrs) return 0
    return buildAttrEntries(attrs as Record<string, unknown>).length
  })

  const attrEntries = computed(() => {
    const attrs = entity.value?.attributes
    if (!attrs) return []
    return buildAttrEntries(attrs as Record<string, unknown>)
  })

  const detailTabs = computed(() => {
    const tabs: Array<{ id: string; label: string; count?: number }> = [
      { id: 'overview', label: '概览与健康' },
      { id: 'history', label: '状态历史' },
      { id: 'refs', label: '功能引用' },
      { id: 'usage', label: '使用统计' },
      { id: 'analytics', label: '深度分析' },
    ]
    if (attrTotalCount.value) {
      tabs.push({
        id: 'attrs',
        label: '属性',
        count: attrTotalCount.value,
      })
    }
    return tabs
  })

  function setDetailTab(tabId: string) {
    detailTab.value = tabId
    const query: Record<string, string> = { id: entityId.value }
    if (tabId !== 'overview') query.tab = tabId
    router.replace({ query })
  }

  function goBack() {
    if (window.history.length > 1) router.back()
    else router.push('/devices')
  }

  function openControl() {
    if (unavailable.value) {
      chrome.notify('设备离线，无法控制', 'error')
      return
    }
    chrome.openEntityControl(entityId.value)
  }

  async function copyId() {
    const ok = await copyTextToClipboard(entityId.value)
    chrome.notify(ok ? '已复制 entity_id' : '复制失败', ok ? 'success' : 'error')
  }

  async function hydrateEntity(id: string) {
    if (!id) {
      entityLoading.value = false
      entityFetchError.value = ''
      return
    }
    entityLoading.value = true
    entityFetchError.value = ''
    try {
      const result = await entitiesStore.ensureEntity(id)
      if (!result && !entitiesStore.getEntity(id) && entitiesStore.connected) {
        try {
          await fetchEntity(id)
        } catch (e) {
          entityFetchError.value = getApiErrorMessage(e, '加载设备失败')
        }
      }
    } finally {
      entityLoading.value = false
    }
  }

  watch(
    entityId,
    async (id) => {
      const tabFromQuery = String(route.query.tab || '')
      detailTab.value = VALID_DETAIL_TABS.has(tabFromQuery) ? tabFromQuery : 'overview'
      await hydrateEntity(id)
    },
    { immediate: true },
  )

  watch(
    () => route.query.tab,
    (tabFromQuery) => {
      const tab = String(tabFromQuery || '')
      if (!tab) {
        if (detailTab.value !== 'overview') detailTab.value = 'overview'
        return
      }
      if (VALID_DETAIL_TABS.has(tab) && detailTab.value !== tab) detailTab.value = tab
    },
  )

  watch(attrTotalCount, (count) => {
    if (detailTab.value === 'attrs' && !count) detailTab.value = 'overview'
  })

  return {
    // 状态
    entitiesStore,
    entityId,
    entity,
    entityLoading,
    entityFetchError,
    detailTab,
    // 派生
    entityName,
    detailStatCells,
    detailTabs,
    relatedEntities,
    relatedEntitiesExtra,
    attrEntries,
    attrTotalCount,
    controllable,
    // 动作
    setDetailTab,
    goBack,
    openControl,
    copyId,
    hydrateEntity,
  }
}

/**
 * 设备实体引用 Composable。
 * @param entityId 目标实体 ID（响应式），变化时自动重新加载。
 * @param visible  可选的可见性开关；为 false 时跳过请求与 watch 自动触发。
 * @returns loading / unlinkingId / error / total / items / counts / refresh / unlink。
 */
export function useDeviceEntityReferences(entityId: Ref<string>, visible?: Ref<boolean>) {
  const layoutStore = useLayoutStore()
  const chrome = useChromeStore()
  const { load: loadSystemConfig } = useSystemConfig()

  function canUnlinkItem(item: EntityReferenceItem) {
    return UNLINKABLE_ENTITY_REFERENCE_KINDS.has(item.kind)
  }

  function unlinkDisabledReason(item: EntityReferenceItem) {
    if (!UNLINKABLE_ENTITY_REFERENCE_KINDS.has(item.kind)) {
      return '此类引用暂不支持在此移除，请到对应设置页编辑'
    }
    return ''
  }

  const loading = ref(false)
  // 正在移除中的引用标识（kind:id），用于 UI 显示 loading 态
  const unlinkingId = ref('')
  const error = ref('')
  const total = ref(0)
  const items = ref<EntityReferenceItem[]>([])
  // 按 kind 分类的引用计数
  const counts = ref<EntityReferencesResponse['counts']>({})
  // 请求序号守卫，确保只有最新一次请求的结果会写入状态
  const seqGuard = createFetchSequence()

  /**
   * 将接口返回写入响应式状态。
   *
   * @param data 引用查询响应；为空时清空状态。
   */
  function applyPayload(data: EntityReferencesResponse | undefined) {
    items.value = data?.items || []
    total.value = Number(data?.total) || items.value.length
    counts.value = data?.counts || {}
  }

  /**
   * 刷新实体引用列表。
   *
   * 副作用：修改 loading / error / items / total / counts；过期序号的响应会被丢弃。
   * 调用场景：
   *   - watch 监听 entityId / visible 时自动调用。
   *   - 外部组件通过返回的 refresh 手动刷新。
   */
  async function refresh() {
    if (visible && !visible.value) return
    const id = entityId.value?.trim()
    const seq = seqGuard.next()

    if (!id) {
      items.value = []
      total.value = 0
      counts.value = {}
      error.value = ''
      return
    }

    loading.value = true
    error.value = ''
    try {
      const { data } = await fetchEntityReferences(id)
      if (!seqGuard.isCurrent(seq)) return
      applyPayload(data)
    } catch (e) {
      if (!seqGuard.isCurrent(seq)) return
      items.value = []
      total.value = 0
      counts.value = {}
      // 翻译：错误提示文案（getApiErrorMessage 默认值）
      error.value = getApiErrorMessage(e, '加载实体引用失败')
    } finally {
      if (seqGuard.isCurrent(seq)) loading.value = false
    }
  }

  /**
   * 移除指定引用。
   *
   * 流程：
   *   1) 权限校验：非 admin / adult 直接告警并返回 false。
   *   2) 弹窗二次确认（告警规则与其他类型文案不同）。
   *   3) 调用 unlinkEntityReference；服务端返回 remaining 时直接应用，否则刷新整列表。
   *   4) 联动刷新布局配置 / 系统配置（依据 kind 判断是否需要）。
   *   5) 通知用户结果。
   *
   * @param item 待移除的引用项。
   * @returns 是否成功移除。
   * 副作用：修改 unlinkingId / items / total / counts；可能触发 layoutStore.loadConfig / loadSystemConfig；chrome.notify / chrome.confirm。
   */
  async function unlink(item: EntityReferenceItem) {
    const id = entityId.value?.trim()
    if (!id) return false

    const kindLabel = ENTITY_REFERENCE_KIND_LABELS[item.kind] || item.kind
    // 二次确认：告警规则文案单独定制，其他类型走通用模板
    const ok = await chrome.confirm(
      item.kind === 'alert_rule'
        ? `确定删除告警规则「${item.name}」？此操作不可恢复。`
        : `确定从「${kindLabel} · ${item.name}」中移除对该实体的引用？`,
      '移除功能引用',
      { confirmText: '移除', type: 'danger' },
    )
    if (!ok) return false

    unlinkingId.value = `${item.kind}:${item.id}`
    try {
      const { data } = await unlinkEntityReference(id, {
        kind: item.kind,
        id: item.id,
        detail: item.detail,
      })
      if (!data?.ok) {
        // 翻译：Toast 文案（服务端 message 优先）
        chrome.notify(data?.message || '移除失败', 'error')
        return false
      }
      // 服务端若返回 remaining 直接应用，避免一次额外查询
      if (data.remaining) applyPayload(data.remaining)
      else await refresh()
      // 引用移除后，受影响的布局配置需要重新加载
      if (LAYOUT_ENTITY_REFERENCE_KINDS.has(item.kind)) {
        try {
          await layoutStore.loadConfig()
        } catch {
          // 布局刷新失败不阻断主流程，静默忽略
        }
      }
      // 引用移除后，受影响的系统配置需要重新加载
      if (SYSTEM_CONFIG_ENTITY_REFERENCE_KINDS.has(item.kind)) {
        try {
          await loadSystemConfig({ force: true })
        } catch {
          // 系统配置刷新失败不阻断主流程，静默忽略
        }
      }
      // 翻译：Toast 文案（服务端 message 优先）
      chrome.notify(data.message || '已移除引用', 'success')
      return true
    } catch (e) {
      // 翻译：Toast 文案（getApiErrorMessage 默认值）
      chrome.notify(getApiErrorMessage(e, '移除引用失败'), 'error')
      return false
    } finally {
      unlinkingId.value = ''
    }
  }

  // 监听 entityId / visible；immediate 保证初始化即拉取一次
  watch(
    [entityId, () => visible?.value],
    () => {
      void refresh()
    },
    { immediate: true },
  )

  return {
    canUnlinkItem,
    unlinkDisabledReason,
    loading,
    unlinkingId,
    error,
    total,
    items,
    counts,
    refresh,
    unlink,
  }
}
