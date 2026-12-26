<!-- AI 悬浮伴侣：贴在画面上任意位置的小管家入口（造型 / 气泡 / 状态机移植自源码 HomeOSPeekingMascot）。只在仪表盘等主界面显示；对话面板打开时自己隐藏，避免和模态互相抢焦点。 -->
<template>
  <div
    v-if="visible"
    class="companion-root"
    :class="[`companion-root--${state}`, { 'companion-root--dragging': dragging }]"
    :style="positionStyle"
  >
    <Transition name="bubble-pop">
      <div
        v-if="state === 'greeting'"
        key="greeting"
        class="companion-bubble"
        :class="{ 'companion-bubble--below': bubbleFlipped }"
        :style="bubbleStyle"
      >
        <div class="companion-bubble__header">
          <span class="companion-bubble__title">HomeOS AI</span>
        </div>
        <div class="companion-bubble__body">{{ GREETING }}</div>
        <div class="companion-bubble__arrow" aria-hidden="true"></div>
      </div>

      <div
        v-else-if="state === 'tips'"
        key="tips"
        class="companion-bubble"
        :class="{ 'companion-bubble--below': bubbleFlipped }"
        :style="bubbleStyle"
      >
        <div class="companion-bubble__header">
          <div class="companion-bubble__title-group">
            <span class="companion-tips-dot" aria-hidden="true"></span>
            <span class="companion-bubble__title">
              灵感指令 ({{ tipIndex + 1 }}/{{ TIPS.length }})
            </span>
          </div>
          <button
            type="button"
            class="companion-bubble__close"
            aria-label="收起灵感指令"
            @click.stop="collapseToIdle"
            @keydown.stop
          >
            <X :size="14" />
          </button>
        </div>
        <div class="companion-bubble__body companion-bubble__body--strong">
          “{{ currentTip }}”
        </div>
        <div class="companion-bubble__footer">
          <span>单击换一条 · 长按直接说 · 双击开视窗</span>
        </div>
        <div class="companion-bubble__arrow" aria-hidden="true"></div>
      </div>

      <div
        v-else-if="state === 'listening'"
        key="listening"
        class="companion-bubble companion-bubble--voice"
        :class="{ 'companion-bubble--below': bubbleFlipped }"
        :style="bubbleStyle"
      >
        <div class="companion-hud__header">
          <span
            class="companion-hud__dot"
            :class="{ 'companion-hud__dot--cancel': slideCancel }"
            aria-hidden="true"
          ></span>
          <span class="companion-hud__title" :class="{ 'is-cancel': slideCancel }">
            {{ hudTitle }}
          </span>
        </div>
        <div class="companion-hud__transcript">{{ hudTranscript }}</div>
        <div class="companion-hud__wave" aria-hidden="true">
          <span
            v-for="(bar, index) in waveBars"
            :key="index"
            class="companion-hud__bar"
            :class="{ 'companion-hud__bar--cancel': slideCancel }"
            :style="{ height: `${bar}px` }"
          ></span>
        </div>
        <div class="companion-hud__footer" :class="{ 'is-cancel': slideCancel }">
          {{ hudFooter }}
        </div>
        <div class="companion-bubble__arrow" aria-hidden="true"></div>
      </div>

      <div
        v-else-if="state === 'thinking'"
        key="thinking"
        class="companion-bubble companion-bubble--thinking"
        :class="{ 'companion-bubble--below': bubbleFlipped }"
        :style="bubbleStyle"
      >
        <div class="companion-thinking">
          <span class="companion-thinking__spinner" aria-hidden="true"></span>
          <span class="companion-thinking__text">HomeOS 正在执行指令...</span>
        </div>
        <div class="companion-bubble__arrow" aria-hidden="true"></div>
      </div>

      <div
        v-else-if="state === 'replying'"
        key="replying"
        class="companion-bubble companion-bubble--reply"
        :class="{ 'companion-bubble--below': bubbleFlipped }"
        :style="bubbleStyle"
      >
        <div class="companion-bubble__header">
          <div class="companion-bubble__title-group">
            <span class="companion-reply-badge">HomeOS AI</span>
            <span class="companion-reply-time">刚刚</span>
          </div>
          <button
            type="button"
            class="companion-bubble__close"
            aria-label="收起回复"
            @click.stop="collapseToIdle"
            @keydown.stop
          >
            <X :size="14" />
          </button>
        </div>
        <div class="companion-reply-content">{{ replyText }}</div>
        <div class="companion-bubble__arrow" aria-hidden="true"></div>
      </div>
    </Transition>

    <div
      ref="triggerRef"
      class="companion-trigger"
      :class="{
        'is-waving': state === 'greeting',
        'is-recording': state === 'listening',
        'is-cancel': slideCancel,
        'is-lifted': dragging,
        'is-busy': state === 'thinking' || state === 'replying',
      }"
      role="button"
      tabindex="0"
      :aria-label="a11yMenu?.menuAriaLabel" :aria-expanded="!!a11yMenu?.menuOpen" :aria-haspopup="true"
      :aria-controls="a11yMenu?.menuOpen ? 'companion-a11y-menu' : undefined" :title="a11yMenu?.menuHint"
      @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp"
      @pointercancel="onPointerUp" @pointerleave="onPointerLeave"
      @keydown="(e) => a11yMenu?.onTriggerKeydown(e)" @contextmenu.prevent
    >
      <span class="companion-halo" aria-hidden="true"></span>
      <MechaAvatar class="companion-avatar" :mode="isSleeping ? 'sleep' : 'active'" :is-active="!isSleeping" />
    </div>

    <A11yMenu
      ref="a11yMenu" :can-open="state !== 'listening' && state !== 'thinking'" :chat-open="chatOpen"
      :is-listening="state === 'listening'" @tips="enterTips" @voice="beginVoice" @chat="openChat"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { X } from '@lucide/vue'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useChromeStore } from '../../../core/state/chrome-store'
