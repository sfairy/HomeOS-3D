/** 组合弹窗摄像头模块切片：声音开关 + 实时画面舞台（从 popups.ts 拆出，行为不变）。 */

import { createCameraAudio, mountCameraAudioButton } from '@/studio/shared/camera'
import type { CameraAudioHandle } from '@/studio/shared/camera'
import { mountCameraMedia } from '@/studio/renderer/registry/camera-media'
import { domElement } from '@/studio/shared/util/dom'

/** 组合弹窗摄像头模块的声音开关。 */

export interface PopupCameraAudioOptions {
  /** 视频挂载容器：用来判断弹窗是否还活着。 */
  stage: HTMLElement
  /** 声音按钮的宿主（模块标题行）。 */
  heading: HTMLElement
  /** 状态文案元素：开启失败时给出中文提示。 */
  status: HTMLElement
  /** 弹窗级清理回调收集器。 */
  cleanups: Array<() => void>
}

interface PopupCameraAudioHandlers {
  onVideoReady: (video: HTMLVideoElement) => void
  onAudioAvailability: (supported: boolean, hasAudio: boolean | null) => void
  setReady: (ready: boolean) => void
}

function createPopupCameraAudioHandlers({
  stage,
  heading,
  status,
  cleanups,
}: PopupCameraAudioOptions): PopupCameraAudioHandlers {
  let audio: CameraAudioHandle | null = null
  return {
    onVideoReady: (video) => {
      audio = createCameraAudio({
        video,
        isCurrent: () => stage.isConnected,
        onError: () => {
          if (stage.isConnected) status.textContent = '声音开启失败'
        },
      })
      mountCameraAudioButton({
        host: heading,
        audio,
        cleanup: (cleanup: () => void) => cleanups.push(cleanup),
      })
    },
    onAudioAvailability: (supported, hasAudio) => audio?.setMedia(supported, hasAudio),
    setReady: (ready) => audio?.setReady(ready),
  }
}

/** 组合弹窗里的摄像头模块（含声音开关）。 */

interface PopupCameraStageOptions {
  /** 是否处于「预览模式」：此时不请求实时流，只显示提示。 */
  preview: boolean
  entityId: string
  /** HA 设备档案（`cameraSource` / `go2rtcUrl` 从这里取）。 */
  profile: { properties?: Record<string, unknown> }
  title: HTMLElement
  status: HTMLElement
  /** 声音按钮宿主（模块标题行）。 */
  heading: HTMLElement
  /** 设备示意图：就绪/不可用时同步它的状态类。 */
  visual: HTMLElement
  cleanups: Array<() => void>
  projectId: string
  componentId: string
}

/** 构建摄像头舞台并挂载媒体；返回舞台元素，由调用方 append 到模块容器。 */
export function createPopupCameraStage(options: PopupCameraStageOptions): HTMLElement {
  const { status, preview } = options
  const stage = document.createElement('div')
  stage.className = 'hb-custom-popup-camera-stage is-connecting'
  status.textContent = preview ? '预览模式' : '正在连接'
  status.classList.add('is-connecting')
  stage.append(domElement(document, 'i', 'hb-camera-preview-reveal-veil'))
  const scanLine = document.createElement('i')
  scanLine.className = 'hb-camera-preview-scan-line'
  stage.append(scanLine)

  const placeholder = document.createElement('span')
  placeholder.textContent = preview ? '预览模式不获取实时画面' : '正在载入摄像头实时预览'
  stage.append(placeholder)
  if (preview) {
    status.classList.remove('is-connecting')
    stage.classList.remove('is-connecting')
    stage.classList.add('is-ready')
    return stage
  }

  const audio = createPopupCameraAudioHandlers({
    stage,
    heading: options.heading,
    status,
    cleanups: options.cleanups,
  })
  mountCameraMedia({
    container: stage,
    entityId: options.entityId,
    label: options.title.textContent,
    objectFit: 'fill',
    placeholder,
    // 弹窗模块按 HA 设备档案（实体）驱动，默认走 HLS；只有显式配了 go2rtc 才透传地址。
    go2rtcUrl:
      options.profile.properties?.cameraSource === 'go2rtc' ? String(options.profile.properties?.go2rtcUrl || '') : '',
    projectId: options.projectId,
    componentId: options.componentId,
    onVideoReady: audio.onVideoReady,
    onAudioAvailability: audio.onAudioAvailability,
    ...readyHandlers(options, stage, audio.setReady),
    cleanup: (cleanup: () => void) => options.cleanups.push(cleanup),
  })
  return stage
}

/**
 * 摄像头状态 → 文案 / 类名唯一映射。
 * 重连与暂停都回到 is-connecting，避免画面恢复前仍残留 is-live / is-unavailable。
 */
const POPUP_CAMERA_STATUS_STATES: Record<
  string,
  { text: string; statusClass: 'is-connecting' | 'is-live' | 'is-unavailable'; stageClass: string }
> = {
  connecting: { text: '正在连接', statusClass: 'is-connecting', stageClass: 'is-connecting' },
  reconnecting: { text: '正在重连', statusClass: 'is-connecting', stageClass: 'is-connecting' },
  suspended: { text: '后台已暂停', statusClass: 'is-connecting', stageClass: 'is-connecting' },
  live: { text: '实时画面', statusClass: 'is-live', stageClass: 'is-ready' },
  unavailable: { text: '画面不可用', statusClass: 'is-unavailable', stageClass: 'is-unavailable' },
}

function applyPopupCameraStatusState(
  status: HTMLElement,
  stage: HTMLElement,
  visual: HTMLElement,
  preview: boolean,
  stateKey: string,
) {
  if (preview) return
  const next = POPUP_CAMERA_STATUS_STATES[stateKey]
  if (!next) return
  status.textContent = next.text
  status.classList.remove('is-connecting', 'is-live', 'is-unavailable')
  status.classList.add(next.statusClass)
  visual.classList.remove('is-live', 'is-unavailable')
  if (next.statusClass === 'is-live') visual.classList.add('is-live')
  if (next.statusClass === 'is-unavailable') visual.classList.add('is-unavailable')
  stage.classList.remove('is-connecting', 'is-unavailable', 'is-ready', 'is-revealing')
  stage.classList.add(next.stageClass)
}

/** 重连 / 就绪 / 不可用：同步状态文案、舞台类与设备示意图类。 */
function readyHandlers(
  options: PopupCameraStageOptions,
  stage: HTMLElement,
  setAudioReady: (ready: boolean) => void,
): Record<string, unknown> {
  const { status, visual, preview } = options
  return {
    onStateChange: (state: string) => {
      applyPopupCameraStatusState(status, stage, visual, preview, state)
    },
    onReady: () => {
      setAudioReady(true)
      applyPopupCameraStatusState(status, stage, visual, preview, 'live')
    },
    onUnavailable: () => {
      setAudioReady(false)
      applyPopupCameraStatusState(status, stage, visual, preview, 'unavailable')
    },
  }
}
