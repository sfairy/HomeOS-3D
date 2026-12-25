<script setup lang="ts">
/** 设备定时芯片：「15 / 30 / 60 分钟后关闭或开启」+ 剩余时间 + 取消。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Timer, X } from '@lucide/vue'
import { cancelDeviceTimer, listDeviceTimers, setDeviceTimer } from '@/modules/devices/api/device'
import { useChromeStore } from '@/core/state/chrome-store'

const props = defineProps({
  /** 目标实体（如 light.ke_ting） */
  entityId: { type: String, required: true },
  /** 到点执行的服务；默认关闭类。``action="on"`` 时由后端换成对应的开启服务。 */
  service: { type: String, default: 'turn_off' },
})

const PRESETS = [15, 30, 60]

/** 定时方向：关闭 / 开启（同一设备只保留一条定时，见后端 ``_upsert``）。 */
const action = ref<'off' | 'on'>('off')

/** 域 → 开启类服务名（与后端 ``OPENING_SERVICES`` 同语义，只用于展示与入参）。 */
const OPENING_SERVICE: Record<string, string> = {
  light: 'turn_on',
  switch: 'turn_on',
  fan: 'turn_on',
  climate: 'turn_on',
  media_player: 'turn_on',
  humidifier: 'turn_on',
  cover: 'open_cover',
  valve: 'open_valve',
  water_heater: 'turn_on',
}

const resolvedService = computed(() => {
  if (action.value === 'off') return props.service
  const domain = props.entityId.split('.', 1)[0]
  return OPENING_SERVICE[domain] || 'turn_on'
})
const remaining = ref(0)
const busy = ref(false)
const error = ref('')
let tick: ReturnType<typeof setInterval> | null = null

const active = computed(() => remaining.value > 0)
/** 进行中的定时是「开启」还是「关闭」（由服务名反推，用于文案）。 */
const activeService = ref('')
const activeServiceIsOpen = computed(() => /turn_on|open_cover|open_valve|media_play$/.test(activeService.value))
const label = computed(() => {
  const total = Math.max(0, remaining.value)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, '0')}` : `${seconds}s`
})

async function refresh() {
  try {
    const response = await listDeviceTimers()
    const items = response.data?.items ?? []
    const mine = items.find((item) => item.entityId === props.entityId)
    remaining.value = mine ? Math.max(0, Number(mine.remainingSeconds) || 0) : 0
    activeService.value = mine ? String(mine.service || '') : ''

    error.value = ''
  } catch {
    // 服务不可用（未登录 / 未启用）时静默隐藏：这是增强功能，不该打断弹窗。
    remaining.value = 0
  }
}

async function start(minutes: number) {
  if (busy.value) return
  const domain = props.entityId.split('.', 1)[0]
  const needsConfirm = domain === 'valve'
  if (needsConfirm) {
    const chrome = useChromeStore()
    const ok = await chrome.confirm(
      `确定在 ${minutes} 分钟后执行阀门操作？`,
      '阀门倒计时确认',
      { type: 'danger', confirmText: '确认设置' },
    )
    if (!ok) return
  }
  busy.value = true
  error.value = ''
  try {
    const response = await setDeviceTimer({
      entityId: props.entityId,
      seconds: minutes * 60,
      service: resolvedService.value,
      confirm: needsConfirm,
    })
    remaining.value = Number(response.data?.seconds) || minutes * 60
    activeService.value = String(response.data?.service || '')
  } catch (err) {
    error.value = (err as { message?: string })?.message || '设置倒计时失败'
  } finally {
    busy.value = false
  }
}

async function cancel() {
  if (busy.value) return
  busy.value = true
  try {
    await cancelDeviceTimer(props.entityId)
    remaining.value = 0
    error.value = ''
  } catch (err) {
    error.value = (err as { message?: string })?.message || '取消失败'
  } finally {
    busy.value = false
  }
}

function startTicker() {
  if (tick) return
  tick = setInterval(() => {
    if (remaining.value > 0) remaining.value -= 1
    if (remaining.value === 0 && tick) {
      clearInterval(tick)
      tick = null
    }
  }, 1000)
}

function stopTicker() {
  if (!tick) return
  clearInterval(tick)
  tick = null
}

watch(
  () => remaining.value,
  (value) => {
    if (value > 0) startTicker()
    else stopTicker()
  },
)

onMounted(() => {
  void refresh()
})
onBeforeUnmount(stopTicker)
</script>

<template>
  <div class="device-countdown">
    <div class="device-countdown__head">
      <Timer class="device-countdown__icon" />
      <span class="device-countdown__title">{{ active ? '将在' : '定时' }}</span>
      <span v-if="active" class="device-countdown__remaining">{{ label }}</span>
      <span v-if="active" class="device-countdown__unit">{{ activeServiceIsOpen ? '后开启' : '后关闭' }}</span>
      <button
        v-if="active"
        type="button"
        class="hos-icon-btn device-countdown__cancel"
        :disabled="busy"
        aria-label="取消倒计时"
        @click="cancel"
      >
        <X class="hos-icon-btn__icon" />
      </button>
    </div>
    <div v-if="!active" class="device-countdown__mode" role="group" aria-label="定时动作">
      <button
        type="button"
        class="device-countdown__mode-btn"
        :class="{ 'is-on': action === 'off' }"
        :aria-pressed="action === 'off'"
        @click="action = 'off'"
      >
        关闭
      </button>
      <button
        type="button"
        class="device-countdown__mode-btn"
        :class="{ 'is-on': action === 'on' }"
        :aria-pressed="action === 'on'"
        @click="action = 'on'"
      >
        开启
      </button>
    </div>
    <div v-if="!active" class="device-countdown__presets">
      <button
        v-for="minutes in PRESETS"
        :key="minutes"
        type="button"
        class="device-countdown__preset"
        :disabled="busy"
        @click="start(minutes)"
      >
        {{ minutes }} 分钟
      </button>
    </div>
    <p v-if="error" class="device-countdown__error">{{ error }}</p>
  </div>
</template>

<style scoped src="@/modules/entities/styles/popups-device-countdown-chip.css"></style>
