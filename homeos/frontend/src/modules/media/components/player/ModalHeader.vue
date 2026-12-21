<template>
  <header class="media-modal__top">
    <div class="media-modal__status">
      <span class="media-modal__status-dot" :class="stateDotClass" aria-hidden="true" />
      <span class="media-modal__status-text">
        {{ deviceName || '媒体播放器' }}
        <span class="media-modal__status-sep">/</span>
        {{ stateLabelUpper }}
      </span>
    </div>
    <div class="media-modal__top-actions">
      <div class="media-modal__more-wrap" ref="moreWrapRef">
        <button
          type="button"
          class="media-modal__more-btn"
          :aria-label="'更多'"
          :aria-expanded="showMore"
          @click.stop.prevent="toggleShowMore"
        >
          <MoreHorizontal :size="18" />
        </button>
        <!-- 【策略：Teleport 到 body + 极简本地 viewport 坐标计算】为什么要彻底放弃 useDropdownPosition：那个 composable 是为"画布内 Teleport 到 #teleport-target"的下拉设计，含大量冗余逻辑（滚动父容器、shouldUseTeleportCanvasCoords、fitContent、resizeObserver 监听等），在 MediaPlayerModal 场景反而产生坐标系不一致的风险（前面三轮的位置/遮盖/偏移问题全部由此引出）。 -->
        <Teleport to="body">
          <div
            v-if="showMore"
            ref="moreMenuRef"
            :class="['media-modal__menu', moreMenuPlacement === 'top' && 'media-modal__menu--top']"
            :style="dropdownStyle"
            @click.stop
          >
            <button
              v-if="supports.shuffleSet"
              type="button"
              class="media-modal__menu-item"
              :class="{ 'media-modal__menu-item--on': attrs?.shuffle }"
              :aria-pressed="!!attrs?.shuffle"
              @click="toggleShuffle"
            >
              <Shuffle :size="14" />
              {{ '随机播放' }}
            </button>
            <button
              v-if="supports.repeatSet"
              type="button"
              class="media-modal__menu-item"
              :class="{ 'media-modal__menu-item--on': attrs?.repeat && attrs.repeat !== 'off' }"
              :aria-pressed="!!(attrs?.repeat && attrs.repeat !== 'off')"
              @click="toggleRepeat"
            >
              <Repeat :size="14" />
              {{ repeatLabel }}
            </button>
            <div v-if="supports.selectSource && sourceList.length" class="media-modal__menu-section">
              <span class="media-modal__menu-label">{{ '音源' }}</span>
              <button
                v-for="src in sourceList"
                :key="src"
                type="button"
                class="media-modal__menu-chip"
                :class="{ 'media-modal__menu-chip--active': attrs?.source === src }"
                :aria-pressed="attrs?.source === src"
                @click="setSource(src)"
              >
                {{ src }}
              </button>
            </div>
            <div v-if="hasTts" class="media-modal__menu-tts">
              <input aria-label="'输入播报文字...'"
                v-model="ttsText"
                type="text"
                class="media-modal__tts-input"
                :placeholder="'输入播报文字...'"
                @keydown.enter="speakTts"
              />
              <button
                type="button"
                class="media-modal__tts-btn"
                :disabled="!ttsText.trim()"
                :aria-label="'语音播报'"
                @click="speakTts"
              >
                <Volume2 :size="14" />
              </button>
            </div>
          </div>
        </Teleport>
      </div>
      <button type="button" class="media-modal__close" :aria-label="'关闭'" @click.stop.prevent="() => emit('close')">
        <X :size="18" />
      </button>
    </div>
  </header>
</template>

<script setup>
/** ModalHeader - 媒体弹窗顶栏组件 */
import { nextTick, reactive, ref, watch } from 'vue'
import { X, Volume2, Repeat, Shuffle, MoreHorizontal } from '@lucide/vue'

const showMore = defineModel('showMore', { type: Boolean, default: false })
const ttsText = defineModel('ttsText', { type: String, default: '' })

