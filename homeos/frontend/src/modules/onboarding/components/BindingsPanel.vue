<!-- HA 绑定配置面板根容器。组合天气/监控/安防传感器与门铃等绑定子分区，管理待保存计数、保存/取消、绑定缺口洞察推荐与一键应用；测试事件通路与安全演习。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="bindings"
    icon-key="wifi"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="bindings-hub"
    body-class="bindings-hub__body"
  >
    <template #actions>
      <template v-if="bindingsSection === 'security'">
        <button type="button" class="settings-btn-accent" @click="addDoorbellRoute">
          <Plus class="wk-w-14 wk-h-14" /> {{ '添加门铃' }}
        </button>
        <PendingSaveAction
          :pending="pendingChanges"
          :saving="layoutSaving"
          save-text="保存所有配置"
          saving-text="同步中..."
          @save="saveLayoutConfig"
          @cancel="cancelLayoutChanges"
        />
      </template>
      <template v-else-if="bindingsSection === 'cameras'">
        <button type="button" class="settings-btn-accent" @click="addCamera">
          <Video class="wk-w-14 wk-h-14" /> {{ '添加监控' }}
        </button>
        <PendingSaveAction
          :pending="pendingChanges"
          :saving="layoutSaving"
          save-text="保存所有配置"
          saving-text="同步中..."
          @save="saveLayoutConfig"
          @cancel="cancelLayoutChanges"
        />
      </template>
      <template v-else>
        <PendingSaveAction
          :pending="pendingChanges"
          :saving="layoutSaving"
          save-text="保存所有配置"
          saving-text="同步中..."
          @save="saveLayoutConfig"
          @cancel="cancelLayoutChanges"
        />
      </template>
    </template>

    <template #subnav>
      <HubSubnav v-model="bindingsSection" :sections="bindingsSubnavSections" />
    </template>

    <div v-if="pendingChanges > 0" class="settings-inline-save-bar">
      <PendingSaveAction
        :pending="pendingChanges"
        :saving="layoutSaving"
        save-text="保存所有配置"
        saving-text="同步中..."
        @save="saveLayoutConfig"
        @cancel="cancelLayoutChanges"
      />
    </div>

    <OverviewSection
      v-if="bindingsSection === 'overview'"
      :weather-bound="!!layoutStore.layoutConfig.haConfig.weatherEntityId?.trim()"
      :camera-count="securityCameras.length"
      :doorbell-count="doorbellList.length"
      :gap-count="bindingGapItems.length"
    />

    <BindingsSectionInsights
      :section="insightsSection"
      :recommendations="sectionRecommendations"
      :gap-items="sectionGapItems"
      :show-link="false"
      @apply="applyAll"
      @chip-click="applyChip"
    />

    <WeatherSection
      v-if="bindingsSection === 'weather'"
      v-model:weather-entity-id="layoutStore.layoutConfig.haConfig.weatherEntityId"
    />

    <CamerasSection
      v-if="bindingsSection === 'cameras'"
      v-model:security-cameras="securityCameras"
      :doorbell-cameras="doorbellCameraIds"
      :security-camera="layoutStore.layoutConfig.haConfig.securityCamera"
      @toggle-doorbell-cam="toggleDoorbellCam"
      @set-default-camera="setDefaultCamera"
      @remove-camera="removeCamera"
    />

    <SecuritySection
      v-if="bindingsSection === 'security'"
      v-model:bindings-security-tab="bindingsSecurityTab"
      v-model:events-path="layoutStore.layoutConfig.haConfig.eventsPath"
      v-model:doorbell-list="doorbellList"
      v-model:hazard-smoke-entity-ids="layoutStore.layoutConfig.haConfig.hazardSmokeEntityIds"
      v-model:hazard-gas-entity-ids="layoutStore.layoutConfig.haConfig.hazardGasEntityIds"
      v-model:hazard-leak-entity-ids="layoutStore.layoutConfig.haConfig.hazardLeakEntityIds"
      v-model:hazard-emergency-scene-id="layoutStore.layoutConfig.haConfig.hazardEmergencySceneId"
      v-model:hazard-gas-valve-entity-id="layoutStore.layoutConfig.haConfig.hazardGasValveEntityId"
      v-model:hazard-water-valve-entity-id="layoutStore.layoutConfig.haConfig.hazardWaterValveEntityId"
      v-model:hazard-exhaust-fan-entity-ids="
        layoutStore.layoutConfig.haConfig.hazardExhaustFanEntityIds
      "
      :hazard-testing="hazardTesting"
      :hazard-drill-busy="hazardDrillBusy"
      :hazard-drill-tip="hazardDrillTip"
      :hazard-drill-ok="hazardDrillOk"
      :bindings-security-tabs="bindingsSecurityTabs"
      :events-validating="eventsValidating"
      :events-validate-tip="eventsValidateTip"
      :events-validate-ok="eventsValidateOk"
      @remove-doorbell="removeDoorbellRoute"
      @test-events-path="testEventsPath"
      @test-hazard="testHazardLinkage"
      @hazard-drill="runHazardDrill"
    />
  </PageShell>