import { useAuthStore } from '../../auth/model/store'
import { isLicenseFeatureGranted } from '@/modules/license/model/license'
import { useSpeechToText } from '@/modules/voice/index'
import { hapticHold, hapticTap } from '@/core/ui/haptics'
import { logger } from '@/core/base/logger'
import MechaAvatar from './agent-companion/MechaAvatar.vue'
// biome-ignore lint/style/useImportType: 模板中以组件形式渲染（<A11yMenu />），同时用于 InstanceType 类型推导
import A11yMenu from './agent-companion/A11yMenu.vue'
import { askCompanionSpoken } from '../composables/agent-companion/use-companion-speech'
import { useCompanionWake } from '../composables/agent-companion/use-companion-wake'
import { GREETING, TIPS, WAVE_WEIGHTS } from '../model/agent-companion/companion-text'
import {
  AGENT_COMPANION_FACE_SIZE,
  clampCompanionPercent,
  normalizeAgentCompanion,
  resolveAgentCompanionPosition,
  resolveAgentCompanionStageSize,
} from '@/modules/layout'
import {
  centerToPercent,
  clampCompanionCenter,
  companionBubbleArrowLeft,
  companionBubbleFlipped,
  companionBubbleShift,
  companionBubbleWidth,
} from '../model/agent-companion/companion-geometry'

/** 伴侣的展示状态：dormant 是刚挂载的静默期，idle 是静止待机（收缩形态） */
type CompanionState = 'dormant' | 'greeting' | 'idle' | 'tips' | 'listening' | 'thinking' | 'replying'
/** 可挂起的定时任务名（集中清理，避免卸载后回调改写状态） */
type TimerKey = 'hold' | 'tap' | 'tips' | 'reply' | 'greeting' | 'settle'

/** 长按时长阈值：短于此判定为点击（换灵感 / 双击开窗），长按才进入语音 */
const HOLD_MS = 350
/** 双击窗口：第一次松手等这么久没有第二次才算单击 */
const DOUBLE_TAP_MS = 280
/** 挂载后多久冒问候气泡（源码 1400ms） */
const GREETING_DELAY_MS = 1400
/** 问候气泡停留时长（源码 4600ms） */
const GREETING_HOLD_MS = 4600
/** 灵感指令气泡无操作自动收起（源码 6000ms） */
const TIPS_HOLD_MS = 6000
/** 回复气泡停留时长（源码 3800ms） */
const REPLY_HOLD_MS = 3800
/** 语音中上滑超过该距离即进入「松开取消」（源码 45px） */
const CANCEL_UP_PX = 45
/** 超过这个位移才算拖动，避免手抖把「点击」变成「挪位置」 */
const DRAG_START_DISTANCE = 6
/** 停止录音后多久没拿到识别结果就回到待机，避免 HUD 卡死 */
const VOICE_SETTLE_MS = 1000

