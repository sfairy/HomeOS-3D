/** 共享的「聚焦 / 跟随视角」配置区块：通用设备面板与取暖壁挂炉等独立面板复用同一套相机编辑交互。 */

export type FocusCameraPropertyKey = 'focusCamera' | 'followCamera'

export type FocusSectionOptions = {
  editorHost: any
  createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean }) => any
  createNumberRow: (...args: any[]) => any
  refreshEditorPreview: (markChanged?: boolean) => any
  renderPanel: () => unknown
  item: any
  /** 相机指令使用的目标 id；缺省取 `item.id`。 */
  itemId?: string
  /** 默认跟随扫地机的聚焦/跟随模式；独立面板可显式固定为 `focusCamera`。 */
  cameraPropertyKey?: FocusCameraPropertyKey
}

export function createFocusSection(options: FocusSectionOptions): HTMLElement {
  const { editorHost, createConfigSection, createNumberRow, refreshEditorPreview, renderPanel, item } = options
  const cameraPropertyKey: FocusCameraPropertyKey =
    options.cameraPropertyKey ||
    (editorHost.isVacuumMode && editorHost.vacuumCameraMode === 'follow' ? 'followCamera' : 'focusCamera')
  const focusTargetId = options.itemId ?? item.id ?? editorHost.text
  // 「聚焦 / 跟随视角」常驻展开：相机按钮不随其他分区收起而消失，不参与折叠。
  const focusSectionElement: any = createConfigSection(cameraPropertyKey === 'followCamera' ? '跟随视角' : '聚焦视角', {
    collapsible: false,
  })
  // 焦段 / 相机指令按钮在相机编辑期间要保持可用（见下方 `closest('.i3d-focus-settings')` 判断）。
  focusSectionElement.classList.add('i3d-focus-settings')
  if (editorHost.isVacuumMode && !editorHost.isCameraEditing) {
    const cameraModeActionsElement = editorHost.createElement('div', 'i3d-focus-actions')
    for (const [cameraModeKey, cameraModeLabel] of [
      ['focus', '聚焦视角'],
      ['follow', '跟随视角'],
    ]) {
      const cameraModeButton = editorHost.createButton(cameraModeLabel, () => {
        ;(editorHost.vacuumCameraMode = cameraModeKey), renderPanel()
      })
      cameraModeButton.setAttribute('aria-pressed', String(editorHost.vacuumCameraMode === cameraModeKey)),
        (cameraModeButton.disabled = editorHost.isCameraCommandPending),
        cameraModeActionsElement.append(cameraModeButton)
    }
    focusSectionElement.append(cameraModeActionsElement)
  }
  cameraPropertyKey === 'followCamera' &&
    focusSectionElement.append(
      editorHost.createElement(
        'p',
        'i3d-note',
        '固定鸟瞰角度跟随机器人平移，不随机器人转向。调整角度和远近后保存；跟随时不弹出控制面板。',
      ),
    )
  const queueCameraCommand = async (cameraCommand: any, cameraRangePayload: any = undefined) => {
      const sceneReadySnapshot = editorHost.num,
        isFocalLengthRangeCommand = cameraCommand === 'focus-focal-length',
        pendingCameraQueue = editorHost.cameraCommandQueue
      let cameraRangeResolve: (() => void) | undefined
      ;(editorHost.cameraCommandQueue = new Promise<void>((resolveCameraQueuePromise) => {
        cameraRangeResolve = resolveCameraQueuePromise
      })),
        isFocalLengthRangeCommand ||
          ((editorHost.isCameraCommandPending = true), (editorHost.errorMessageElement.textContent = ''), renderPanel())
      // 预览重载后旧相机快照已失效，不能静默 return。
      const isPreviewStale = () => !editorHost.isDisposed && sceneReadySnapshot !== editorHost.num
      const reportStalePreview = () => {
        editorHost.isDisposed || (editorHost.errorMessageElement.textContent = '预览已刷新，请重新调整视角。')
      }
      try {
        if ((await pendingCameraQueue, editorHost.isDisposed)) return
        if (isPreviewStale()) return reportStalePreview()
        const focusResult = await editorHost.editorRuntime.focusCommand(
          cameraPropertyKey === 'followCamera' && cameraCommand === 'edit-light-camera'
            ? 'edit-follow-camera'
            : cameraCommand,
          focusTargetId,
          cameraRangePayload,
        )
        if (editorHost.isDisposed) return
        if (isPreviewStale()) return reportStalePreview()
        cameraCommand === 'save-light-camera'
          ? ((item[cameraPropertyKey] = focusResult.camera),
            (editorHost.isCameraEditing = false),
            (editorHost.pendingCameraDraft = null),
            refreshEditorPreview())
          : cameraCommand === 'cancel-light-camera'
            ? ((editorHost.isCameraEditing = false), (editorHost.pendingCameraDraft = null))
            : cameraCommand !== 'preview-light-camera' &&
              ((editorHost.isCameraEditing = true), (editorHost.pendingCameraDraft = focusResult.camera))
      } catch (cameraCommandError: any) {
        editorHost.isDisposed || (editorHost.errorMessageElement.textContent = cameraCommandError.message)
      } finally {
        // 无论成败，清 pending 并重绘。
        cameraRangeResolve?.()
        if (!editorHost.isDisposed && !isFocalLengthRangeCommand) {
          editorHost.isCameraCommandPending = false
          renderPanel()
        }
      }
    },
    cameraActionsElement = editorHost.createElement('div', 'i3d-focus-actions')
  focusSectionElement.append(cameraActionsElement)
  if (editorHost.isCameraEditing) {
    const saveCameraButton = editorHost.createButton('保存视角', () => void queueCameraCommand('save-light-camera'))
    ;(saveCameraButton.className = 'primary'),
      cameraActionsElement.append(
        saveCameraButton,
        editorHost.createButton('取消调整', () => void queueCameraCommand('cancel-light-camera')),
      )
    const projectionGroupElement = editorHost.createElement('div', 'i3d-focus-actions')
    projectionGroupElement.setAttribute('role', 'group'),
      projectionGroupElement.setAttribute('aria-label', '聚焦投影'),
      focusSectionElement.append(projectionGroupElement)
    for (const [projectionKey, projectionLabel] of [
      ['orthographic', '正交'],
      ['perspective', '透视'],
    ]) {
      const projectionButton = editorHost.createButton(
        projectionLabel,
        () => void queueCameraCommand('focus-projection', projectionKey),
      )
      projectionButton.setAttribute(
        'aria-pressed',
        String((editorHost.pendingCameraDraft?.mode || 'orthographic') === projectionKey),
      ),
        projectionGroupElement.append(projectionButton)
    }
    const focalLengthInput = createNumberRow(
      focusSectionElement,
      '焦段（mm）',
      Math.round(editorHost.pendingCameraDraft?.focalLength || 50),
      18,
      120,
      1,
      (pickedFocalLength: any) => void queueCameraCommand('focus-focal-length', pickedFocalLength),
    )
    focalLengthInput.disabled = editorHost.pendingCameraDraft?.mode !== 'perspective'
  } else {
    cameraActionsElement.append(
      editorHost.createButton(
        item[cameraPropertyKey] ? '调整视角' : '设置视角',
        () => void queueCameraCommand('edit-light-camera'),
      ),
      ...(cameraPropertyKey === 'followCamera'
        ? []
        : [editorHost.createButton('预览聚焦', () => void queueCameraCommand('preview-light-camera'))]),
    )
    const resetCameraButton = editorHost.createButton(
      cameraPropertyKey === 'followCamera' ? '恢复默认鸟瞰' : '恢复自动聚焦',
      async () => {
        try {
          await editorHost.editorRuntime.focusCommand('cancel-light-camera', focusTargetId),
            delete item[cameraPropertyKey],
            refreshEditorPreview(),
            renderPanel()
        } catch (cameraSaveError: any) {
          editorHost.errorMessageElement.textContent = cameraSaveError.message
        }
      },
    )
    ;(resetCameraButton.disabled = !item[cameraPropertyKey]), (resetCameraButton.className = 'i3d-focus-reset')
    focusSectionElement.append(resetCameraButton)
  }
  if (editorHost.isCameraCommandPending) {
    for (const focusLockedControl of focusSectionElement.querySelectorAll('button, input'))
      focusLockedControl.disabled = true
  }
  editorHost.errorMessageElement.isConnected || focusSectionElement.append(editorHost.errorMessageElement)
  return focusSectionElement
}
