<script setup lang="ts">
/** 设备健康：离线设备与可用固件更新。视觉：必须用 `SettingsCard`，不要手写容器：本区段挂在「诊断」页里，同级卡片（`OverviewSection` 的四张卡）都是`<SettingsCard full static extra-class="...">` → `hos-panel--glass`（20px 圆角、accent 光晕、分层阴影、backdrop blur）。 */
import { computed, onMounted, ref } from 'vue'
import { AlertCircle, ArrowRight, CheckCircle2, Database, Download, HeartPulse, RefreshCw, WifiOff } from '@lucide/vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import { getDeviceHealthSummary, installFirmwareUpdate } from '@/modules/devices/api/device'
import { useChromeStore } from '@/core/state/chrome-store'
import type { DeviceHealthDomainCount, DeviceHealthSample } from '@/modules/devices/api/device'
import { getDomainLabel } from '@/modules/devices/model/labels'
import { formatLocaleNumber, formatLocaleTime } from '@/core/format/text'
interface HealthBucket {
  count: number
  samples: DeviceHealthSample[]
  byDomain?: DeviceHealthDomainCount[]
}

/** 列表里最多渲染几行。采样上限是 8×2，全渲染会变成一张长表。 */
const ROW_LIMIT = 6

/** 域分解里最多几项可点；其余并成不可点的「其它」—— 多个域的合计点进去对不上数字。 */
const BREAKDOWN_LIMIT = 5

const chrome = useChromeStore()
const loading = ref(false)
const busyId = ref('')
const error = ref('')
const offline = ref<HealthBucket>({ count: 0, samples: [] })
const firmware = ref<HealthBucket>({ count: 0, samples: [] })
const totalEntities = ref(0)
const generatedAt = ref('')

const allHealthy = computed(
  () => !loading.value && !error.value && offline.value.count === 0 && firmware.value.count === 0,
)

/** 离线占比：没有分母时留空，不显示「0.0%」这种假精度。 */
const offlineRatio = computed(() => {
  if (totalEntities.value <= 0 || offline.value.count <= 0) return ''
  return `${((offline.value.count / totalEntities.value) * 100).toFixed(1)}%`
})

interface ChipEntry {
  domain: string
  label: string
  count: number
  to: { path: string; query: Record<string, string> }
}

/** 域分解：前 N 项可点，其余并成合计。 */
const breakdown = computed(() => {
  const items = offline.value.byDomain ?? []
  return {
    chips: items.slice(0, BREAKDOWN_LIMIT).map<ChipEntry>((item) => ({
      domain: item.domain,
      label: getDomainLabel(item.domain) || item.domain,
      count: item.count,
      to: { path: '/devices', query: { domain: item.domain, status: 'offline' } },
    })),
    rest: items.slice(BREAKDOWN_LIMIT).reduce((total, item) => total + item.count, 0),
  }
})

interface RowEntry {
  entityId: string
  name: string
  domainLabel: string
  kind: 'offline' | 'firmware'
}

/** 合并成一个列表：离线在前（要处理的问题），固件在后（有安装按钮）。离线优先给它更多名额（最多 4 行），剩余给固件 —— 固件通常只有个位数，而离线动辄几十上百，平分会把有用的那几行挤掉。 */
const rows = computed<RowEntry[]>(() => {
  const offlineQuota = Math.min(offline.value.samples.length, firmware.value.count > 0 ? 4 : ROW_LIMIT)
  const picked: RowEntry[] = []
  for (const item of offline.value.samples.slice(0, offlineQuota)) {
    picked.push({
      entityId: item.entityId,
      name: item.name,
      domainLabel: item.domain ? getDomainLabel(item.domain) || item.domain : '',
      kind: 'offline',
    })
  }
  for (const item of firmware.value.samples.slice(0, ROW_LIMIT - picked.length)) {
    picked.push({
      entityId: item.entityId,
      name: item.name,
      domainLabel: item.domain ? getDomainLabel(item.domain) || item.domain : '',
      kind: 'firmware',
    })
  }
  return picked
})

const offlineRows = computed(() => rows.value.filter((row) => row.kind === 'offline'))
const firmwareRows = computed(() => rows.value.filter((row) => row.kind === 'firmware'))

/** 是否已经拿到过一次统计结果（用于区分首次加载失败与刷新失败）。 */
const loaded = computed(() => Boolean(generatedAt.value))

/** 头部状态胶囊：优先提示需要处理的离线，其次区分待更新与全部正常。 */
const headerTone = computed(() => {
  if (error.value) return 'warn'
  if (loading.value && !loaded.value) return 'neutral'
  if (allHealthy.value) return 'ok'
  return offline.value.count > 0 ? 'warn' : 'info'
})

