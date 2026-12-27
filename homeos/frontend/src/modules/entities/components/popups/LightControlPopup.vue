<template>
  <!-- LightControlPopup 灯光控制弹窗：按实体真实能力裁剪亮度 / 色温 / 彩色 / 灯效 / 渐入 -->
  <PopupShell
    v-if="liveEntity"
    :entity="liveEntity"
    :x-pct="xPct"
    :y-pct="yPct"
    :anchor-x="anchorX"
    :anchor-y="anchorY"
    :width="270"
    :height="popupHeight"
    accent="var(--wk-accent, #ff9d2e)"
    shell-class="popup-shell--narrow"
    @close="$emit('close')"
  >
    <PopupHead :title="entityName" :icon="Sun" :eyebrow="isOn ? '运行中' : '已关闭'" />

    <div class="popup-section flex justify-between items-center" style="margin-bottom: 14px">
      <span class="text-xs lcp-section-label font-bold uppercase tracking-wider">{{
        '电源状态'
      }}</span>
      <button type="button"
        :class="[
          'flex items-center gap-2 px-3 py-1.5 rounded-xl transition-all',
          isOn ? 'lcp-power-on text-black font-bold' : 'lcp-power-off font-medium',
        ]"
        :aria-pressed="isOn"
        :disabled="isBusy"
        :aria-busy="isBusy"
        @click.stop="togglePower"
      >
        <Power class="w-3.5 h-3.5" />
        <span class="text-xs uppercase">{{ isOn ? '开启' : '关闭' }}</span>
      </button>
    </div>

    <!-- 纯开关灯：没有亮度 / 色温 / 彩色通道，说明一下为什么只剩电源 -->
    <p v-if="switchOnly" class="lcp-hint mb-4">{{ '此灯具仅支持开关，没有亮度或色彩通道' }}</p>

    <div v-if="supportsBrightness" class="space-y-3 mb-4">
      <div class="flex justify-between items-center">
        <span class="text-xs lcp-section-label font-bold uppercase tracking-widest">{{
          '亮度'
        }}</span>
        <span class="text-xs lcp-brightness font-mono">{{ brightnessLocal }}%</span>
      </div>
      <div class="px-1">
        <input
          type="range"
          min="1"
          max="100"
          class="slider-range"
          data-no-swipe-close
          aria-label="调节亮度"
          :value="brightnessRange"
          :style="brightnessTrackStyle"
          :aria-busy="isBusy"
          @input="onBrightnessInput"
          @change="onBrightnessChange"
          @mouseup="commitBrightness"
          @touchend="commitBrightness"
          @pointercancel="cancelBrightness"
          @blur="cancelBrightness"
        />
      </div>
    </div>

    <!-- 同时支持色温与彩色时才出现「色温 / 色彩」页签 -->
    <div v-if="hasColorModeSwitch" class="lcp-mode-switch mb-4" role="group" aria-label="色彩控制方式">
      <button type="button"
        :class="['lcp-mode-btn', { 'is-active': activeColorMode === 'temperature' }]"
        :aria-pressed="activeColorMode === 'temperature'"
        @click.stop="selectColorMode('temperature')"
      >
        色温
      </button>
      <button type="button"
        :class="['lcp-mode-btn', { 'is-active': activeColorMode === 'color' }]"
        :aria-pressed="activeColorMode === 'color'"
        @click.stop="selectColorMode('color')"
      >
        色彩
      </button>
    </div>

    <div v-if="hasColorTemp && activeColorMode === 'temperature'" class="space-y-3 mb-4">
      <div class="flex justify-between items-center">
        <span class="text-xs lcp-section-label font-bold uppercase tracking-widest">{{
          '色温'
        }}</span>
        <div class="text-right leading-tight">
          <span class="text-xs text-white/50 font-mono">{{ colorTempLocal }}K</span>
          <span class="block text-xs lcp-kelvin-range font-mono"
            >{{ minKelvin }}–{{ maxKelvin }}K</span
          >
        </div>
      </div>
      <div class="px-1">
        <input
          type="range"
          :min="minKelvin"
          :max="maxKelvin"
          :step="colorTempStep"
          :value="colorTempRange"
          class="slider-range slider-range--ct"
          data-no-swipe-close
          aria-label="调节色温"
          :style="colorTempTrackStyle"
          :aria-busy="isBusy"
          @input="onColorTempInput"
          @change="onColorTempChange"
          @mouseup="commitColorTemp"
          @touchend="commitColorTemp"
          @pointercancel="cancelColorTemp"
          @blur="cancelColorTemp"
        />
        <div class="lcp-ct-scale">
          <span>{{ '暖' }}</span>
          <span>{{ '冷' }}</span>
        </div>
      </div>
    </div>

    <div v-if="hasRgb && activeColorMode === 'color'" class="mb-4">
      <div class="flex justify-between items-center mb-2">
        <span class="text-xs lcp-section-label font-bold uppercase tracking-widest">{{
          '颜色'
        }}</span>
        <div class="flex items-center gap-2">
          <span
            class="w-3 h-3 rounded-full border border-white/20"
            :style="{ background: `rgb(${rgbColor.r},${rgbColor.g},${rgbColor.b})` }"
          />
          <span class="text-xs text-white/30 font-mono">#{{ hexColor }}</span>
        </div>
      </div>
      <div class="color-picker-area">
        <div
          ref="paletteRef"
          class="color-palette"
          role="slider"
          aria-label="选择灯光颜色"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="hueX"
          :aria-valuetext="`色相 ${hueX}，饱和度 ${satY}`"
          tabindex="0"
          @mousedown="startPickColor"
          @touchstart.prevent="startPickColor"
          @keydown="handlePaletteKeydown"
        >
          <div class="color-palette-bar gradient-hue" />
          <div class="color-palette-bar gradient-sat" />
          <div class="color-picker-thumb" :style="{ left: hueX + '%', top: satY + '%' }" />
        </div>
        <div class="color-presets">
          <button type="button"
            v-for="c in colorPresets"
            :key="c"
            class="color-preset-dot"
            :style="{ background: c }"
            :aria-label="`预设颜色 ${c}`"
            @click="applyPresetColor(c)"
          />
        </div>
      </div>
    </div>

    <!-- 灯效：仅在设备真的上报 effect_list 时出现 -->
    <div v-if="effects.length" class="space-y-2 mb-4">
      <div class="flex justify-between items-center">
        <span class="text-xs lcp-section-label font-bold uppercase tracking-widest">{{
          '灯效'
        }}</span>
        <span class="text-xs text-white/40 font-mono">{{ effectValue || '无' }}</span>
      </div>
      <select
        class="lcp-effect-select"
        aria-label="选择灯效"
        :value="effectValue"
        :disabled="isBusy"
        @change="onEffectChange"
      >
        <option value="">无</option>
        <option v-for="name in effects" :key="name" :value="name">{{ name }}</option>
      </select>
    </div>

    <!-- 渐入：设备未声明 transition 能力位时不展示（避免拖了没反应） -->
    <div v-if="supportsTransition" class="flex items-center gap-3 pt-1 border-t border-white/5">
      <span class="text-xs lcp-section-label font-bold uppercase tracking-widest shrink-0">{{
        '渐入'
      }}</span>
      <input aria-label="渐入时长"
        v-model.number="transitionTime"
        type="range"
        min="0"
        max="10"
        step="0.5"
        class="slider-range flex-1"
        :style="transitionTrackStyle"
        @change="applyTransition"
      />
      <span class="text-xs text-white/40 font-mono w-8 text-right">{{ transitionTime }}s</span>
    </div>

    <!-- 倒计时只在灯亮着时才有意义：灯已经关了再设「30 分钟后关」是无效操作 -->
    <DeviceCountdownChip v-if="isOn" :entity-id="liveEntity.entity_id" service="turn_off" />
  </PopupShell>