const route = useRoute()
const layoutStore = useLayoutStore()
const chrome = useChromeStore()
const authStore = useAuthStore()

const triggerRef = ref<HTMLElement | null>(null)

const state = ref<CompanionState>('dormant')
const tipIndex = ref(0)
const replyText = ref('')
const spokenText = ref('')
const slideCancel = ref(false)
const waveBars = ref<number[]>(WAVE_WEIGHTS.map(() => 6))
const viewport = ref({
  width: typeof window === 'undefined' ? 0 : window.innerWidth,
  height: typeof window === 'undefined' ? 0 : window.innerHeight,
})
const stageSize = ref(typeof window === 'undefined' ? { width: 0, height: 0 } : resolveAgentCompanionStageSize())

const dragging = ref(false)
/** 拖动中的中心点（px）；松手后清空，位置改读布局配置 */
const dragCenter = ref<{ x: number; y: number } | null>(null)

const timers: Record<TimerKey, ReturnType<typeof setTimeout> | null> = {
  hold: null,
  tap: null,
  tips: null,
  reply: null,
  greeting: null,
  settle: null,
}

/** 本次按下的指针会话：起点、抓取偏移与起始中心点 */
let pressSession: {
  pointerId: number
  startX: number
  startY: number
  centerX: number
  centerY: number
} | null = null
/** 本次按下是否已升级成语音（松手时据此决定「发送」还是「单击」） */
let voiceStarted = false
/** 识别回调是否应被丢弃（上滑取消后浏览器仍可能吐出结果） */
let discardVoice = false
let lastTapAt = 0
let waveFrame = 0
let wavePhase = 0

const { listening, transcribing, startListen, stopListen } = useSpeechToText({
  // 尊重设置里的 voice.sttMode：选浏览器识别时才能拿到实时字幕，HA 录音模式下仍只有最终结果（HUD 期间显示占位文案）。
  preferHa: false,
  onInterim: (text) => {
    spokenText.value = text
  },
  onFinal: (text) => void handleVoiceResult(text),
})

const config = computed(() => normalizeAgentCompanion(layoutStore.layoutConfig?.agentConfig?.companion))
const chatOpen = computed(() => chrome.isAgentChatOpen)
const currentTip = computed(() => TIPS[tipIndex.value % TIPS.length])
const isSleeping = computed(() => state.value === 'idle' || state.value === 'dormant')

const a11yMenu = ref<InstanceType<typeof A11yMenu> | null>(null)

const hudTitle = computed(() => {
  if (slideCancel.value) return '松开手指，取消发送'
  if (transcribing.value) return '识别整理中...'
  return '正在倾听您的吩咐...'
})
const hudTranscript = computed(() => {
  if (spokenText.value) return spokenText.value
  return transcribing.value ? '正在识别语音...' : '请说出控制指令...'
})
const hudFooter = computed(() => (slideCancel.value ? '已准备取消' : '松开自动发送 · 上滑取消'))

/** 只在仪表盘显示：设置 / 编辑器等页面本身就有成片的表单与浮层，贴边小管家会持续遮住控件，收益远低于干扰。 */
const visible = computed(
  () =>
    config.value.enabled &&
    authStore.isAuthenticated &&
    isLicenseFeatureGranted('module.agent') &&
    route.name === 'dashboard' &&
    !chatOpen.value,
)

/* 定时器 */

function clearTimer(name: TimerKey) {
  const timer = timers[name]
  if (timer) clearTimeout(timer)
  timers[name] = null
}

function setTimer(name: TimerKey, fn: () => void, ms: number) {
  clearTimer(name)
  timers[name] = setTimeout(() => {
    timers[name] = null
    fn()
  }, ms)
}

function clearAllTimers() {
  for (const name of Object.keys(timers) as TimerKey[]) clearTimer(name)
}

/* 位置 */

function viewportSize() {
  return {
    width: window.innerWidth || viewport.value.width || 1,
    height: window.innerHeight || viewport.value.height || 1,
  }
}

/** 气泡定位用的设计坐标系尺寸（整页等比缩放时百分比相对壳层解析） */
function stagePx() {
  const stage = stageSize.value
  return {
    width: stage.width || viewport.value.width || 1,
    height: stage.height || viewport.value.height || 1,
  }
}