const headerLabel = computed(() => {
  if (error.value) return '读取失败'
  if (loading.value && !loaded.value) return '检测中'
  if (allHealthy.value) return '全部正常'
  return offline.value.count > 0 ? '需要关注' : '有待更新'
})

/** 未列出的台数：计数是全量、列表是采样，差额必须写出来。 */
const hidden = computed(() => ({
  offline: Math.max(0, offline.value.count - offlineRows.value.length),
  firmware: Math.max(0, firmware.value.count - firmwareRows.value.length),
}))

const hasHidden = computed(() => hidden.value.offline > 0 || hidden.value.firmware > 0)

/** 上次统计时间：只取时分，日期对「刚才还是几分钟前」没有信息量。 */
const refreshedAt = computed(() => {
  if (!generatedAt.value) return ''
  const parsed = new Date(generatedAt.value)
  if (Number.isNaN(parsed.getTime())) return ''
  return formatLocaleTime(parsed, { hour: '2-digit', minute: '2-digit' })
})

/** 实体总数的展示值：没有数据时给破折号，不显示「0」假装统计成功。 */
const totalText = computed(() => (totalEntities.value > 0 ? formatLocaleNumber(totalEntities.value) : '—'))

/** 「还有 N 台」的跳转：全量离线实体。 */
const offlineAllLink = { path: '/devices', query: { status: 'offline' } }
/** 固件更新没有「离线」语义，按域筛即可。 */
const firmwareAllLink = { path: '/devices', query: { domain: 'update' } }

async function refresh() {
  loading.value = true
  try {
    const response = await getDeviceHealthSummary()
    const data = response.data ?? {}
    offline.value = data.offline ?? { count: 0, samples: [] }
    firmware.value = data.firmwareUpdates ?? { count: 0, samples: [] }
    totalEntities.value = data.totalEntities ?? 0
    generatedAt.value = data.generatedAt ?? ''
    error.value = ''
  } catch (err) {
    error.value = (err as { message?: string })?.message || '读取设备健康失败'
  } finally {
    loading.value = false
  }
}

async function install(entityId: string) {
  if (busyId.value) return
  const ok = await chrome.confirm(
    `确认安装该设备的固件更新？\n${entityId}\n安装过程中设备可能短暂离线。`,
    '固件更新确认',
    { type: 'warning', confirmText: '确认安装' },
  )
  if (!ok) return
  busyId.value = entityId
  error.value = ''
  try {
    await installFirmwareUpdate(entityId)
    await refresh()
  } catch (err) {
    error.value = (err as { message?: string })?.message || '固件更新下发失败'
  } finally {
    busyId.value = ''
  }
}

onMounted(() => {
  void refresh()
})
</script>

