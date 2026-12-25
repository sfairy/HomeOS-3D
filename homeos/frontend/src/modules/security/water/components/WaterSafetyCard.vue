<script setup lang="ts">
/** 用水安全卡片：主水阀状态 + 实时流量 + 手动关阀。分工说明（避免重复告警与误导）。 */
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Droplets, RefreshCw, ShieldAlert, Waves } from '@lucide/vue'
import { closeWaterValve, getWaterStatus, openWaterValve } from '@/modules/security/water/api/water'
import type { WaterStatus } from '@/modules/security/water/api/water'

const loading = ref(true)
const busy = ref(false)
const error = ref('')
const status = ref<WaterStatus>({
  valveEntityId: '',
  valveState: null,
  flows: [],
  todayCubicMeters: null,
})

const hasValve = computed(() => Boolean(status.value.valveEntityId))
const flows = computed(() => status.value.flows || [])
const valveClosed = computed(() => {
  const state = String(status.value.valveState || '').toLowerCase()
  return state === 'closed' || state === 'off'
})
const totalFlow = computed(() => flows.value.reduce((sum, item) => sum + (Number(item.lpm) || 0), 0))
/** 是否接了流量传感器：没接就不该显示 0.00 —— 那是「没有数据」，不是「没有用水」。 */
const hasFlowSensor = computed(() => flows.value.length > 0)
/** 是否有任何可展示的内容；两者都没有时只给一条紧凑的配置引导。 */
const configured = computed(() => hasValve.value || hasFlowSensor.value)
/** 未接入时的一行说明（完整含义保留，只是不再单独占一块虚线区域）。 */
const unconfiguredHint = '尚未接入主水阀或流量传感器 · 水浸告警仍由安防联动处理'

type Tone = 'ok' | 'warn' | 'off' | 'flow'
const valveTone = computed<Tone>(() => {
  if (!hasValve.value) return 'off'
  if (valveClosed.value) return 'warn'
  return totalFlow.value > 0.01 ? 'flow' : 'ok'
})
const valveLabel = computed(() => {
  if (!hasValve.value) return '主水阀未配置'
  if (valveClosed.value) return '主水阀已关闭'
  return totalFlow.value > 0.01 ? '正在用水' : '主水阀正常'
})
const flowText = computed(() => (hasFlowSensor.value ? totalFlow.value.toFixed(2) : '未接入'))
/** 今日累计用水（m³）：只有接了累计水表才有；没有这一项时整块瓦片不渲染。 */
const todayUsage = computed(() => {
  const value = status.value.todayCubicMeters
  return typeof value === 'number' ? value : null
})

async function refresh() {
  loading.value = true
  try {
    const response = await getWaterStatus()
    status.value = response.data ?? status.value
    error.value = ''
  } catch (err) {
    error.value = (err as { message?: string })?.message || '读取用水状态失败'
  } finally {
    loading.value = false
  }
}

async function toggleValve() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const action = valveClosed.value ? openWaterValve : closeWaterValve
    const response = await action()
    const payload = response.data
    if (payload?.queued) {
      error.value = '主水阀指令已排队，HA 恢复后下发'
      return
    }
    if (payload && payload.success === false) {
      error.value = payload.verified === false ? '主水阀指令已下发，但状态未核验通过' : '主水阀操作未成功'
      return
    }
    await refresh()
  } catch (err) {
    error.value = (err as { message?: string })?.message || '操作主水阀失败'
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void refresh()
})
</script>

<template>
  <section
    class="water-safety"
    :class="{ 'water-safety--idle': loading, 'water-safety--compact': !configured && !loading }"
    aria-label="用水安全"
  >
    <header class="water-safety__head">
      <span class="water-safety__badge" aria-hidden="true">
        <Droplets class="water-safety__badge-icon" />
      </span>
      <div class="water-safety__heading">
        <h3 class="water-safety__title">用水安全</h3>
        <p class="water-safety__sub" :title="configured ? undefined : unconfiguredHint">
          {{ configured ? '水浸告警由安防联动处理 · 短时大流量不会自动关阀' : unconfiguredHint }}
        </p>
      </div>
      <span v-if="configured" class="water-safety__pill" :data-tone="valveTone">{{ valveLabel }}</span>
      <RouterLink
        v-if="!configured && !loading"
        class="water-safety__link water-safety__head-link"
        to="/settings?tab=params&section=water"
      >
        去配置
      </RouterLink>
      <button
        type="button"
        class="hos-icon-btn"
        :disabled="loading"
        aria-label="刷新用水状态"
        title="刷新"
        @click="refresh"
      >
        <RefreshCw class="hos-icon-btn__icon" :class="{ 'is-spinning': loading }" />
      </button>
    </header>

    <div v-if="configured" class="water-safety__bar">
      <div class="water-safety__metrics">
        <article class="water-safety__metric" :data-empty="hasFlowSensor ? 'false' : 'true'">
          <Waves class="water-safety__metric-icon" aria-hidden="true" />
          <div class="water-safety__metric-body">
            <span class="water-safety__metric-label">当前流量</span>
            <span class="water-safety__metric-value">
              {{ flowText }}<i v-if="hasFlowSensor" class="water-safety__metric-unit">L/min</i>
            </span>
          </div>
        </article>
        <article class="water-safety__metric" :data-empty="hasValve ? 'false' : 'true'">
          <ShieldAlert class="water-safety__metric-icon" aria-hidden="true" />
          <div class="water-safety__metric-body">
            <span class="water-safety__metric-label">主水阀</span>
            <span class="water-safety__metric-value">
              {{ hasValve ? (valveClosed ? '已关闭' : '开启') : '未接入' }}
            </span>
          </div>
        </article>
        <article v-if="todayUsage !== null" class="water-safety__metric" data-empty="false">
          <Droplets class="water-safety__metric-icon" aria-hidden="true" />
          <div class="water-safety__metric-body">
            <span class="water-safety__metric-label">今日用水</span>
            <span class="water-safety__metric-value">
              {{ todayUsage.toFixed(3) }}<i class="water-safety__metric-unit">m³</i>
            </span>
          </div>
        </article>
      </div>

      <div class="water-safety__actions">
        <button
          v-if="hasValve"
          type="button"
          class="water-safety__btn"
          :data-danger="valveClosed ? 'false' : 'true'"
          :disabled="busy"
          @click="toggleValve"
        >
          {{ valveClosed ? '打开主水阀' : '立即关闭主水阀' }}
        </button>
        <RouterLink v-else class="water-safety__link" to="/settings?tab=params&section=water">
          配置主水阀
        </RouterLink>
      </div>
    </div>

    <ul v-if="flows.length > 1" class="water-safety__flows">
      <li v-for="flow in flows" :key="flow.entityId" class="water-safety__flow">
        <span class="water-safety__flow-name">{{ flow.name }}</span>
        <span class="water-safety__flow-value">{{ flow.lpm }} L/min</span>
      </li>
    </ul>

    <p v-if="error" class="water-safety__error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped src="@/modules/security/water/styles/water-safety-card.css"></style>