/** 当前壳层缩放系数：外壳等比缩放时 66px 设计尺寸只占约 40 个屏幕像素 */
function shellScale() {
  const rect = triggerRef.value?.getBoundingClientRect()
  return rect && rect.width > 0 ? rect.width / AGENT_COMPANION_FACE_SIZE : 1
}

/** 百分比相对壳层解析：`position:fixed` 落在缩放后的 `.app-shell` 里，不能按 window 换算。 */
function stageBox() {
  const shell = document.querySelector('.app-shell')
  if (shell instanceof HTMLElement) {
    const rect = shell.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    }
  }
  const viewport = viewportSize()
  return { left: 0, top: 0, width: viewport.width, height: viewport.height }
}

function centerFromPercent(xPercent: number, yPercent: number) {
  const box = stageBox()
  return {
    x: box.left + (xPercent / 100) * box.width,
    y: box.top + (yPercent / 100) * box.height,
  }
}

function percentFromCenter(center: { x: number; y: number }) {
  const box = stageBox()
  return centerToPercent({ x: center.x - box.left, y: center.y - box.top }, box)
}

/** 把中心点夹在视口内，整页任意位置都可停靠，只保证圆脸完整可见。 */
function clampCenter(center: { x: number; y: number }) {
  return clampCompanionCenter(center, viewportSize(), shellScale())
}

/** 当前落点（壳层百分比）：拖动中读 dragCenter，否则读布局配置 */
const positionPercent = computed(() => {
  if (dragCenter.value) {
    return percentFromCenter(clampCenter(dragCenter.value))
  }
  const resolved = resolveAgentCompanionPosition(config.value)
  return percentFromCenter(clampCenter(centerFromPercent(resolved.xPercent, resolved.yPercent)))
})

const positionStyle = computed(() => ({
  left: `${positionPercent.value.xPercent}%`,
  top: `${positionPercent.value.yPercent}%`,
}))

/** 气泡宽度：随画面宽度收缩，但保持在可读区间 */
const bubbleWidth = computed(() => companionBubbleWidth(stagePx().width))

/** 气泡水平位移：让气泡整体留在视口内，又不离开机器人太远 */
const bubbleShift = computed(() => {
  const { width } = stagePx()
  const anchorX = (positionPercent.value.xPercent / 100) * width
  return companionBubbleShift(anchorX, width, bubbleWidth.value)
})

/** 箭头始终指向机器人，而不是跟着气泡一起被推走 */
const bubbleArrowLeft = computed(() => companionBubbleArrowLeft(bubbleWidth.value, bubbleShift.value))

const bubbleStyle = computed(() => ({
  width: `${bubbleWidth.value}px`,
  '--bubble-shift': `${bubbleShift.value}px`,
  '--bubble-arrow-left': `${bubbleArrowLeft.value}px`,
}))

/** 顶部放不下气泡就翻到机器人下方（箭头同步翻面） */
const bubbleFlipped = computed(() => {
  const anchorY = (positionPercent.value.yPercent / 100) * stagePx().height
  return companionBubbleFlipped(anchorY)
})

/* 状态切换 */

/** 收起当前气泡回到待机（正在思考 / 录音时不打断） */
function collapseToIdle() {
  if (state.value === 'thinking' || state.value === 'listening') return
  clearTimer('tips')
  clearTimer('reply')
  state.value = 'idle'
}

/** 展开灵感指令；已在 tips 时换下一条 */
function enterTips() {
  if (state.value === 'thinking' || state.value === 'listening' || state.value === 'replying') return
  if (state.value === 'tips') tipIndex.value = (tipIndex.value + 1) % TIPS.length
  hapticTap()
  state.value = 'tips'
  setTimer('tips', closeTips, TIPS_HOLD_MS)
}

function closeTips() {
  if (state.value === 'tips') state.value = 'idle'
}

/** 挂载静默期结束：冒问候气泡并挥手 */
function wakeUp() {
  if (state.value !== 'dormant') return
  hapticTap()
  state.value = 'greeting'
  setTimer('greeting', closeGreeting, GREETING_HOLD_MS)
}

function closeGreeting() {
  if (state.value === 'greeting') state.value = 'idle'
}

/* 语音 */

