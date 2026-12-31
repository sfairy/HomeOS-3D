import { mountCameraFullscreen } from '../camera-fullscreen'
import { ComponentDialogElement } from '../renderer-types'
import type { PanelRenderer } from '../renderer-types'
import { componentDialogTitle } from '../renderer-primitives'
import { domElement } from '@/studio/shared/util/dom'
import { bindRuntimeDialogEscape, showRuntimeDialog } from '../popups'
import { registerRuntimeDialogCleanup } from '../runtime-dialog-focus'
import { cameraPopupLayout as cameraPopupLayoutImpl, cameraPreviewRatio, popupPlacement } from '../../bridge/presets'
import { attachPopupLayoutDrag, type PopupLayoutDragMetrics } from '../popup-drag'
import { mountCameraMedia } from '@/studio/renderer/registry/camera-media'
import { mountCameraPages } from '@/studio/platform/camera/camera-pages'
import { createCameraAudio, mountCameraAudioButton } from '@/studio/shared/camera'
import type { CameraAudioHandle } from '@/studio/shared/camera'

export async function browseMedia(
  _self: PanelRenderer,
  mediaEntityId: any,
  mediaContentId = 'media-source://',
  mediaContentType = '',
) {
  const mediaResponse = await fetch('/api/v1/ha/media/browse', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        entityId: mediaEntityId,
        mediaContentId: mediaContentId,
        mediaContentType: mediaContentType,
      }),
    }),
    mediaResponseBody = await mediaResponse.json().catch(() => ({}))
  if (!mediaResponse.ok) throw new Error(mediaResponseBody.detail || '媒体目录读取失败。')
  return mediaResponseBody.result || {}
}
export function createMediaBrowserControl(
  self: PanelRenderer,
  mediaBrowserEntityId: any,
  { preview: isMediaPreview = false } = {},
) {
  const mediaBrowserRootElement = domElement(document, 'section', 'hb-media-browser')
  const mediaBrowserTriggerElement = document.createElement('button')
  mediaBrowserTriggerElement.type = 'button'
  mediaBrowserTriggerElement.className = 'hb-media-browser-trigger'
  mediaBrowserTriggerElement.innerHTML = '<span aria-hidden="true"></span>'
  mediaBrowserTriggerElement.setAttribute('aria-label', '选择本地媒体')
  mediaBrowserTriggerElement.setAttribute('title', '选择本地媒体')
  mediaBrowserTriggerElement.setAttribute('aria-expanded', 'false')
  mediaBrowserTriggerElement.disabled = isMediaPreview
  const mediaBrowserPanelElement = document.createElement('div')
  mediaBrowserPanelElement.className = 'hb-media-browser-panel'
  mediaBrowserPanelElement.hidden = true
  const mediaBrowserToolbarElement = domElement(document, 'div', 'hb-media-browser-toolbar')
  const mediaBrowserBackElement = document.createElement('button')
  mediaBrowserBackElement.type = 'button'
  mediaBrowserBackElement.className = 'hb-media-browser-back'
  mediaBrowserBackElement.textContent = '返回'
  mediaBrowserBackElement.hidden = true
  const mediaBrowserLocationElement = document.createElement('strong')
  mediaBrowserLocationElement.className = 'hb-media-browser-location'
  mediaBrowserLocationElement.textContent = '媒体库'
  const mediaBrowserStatusElement = domElement(document, 'span', 'hb-media-browser-status')
  const mediaBrowserCloseElement = document.createElement('button')
  mediaBrowserCloseElement.type = 'button'
  mediaBrowserCloseElement.className = 'hb-media-browser-close'
  mediaBrowserCloseElement.textContent = '×'
  mediaBrowserCloseElement.setAttribute('aria-label', '关闭媒体选择')
  mediaBrowserToolbarElement.append(
    mediaBrowserBackElement,
    mediaBrowserLocationElement,
    mediaBrowserStatusElement,
    mediaBrowserCloseElement,
  )
  const mediaBrowserListElement = document.createElement('div')
  mediaBrowserListElement.className = 'hb-media-browser-list'
  mediaBrowserPanelElement.append(mediaBrowserToolbarElement, mediaBrowserListElement)
  mediaBrowserRootElement.append(mediaBrowserTriggerElement)
  let currentContentId = 'media-source://',
    currentContentType = '',
    mediaHistoryEntries: any = [],
    isMediaBusy = false,
    isMediaAvailable = false
  const setMediaStatus = (mediaStatusText = '') => {
      mediaBrowserStatusElement.textContent = mediaStatusText
    },
    closeMediaBrowser = () => {
      mediaBrowserPanelElement.hidden = true
      mediaBrowserTriggerElement.setAttribute('aria-expanded', 'false')
    },
    setMediaBusy = (busyFlag: any) => {
      isMediaBusy = !!busyFlag
      mediaBrowserTriggerElement.disabled = isMediaPreview || isMediaBusy || !isMediaAvailable
      mediaBrowserBackElement.disabled = isMediaBusy
      mediaBrowserListElement.querySelectorAll('button').forEach((mediaButtonElement) => {
        mediaButtonElement.disabled = isMediaBusy
      })
    },
    mediaItemTitle = (mediaEntry: any) =>
      String(mediaEntry?.title || mediaEntry?.name || mediaEntry?.media_content_id || '未命名媒体'),
    loadMediaDirectory = async (
      targetContentId: any,
      targetContentType = '',
      { pushHistory: shouldPushHistory = true } = {},
    ) => {
      if (!(isMediaBusy || isMediaPreview || !isMediaAvailable)) {
        setMediaBusy(true)
        setMediaStatus('读取中…')
        try {
          const browseMedia = await self.browseMedia(mediaBrowserEntityId, targetContentId, targetContentType)
          shouldPushHistory &&
            currentContentId !== targetContentId &&
            mediaHistoryEntries.push({
              id: currentContentId,
              type: currentContentType,
              title: mediaBrowserLocationElement.textContent,
            })
          currentContentId = targetContentId
          currentContentType = targetContentType || ''
          mediaBrowserLocationElement.textContent = mediaItemTitle(browseMedia) || '媒体库'
          mediaBrowserBackElement.hidden = mediaHistoryEntries.length === 0
          mediaBrowserListElement.replaceChildren()
          const mediaChildren = Array.isArray(browseMedia?.children) ? browseMedia.children : []
          if (!mediaChildren.length) {
            const mediaEmptyElement = document.createElement('p')
            mediaEmptyElement.className = 'hb-media-browser-empty'
            mediaEmptyElement.textContent = '此处没有可播放的媒体。'
            mediaBrowserListElement.append(mediaEmptyElement)
          }
          mediaChildren.forEach((mediaChildEntry: any) => {
            const mediaItemElement = domElement(document, 'div', 'hb-media-browser-item')
            const mediaItemTitleElement = document.createElement('span')
            ;(mediaItemTitleElement.className = 'hb-media-browser-item-title'),
              (mediaItemTitleElement.textContent = mediaItemTitle(mediaChildEntry))
            const mediaItemActionElement = document.createElement('button')
            mediaItemActionElement.type = 'button'
            const isMediaExpandable = !!(mediaChildEntry?.can_expand || mediaChildEntry?.children),
              isMediaPlayable = !!mediaChildEntry?.can_play
            ;(mediaItemActionElement.textContent = isMediaExpandable ? '打开' : '播放'),
              (mediaItemActionElement.disabled = !isMediaExpandable && !isMediaPlayable),
              mediaItemActionElement.addEventListener('click', async () => {
                if (isMediaExpandable) {
                  await loadMediaDirectory(mediaChildEntry.media_content_id, mediaChildEntry.media_content_type || '', {
                    pushHistory: true,
                  })
                  return
                }
                if (!(!isMediaPlayable || isMediaBusy)) {
                  setMediaBusy(true), setMediaStatus('发送播放…')
                  try {
                    await self.callEntityService('media_player', 'play_media', mediaBrowserEntityId, {
                      media_content_id: mediaChildEntry.media_content_id,
                      media_content_type: mediaChildEntry.media_content_type || 'music',
                    }),
                      setMediaStatus('')
                  } catch (mediaPlayError: any) {
                    setMediaStatus(mediaPlayError.message || '播放失败'), self.options.onError?.(mediaPlayError)
                  } finally {
                    setMediaBusy(false)
                  }
                }
              }),
              mediaItemElement.append(mediaItemTitleElement, mediaItemActionElement),
              mediaBrowserListElement.append(mediaItemElement)
          })
          mediaBrowserPanelElement.hidden = false
          mediaBrowserTriggerElement.setAttribute('aria-expanded', 'true')
          setMediaStatus(mediaChildren.length ? mediaChildren.length + ' 项' : '')
        } catch (mediaLoadError: any) {
          const mediaErrorMessage = String(mediaLoadError?.message || '媒体目录读取失败')
          setMediaStatus(
            mediaErrorMessage.includes('Media directory does not exist') ? '此目录暂无媒体' : mediaErrorMessage,
          )
          mediaBrowserListElement.replaceChildren()
          const mediaErrorElement = document.createElement('p')
          mediaErrorElement.className = 'hb-media-browser-empty'
          mediaErrorElement.textContent = mediaErrorMessage.includes('Media directory does not exist')
            ? '此目录暂无可用媒体。'
            : mediaErrorMessage
          mediaBrowserListElement.append(mediaErrorElement)
          mediaBrowserPanelElement.hidden = false
          mediaBrowserTriggerElement.setAttribute('aria-expanded', 'true')
        } finally {
          setMediaBusy(false)
        }
      }
    }
  return (
    mediaBrowserTriggerElement.addEventListener('click', () => {
      if (!mediaBrowserPanelElement.hidden) {
        closeMediaBrowser()
        return
      }
      loadMediaDirectory(currentContentId, currentContentType, {
        pushHistory: false,
      })
    }),
    mediaBrowserCloseElement.addEventListener('click', closeMediaBrowser),
    mediaBrowserBackElement.addEventListener('click', async () => {
      const pop = mediaHistoryEntries.pop()
      pop &&
        (await loadMediaDirectory(pop.id, pop.type, {
          pushHistory: false,
        }),
        (mediaBrowserLocationElement.textContent = pop.title || '媒体库'),
        (mediaBrowserBackElement.hidden = mediaHistoryEntries.length === 0))
    }),
    {
      root: mediaBrowserRootElement,
      panel: mediaBrowserPanelElement,
      sync: (mediaSyncState: any) => {
        isMediaAvailable = !!(Number(mediaSyncState?.attributes?.supported_features || 0) & 512)
        mediaBrowserRootElement.hidden = !isMediaAvailable
        isMediaAvailable || closeMediaBrowser()
        mediaBrowserTriggerElement.disabled = isMediaPreview || isMediaBusy || !isMediaAvailable
      },
      cleanup: () => {
        mediaBrowserRootElement.remove()
        mediaBrowserPanelElement.remove()
      },
    }
  )
}
export function openInteraction3dCameraPreview(
  self: PanelRenderer,
  cameraControlComponent: any,
  cameraPreviewCloseHandler: any,
  cameraPreviewOptions: Record<string, any> = {},
) {
  self.showCameraPreview(
    {
      id: 'camera:' + cameraControlComponent.id,
      type: 'camera',
      properties: {
        label: cameraControlComponent.label,
        // go2rtc 来源要连地址一起带进来，否则 3D 预览只会退到 HA 的 HLS。
        cameraSource: cameraControlComponent.cameraSource,
        go2rtcUrl: cameraControlComponent.go2rtcUrl,
        // 画面比例（原始 / 压缩 16:9）随属性带进弹窗，预览阶段据此切换舞台比例。
        fit: cameraControlComponent.fit,
      },
      bindings: {
        entity: {
          entityId: cameraControlComponent.entityId,
        },
      },
    },
    {
      interaction3d: {
        ...cameraPreviewOptions,
        cameraId: cameraControlComponent.id || '',
        secondSource: cameraControlComponent.secondSource,
      },
      // 中继取址要「interaction3d 组件 id + 标记 id」这一对，弹窗自己没有，得由舞台传下来。
      projectId: cameraPreviewOptions.projectId || '',
      componentId: cameraPreviewOptions.componentId || '',
      cameraId: cameraControlComponent.id || '',
    },
  )
  const detailsDialog = self.detailsDialog
  return (
    detailsDialog?.addEventListener('close', cameraPreviewCloseHandler, {
      once: true,
    }),
    {
      updateLayout: () => detailsDialog?.resizeInteraction3d?.(),
      close: () => {
        detailsDialog?.removeEventListener('close', cameraPreviewCloseHandler)
        detailsDialog?.close()
      },
      contains: (domTargetNode: any) => detailsDialog?.contains(domTargetNode),
    }
  )
}
export function showCameraPreview(
  self: PanelRenderer,
  cameraComponent: any,
  {
    preview: isCameraPreview = false,
    interaction3d: cameraInteractionConfig = null,
    projectId: cameraPreviewProjectId = '',
    componentId: cameraPreviewComponentId = '',
    cameraId: cameraPreviewCameraId = '',
  }: any = {},
) {
  const cameraEntityId = cameraComponent.bindings?.entity?.entityId,
    // go2rtc 来源可以完全不绑 HA 实体，地址即配置。
    cameraGo2rtcUrl =
      cameraComponent.properties?.cameraSource === 'go2rtc'
        ? String(cameraComponent.properties?.go2rtcUrl || '').trim()
        : ''
  if (!cameraEntityId && !cameraGo2rtcUrl) throw new Error('该摄像头控件没有关联实体。')
  self.closeRuntimeDialog()
  const cameraPreviewDialog: ComponentDialogElement = document.createElement('dialog')
  cameraPreviewDialog.className = 'hb-camera-preview-dialog fit-media-ratio'
  cameraPreviewDialog.dataset.componentId = cameraComponent.id || ''
  const cameraPreviewCard = domElement(document, 'div', 'hb-camera-preview-card')
  const cameraPreviewHeading = domElement(document, 'div', 'hb-camera-preview-heading')
  const cameraPreviewTitleBox = document.createElement('div'),
    cameraPreviewTitle = document.createElement('strong')
  cameraPreviewTitle.textContent = componentDialogTitle(cameraComponent, '摄像头实时预览')
  cameraPreviewDialog.setAttribute('aria-label', cameraPreviewTitle.textContent)
  const cameraPreviewStatus = document.createElement('span')
  cameraPreviewStatus.className = 'hb-camera-preview-status'
  cameraPreviewStatus.textContent = cameraInteractionConfig ? '正在加载画面' : '正在连接'
  cameraPreviewStatus.classList.add('is-connecting')
  cameraPreviewTitleBox.append(cameraPreviewTitle, cameraPreviewStatus)
  const cameraPreviewCloseButton = document.createElement('button')
  cameraPreviewCloseButton.type = 'button'
  cameraPreviewCloseButton.setAttribute('aria-label', '关闭摄像头预览')
  cameraPreviewCloseButton.textContent = '×'
  // 3D 聚焦弹窗与扫地机一致：靠点外部 / Esc 关闭，标题栏不放 × 按钮。
  cameraPreviewHeading.append(cameraPreviewTitleBox, ...(cameraInteractionConfig ? [] : [cameraPreviewCloseButton]))
  const cameraDeviceVisualSection = document.createElement('section')
  cameraDeviceVisualSection.className = 'hb-camera-device-visual'
  cameraDeviceVisualSection.setAttribute('aria-hidden', 'true')
  const cameraDeviceMountIcon = domElement(document, 'i', 'hb-camera-device-mount')
  const cameraDeviceArmIcon = domElement(document, 'i', 'hb-camera-device-arm')
  const cameraDeviceBody = domElement(document, 'div', 'hb-camera-device-body')
  const cameraDeviceLensIcon = domElement(document, 'i', 'hb-camera-device-lens')
  const cameraDeviceLedIcon = document.createElement('i')
  cameraDeviceLedIcon.className = 'hb-camera-device-led'
  cameraDeviceBody.append(cameraDeviceLensIcon, cameraDeviceLedIcon)
  cameraDeviceVisualSection.append(cameraDeviceMountIcon, cameraDeviceArmIcon, cameraDeviceBody)
  let cameraMotionTimeoutId = 0,
    cameraMotionAnimation: any = null,
    cameraPreviousAngle = 0
  const formatCameraTiltTransform = (tiltAngleDeg: any, tiltScaleFactor = 0) =>
      'translateX(-50%) perspective(260px) rotateY(' +
      tiltAngleDeg +
      'deg) rotateZ(' +
      tiltAngleDeg * 0.035 +
      'deg) translateY(' +
      tiltScaleFactor +
      'px)',
    cameraTiltTick = () => {
      if (!cameraDeviceBody.isConnected) return
      const cameraTiltAngles = [-22, -16, -9, -4, 0, 6, 12, 18, 23].filter(
          (filteredAngle) => Math.abs(filteredAngle - cameraPreviousAngle) >= 7,
        ),
        cameraTargetAngle = cameraTiltAngles[Math.floor(Math.random() * cameraTiltAngles.length)] ?? 0,
        cameraTiltDirection = Math.sign(cameraTargetAngle - cameraPreviousAngle) || 1,
        abs = Math.abs(cameraTargetAngle - cameraPreviousAngle),
        round = Math.round(430 + abs * 18 + Math.random() * 320),
        cameraOvershootAngle = cameraTargetAngle + cameraTiltDirection * (1.4 + Math.random() * 2.2),
        cameraJitterAmount = Math.random() * 1.4 - 0.7
      cameraDeviceLensIcon.style.setProperty('--hb-camera-lens-shift', (cameraTargetAngle / 23) * 2.5 + 'px')
      cameraMotionAnimation?.cancel()
      cameraMotionAnimation = cameraDeviceBody.animate(
        [
          {
            transform: formatCameraTiltTransform(cameraPreviousAngle, 0),
            offset: 0,
          },
          {
            transform: formatCameraTiltTransform(cameraOvershootAngle, cameraJitterAmount),
            offset: 0.78,
          },
          {
            transform: formatCameraTiltTransform(cameraTargetAngle, cameraJitterAmount * 0.35),
            offset: 1,
          },
        ],
        {
          duration: round,
          easing: 'cubic-bezier(.2,.72,.22,1)',
          fill: 'forwards',
        },
      )
      cameraMotionAnimation.addEventListener(
        'finish',
        () => {
          ;(cameraPreviousAngle = cameraTargetAngle),
            (cameraDeviceBody.style.transform = formatCameraTiltTransform(
              cameraPreviousAngle,
              cameraJitterAmount * 0.35,
            )),
            cameraMotionAnimation?.cancel(),
            (cameraMotionAnimation = null)
          const cameraReturnDelayMs = Math.random() < 0.22 ? 180 + Math.random() * 260 : 680 + Math.random() * 1500
          cameraMotionTimeoutId = window.setTimeout(cameraTiltTick, cameraReturnDelayMs)
        },
        {
          once: true,
        },
      )
    }
  !cameraInteractionConfig &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
    (cameraMotionTimeoutId = window.setTimeout(cameraTiltTick, 620))
  const cameraPreviewStage = document.createElement('div')
  cameraPreviewStage.className = 'hb-camera-preview-stage'
  cameraPreviewStage.classList.add('is-connecting')
  const cameraRevealVeilIcon = document.createElement('i')
  cameraRevealVeilIcon.className = 'hb-camera-preview-reveal-veil'
  cameraRevealVeilIcon.setAttribute('aria-hidden', 'true')
  const cameraScanLineIcon = document.createElement('i')
  cameraScanLineIcon.className = 'hb-camera-preview-scan-line'
  cameraScanLineIcon.setAttribute('aria-hidden', 'true')
  cameraPreviewStage.append(cameraRevealVeilIcon, cameraScanLineIcon)
  // 画面比例：与原版一致，只有 3D 摄像头显式选了「压缩 16:9」才按 16:9 拉伸；其余（默认「原始比例」）保持视频本身比例，普通 camera 组件仍按 16:9。
  const hasLiveVideo = !!cameraInteractionConfig,
    isContainRatio = hasLiveVideo && cameraComponent.properties?.fit !== 'fill',
    isMediaVisible = cameraComponent.properties?.mediaVisible !== false
  cameraPreviewStage.classList.toggle('is-16-9', !isContainRatio)
  cameraPreviewStage.classList.toggle('media-hidden', !isMediaVisible)
  const cameraCleanupCallbacks: any = []
  let isCameraReady = false
  /** 声音控制器。声明必须早于 handleCameraReady —— 回调里会引用它。 */
  let cameraAudio: CameraAudioHandle | null = null
  const handleCameraReady = () => {
      cameraAudio?.setReady(true)
      isCameraReady ||
        ((isCameraReady = true),
        (cameraPreviewStatus.textContent = '实时画面'),
        cameraPreviewStatus.classList.remove('is-connecting', 'is-unavailable'),
        cameraPreviewStatus.classList.add('is-live'),
        cameraDeviceVisualSection.classList.remove('is-unavailable'),
        cameraDeviceVisualSection.classList.add('is-live'),
        cameraPreviewStage.classList.remove('is-connecting', 'is-unavailable', 'is-revealing'),
        cameraPreviewStage.classList.add('is-ready'))
    },
    handleCameraUnavailable = () => {
      cameraAudio?.setReady(false)
      cameraPreviewStatus.textContent = '画面不可用'
      cameraPreviewStatus.classList.remove('is-connecting', 'is-live')
      cameraPreviewStatus.classList.add('is-unavailable')
      cameraDeviceVisualSection.classList.remove('is-live')
      cameraDeviceVisualSection.classList.add('is-unavailable')
      cameraPreviewStage.classList.remove('is-connecting', 'is-revealing')
      cameraPreviewStage.classList.add('is-unavailable')
    }
  const secondCameraSource = cameraInteractionConfig?.secondSource
  const hasSecondCameraSource = !!secondCameraSource && hasLiveVideo
  let cameraMediaRatio = isContainRatio ? cameraPreviewRatio(cameraEntityId) : 16 / 9
  const layoutCameraPreview = () => {
    if (cameraInteractionConfig) {
      cameraPreviewStage.style.aspectRatio = String(cameraMediaRatio)
      cameraPreviewDialog.resizeInteraction3d?.()
      return
    }
    const cameraPreviewMaxWidth = Math.max(280, self.container.clientWidth - 32),
      cameraPreviewMaxHeight = Math.max(180, Math.min(625, self.container.clientHeight - 88)),
      cameraPanelWidth = Math.min(760, cameraPreviewMaxWidth, cameraPreviewMaxHeight * cameraMediaRatio)
    cameraPreviewDialog.style.width = Math.max(280, cameraPanelWidth) + 'px'
    cameraPreviewStage.style.aspectRatio = String(cameraMediaRatio)
    cameraPreviewStage.style.borderRadius = '16px'
  }
  const mountCameraPage = (page: number) => {
    const pageSource = page === 1 ? secondCameraSource : null
    const pageIsGo2rtc = pageSource
      ? pageSource.cameraSource === 'go2rtc'
      : cameraComponent.properties?.cameraSource === 'go2rtc'
    const pageEntityId = pageSource ? (pageIsGo2rtc ? '' : String(pageSource.entityId || '')) : cameraEntityId
    const pageGo2rtcUrl = pageSource ? (pageIsGo2rtc ? String(pageSource.go2rtcUrl || '').trim() : '') : cameraGo2rtcUrl
    const pageCleanups: Array<() => void> = []
    let isPageActive = true
    isCameraReady = false
    if (hasSecondCameraSource) {
      cameraAudio?.dispose()
      cameraAudio = null
      cameraPreviewStatus.textContent = '正在加载画面'
      cameraPreviewStatus.classList.remove('is-live', 'is-unavailable')
      cameraPreviewStatus.classList.add('is-connecting')
      cameraPreviewStage.classList.remove('is-ready', 'is-unavailable', 'is-suspended', 'is-revealing')
      cameraPreviewStage.classList.add('is-connecting')
      for (const stateKey of ['cameraError', 'cameraTransport', 'cameraHlsSource', 'cameraVisualState'])
        delete cameraPreviewStage.dataset[stateKey]
    }
    const cameraLoadingHint = document.createElement('span')
    cameraLoadingHint.textContent = '正在载入摄像头实时预览'
    cameraPreviewStage.append(cameraLoadingHint)
    const cameraMediaMount = mountCameraMedia({
        container: cameraPreviewStage,
        entityId: pageEntityId,
        label: cameraPreviewTitle.textContent,
        objectFit: isContainRatio ? 'contain' : 'fill',
        placeholder: cameraLoadingHint,
        lens: page + 1,
        onStateChange: (cameraVisualState: string) => {
          if (!isPageActive) return
          if (cameraVisualState === 'snapshot-stale') {
            isCameraReady = false
            cameraPreviewStatus.textContent = '快照刷新失败'
            cameraPreviewStatus.classList.remove('is-live')
            return
          }
          if (['connecting', 'reconnecting', 'suspended', 'paused'].includes(cameraVisualState)) {
            isCameraReady = false
            cameraPreviewStatus.textContent =
              cameraVisualState === 'paused'
                ? '画面已暂停'
                : cameraVisualState === 'suspended'
                  ? '后台已暂停'
                  : cameraVisualState === 'reconnecting'
                    ? '正在重连'
                    : '正在连接'
            cameraPreviewStatus.classList.remove('is-live', 'is-unavailable')
            cameraPreviewStatus.classList.toggle(
              'is-connecting',
              cameraVisualState !== 'suspended' && cameraVisualState !== 'paused',
            )
            cameraPreviewStage.classList.remove('is-live', 'is-unavailable')
            cameraPreviewStage.classList.toggle('is-suspended', cameraVisualState === 'suspended')
          }
        },
        onReady: () => {
          if (isPageActive) handleCameraReady()
        },
        onUnavailable: () => {
          if (isPageActive) handleCameraUnavailable()
        },
        // 视频元素一建好就绑定声音控制器；音轨探测结果随后通过 setMedia 回填。
        onVideoReady: (videoElement: HTMLVideoElement) => {
          if (!isPageActive) return
          cameraAudio = createCameraAudio({
            video: videoElement,
            isCurrent: () => isPageActive && cameraPreviewDialog.isConnected,
            onError: () => {
              // 文案：把「怎么办」一起说出来，否则用户只会反复点同一个按钮。
              if (cameraPreviewDialog.isConnected)
                cameraPreviewStatus.textContent = '摄像头声音未能开启，请再次点击声音按钮。'
            },
          })
          mountCameraAudioButton({
            host: cameraPreviewHeading,
            audio: cameraAudio,
            cleanup: (register: () => void) => pageCleanups.push(register),
          })
        },
        onAudioAvailability: (supported: boolean, hasAudio: boolean | null) => {
          cameraAudio?.setMedia(supported, hasAudio)
        },
        go2rtcUrl: pageGo2rtcUrl,
        // 显式传入优先：3D 场景里 componentId 是 interaction3d 组件、cameraId 是标记 id。
        projectId: cameraPreviewProjectId || self.document?.projectId || '',
        componentId: cameraPreviewComponentId || cameraComponent.id || '',
        cameraId: cameraPreviewCameraId || '',
        cleanup: (cleanupRegistration: any) => {
          pageCleanups.push(cleanupRegistration)
        },
      }),
      syncCameraMediaSize = (mediaWidth: any, mediaHeight: any) => {
        // 「压缩 16:9」不跟随视频原始比例，固定 16:9。
        !isPageActive ||
          !isContainRatio ||
          !Number.isFinite(mediaWidth) ||
          !Number.isFinite(mediaHeight) ||
          mediaWidth <= 0 ||
          mediaHeight <= 0 ||
          ((cameraMediaRatio = mediaWidth / mediaHeight),
          cameraPreviewRatio(pageEntityId || cameraEntityId, cameraMediaRatio),
          layoutCameraPreview())
      },
      handleVideoMetadata = () =>
        syncCameraMediaSize(cameraMediaMount.video.videoWidth, cameraMediaMount.video.videoHeight),
      handleImageLoad = () =>
        syncCameraMediaSize(cameraMediaMount.image.naturalWidth, cameraMediaMount.image.naturalHeight)
    cameraMediaMount.video.addEventListener('loadedmetadata', handleVideoMetadata)
    cameraMediaMount.video.addEventListener('resize', handleVideoMetadata)
    cameraMediaMount.image.addEventListener('load', handleImageLoad)
    pageCleanups.push(() => cameraMediaMount.video.removeEventListener('loadedmetadata', handleVideoMetadata))
    pageCleanups.push(() => cameraMediaMount.video.removeEventListener('resize', handleVideoMetadata))
    pageCleanups.push(() => cameraMediaMount.image.removeEventListener('load', handleImageLoad))
    pageCleanups.push(() => {
      cameraMediaMount.video.remove()
      cameraMediaMount.image.remove()
      cameraLoadingHint.remove()
    })
    return () => {
      if (!isPageActive) return
      isPageActive = false
      for (const cleanupFn of pageCleanups.splice(0)) cleanupFn()
      cameraAudio?.dispose()
      cameraAudio = null
    }
  }
  if (isMediaVisible && !isCameraPreview) {
    if (hasSecondCameraSource) {
      cameraCleanupCallbacks.push(
        mountCameraPages(cameraPreviewStage, (page) => {
          const disposePage = mountCameraPage(page)
          return disposePage
        }),
      )
    } else {
      cameraCleanupCallbacks.push(mountCameraPage(0))
    }
  } else {
    if (isCameraPreview) {
      cameraPreviewStatus.textContent = '预览模式'
      cameraPreviewStatus.classList.remove('is-connecting')
      cameraPreviewStage.classList.remove('is-connecting')
      cameraPreviewStage.classList.add('is-ready')
      const cameraPreviewModeHint = document.createElement('span')
      cameraPreviewModeHint.textContent = '预览模式不获取摄像头实时画面'
      cameraPreviewStage.append(cameraPreviewModeHint)
    } else {
      cameraPreviewStatus.textContent = '画面已隐藏'
      cameraPreviewStatus.classList.remove('is-connecting')
      cameraPreviewStage.classList.remove('is-connecting')
      cameraPreviewStage.classList.add('is-ready')
      const cameraHiddenHint = document.createElement('span')
      cameraHiddenHint.textContent = '摄像头画面已隐藏'
      cameraPreviewStage.append(cameraHiddenHint)
    }
  }
  window.addEventListener('resize', layoutCameraPreview)
  cameraCleanupCallbacks.push(() => window.removeEventListener('resize', layoutCameraPreview))
  layoutCameraPreview()
  cameraPreviewCard.append(
    cameraPreviewHeading,
    ...(cameraInteractionConfig ? [] : [cameraDeviceVisualSection]),
    cameraPreviewStage,
  )
  cameraInteractionConfig?.extrasHost &&
    (cameraPreviewCard.classList.add('has-3d-extras'), cameraPreviewCard.append(cameraInteractionConfig.extrasHost))
  cameraPreviewDialog.append(cameraPreviewCard)
  const cameraPreviewOverlay = document.createElement('div')
  if (
    ((cameraPreviewOverlay.className =
      'hb-renderer-runtime-dialog-layer' + (self.options.editable ? '' : ' hb-runtime-no-select')),
    (cameraPreviewOverlay.tabIndex = -1),
    (cameraPreviewOverlay.dataset.runtimeDialogTheme = self.runtimeDialogTheme()),
    cameraPreviewOverlay.append(cameraPreviewDialog),
    self.container.append(cameraPreviewOverlay),
    (self.detailsDialog = cameraPreviewDialog),
    cameraInteractionConfig)
  ) {
    cameraPreviewOverlay.classList.add('i3d-vacuum-dialog-layer')
    cameraPreviewDialog.classList.add('i3d-vacuum-details', 'i3d-camera-details')
    const container = cameraInteractionConfig.root || self.container
    container.append(cameraPreviewOverlay)
    cameraPreviewDialog.style.setProperty(
      '--i3d-panel-opacity',
      String(
        Math.max(
          0,
          Math.min(
            100,
            Number.isFinite(cameraInteractionConfig.popupOpacity) ? cameraInteractionConfig.popupOpacity : 74,
          ),
        ) / 100,
      ),
    )
    let cameraDragOverride: { x: number; y: number } | null = null,
      cameraDragMetrics: PopupLayoutDragMetrics | null = null
    const resizeCameraPreview = () => {
      const cameraPresentationLayout = cameraInteractionConfig.getPresentationLayout?.(),
        hasFixedUiLayout =
          cameraPresentationLayout?.fixedUi === true &&
          cameraPresentationLayout?.sourceWidth > 0 &&
          cameraPresentationLayout?.sourceHeight > 0,
        sourceWidth = hasFixedUiLayout
          ? cameraPresentationLayout.sourceWidth
          : cameraPresentationLayout?.width > 0
            ? cameraPresentationLayout.width
            : container.clientWidth,
        sourceHeight = hasFixedUiLayout
          ? cameraPresentationLayout.sourceHeight
          : cameraPresentationLayout?.height > 0
            ? cameraPresentationLayout.height
            : container.clientHeight,
        layoutScaleX = container.clientWidth / Math.max(1, sourceWidth),
        layoutScaleY = container.clientHeight / Math.max(1, sourceHeight),
        measureCameraPopup = () =>
          Math.ceil(
            parseFloat(window.getComputedStyle?.(cameraPreviewHeading)?.height) ||
              cameraPreviewHeading.offsetHeight ||
              58,
          )
      let cameraPopupLayout = cameraPopupLayoutImpl(sourceWidth, sourceHeight, cameraMediaRatio, measureCameraPopup())
      cameraPreviewDialog.style.width = cameraPopupLayout.panelWidth + 'px'
      cameraPopupLayout = cameraPopupLayoutImpl(sourceWidth, sourceHeight, cameraMediaRatio, measureCameraPopup())
      const { panelWidth: popupPanelWidth, mediaHeight: popupMediaHeight, top: popupTopOffset } = cameraPopupLayout,
        cameraBasePanelHeight = popupMediaHeight + measureCameraPopup() + 26,
        cameraExtrasHost = cameraInteractionConfig.extrasHost,
        cameraBasePopupSettings = cameraInteractionConfig.getPopupLayout?.()
      if (
        cameraDragOverride &&
        cameraBasePopupSettings &&
        cameraBasePopupSettings.custom !== false &&
        Math.round(Number(cameraBasePopupSettings.x)) === cameraDragOverride.x &&
        Math.round(Number(cameraBasePopupSettings.y)) === cameraDragOverride.y
      )
        cameraDragOverride = null
      const cameraPopupSettings = cameraDragOverride
          ? {
              ...(cameraBasePopupSettings || {}),
              custom: true,
              x: cameraDragOverride.x,
              y: cameraDragOverride.y,
            }
          : cameraBasePopupSettings,
        cameraPopupPlacement = popupPlacement({
          width: sourceWidth,
          height: sourceHeight,
          panelWidth: popupPanelWidth,
          panelHeight: cameraBasePanelHeight + (cameraExtrasHost?.firstElementChild?.offsetHeight || 0),
          minContentHeight: cameraBasePanelHeight,
          defaultScale: 2,
          defaultTop: hasFixedUiLayout ? cameraPopupLayout.top : popupTopOffset,
          settings: cameraPopupSettings,
          fitContent: true,
          fitHeight: cameraBasePanelHeight + (cameraExtrasHost?.firstElementChild?.offsetHeight || 0),
        }),
        popupTopPx = cameraPopupPlacement.top * layoutScaleY
      cameraPreviewDialog.style.width = popupPanelWidth + 'px'
      cameraPreviewStage.style.height = popupMediaHeight + 'px'
      if (cameraExtrasHost) {
        cameraPreviewCard.classList.remove('scroll-whole-card')
        cameraPreviewCard.style.maxHeight = 'none'
        cameraExtrasHost.style.maxHeight = 'none'
      }
      cameraPreviewDialog.style.top = popupTopPx + 'px'
      cameraPreviewDialog.style.right = cameraPopupPlacement.right * layoutScaleX + 'px'
      cameraPreviewDialog.style.transform =
        'scale(' + cameraPopupPlacement.scale * layoutScaleX + ',' + cameraPopupPlacement.scale * layoutScaleY + ')'
      const containerRect = container.getBoundingClientRect?.(),
        runtimeScaleRatio =
          containerRect?.width > 0 && container.clientWidth > 0 ? containerRect.width / container.clientWidth : 1,
        controlScale = cameraPopupPlacement.scale * layoutScaleX * runtimeScaleRatio
      cameraPreviewDialog.style.setProperty('--hb-camera-control-scale', String(controlScale > 0 ? controlScale : 1))
      cameraPreviewDialog.style.maxHeight = 'none'
      cameraDragMetrics = {
        width: sourceWidth,
        height: sourceHeight,
        margin: cameraPopupPlacement.margin,
        scaledWidth: cameraPopupPlacement.width,
        scaledHeight: cameraPopupPlacement.height,
        left: cameraPopupPlacement.left,
        top: cameraPopupPlacement.top,
        cssScaleX: layoutScaleX,
        cssScaleY: layoutScaleY,
        clientScaleX: layoutScaleX * runtimeScaleRatio,
        clientScaleY: layoutScaleY * runtimeScaleRatio,
      }
    }
    cameraPreviewDialog.resizeInteraction3d = resizeCameraPreview
    const resizeObserver = new ResizeObserver(resizeCameraPreview)
    resizeObserver.observe(container)
    resizeObserver.observe(cameraPreviewHeading)
    cameraInteractionConfig.extrasHost?.firstElementChild &&
      resizeObserver.observe(cameraInteractionConfig.extrasHost.firstElementChild)
    cameraCleanupCallbacks.push(() => resizeObserver.disconnect())
    if (
      cameraInteractionConfig.popupLayoutEditing === true &&
      typeof cameraInteractionConfig.onPopupPositionChange === 'function'
    ) {
      cameraPreviewCard.classList.add('is-popup-draggable')
      cameraCleanupCallbacks.push(
        attachPopupLayoutDrag({
          surfaces: [cameraPreviewCard, cameraPreviewHeading],
          isEnabled: () =>
            cameraInteractionConfig.popupLayoutEditing === true &&
            typeof cameraInteractionConfig.onPopupPositionChange === 'function',
          getMetrics: () => cameraDragMetrics,
          applyPosition: (left, top, metrics) => {
            cameraPreviewDialog.style.top = top * metrics.cssScaleY + 'px'
            cameraPreviewDialog.style.right = (metrics.width - left - metrics.scaledWidth) * metrics.cssScaleX + 'px'
          },
          onPreview: (x, y) => {
            cameraDragOverride = { x, y }
          },
          onChange: (x, y, final) => {
            cameraDragOverride = { x, y }
            cameraInteractionConfig.onPopupPositionChange({ x, y }, final)
          },
          onDraggingChange: (dragging, moved) => {
            cameraPreviewCard.classList.toggle('is-popup-dragging', dragging)
            if (!dragging && !moved && cameraDragOverride) {
              cameraDragOverride = null
              resizeCameraPreview()
            }
          },
        }),
      )
    }
    resizeCameraPreview()
  } else self.registerRuntimeDialogScale(cameraPreviewOverlay, cameraPreviewDialog, 760, 680)
  if (!isCameraPreview) cameraCleanupCallbacks.push(mountCameraFullscreen(cameraPreviewStage, cameraPreviewOverlay))
  if (!cameraInteractionConfig) {
    cameraPreviewCloseButton.addEventListener('click', () => cameraPreviewDialog.close())
  }
  self.bindRuntimeDialogOutsideDismiss(cameraPreviewOverlay, cameraPreviewDialog, cameraPreviewCard)
  bindRuntimeDialogEscape(cameraPreviewDialog, () => cameraPreviewDialog.close())
  let isCameraPreviewDisposed = false
  const disposeCameraPreview = () => {
    if (isCameraPreviewDisposed) return
    isCameraPreviewDisposed = true
    window.clearTimeout(cameraMotionTimeoutId)
    cameraMotionAnimation?.cancel()
    cameraMotionAnimation = null
    for (const cleanupFn of cameraCleanupCallbacks.splice(0)) {
      try {
        cleanupFn()
      } catch {
        // 忽略单个清理异常，保证其余资源（流/监听器）继续释放。
      }
    }
    self.clearRuntimeDialogScale(cameraPreviewDialog)
    if (self.detailsDialog === cameraPreviewDialog) self.detailsDialog = null
    cameraPreviewOverlay.remove()
  }
  registerRuntimeDialogCleanup(cameraPreviewDialog, disposeCameraPreview)
  cameraPreviewDialog.addEventListener('close', disposeCameraPreview, { once: true })
  showRuntimeDialog(cameraPreviewDialog)
  cameraPreviewDialog.resizeInteraction3d?.()
}