<template>
  <SettingsCard full static extra-class="device-health">
    <header class="device-health__head">
      <span class="device-health__badge" :data-tone="headerTone" aria-hidden="true">
        <HeartPulse class="device-health__badge-icon" />
      </span>
      <div class="device-health__heading">
        <div class="device-health__title-row">
          <h3 class="device-health__title">设备健康</h3>
          <span class="device-health__status" :data-tone="headerTone">{{ headerLabel }}</span>
        </div>
        <p class="device-health__sub">
          <template v-if="refreshedAt">离线设备与固件更新 · 统计于 {{ refreshedAt }}</template>
          <template v-else>离线设备与固件更新</template>
        </p>
      </div>
      <button
        type="button"
        class="device-health__refresh"
        :disabled="loading"
        title="刷新"
        aria-label="刷新设备健康"
        @click="refresh"
      >
        <RefreshCw class="hos-icon-btn__icon" :class="{ 'is-spinning': loading }" />
        <span class="device-health__refresh-label">{{ loading ? '刷新中…' : '刷新' }}</span>
      </button>
    </header>

    <div v-if="allHealthy" class="device-health__ok" role="status">
      <CheckCircle2 class="device-health__ok-icon" aria-hidden="true" />
      <span>全部设备在线，没有待安装的更新。</span>
    </div>

    <template v-else-if="!error || loaded">
      <div class="device-health__kpis" :class="{ 'is-loading': loading && !loaded }">
        <div class="device-health__kpi" :data-tone="offline.count > 0 ? 'warn' : 'ok'">
          <span class="device-health__kpi-icon-wrap" aria-hidden="true">
            <WifiOff class="device-health__kpi-icon" />
          </span>
          <div class="device-health__kpi-body">
            <span class="device-health__kpi-label">离线设备</span>
            <span class="device-health__kpi-value">
              {{ offline.count }}<span class="device-health__kpi-unit">台</span>
            </span>
            <span class="device-health__kpi-note">{{ offlineRatio ? `占全部 ${offlineRatio}` : '无离线设备' }}</span>
          </div>
        </div>
        <div class="device-health__kpi" :data-tone="firmware.count > 0 ? 'info' : 'ok'">
          <span class="device-health__kpi-icon-wrap" aria-hidden="true">
            <Download class="device-health__kpi-icon" />
          </span>
          <div class="device-health__kpi-body">
            <span class="device-health__kpi-label">固件待更新</span>
            <span class="device-health__kpi-value">
              {{ firmware.count }}<span class="device-health__kpi-unit">个</span>
            </span>
            <span class="device-health__kpi-note">{{ firmware.count > 0 ? '可逐个安装' : '均已是最新' }}</span>
          </div>
        </div>
        <div class="device-health__kpi" data-tone="neutral">
          <span class="device-health__kpi-icon-wrap" aria-hidden="true">
            <Database class="device-health__kpi-icon" />
          </span>
          <div class="device-health__kpi-body">
            <span class="device-health__kpi-label">实体总数</span>
            <span class="device-health__kpi-value">
              {{ totalText }}<span v-if="totalEntities > 0" class="device-health__kpi-unit">项</span>
            </span>
            <span class="device-health__kpi-note">已同步</span>
          </div>
        </div>
      </div>

      <div v-if="breakdown.chips.length || breakdown.rest > 0" class="device-health__breakdown">
        <span class="device-health__breakdown-label">离线分布</span>
        <div class="device-health__chips">
          <router-link
            v-for="chip in breakdown.chips"
            :key="chip.domain"
            class="device-health__chip-link"
            :to="chip.to"
            :title="`查看全部离线的${chip.label}`"
          >
            <span class="device-health__chip-name">{{ chip.label }}</span>
            <span class="device-health__chip-count">{{ chip.count }}</span>
          </router-link>
          <span v-if="breakdown.rest > 0" class="device-health__chip-rest">其它 {{ breakdown.rest }}</span>
        </div>
      </div>

      <div v-if="rows.length" class="device-health__list">
        <section v-if="offlineRows.length" class="device-health__group">
          <header class="device-health__group-head">
            <span class="device-health__group-dot" data-tone="warn" aria-hidden="true" />
            <span class="device-health__group-title">离线设备</span>
            <span class="device-health__group-count">{{ offline.count }}</span>
          </header>
          <ul class="device-health__rows">
            <li v-for="row in offlineRows" :key="row.entityId" class="device-health__row">
              <span class="device-health__row-icon" data-tone="warn" aria-hidden="true">
                <WifiOff class="device-health__row-icon-svg" />
              </span>
              <span class="device-health__row-name" :title="row.name">{{ row.name }}</span>
              <span v-if="row.domainLabel" class="device-health__row-chip">{{ row.domainLabel }}</span>
            </li>
          </ul>
        </section>

        <section v-if="firmwareRows.length" class="device-health__group">
          <header class="device-health__group-head">
            <span class="device-health__group-dot" data-tone="info" aria-hidden="true" />
            <span class="device-health__group-title">固件待更新</span>
            <span class="device-health__group-count">{{ firmware.count }}</span>
          </header>
          <ul class="device-health__rows">
            <li v-for="row in firmwareRows" :key="row.entityId" class="device-health__row">
              <span class="device-health__row-icon" data-tone="info" aria-hidden="true">
                <Download class="device-health__row-icon-svg" />
              </span>
              <span class="device-health__row-body">
                <span class="device-health__row-name" :title="row.name">{{ row.name }}</span>
                <span class="device-health__row-id" :title="row.entityId">{{ row.entityId }}</span>
              </span>
              <button
                type="button"
                class="device-health__install"
                :disabled="Boolean(busyId)"
                @click="install(row.entityId)"
              >
                <Download class="device-health__install-icon" aria-hidden="true" />
                {{ busyId === row.entityId ? '下发中…' : '安装' }}
              </button>
            </li>
          </ul>
        </section>
      </div>

      <div v-if="hasHidden" class="device-health__more">
        <span v-if="hidden.offline > 0" class="device-health__more-item">
          还有 <strong>{{ hidden.offline }}</strong> 台离线
          <router-link class="device-health__more-link" :to="offlineAllLink">
            查看全部<ArrowRight class="device-health__more-arrow" aria-hidden="true" />
          </router-link>
        </span>
        <span v-if="hidden.firmware > 0" class="device-health__more-item">
          还有 <strong>{{ hidden.firmware }}</strong> 个更新
          <router-link class="device-health__more-link" :to="firmwareAllLink">
            查看全部<ArrowRight class="device-health__more-arrow" aria-hidden="true" />
          </router-link>
        </span>
      </div>
    </template>

    <p v-if="error" class="device-health__error" role="alert">
      <AlertCircle class="device-health__error-icon" aria-hidden="true" />
      <span>{{ error }}</span>
    </p>
  </SettingsCard>
</template>

<style scoped src="@/modules/system/styles/diagnostics-device-health-section.css"></style>
