<!--
  DoorbellAlertModal.vue / components/modals
  可视门铃提醒：紧凑三行结构——标题栏 / 纯净视频 / 操作说明。
-->
<template>
  <Transition name="doorbell-pop">
    <div v-if="isOpen" class="hos-modal-root">
      <div class="hos-modal-backdrop" aria-hidden="true" @click="onDismiss" />
      <div
        ref="panelRef"
        class="hos-modal-panel hos-modal-panel--doorbell hos-modal-panel--amber pointer-events-auto flex flex-col"
        role="dialog"
        aria-modal="true"
        :aria-label="'门铃提醒'"
      >
        <div class="dam-row dam-row--head">
          <div class="dam-row__title">
            <h2>{{ '发现访客按门铃' }}</h2>
            <p>{{ cameraName }} · {{ '实时' }}</p>
          </div>
          <button type="button" class="dam-close" :aria-label="'关闭'" @click.stop="onDismiss">
            ×
          </button>
        </div>

        <div
          class="dam-row dam-row--video"
          role="button"
          tabindex="0"
          :aria-label="'点击画面关闭提醒'"
          @click="onStreamClick"
          @keydown.enter.prevent="onStreamClick"
          @keydown.space.prevent="onStreamClick"
          :title="'点击画面关闭提醒'"
        >
          <HaCameraStream
            v-if="(cameraEntity || cameraGo2rtcUrl) && isOpen"
            :entity="cameraEntity"
            :ha-url="haUrl"
            :active="isOpen"
            object-fit="cover"
            :prefer-webrtc="false"
            :camera-source="cameraGo2rtcUrl ? 'go2rtc' : 'entity'"
            :go2rtc-url="cameraGo2rtcUrl"
            :project-id="activeProjectId"
            :camera-id="String(cameraId || '')"
            :snapshot-interval-ms="1000"
            class="w-full h-full"
            @error="onStreamError"
          />
          <div v-else class="dam-video-placeholder">
            <p>{{ '正在连接视频流…' }}</p>
          </div>
        </div>

        <div class="dam-row dam-row--foot">
          <button
            v-if="doorLockEntityId"
            type="button"
            class="hos-modal-btn hos-modal-btn--primary dam-unlock"
            :disabled="isUnlocking"
            @click="onOpenDoor"
          >
            {{ isUnlocking ? '正在开启门锁…' : '一键远程开门' }}
          </button>
          <p class="dam-caption">{{ '点击画面可关闭' }}</p>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup>
/**
 * 门铃提醒弹窗：实时视频 + 可选远程开门。
 */
import { getEntityDomain } from '@homeos/shared'
import { ref, computed, watch, onMounted, onUnmounted, toRef } from 'vue'
import { useFocusTrap } from '@/kernel/ui/use-focus-trap'
import { useBackgroundInert } from '@/kernel/ui/use-background-inert'
import { useBodyScrollLock } from '@/kernel/ui/use-body-scroll-lock'
import { useEscLayer } from '@/kernel/ui/use-esc-stack'
import { useEntitiesStore } from '@/domain/entity/store/entities.store'
import { useHaConnectionStore } from '@/domain/ha/ha-connection.store'
import { useChromeStore } from '@/kernel/ui/chrome/chrome-store'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import { securityCameraGo2rtcUrl } from '@/kernel/layout'
import { logger } from '@/kernel/core/logger'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import HaCameraStream from '@/features/device/HaCameraStream.vue'
import { getEntityDisplayName } from '@/domain/entity/derived'

const props = defineProps({
  isOpen: { type: Boolean },
  cameraId: {},
  triggerId: {},
  lockEntityId: { type: String, default: '' },
  label: { type: String, default: '' },
})

const emit = defineEmits(['close'])

const entitiesStore = useEntitiesStore()
const haConnectionStore = useHaConnectionStore()
const chrome = useChromeStore()
const layoutStore = useLayoutStore()
const panelRef = ref(null)
useFocusTrap(
  panelRef,
  computed(() => !!props.isOpen),
)
useBackgroundInert(
  panelRef,
  computed(() => !!props.isOpen),
)
useBodyScrollLock(
  computed(() => !!props.isOpen),
  'DoorbellAlertModal',
)
useEscLayer(toRef(props, 'isOpen'), () => {
  void onDismiss()
})

const isUnlocking = ref(false)
let doorbellAudio = null
/** 给 `Audio` 挂上 src 并开始取流；可重复调用，已挂过就短路。 */
let ensureDoorbellSource = null

const DOORBELL_AUDIO_URL = '/sounds/doorbell.mp3'

/** 首次用户交互的预热监听（卸载时要能摘掉，所以提到模块作用域外面存）。 */
let doorbellWarmListeners = null

function armDoorbellWarmOnFirstGesture() {
  const warm = () => {
    ensureDoorbellSource?.()
    disarmDoorbellWarm()
  }
  disarmDoorbellWarm()
  doorbellWarmListeners = warm
  window.addEventListener('pointerdown', warm, true)
  window.addEventListener('keydown', warm, true)
}

function disarmDoorbellWarm() {
  if (!doorbellWarmListeners) return
  window.removeEventListener('pointerdown', doorbellWarmListeners, true)
  window.removeEventListener('keydown', doorbellWarmListeners, true)
  doorbellWarmListeners = null
}