</template>

<script setup>
import '../model/bindings/bindings-style-loader'
import { ref, shallowRef, computed, watch, onMounted } from 'vue'
import PageShell from '@/core/ui/shell/PageShell.vue'
import { Video, Plus } from '@lucide/vue'
import OverviewSection from '@/modules/onboarding/components/bindings/OverviewSection.vue'
import WeatherSection from '@/modules/onboarding/components/bindings/WeatherSection.vue'
import SecuritySection from '@/modules/onboarding/components/bindings/SecuritySection.vue'
import CamerasSection from '@/modules/onboarding/components/bindings/CamerasSection.vue'
import BindingsSectionInsights from '@/modules/onboarding/components/bindings/SectionInsights.vue'
import { useChromeStore } from '../../../core/state/chrome-store'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useHaBindings } from '@/modules/onboarding/model/bindings/index'
import HubSubnav from '@/core/ui/shared-layout/HubSubnav.vue'
import { collectDoorbellCameraIds, createDoorbellDraft, ensureDoorbellList } from '@/modules/layout'
import {
  applyBindingsLayoutSlice,
  liveBindingsLayoutSlice,
  pickBindingsLayoutSlice,
} from '@/modules/settings/composables/appearance/use-layout'
import { afterLayoutCancelSync } from '@/modules/layout/pending'
import { useSettingsPendingChanges } from '@/modules/layout/pending'
import { useRegisterSettingsTabPending } from '@/modules/layout/pending'
import {
  syncGlobalLayoutPendingSnapshot,
  pauseGlobalPendingChanges,
  resumeGlobalPendingChanges,
} from '@/modules/layout/pending'
import { getApiErrorMessage } from '@/core/base/error-message'
import { fetchBindingsGaps } from '@/core/http/index'
import { runHazardDrill as runHazardDrillApi } from '@/modules/security/api/security'
import { useYamlValidation } from '@/modules/security/model/composables'
import { useSettingsSidebarReentryReset } from '@/core/ui/hub-viewport'
import { useSettingsHubRouteSection } from '@/modules/settings/model/shared/hub'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import { useBindingsRecommend } from '@/modules/onboarding/model/bindings/index'
import {
  handleSystemConfigPatchError,
  patchSystemConfig,
  useSystemConfig,
} from '@/modules/layout/composables/use-system-config'
import { applyWeatherEntityIdToLayout, resolveWeatherEntityId } from '@/modules/layout/resolve-active-profile'

const { load: loadSystemConfig } = useSystemConfig()

const props = defineProps({ activeTab: { type: String, default: 'bindings' } })

const layoutStore = useLayoutStore()
const chrome = useChromeStore()
const entitiesStore = useEntitiesStore()

const bindingsSection = ref('overview')
const bindingsSecurityTab = ref('doorbell')
// 事件通路 YAML 校验器：调用后端 /security/events/validate 接口
const eventsValidation = useYamlValidation({
  method: 'get',
  endpoint: '/security/events/validate',
  mapMessage: (data, ok) => data?.message || (ok ? '连通正常' : '校验失败'),
})
const eventsValidating = eventsValidation.validating
const eventsValidateTip = eventsValidation.message
const eventsValidateOk = eventsValidation.valid
const layoutSaving = ref(false)

// 切换绑定子分区时重置安防子 Tab 到门铃
watch(bindingsSection, () => {
  bindingsSecurityTab.value = 'doorbell'
})

