<template>
  <ScreensaverStyleFace
    class="saver-swatch"
    :face-style="faceStyle"
    :palette="palette"
    :scene="scene"
    :motion="false"
    :date="PREVIEW_DATE"
    period="night"
    :temperature="null"
    :show-brand="false"
  />
</template>

<script setup lang="ts">
/** 屏保样式预览：直接复用真实样式屏保组件，样式表只由 StyleFace.vue 单点引入。 */
import ScreensaverStyleFace from '@/modules/dashboard/components/screensaver/StyleFace.vue'

const PREVIEW_DATE = new Date(2026, 0, 1, 21, 36)

defineProps<{
  faceStyle: string
  palette: string
  scene: string
}>()
</script>