function stopWave() {
  if (waveFrame) cancelAnimationFrame(waveFrame)
  waveFrame = 0
  waveBars.value = WAVE_WEIGHTS.map(() => 6)
}

function tickWave() {
  wavePhase += 0.22
  waveBars.value = WAVE_WEIGHTS.map((weight, index) => {
    const wobble = 0.55 + 0.45 * Math.abs(Math.sin(wavePhase + index * 0.7))
    return Math.round(6 + Math.min(1, weight * wobble * 1.35) * 18)
  })
  waveFrame = requestAnimationFrame(tickWave)
}

function startWave() {
  stopWave()
  if (typeof window === 'undefined') return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  waveFrame = requestAnimationFrame(tickWave)
}

/** 长按达标：接管本次手势并开始录音 */
function beginVoice() {
  timers.hold = null
  clearTimer('tap')
  lastTapAt = 0
  voiceStarted = true
  discardVoice = false
  slideCancel.value = false
  spokenText.value = ''
  hapticHold()
  state.value = 'listening'
  startListen()
  startWave()
}

/** 语音中上滑超过阈值：松开即取消 */
function updateSlideCancel(event: PointerEvent) {
  const session = pressSession
  if (!session) return
  const next = event.clientY - session.startY < -CANCEL_UP_PX
  // 越过阈值时轻触一次：手指盖住了收音区，视觉提示看不见，靠触感确认「松手就取消」
  if (next !== slideCancel.value) hapticTap()
  slideCancel.value = next
}

/** 松手：取消则丢弃结果，否则交给识别流程（onFinal / settle 兜底） */
function finishVoice() {
  const canceled = slideCancel.value
  slideCancel.value = false
  if (canceled) {
    discardVoice = true
    stopListen()
    stopWave()
    state.value = 'idle'
    return
  }
  stopListen()
  stopWave()
  // 主动排一次收尾检查：识别引擎根本没启动（权限被拒 / 非安全上下文）时不会触发 listening 变化
  watchVoiceSettle()
}

/** 识别出文本：就地发给管家，先思考后回复 */
async function handleVoiceResult(text: string) {
  if (discardVoice) {
    discardVoice = false
    return
  }
  const message = text.trim()
  if (!message) {
    state.value = 'idle'
    return
  }
  clearTimer('settle')
  state.value = 'thinking'
  replyText.value = await askCompanionSpoken(message)
  // 等待期间用户可能又开了新一轮语音 / 关了气泡，别把状态抢回来
  if (state.value !== 'thinking') return
  state.value = 'replying'
  setTimer('reply', collapseToIdle, REPLY_HOLD_MS)
}

// 唤醒词：设置里开启后才监听，识别到「唤醒词 + 指令」直接走同一轮原地对话
useCompanionWake({
  visible,
  busy: () => listening.value || transcribing.value,
  onCommand: (cmd) => void handleVoiceResult(cmd),
  onError: (msg) => logger.warn(`伴侣唤醒词:${msg}`),
})

/* 手势 */

/** 单击 / 双击仲裁：窗口内第二次按下算双击开窗，否则延迟展开灵感指令 */
function registerTap() {
  const now = Date.now()
  const isDouble = now - lastTapAt <= DOUBLE_TAP_MS
  if (isDouble) {
    lastTapAt = 0
    clearTimer('tap')
    openChat()
    return
  }
  lastTapAt = now
  setTimer('tap', enterTips, DOUBLE_TAP_MS)
}

function openChat() {
  a11yMenu.value?.closeA11yMenu()
  collapseToIdle()
  hapticHold()
  chrome.openAgentChat()
}

function capturePointer(pointerId: number) {
  try {
    triggerRef.value?.setPointerCapture(pointerId)
  } catch {
    /* 指针捕获：元素已卸载或指针已失效时规范允许抛错，忽略即可 */
  }
}

function releasePointer(pointerId: number) {
  try {
    triggerRef.value?.releasePointerCapture(pointerId)
  } catch {
    /* 指针捕获：指针已失效时规范要求抛错，忽略即可 */
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  clearTimer('hold')
  voiceStarted = false
  discardVoice = false
  slideCancel.value = false
  const rect = triggerRef.value?.getBoundingClientRect()
  pressSession = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    centerX: rect ? rect.left + rect.width / 2 : 0,
    centerY: rect ? rect.top + rect.height / 2 : 0,
  }
  dragging.value = false
  dragCenter.value = null
  capturePointer(event.pointerId)
  setTimer('hold', beginVoice, HOLD_MS)
}

