<template>
  <div class="ss-style-root" role="img" :aria-label="ariaLabel || '屏幕保护'">
    <div ref="host" class="ss-style-stage" />
    <div v-if="showBrand && brandTitle" class="ss-style-brand" aria-hidden="true">
      <p class="ss-style-brand__text">{{ brandTitle }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 样式屏保画布：承载极简 / 流光 / 翻页 / 归家四种样式，配置统一来自 AppConfig.screensaver。 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createSaverFace } from '@/modules/dashboard/model/screensaver/faces'
import '@/modules/dashboard/styles/screensaver-style-face.css'

interface SaverFaceHandle {
  update: (date: Date, period: string, temperature?: string | null) => void
  dispose: () => void
}

const props = withDefaults(
  defineProps<{
    faceStyle: string
    palette: string
    scene: string
    motion: boolean
    date: Date
    period: string
    temperature: string | null
    brandTitle?: string
    showBrand?: boolean
    ariaLabel?: string
  }>(),
  { brandTitle: '', showBrand: true, ariaLabel: '' },
)

const host = ref<HTMLElement | null>(null)
let face: SaverFaceHandle | null = null

function rebuild() {
  if (!host.value) return
  face?.dispose()
  face = (
    createSaverFace as (
      target: HTMLElement,
      config: { style: string; palette: string; scene: string; motion: boolean },
    ) => SaverFaceHandle
  )(host.value, {
    style: props.faceStyle,
    palette: props.palette,
    scene: props.scene,
    motion: props.motion,
  })
  face.update(props.date, props.period, props.temperature)
}

function update() {
  face?.update(props.date, props.period, props.temperature)
}

watch(() => [props.faceStyle, props.palette, props.scene, props.motion], rebuild)
watch(() => [props.date, props.period, props.temperature], update)

onMounted(rebuild)
onBeforeUnmount(() => {
  face?.dispose()
  face = null
})
</script>
