import { LIGHT_RANGE_COPY } from './light-range-text'
import { mountInteraction3d } from '/api/v1/modules/interaction3d/core/runtime.js'
import { requestInteraction3dAccess, subscribeInteraction3dAccess } from '@/studio/bridge/bridge'
import { domElement } from '@/studio/shared/util/dom'
import { runtimeStyleHref } from '@/studio/shared/util/asset-revision'
export async function openInteraction3dRangeEditor({
  component: component,
  document: panelDocument,
  states: states,
  onSave: onSave,
  onClose: onClose = () => {},
}: any) {
  if ((await requestInteraction3dAccess(), !component.properties?.sceneId)) throw new Error('请先载入 3D 户型。')
  const componentSnapshot = structuredClone(component)
  componentSnapshot.properties.lightingMode = 'region'
  const previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null,
    createElement = (tag: any, className = '', text = '') => domElement(document, tag, className, text),
    stylesheetLink = createElement('link')
  ;(stylesheetLink.rel = 'stylesheet'), (stylesheetLink.href = runtimeStyleHref()), document.head.append(stylesheetLink)
  const dialogElement = createElement('dialog', 'i3d-editor i3d-range-dialog')
  dialogElement.setAttribute('aria-label', LIGHT_RANGE_COPY.ariaLabel),
    dialogElement.setAttribute('data-i3d-preview-scope', '')
  const headerElement = createElement('header'),
    saveButton = createElement('button', 'primary', LIGHT_RANGE_COPY.save),
    closeButton = createElement('button', 'i3d-range-close', '×')
  closeButton.setAttribute('aria-label', LIGHT_RANGE_COPY.close),
    (closeButton.title = '关闭'),
    (saveButton.type = closeButton.type = 'button'),
    (saveButton.disabled = true)
  const statusElement = createElement('p', 'i3d-range-status', '正在准备灯光预览…')
  statusElement.setAttribute('role', 'status')
  const reloadButton = createElement('button', '', '重新载入')
  ;(reloadButton.type = 'button'), (reloadButton.hidden = true)
  const bodyElement = createElement('div', 'i3d-range-dialog-body'),
    mountElement = createElement('div')
  headerElement.append(createElement('strong', '', LIGHT_RANGE_COPY.ariaLabel), reloadButton, saveButton, closeButton),
    bodyElement.append(mountElement),
    dialogElement.append(headerElement, statusElement, bodyElement),
    document.body.append(dialogElement)
  let isClosed = false,
    isSaving = false,
    isRangeReady = false,
    editorHandle: any = null,
    unsubscribeAccess = () => {},
    generation = 0,
    overridesRevision = 0,
    /** 上次成功保存时的修订号；与 `overridesRevision` 相等即「没有需要保存的修改」。 */
    lastSavedRevision = 0,
    resolveReady: any,
    rejectReady: any
  const readyPromise = new Promise((resolve, reject) => {
    ;(resolveReady = resolve), (rejectReady = reject)
  })
  readyPromise.catch(() => {})
  function close() {
    isClosed ||
      ((isClosed = true),
      generation++,
      unsubscribeAccess(),
      editorHandle?.(),
      rejectReady(new Error('照射范围编辑已关闭。')),
      window.removeEventListener('pagehide', close),
      dialogElement.close(),
      dialogElement.remove(),
      stylesheetLink.remove(),
      document.dispatchEvent(new Event('hb-i3d-preview-scope')),
      previouslyFocusedElement?.isConnected && previouslyFocusedElement.focus(),
      onClose())
  }
  function handleLoadError(error: any) {
    isClosed ||
      ((saveButton.disabled = true),
      (reloadButton.hidden = false),
      (statusElement.textContent = error.message || '照射范围载入失败，请重试。'),
      statusElement.classList.add('is-error'),
      rejectReady(error))
  }
  function mountEditor() {
    const requestGeneration = ++generation
    ;(isRangeReady = false),
      editorHandle?.(),
      (saveButton.disabled = true),
      (reloadButton.hidden = true),
      statusElement.classList.remove('is-error'),
      (statusElement.textContent = '正在准备灯光预览…'),
      (editorHandle = mountInteraction3d(mountElement, {
        component: componentSnapshot,
        context: {
          document: panelDocument,
          states: states,
        },
        editing: true,
        rangeEditorOnly: true,
        async onPresented() {
          try {
            if ((await editorHandle.openRangeEditor(), isClosed || requestGeneration !== generation)) return
            ;(isRangeReady = true),
              (saveButton.disabled = false),
              (statusElement.textContent = LIGHT_RANGE_COPY.planEdit),
              resolveReady()
          } catch (loadError: any) {
            requestGeneration === generation && handleLoadError(loadError)
          }
        },
        onLoadError: handleLoadError,
        onEdit(editMessage: any) {
          if (!(isClosed || requestGeneration !== generation)) {
            if (editMessage.action === 'light-region-overrides') {
              const incomingOverrides = structuredClone(editMessage.overrides || {})
              JSON.stringify(incomingOverrides) !==
                JSON.stringify(componentSnapshot.properties.lightRegionOverrides || {}) &&
                (overridesRevision++,
                isSaving ||
                  ((statusElement.textContent = '范围已修改，点击保存应用。'),
                  statusElement.classList.remove('is-error'))),
                (componentSnapshot.properties.lightRegionOverrides = incomingOverrides)
            }
            editMessage.action === 'range-editor-state' && editMessage.error
              ? handleLoadError(new Error(editMessage.error))
              : editMessage.action === 'range-editor-state' &&
                !editMessage.active &&
                isRangeReady &&
                !isSaving &&
                close()
          }
        },
      }))
  }
  return (
    saveButton.addEventListener('click', async () => {
      if (!(isClosed || isSaving || !isRangeReady || saveButton.disabled)) {
        // 一进来就点保存（或只挪了视角没改范围）不该真的落盘，
        // 明确告诉用户「没有需要保存的修改」，而不是给一句「正在保存…」然后无声无息。
        if (overridesRevision === lastSavedRevision) {
          ;(statusElement.textContent = LIGHT_RANGE_COPY.nothingToSave), statusElement.classList.remove('is-error')
          return
        }
        ;(isSaving = true),
          (saveButton.disabled = true),
          (closeButton.disabled = true),
          (reloadButton.hidden = true),
          (statusElement.textContent = '正在保存范围…')
        try {
          await editorHandle.flushRangeEditor()
          const savedOverrides = structuredClone(componentSnapshot.properties.lightRegionOverrides || {}),
            revisionAtSave = overridesRevision
          if ((await requestInteraction3dAccess(), isClosed)) return
          await onSave(savedOverrides),
            (lastSavedRevision = revisionAtSave),
            isClosed ||
              // 保存后没有再改 → 「可继续调整」；保存期间又改了 → 「另有新修改待保存」（上游两条分支）。
              ((statusElement.textContent =
                revisionAtSave === overridesRevision
                  ? LIGHT_RANGE_COPY.savedToLightConfig
                  : LIGHT_RANGE_COPY.savedWithMoreChanges),
              statusElement.classList.remove('is-error'))
        } catch (saveError: any) {
          if (isClosed) return
          ;(statusElement.textContent = saveError.message || LIGHT_RANGE_COPY.saveFailed),
            statusElement.classList.add('is-error')
        } finally {
          ;(isSaving = false),
            isClosed ||
              ((closeButton.disabled = false),
              (saveButton.disabled = !editorHandle.ready || !editorHandle.rangeEditing))
        }
      }
    }),
    closeButton.addEventListener('click', () => {
      isSaving || close()
    }),
    dialogElement.addEventListener('cancel', (cancelEvent: any) => {
      cancelEvent.preventDefault(), isSaving || close()
    }),
    reloadButton.addEventListener('click', mountEditor),
    window.addEventListener('pagehide', close),
    dialogElement.showModal(),
    document.dispatchEvent(new Event('hb-i3d-preview-scope')),
    mountEditor(),
    (unsubscribeAccess = subscribeInteraction3dAccess((access: any) => {
      !access.allowed && ['denied', 'unavailable'].includes(access.status) && close()
    })),
    isClosed && unsubscribeAccess(),
    {
      close: close,
      ready: readyPromise,
    }
  )
}