</template>

<script setup>
/** 基于 PopupShell 渲染 light 域控制面板。 */
/** LightControlPopup - 灯光控制弹窗组件功能特性（按实体能力裁剪，不做「全都有」的固定面板） */
import { Sun, Power } from '@lucide/vue'
import PopupShell from '@/modules/entities/components/popups/PopupShell.vue'
import PopupHead from '@/modules/entities/components/popups/PopupHead.vue'
import DeviceCountdownChip from '@/modules/entities/components/popups/DeviceCountdownChip.vue'
import { defineEntityPopupProps } from '@/modules/entities/composables/use-entity-popup'
import { useLightControlPopup } from '@/modules/entities/composables/use-light-control-popup'
import '@/modules/entities/styles/popups-light-control-popup.css'

const props = defineProps(defineEntityPopupProps())

defineEmits(['close'])

const {
  liveEntity,
  entityName,
  isOn,
  isBusy,
  popupHeight,
  supportsBrightness,
  hasRgb,
  hasColorTemp,
  hasColorModeSwitch,
  activeColorMode,
  selectColorMode,
  effects,
  effectValue,
  setEffect,
  supportsTransition,
  switchOnly,
  minKelvin,
  maxKelvin,
  colorTempStep,
  colorTempLocal,
  colorTempRange,
  colorTempTrackStyle,
  onColorTempInput,
  onColorTempChange,
  commitColorTemp,
  cancelColorTemp,
  brightnessLocal,
  brightnessRange,
  brightnessTrackStyle,
  onBrightnessInput,
  onBrightnessChange,
  commitBrightness,
  cancelBrightness,
  transitionTime,
  transitionTrackStyle,
  paletteRef,
  hueX,
  satY,
  rgbColor,
  hexColor,
  colorPresets,
  startPickColor,
  handlePaletteKeydown,
  applyPresetColor,
  togglePower,
  applyTransition,
} = useLightControlPopup(props)

/** 灯效下拉：选中即下发（空值 = 关闭灯效） */
function onEffectChange(event) {
  setEffect(event.target.value)
}
</script>

<style src="@/modules/entities/styles/popups-popup-accents.css"></style>