function resetBindingsHubTabs() {
  bindingsSection.value = 'overview'
  bindingsSecurityTab.value = 'doorbell'
}

useSettingsSidebarReentryReset(() => props.activeTab, 'bindings', resetBindingsHubTabs)

// 测试事件通路：有未保存修改时提示先保存，否则触发校验
async function testEventsPath() {
  if (pendingChanges.value > 0) {
    chrome.notify('eventsPath 已修改，请先保存配置后再测试', 'warning')
    return
  }
  await eventsValidation.validate('')
}

const hazardTesting = ref(false)
const hazardDrillBusy = ref(false)
const hazardDrillTip = ref('')
const hazardDrillOk = ref(true)
// 测试安全联动：依次执行配置的紧急场景，验证告警链路
async function testHazardLinkage() {
  const raw = layoutStore.layoutConfig.haConfig?.hazardEmergencySceneId?.trim()
  const sceneIds = raw
    ? raw
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : []
  if (!sceneIds.length) {
    chrome.notify('请先配置紧急场景', 'warning')
    return
  }
  if (pendingChanges.value > 0) {
    chrome.notify('请先保存绑定配置后再测试', 'warning')
    return
  }
  hazardTesting.value = true
  try {
    for (const sceneId of sceneIds) {
      await entitiesStore.callService('scene', 'turn_on', sceneId)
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

// 触发安全演习（烟雾/燃气等），展示演习结果文案
async function runHazardDrill(kind = 'smoke') {
  hazardDrillBusy.value = true
  try {
    const { data } = await runHazardDrillApi(kind)
    hazardDrillTip.value = data?.message || '演习已触发'
    hazardDrillOk.value = data?.success !== false
    chrome.notify(hazardDrillTip.value, hazardDrillOk.value ? 'success' : 'warning')
  } catch (e) {
    hazardDrillTip.value = getApiErrorMessage(e, '演习失败')
    hazardDrillOk.value = false
    chrome.notify(hazardDrillTip.value, 'error')
  } finally {
    hazardDrillBusy.value = false
  }
}

const serverBindingGaps = ref([])

async function loadServerBindingGaps() {
  try {
    const { data } = await fetchBindingsGaps()
    serverBindingGaps.value = Array.isArray(data?.gaps) ? data.gaps : []
  } catch {
    serverBindingGaps.value = []
  }
}

onMounted(loadServerBindingGaps)

const { bindingGapItems, bindingGapItemsFor, recommendationsFor, applyChip, applyAll } = useBindingsRecommend(
  () => serverBindingGaps.value,
)

const insightsSection = computed(() => {
  const s = bindingsSection.value
  if (s === 'weather' || s === 'cameras' || s === 'security' || s === 'overview') return s
  return 'overview'
})

const sectionGapItems = computed(() => bindingGapItemsFor(insightsSection.value))
const sectionRecommendations = computed(() => recommendationsFor(insightsSection.value))

// layoutConfig 原地修改、身份不变：嵌套读取经 store 的 reactive 自然响应，无需深 watch 回写。
const layoutConfig = shallowRef(layoutStore.layoutConfig)

const initialLayoutConfig = ref(null)

const {
  pendingCount: pendingChanges,
  takeSnapshot: takeLayoutSnapshot,
  confirmAndRevert,
  revertSilently,
} = useSettingsPendingChanges({
  snapshot: initialLayoutConfig,
  current: () => liveBindingsLayoutSlice(layoutStore.layoutConfig),
  ready: () => layoutStore.isConfigLoaded,
  applyBaseline: (baseline) => {
    applyBindingsLayoutSlice(layoutStore.layoutConfig, baseline)
    afterLayoutCancelSync(layoutStore.layoutConfig)
  },
})

const { securityCameras, addCamera, removeCamera, toggleDoorbellCam, setDefaultCamera } = useHaBindings(layoutConfig)

// 第三参数：确认离开后真正回滚绑定切片，避免草稿留在 keep-alive 里
useRegisterSettingsTabPending('bindings', () => pendingChanges.value > 0, revertSilently)

function snapshotConfig() {
  takeLayoutSnapshot(pickBindingsLayoutSlice(layoutStore.layoutConfig))
}

const doorbellCameraIds = computed(() => collectDoorbellCameraIds(layoutStore.layoutConfig.haConfig))

const doorbellList = computed({
  get() {
    const hc = layoutStore.layoutConfig.haConfig
    return hc.doorbells || []
  },
  set(v) {
    layoutStore.layoutConfig.haConfig.doorbells = v
  },
})

const bindingsSecurityTabs = computed(() => [
  {
    id: 'doorbell',
    label: '门铃路由',
    emoji: '🔔',
    accent: 'var(--hos-color-accent)',
    count: doorbellList.value.length || undefined,
  },
  { id: 'hazard', label: '安全传感器', emoji: '⚠️', accent: 'var(--hos-color-danger-text)' },
  { id: 'events', label: '事件与抓拍', emoji: '📡', accent: 'var(--hos-color-info-text)' },
])

const bindingsSubnavSections = computed(() => [
  {
    id: 'overview',
    label: '概览',
    emoji: '📋',
    badge: bindingGapItems.value.length || '',
  },
  { id: 'weather', label: '天气', emoji: '☁️' },
  { id: 'cameras', label: '监控摄像', emoji: '📹', badge: securityCameras.value.length || '' },
  {
    id: 'security',
    label: '安防传感器与门铃',
    emoji: '🔔',
    badge: doorbellList.value.length || '',
  },
])

useSettingsHubRouteSection(bindingsSection, bindingsSubnavSections, {
  tabId: 'bindings',
  activeTab: () => props.activeTab,
})

/** 新增一条空门铃路由（与首装向导共用同一份草稿形状）。 */
function addDoorbellRoute() {
  doorbellList.value.push(createDoorbellDraft())
}

function removeDoorbellRoute(idx) {
  doorbellList.value = doorbellList.value.filter((_, i) => i !== idx)
}

// 取消布局修改：确认后用快照基线回滚绑定切片，并同步全局待保存状态
async function cancelLayoutChanges() {
  await confirmAndRevert(
    chrome,
    (baseline) => {
      applyBindingsLayoutSlice(layoutStore.layoutConfig, baseline)
    },
    { onReverted: () => afterLayoutCancelSync(layoutStore.layoutConfig) },
  )
}

// 保存绑定配置：先保存布局，再同步天气实体到系统配置 circadian，最后刷新快照
async function saveLayoutConfig() {
  layoutSaving.value = true
  try {
    const ok = await layoutStore.saveLayout(true)
    if (!ok) return
    const weatherEntityId = String(layoutStore.layoutConfig.haConfig?.weatherEntityId || '').trim()
    await patchSystemConfig({ circadian: { weatherEntityId } })
    chrome.notify('已保存', 'success')
    snapshotConfig()
    syncGlobalLayoutPendingSnapshot(layoutStore.layoutConfig)
  } catch (e) {
    if (await handleSystemConfigPatchError(e, chrome)) return
    chrome.notify(getApiErrorMessage(e, '保存失败，请稍后重试'), 'error')
  } finally {
    layoutSaving.value = false
  }
}

onMounted(async () => {
  pauseGlobalPendingChanges()
  // 打开面板时补齐结构 / 对齐系统配置属于自动初始化，不是用户编辑布局，不能标脏
  layoutStore.runWithoutDirtyTracking(() => {
    ensureDoorbellList(layoutStore.layoutConfig.haConfig)
    if (!layoutStore.layoutConfig.haConfig.doorbells) layoutStore.layoutConfig.haConfig.doorbells = []
  })
  try {
    const cfg = await loadSystemConfig()
    const circadianId = String(cfg?.circadian?.weatherEntityId || '').trim()
    const layoutId = String(layoutStore.layoutConfig.haConfig?.weatherEntityId || '').trim()
    const unified = resolveWeatherEntityId(layoutId, circadianId)
    if (unified && layoutId !== unified) {
      layoutStore.runWithoutDirtyTracking(() => {
        applyWeatherEntityIdToLayout(layoutStore.layoutConfig, unified)
      })
    }
  } catch {
    /* 天气实体对齐失败不阻塞绑定页 */
  }
  syncGlobalLayoutPendingSnapshot(layoutStore.layoutConfig)
  snapshotConfig()
  resumeGlobalPendingChanges()
})
</script>