/** 进入拖动：收起气泡并取消尚未触发的长按 / 单击 */
function startDrag(event: PointerEvent) {
  dragging.value = true
  clearTimer('hold')
  clearTimer('tap')
  lastTapAt = 0
  collapseToIdle()
  if (event.cancelable) event.preventDefault()
}

function moveDrag(event: PointerEvent) {
  const session = pressSession
  if (!session) return
  dragCenter.value = clampCenter({
    x: session.centerX + (event.clientX - session.startX),
    y: session.centerY + (event.clientY - session.startY),
  })
}

function onPointerMove(event: PointerEvent) {
  const session = pressSession
  if (!session || event.pointerId !== session.pointerId) return
  if (voiceStarted) {
    updateSlideCancel(event)
    return
  }
  const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY)
  if (!dragging.value && distance < DRAG_START_DISTANCE) return
  if (!dragging.value) startDrag(event)
  moveDrag(event)
}

function onPointerUp(event?: PointerEvent) {
  const session = pressSession
  if (event && session && event.pointerId !== session.pointerId) return
  const wasVoice = voiceStarted
  const wasDragging = dragging.value
  const droppedCenter = dragCenter.value

  clearTimer('hold')
  if (session) releasePointer(session.pointerId)
  pressSession = null
  voiceStarted = false
  dragging.value = false
  dragCenter.value = null

  if (wasDragging) {
    if (droppedCenter) persistPosition(droppedCenter)
    return
  }
  if (wasVoice) {
    finishVoice()
    return
  }
  registerTap()
}

/** 离开元素只收起拖动中的会话，不打断已开始的语音 */
function onPointerLeave() {
  if (dragging.value || voiceStarted) return
  clearTimer('hold')
  pressSession = null
}

/** 松手落库：写回布局配置并静默保存一次，失败仍由 saveLayout 统一提示 */
function persistPosition(center: { x: number; y: number }) {
  const agentConfig = layoutStore.layoutConfig?.agentConfig
  if (!agentConfig || !layoutStore.isConfigLoaded) return
  const clamped = clampCenter(center)
  const percent = percentFromCenter(clamped)
  const current = normalizeAgentCompanion(agentConfig.companion)
  agentConfig.companion = {
    ...current,
    xPercent: clampCompanionPercent(percent.xPercent, 50),
    yPercent: clampCompanionPercent(percent.yPercent, 60),
  }
  void layoutStore.saveLayout(true)
}

/* 生命周期 */

/** 录音结束后迟迟没有结果（未识别到语音 / 识别失败）时兜底回待机 */
function watchVoiceSettle() {
  const settled = !listening.value && !transcribing.value
  if (!settled) {
    clearTimer('settle')
    return
  }
  if (state.value !== 'listening') return
  setTimer(
    'settle',
    () => {
      if (state.value === 'listening') {
        logger.debug('悬浮伴侣语音未返回识别结果，回到待机')
        state.value = 'idle'
      }
    },
    VOICE_SETTLE_MS,
  )
}

watch([listening, transcribing], watchVoiceSettle)

/** 录音意外恢复（权限弹窗在松手后才通过）时立刻收口，避免留下一条没人停的麦克风 */
watch(listening, (value) => {
  if (value && state.value !== 'listening') stopListen()
})

watch(visible, (value) => {
  clearAllTimers()
  stopWave()
  slideCancel.value = false
  if (!value) {
    pressSession = null
    voiceStarted = false
    dragging.value = false
    dragCenter.value = null
    stopListen()
    state.value = 'idle'
    return
  }
  if (state.value === 'dormant') setTimer('greeting', wakeUp, GREETING_DELAY_MS)
})

function syncViewport() {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  stageSize.value = resolveAgentCompanionStageSize()
}

onMounted(() => {
  syncViewport()
  window.addEventListener('resize', syncViewport, { passive: true })
  if (visible.value && state.value === 'dormant') setTimer('greeting', wakeUp, GREETING_DELAY_MS)
})

onUnmounted(() => {
  window.removeEventListener('resize', syncViewport)
  clearAllTimers()
  a11yMenu.value?.closeA11yMenu()
  stopWave()
  stopListen()
})
</script>

<style scoped src="@/modules/agent/styles/companion.css"></style>