onMounted(() => {
  // 本组件挂在 MainLayout 上。之前在 onMounted 里 `new Audio(url)` 会让浏览器立刻
  // 开始下载 37,661B 的门铃音频（实测占首页首屏编码传输的 2.9%），而门铃绝大多数
  // 时候不会响。这里先建一个**没有 src** 的 Audio、把 preload 显式设为 none，
  // 再把 `src` 的赋值推迟到「用户第一次触碰界面」或「真的响铃」时。
  //
  // 为什么是「第一次触碰」而不是纯按需：`play()` 之后才发请求会让铃声晚一拍。
  // 首次 pointerdown / keydown 时页面早已过了首屏，这个时机预热不影响任何首屏指标。
  doorbellAudio = new Audio()
  doorbellAudio.preload = 'none'
  ensureDoorbellSource = () => {
    if (!doorbellAudio || doorbellAudio.src) return
    doorbellAudio.src = DOORBELL_AUDIO_URL
    doorbellAudio.load()
  }
  armDoorbellWarmOnFirstGesture()
})

onUnmounted(() => {
  disarmDoorbellWarm()
  ensureDoorbellSource = null
  if (doorbellAudio) {
    doorbellAudio.pause()
    doorbellAudio = null
  }
})

watch(
  () => props.isOpen,
  (val) => {
    if (val && doorbellAudio) {
      ensureDoorbellSource?.()
      doorbellAudio.currentTime = 0
      doorbellAudio.play().catch((e) => {
        logger.warn('[门铃] 自动播放声音受限，可能需要用户先与页面交互一次。', e)
      })
    }
  },
)

const haUrl = computed(() => haConnectionStore.baseUrl)

// 当前布局方案 ID：go2rtc 中继按「方案 + 摄像头」在服务端权威取址
const activeProjectId = computed(() => String(layoutStore.activeProfileId || ''))
// 该门铃摄像头配置的 go2rtc 局域网地址（来自 haConfig.securityCameras 结构化绑定）
const cameraGo2rtcUrl = computed(() =>
  securityCameraGo2rtcUrl(layoutStore.layoutConfig.haConfig, String(props.cameraId || '')),
)

const cameraEntity = computed(() => {
  const eid = props.cameraId
  if (!eid) return null
  return entitiesStore.entities[eid] || null
})

function onStreamError() {
  logger.warn('[门铃] 视频流加载失败')
}

const cameraName = computed(() => {
  if (props.label) return props.label
  return getEntityDisplayName(props.cameraId ?? '', entitiesStore.entities[props.cameraId]) || '门铃监控'
})

const doorLockEntityId = computed(() => props.lockEntityId || '')

async function onOpenDoor() {
  if (!doorLockEntityId.value || isUnlocking.value) return
  isUnlocking.value = true
  try {
    const eid = doorLockEntityId.value.trim()
    if (!eid.includes('.')) throw new Error('无效的实体 ID 格式')
    const domain = getEntityDomain(eid)
    const entity = entitiesStore.entities[eid]
    let service = 'turn_on'
    if (domain === 'lock') {
      const canOpen = ((entity?.attributes?.supported_features || 0) & 1) !== 0
      service = canOpen ? 'open' : 'unlock'
    } else if (domain === 'button') service = 'press'
    else if (domain === 'script') service = eid.split('.')[1]
    else if (domain === 'scene' || domain === 'input_boolean' || domain === 'switch') service = 'turn_on'
    await entitiesStore.callService(domain, service, eid)
    chrome.notify(domain === 'lock' && service === 'open' ? '门锁已弹开' : '指令已发送', 'success')
    setTimeout(() => {
      emit('close')
    }, 1500)
  } catch (e) {
    logger.error('[门铃] 开门失败:', e)
    chrome.notify(`操作失败: ${getApiErrorMessage(e, 'HA 响应超时')}`, 'error')
  } finally {
    isUnlocking.value = false
  }
}

async function onDismiss() {
  if (props.triggerId) {
    const domain = getEntityDomain(props.triggerId)
    if (domain === 'input_boolean' || domain === 'switch') {
      try {
        await entitiesStore.callService(domain, 'turn_off', props.triggerId)
      } catch (e) {
        logger.debug('门铃触发器复位失败', e)
      }
    }
  }
  emit('close')
}

async function onStreamClick() {
  await onDismiss()
}
</script>

<style scoped>
.dam-row--head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.dam-row__title h2 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 750;
  color: #fff;
  letter-spacing: -0.01em;
}

.dam-row__title p {
  margin: 2px 0 0;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--hos-color-warning);
}

.dam-close {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: var(--hos-r-2);
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.7);
  font-size: 1.35rem;
  line-height: 1;
  cursor: pointer;
}

.dam-close:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}

.dam-row--video {
  position: relative;
  aspect-ratio: 16 / 9;
  width: 100%;
  background: #000;
  cursor: pointer;
}

.dam-video-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: rgba(255, 255, 255, 0.35);
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.dam-row--foot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 12px 16px 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.dam-unlock {
  width: 100%;
  min-height: 44px;
  border-radius: var(--hos-r-2);
  font-size: 0.95rem;
  font-weight: 700;
}

.dam-caption {
  margin: 0;
  font-size: 0.72rem;
  color: rgba(255, 255, 255, 0.4);
}
</style>
<style scoped src="../notifications/notifications.css"></style>