defineProps({
  deviceName: { type: String, default: '' },
  stateLabelUpper: { type: String, default: '' },
  stateDotClass: { type: String, default: '' },
  attrs: { type: Object, default: null },
  supports: { type: Object, required: true },
  repeatLabel: { type: String, default: '' },
  sourceList: { type: Array, default: () => [] },
  hasTts: { type: Boolean, default: false },
  toggleShuffle: { type: Function, required: true },
  toggleRepeat: { type: Function, required: true },
  setSource: { type: Function, required: true },
  speakTts: { type: Function, required: true },
})

const emit = defineEmits(['close'])

const moreWrapRef = ref(null)
const moreMenuRef = ref(null)

/** 三点更多菜单的显式切换函数。在 defineAsyncComponent（媒体播放器弹窗）+ Transition + defineModel 的组合下，template 级 setter 在少数浏览器/构建产物中可能未能触发 emit（视觉 hover 正常但点击无反应）；显式函数调用保证任何挂载时机下 v-model 链路都能闭环。 */
function toggleShowMore() {
  showMore.value = !showMore.value
}

// 本地极简下拉定位（替代 useDropdownPosition）
const MORE_MENU_WIDTH = 280
const MORE_MENU_EST_HEIGHT = 260
const MORE_MENU_GAP = 4
const MORE_MENU_VIEWPORT_MARGIN = 8

const moreMenuPlacement = ref('bottom')
const dropdownStyle = reactive({
  position: 'fixed',
  visibility: 'hidden',
})

watch(
  showMore,
  (open) => {
    if (!open) return
    const el = moreWrapRef.value
    if (!el) return
    nextTick().then(() => {
      const r = el.getBoundingClientRect()
      const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1920
      const viewportH = typeof window !== 'undefined' ? window.innerHeight : 1080

      // 水平：优先右对齐按钮右缘（按钮在 Modal 右上角，这是最符合用户直觉的方向）；若左缘会撞视口左边则回退为左对齐按钮左缘。
      let left = r.right - MORE_MENU_WIDTH
      if (left < MORE_MENU_VIEWPORT_MARGIN) {
        left = Math.max(MORE_MENU_VIEWPORT_MARGIN, r.left)
      }
      // 再做右缘兜底（极端窄视口时保证能完整看到）
      if (left + MORE_MENU_WIDTH > viewportW - MORE_MENU_VIEWPORT_MARGIN) {
        left = viewportW - MORE_MENU_VIEWPORT_MARGIN - MORE_MENU_WIDTH
        left = Math.max(MORE_MENU_VIEWPORT_MARGIN, left)
      }

      const spaceBelow = viewportH - r.bottom - MORE_MENU_VIEWPORT_MARGIN - MORE_MENU_GAP
      const spaceAbove = r.top - MORE_MENU_VIEWPORT_MARGIN - MORE_MENU_GAP

      if (spaceBelow >= MORE_MENU_EST_HEIGHT || spaceBelow >= spaceAbove) {
        moreMenuPlacement.value = 'bottom'
        dropdownStyle.position = 'fixed'
        dropdownStyle.visibility = 'visible'
        dropdownStyle.left = `${left}px`
        dropdownStyle.top = `${r.bottom + MORE_MENU_GAP}px`
        dropdownStyle.width = `${MORE_MENU_WIDTH}px`
        dropdownStyle.maxHeight = `${Math.max(MORE_MENU_EST_HEIGHT, spaceBelow)}px`
        delete dropdownStyle.bottom
      } else {
        moreMenuPlacement.value = 'top'
        dropdownStyle.position = 'fixed'
        dropdownStyle.visibility = 'visible'
        dropdownStyle.left = `${left}px`
        dropdownStyle.bottom = `${viewportH - r.top + MORE_MENU_GAP}px`
        dropdownStyle.width = `${MORE_MENU_WIDTH}px`
        dropdownStyle.maxHeight = `${Math.max(MORE_MENU_EST_HEIGHT, spaceAbove)}px`
        delete dropdownStyle.top
      }
    })
  },
  { flush: 'post', immediate: true },
)
</script>
