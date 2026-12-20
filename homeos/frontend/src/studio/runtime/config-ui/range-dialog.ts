import { LIGHT_RANGE_COPY } from './light-range-text'
import { mountInteraction3d } from '/api/v1/modules/interaction3d/core/runtime.js'
import { requestInteraction3dAccess, subscribeInteraction3dAccess } from '@/studio/bridge/bridge'
import { domElement } from '@/studio/shared/util/dom'
import { runtimeStyleHref } from '@/studio/shared/util/asset-revision'
import { patchStudioLightRanges } from '@/domain/api/studio'
import {
  STUDIO_RANGE_SCENE_ID,
  buildLightRangePatch,
  studioLightRangeChannel,
  type LightRangeOverrides,
} from '@/studio/shared/scene/studio-light-ranges'

/**
 * 打开 3D 交互控件的「照射范围」编辑弹窗（对齐上游 `range-dialog.js`）。
 *
 * 两条保存路径：
 * - 共享草稿（`sceneId === 'studio-draft'`）：`openRangeEditor` 返回基准快照，保存时只 `PATCH` 本次修改过的灯具键，
 *   成功后通过 `BroadcastChannel('ha-bridge-studio-light-ranges')` 广播 `{revision, overrides}`，并回调 `onSharedSave`；
 *   409 冲突 / 过期时允许「重新载入」后重试。首次载入若没有可保存的共享草稿，直接拒绝并提示先保存户型。
 * - 普通控件：沿用 `onSave(overrides)` 写回控件草稿，保存后弹窗保持打开，可继续调整。
 */
export async function openInteraction3dRangeEditor({
  component: component,
  document: panelDocument,
  states: states,
  onSave: onSave,
  fixtureId: fixtureId = '',
  onSharedSave: onSharedSave = () => {},
  onClose: onClose = () => {},
}: any) {
  if ((await requestInteraction3dAccess(), !component.properties?.sceneId)) throw new Error('请先载入 3D 户型。')
  const componentSnapshot = structuredClone(component)
  componentSnapshot.properties.lightingMode = 'region'
  const sceneId = String(componentSnapshot.properties.sceneId),
    isSharedStudioRange = sceneId === STUDIO_RANGE_SCENE_ID,
    previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null,
    createElement = (tag: any, className = '', text = '') => domElement(document, tag, className, text),
    stylesheetLink = createElement('link')
  ;(stylesheetLink.rel = 'stylesheet'), (stylesheetLink.href = runtimeStyleHref()), document.head.append(stylesheetLink)
  const dialogTitle = isSharedStudioRange ? LIGHT_RANGE_COPY.title : LIGHT_RANGE_COPY.ariaLabel,
    dialogElement = createElement('dialog', 'i3d-editor i3d-range-dialog')
  dialogElement.setAttribute('aria-label', dialogTitle), dialogElement.setAttribute('data-i3d-preview-scope', '')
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
  headerElement.append(createElement('strong', '', dialogTitle), reloadButton, saveButton, closeButton),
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
    /** 打开编辑器时拿到的共享基准快照（仅共享草稿非 `null`）。 */
    baseOverrides: LightRangeOverrides | null = null,
    /** 本次编辑过程中修改过的灯具键，PATCH 只提交这些键。 */
    modifiedKeys = new Set<string>(),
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
      (componentSnapshot.properties.lightRegionOverrides = structuredClone(
        component.properties.lightRegionOverrides || {},
      )),
      (baseOverrides = null),
      modifiedKeys.clear(),
      (overridesRevision = 0),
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
            const openedBase = await editorHandle.openRangeEditor(fixtureId)
            if (isClosed || requestGeneration !== generation) return
            baseOverrides =
              openedBase && typeof openedBase === 'object' && !Array.isArray(openedBase) ? openedBase : null
            isRangeReady = true
            saveButton.disabled = false
            saveButton.textContent = baseOverrides === null ? LIGHT_RANGE_COPY.save : LIGHT_RANGE_COPY.applyToPlan
            statusElement.textContent =
              baseOverrides === null ? LIGHT_RANGE_COPY.planEdit : LIGHT_RANGE_COPY.applyToPlanHint
            if (isSharedStudioRange && baseOverrides === null) throw new Error(LIGHT_RANGE_COPY.needPlanSave)
            resolveReady()
          } catch (loadError: any) {
            requestGeneration === generation && handleLoadError(loadError)
          }
        },
        onLoadError: handleLoadError,
        onEdit(editMessage: any) {
          if (!(isClosed || requestGeneration !== generation)) {
            if (editMessage.action === 'light-region-overrides') {
              const incomingOverrides = structuredClone(editMessage.overrides || {}),
                changedKeys = Array.isArray(editMessage.keys) ? editMessage.keys.map(String) : []
              for (const key of changedKeys) modifiedKeys.add(key)
              if (
                changedKeys.length ||
                JSON.stringify(incomingOverrides) !==
                  JSON.stringify(componentSnapshot.properties.lightRegionOverrides || {})
              ) {
                overridesRevision++,
                  isSaving ||
                    ((statusElement.textContent = '范围已修改，点击保存应用。'),
                    statusElement.classList.remove('is-error'))
              }
              componentSnapshot.properties.lightRegionOverrides = incomingOverrides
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
      if (isClosed || isSaving || !isRangeReady || saveButton.disabled) return
      ;(isSaving = true),
        (saveButton.disabled = true),
        (closeButton.disabled = true),
        (reloadButton.hidden = true),
        (mountElement.inert = true),
        (statusElement.textContent = '正在保存范围…')
      try {
        await editorHandle.flushRangeEditor()
        const savedOverrides = structuredClone(componentSnapshot.properties.lightRegionOverrides || {}),
          revisionAtSave = overridesRevision,
          base = baseOverrides
        if ((await requestInteraction3dAccess(), isClosed)) return
        if (base !== null) {
          if (!modifiedKeys.size) {
            statusElement.textContent = LIGHT_RANGE_COPY.nothingToSave
            statusElement.classList.remove('is-error')
            return
          }
          const patch = buildLightRangePatch(base, savedOverrides, modifiedKeys)
          const updateResult = await patchStudioLightRanges({
            ...(isSharedStudioRange ? {} : { sceneId: sceneId }),
            changes: patch.changes,
            base: patch.base,
          })
          const channel = studioLightRangeChannel()
          channel?.postMessage(updateResult)
          channel?.close()
          if (isClosed) return
          close(), onSharedSave(updateResult)
          return
        }
        await onSave?.(savedOverrides)
        if (isClosed) return // 保存后没有再改 → 「可继续调整」；保存期间又改了 → 「另有新修改待保存」（上游两条分支）。
        ;(statusElement.textContent =
          revisionAtSave === overridesRevision
            ? LIGHT_RANGE_COPY.savedToLightConfig
            : LIGHT_RANGE_COPY.savedWithMoreChanges),
          statusElement.classList.remove('is-error')
      } catch (saveError: any) {
        if (isClosed) return
        ;(statusElement.textContent =
          saveError.name === 'TimeoutError'
            ? LIGHT_RANGE_COPY.resave
            : saveError.message || LIGHT_RANGE_COPY.saveFailed),
          statusElement.classList.add('is-error'),
          (reloadButton.hidden = saveError.status !== 409)
      } finally {
        ;(isSaving = false),
          isClosed ||
            ((mountElement.inert = false),
            (closeButton.disabled = false),
            (saveButton.disabled = !editorHandle.ready || !editorHandle.rangeEditing))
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
