import { resolveRuntimeFloor } from './floor-resolution'
import { vacuumBirdCamera } from '../../devices/vacuum/vacuum'
import { MEDIA_DEVICE_KINDS } from '@/studio/bridge/presets'
import { GENERIC_DEVICE_KINDS } from '../../devices/device/device'
import { configuredModuleKinds, postHostMessage, withSharedLightRanges } from './stage-shared'
import { defaultFloorCategory, defaultOpeningFloor } from '@/studio/platform/navigation/defaults'
import { withRegionLightingPreset as applyRegionLightingPreset } from '@/studio/bridge/presets'
import { applyLabelConfigPatch, labelPatchAffects } from '../state-update-plan'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'
import { respondToStageDispose } from './stage-dispose'
import { type StageHandlersHost } from './host'

export function createHandleHostMessage(host: StageHandlersHost) {
  return function handleHostMessage(hostMessageEvent: any) {
    if (
      hostMessageEvent.origin !== location.origin ||
      hostMessageEvent.source !== window.parent ||
      hostMessageEvent.data?.channel !== 'hb-i3d-v1'
    )
      return
    const data = hostMessageEvent.data
    if (data.type === 'dispose') {
      // 宿主显式回收握手：先跑完整的舞台 dispose（含 WebGL forceContextLoss），再回 ACK 让宿主摘 iframe。
      respondToStageDispose(host)
      return
    }
    if (data.type === 'immersive-reset' || data.type === 'immersive-escape') {
      host.handleImmersiveMessage?.(data)
      return
    }
    if (data.type === 'vacuum-popup-layout') {
      host.vacuumFocusController?.handlePopupLayout(data, host.focusedItemId)
      return
    }
    if ((data.type !== 'states' && host.wakeSceneBackground(), data.type === 'presentation-layout'))
      Number.isFinite(data.width) &&
        data.width > 0 &&
        Number.isFinite(data.height) &&
        data.height > 0 &&
        ((host.mediaViewportSize = {
          width: data.width,
          height: data.height,
        }),
        host.syncLayoutMetrics())
    else {
      if (data.type === 'render-quality') {
        // 宿主改了会影响像素比的开关（兼容模式 / 渲染分辨率）。像素比只在建渲染器与外观设置变化时重算，光靠 `storage` 事件在实测中不够可靠，所以由宿主显式要求一次。
        host.mountOptions.refreshRenderQuality?.()
        host.mountOptions.requestRender?.()
        return
      }
      if (data.type === 'label-config') {
        // 只改了标签类字段：把补丁应用回两份配置，然后只重排受影响的标签，避免整份 config 分支走一遍（那是整屏重建，编辑一次标签会明显掉帧）。
        if (
          host.isCameraMoving ||
          data.configId !== host.lastAppliedConfigId ||
          !Array.isArray(data.patches) ||
          !data.patches.length
        )
          return
        const nextBaseStageConfig = applyLabelConfigPatch(host.baseStageConfig, data.patches),
          nextOptions = applyLabelConfigPatch(host.options, data.patches)
        if (!nextBaseStageConfig || !nextOptions) return
        const patchedEntries = data.patches as Array<{ id?: string; floorId?: string }>
        host.baseStageConfig = nextBaseStageConfig as typeof host.baseStageConfig
        host.options = nextOptions as typeof host.options
        host.syncMarkers({
          // `syncMarkers` 的回调入参就是当前的标签条目，形状与补丁条目一致。
          affects: (markerItem: { id?: string; floorId?: string }) => labelPatchAffects(patchedEntries, markerItem),
        })
        host.mountOptions.requestRender?.()
        return
      }
      if (data.type === 'config') {
        if (host.isCameraMoving) {
          host.pendingEditorAction = hostMessageEvent
          return
        }
        host.lastAppliedConfigId = data.configId
        if (typeof data.projectId === 'string') host.projectId = data.projectId
        if (typeof data.componentId === 'string') host.componentId = data.componentId
        host.applyHaSource?.(data.haSource, data.haEpoch)
        // 「默认显示」必须在首次配置时落成实际的楼层 / 分类：这两项只是写进组件属性的配置值，舞台不读就等于没有 —— 改完刷新回来还是上次停的地方。只在挂载后的第一份 config（且非编辑态）生效，之后交给用户的手动切换，否则每条状态推送都会把页签拽回默认分类。
        const openingDefaults =
          !host.hasAutoSelectedFloors && !data.editing && !data.viewEditing
            ? (() => {
                const openingFloorId = defaultOpeningFloor(host.mountOptions.document.floors, data.properties)
                return {
                  floorId: openingFloorId,
                  category: defaultFloorCategory(data.properties, openingFloorId || ''),
                }
              })()
            : null
        host.isRangeEditorOnly = data.rangeEditorOnly === true
        host.canEditLightRange = data.allowRangeEditing === true || data.editing === true
        host.isRangeEditorOpen &&
          (!host.canEditLightRange ||
            data.viewEditing === true ||
            data.properties?.lightingMode !== 'region' ||
            data.properties?.floorSelection !== host.baseStageConfig.floorSelection ||
            JSON.stringify(data.properties?.camera) !== JSON.stringify(host.baseStageConfig.camera) ||
            JSON.stringify(data.properties?.lightRegionOverrides || {}) !==
              JSON.stringify(host.baseStageConfig.lightRegionOverrides || {})) &&
          host.rangeEditorHandle?.close()
        host.hasIdleIconActivity = false
        host.focusedItemId.startsWith('vacuum:') &&
          JSON.stringify(
            (host.baseStageConfig.devices?.vacuums || []).find(
              (currentVacuumEntry: any) => 'vacuum:' + currentVacuumEntry.id === host.focusedItemId,
            ),
          ) !==
            JSON.stringify(
              (data.properties.devices?.vacuums || []).find(
                (nextVacuumEntry: any) => 'vacuum:' + nextVacuumEntry.id === host.focusedItemId,
              ),
            ) &&
          host.exitFocusMode({
            immediate: true,
          })
        ;(data.editing ||
          data.viewEditing ||
          host.baseStageConfig.floorSelection !== data.properties.floorSelection ||
          JSON.stringify(host.baseStageConfig.floorCameras) !== JSON.stringify(data.properties.floorCameras)) &&
          ((host.pendingFloorId = ''), (host.pendingModule = ''))
        host.baseStageConfig = structuredClone(data.properties)
        String(data.properties?.sceneId || '') === STUDIO_RANGE_SCENE_ID &&
          host.mountOptions.document?.lightRegionOverrides &&
          typeof host.mountOptions.document.lightRegionOverrides === 'object' &&
          !Array.isArray(host.mountOptions.document.lightRegionOverrides) &&
          ((host.baseStageConfig.lightRegionOverrides = structuredClone(
            host.mountOptions.document.lightRegionOverrides,
          )),
          (data.properties.lightRegionOverrides = structuredClone(host.mountOptions.document.lightRegionOverrides)))
        openingDefaults &&
          ((host.hasAutoSelectedFloors = true),
          host.mountOptions.document.floors.length > 1 &&
            openingDefaults.floorId &&
            (host.pendingFloorId = openingDefaults.floorId))
        host.pendingFloorId &&
          host.pendingFloorId !== 'all' &&
          !host.mountOptions.document.floors.some(
            (knownFloorEntry: any) => knownFloorEntry.id === host.pendingFloorId,
          ) &&
          (host.pendingFloorId = '')
        ;(data?.editing ||
          data?.viewEditing ||
          (host.baseStageConfig.floorSelection !== host.options.floorSelection && !host.pendingFloorId)) &&
          host.mountOptions.finishFloorTransition?.()
        host.mountOptions.setFloorGap?.(host.baseStageConfig.floorGap)
        host.mountOptions.setUniformOverviewStack?.(host.baseStageConfig.uniformOverviewStack)
        data.properties = host.buildFloorCameraConfig({
          ...host.baseStageConfig,
          ...(host.pendingFloorId
            ? {
                floorSelection: host.pendingFloorId,
              }
            : {}),
        })
        host.pendingFloorId && host.activeCameraPose
          ? (data.properties.camera = host.activeCameraPose)
          : host.pendingFloorId &&
            host.pendingFloorId !== host.baseStageConfig.floorSelection &&
            (data.properties.camera = host.transformFloorCamera(
              host.baseStageConfig.floorCameras?.[host.pendingFloorId] || null,
              host.pendingFloorId,
            ))
        host.idleRotationControl.activity()
        host.idleIconVisibilityControl.activity()
        host.idleFocusExitControl.activity()
        // 配置编辑器只认文档裸 id，而舞台内部条目 id 在「设备」大类里带 `<deviceKind>:` 前缀（见 `collectModuleBindingsCore`）。回填前先换回舞台 id，否则「选中的是不是同一台设备」判定恒为否：面板刚点开就被下一次配置关掉，标签选中态也永远点不亮。
        const nextSelectedId = host.stageEntryId?.(data.selectedId || '') || data.selectedId || ''
        const isCameraChanged =
          // 配置窗口关过一次：舞台要丢掉上次编辑留下的取景，按新属性重新摆一次镜头。
          data.resetPreviewSession === true ||
          (host.isAwaitingFloorViewAdjust && data.viewEditing !== true) ||
          JSON.stringify(host.options.camera) !== JSON.stringify(data.properties.camera)
        ;(host.panelDisplayMode || host.idleReturnCamera || host.cameraMotionSnapshot) &&
          (isCameraChanged ||
            host.options.sceneStyle !== data.properties.sceneStyle ||
            host.options.wallOpacity !== data.properties.wallOpacity ||
            host.options.floorSelection !== data.properties.floorSelection ||
            host.isEditing !== (data.editing === true) ||
            data.viewEditing === true ||
            (host.isEditing && host.text !== nextSelectedId)) &&
          (host.exitFocusMode({
            immediate: true,
          }),
          host.cameraMotionSnapshot &&
            ((host.cameraMotionSnapshot = null),
            host.mountOptions.finishFloorTransition?.(),
            host.mountOptions.endCameraMotion()))
        const editingSecurityKind =
          data.editing === true &&
          ['camera', 'presence', 'lock', 'window', 'moisture', 'smoke', 'gas'].includes(data.editingSecurityKind)
            ? data.editingSecurityKind
            : ''
        ;(data.resetPreviewSession === true ||
          data.editing !== true ||
          (editingSecurityKind !== 'lock' && editingSecurityKind !== 'window') ||
          (host.text && host.text !== nextSelectedId)) &&
          (host.selectedLockEntry = null)
        host.options = structuredClone(data.properties)
        host.isEditing = data.editing === true
        host.selectedSecurityKind = editingSecurityKind
        host.isAwaitingFloorViewAdjust = data.viewEditing === true
        host.text = nextSelectedId
        host.deviceStates = data.states || {}
        host.syncAirConditionerHistory()
        host.isNavigationVisible = data.editorCanvas === true && !host.isEditing
        host.navigationEditing = data.navigationEditing === true && host.isNavigationVisible
        host.popupEditing = data.popupEditing === true && host.isEditing
        document.body?.dataset && (document.body.dataset.sceneStyle = normalizeSceneStyle(host.options.sceneStyle))
        host.sceneBackgroundController.configure(host.options.backgroundTheme, host.options)
        host.isControlReady = !host.isEditing && data.interactive === true
        host.editingVacuumId = data.editingVacuumId || ''
        host.showAllLabels = data.showAllLabels === true
        host.configuredModuleKinds = configuredModuleKinds(host.options)
        let editingModule = host.isEditing
          ? [
              'security',
              'climate',
              'fan',
              'purifier',
              'water-heater',
              'bath-heater',
              'exhaust-fan',
              'heating-boiler',
              'airer',
              'cover',
              'window-opener',
              'window',
              'nas',
              ...MEDIA_DEVICE_KINDS,
              'speaker',
              'vacuum',
              'vacuum-shortcut',
              'temperature-humidity',
              ...GENERIC_DEVICE_KINDS,
            ].includes(data.editingModule)
            ? data.editingModule
            : 'light'
          : ['overview', 'security', 'light', 'devices', 'vacuum'].includes(host.activeModule)
            ? host.activeModule
            : ['nas', 'speaker', 'water-heater', 'airer', ...MEDIA_DEVICE_KINDS, ...GENERIC_DEVICE_KINDS].includes(
                  host.activeModule,
                )
              ? 'devices'
              : 'environment'
        !host.isEditing &&
          editingModule !== 'overview' &&
          !host.configuredModuleKinds.includes(editingModule) &&
          (editingModule = 'light')
        host.pendingModule && !host.configuredModuleKinds.includes(host.pendingModule) && (host.pendingModule = '')
        host.activeModule !== editingModule &&
          (host.stopVacuumFollow(),
          host.exitFocusMode({
            immediate: true,
          }),
          host.cancelGhostAnimation(),
          (host.activeModule = editingModule),
          host.sceneCacheByKey.clear())
        // 首次打开落到配置的默认分类（「3D（总览）」也在其中，所以不能用`editingModule !== "overview"` 那套回落规则把它过滤掉）。
        openingDefaults &&
          host.configuredModuleKinds.includes(openingDefaults.category) &&
          (host.sceneCacheByKey.clear(), (host.activeModule = openingDefaults.category))
        for (const queuedCommandEntry of host.lightGroupByKey.values())
          queuedCommandEntry.next &&
            (!host.isControlReady ||
              !(host.options.lights || []).some(
                (configuredLightItem: any) => configuredLightItem.entityId === queuedCommandEntry.entityId,
              )) &&
            (host.vector.reject(queuedCommandEntry.entityId, queuedCommandEntry.next.previewToken),
            (queuedCommandEntry.next = null))
        host.configureIdleBehaviors()
        host.syncAvailability()
        host.mountOptions.appearance(
          applyRegionLightingPreset(withSharedLightRanges(host.mountOptions, host.options, host.isRangeEditorOpen)),
        )
        const floorSelection =
          resolveRuntimeFloor(host.mountOptions.document.floors, host.options.floorSelection) ||
          host.mountOptions.document.floors[0].id
        host.isEditing || (floorSelection === 'all' && (host.activeModule = 'overview'))
        host.selectedFloorId !== floorSelection
          ? (host.stopVacuumFollow(false),
            (host.selectedFloorId = floorSelection),
            host.mountOptions.setFloor(floorSelection),
            host.mountOptions.restoreCamera(
              host.normalizeCameraPose(host.options.camera || host.mountOptions.floorDefaultCamera?.(floorSelection)),
            ),
            (host.activeCameraPose = host.mountOptions.cameraState()))
          : isCameraChanged &&
            (host.mountOptions.restoreCamera(host.normalizeCameraPose(host.options.camera || host.activeCameraPose)),
            (host.activeCameraPose = host.mountOptions.cameraState()))
        host.resetViewMagnification?.(false)
        host.syncCameraInteraction()
        host.toolbarElement.hidden = true
        host.syncPanelChrome()
        host.syncLayoutMetrics()
        host.syncImmersiveMode?.()
        ;(host.isAwaitingFloorViewAdjust || (!host.isEditing && !host.isControlReady)) &&
          host.exitFocusMode({
            immediate: true,
          })
        host.syncMarkers()
        const adoptGeneration = ++host.animationFrameRequestId
        ;(host.isStagePresented ? Promise.resolve() : host.mountOptions.whenPresented())
          .then(() => {
            host.isControlBusy ||
              adoptGeneration !== host.animationFrameRequestId ||
              (host.isStagePresented || (host.activeCameraPose = host.mountOptions.cameraState()),
              (host.isStagePresented = true),
              host.syncAvailability(),
              host.resetViewMagnification?.(false),
              host.syncImmersiveMode?.(),
              host.renderMarkerPositions(true),
              host.noopStageCallback(),
              postHostMessage({
                type: 'presented',
                configId: data.configId,
                camera: host.transformFloorCamera(host.mountOptions.cameraState(), host.options.floorSelection, true),
                immersiveActive: host.immersiveActive === true,
                browsingView: host.browsingView === true,
              }))
          })
          .catch((adoptError: any) => {
            !host.isControlBusy &&
              adoptGeneration === host.animationFrameRequestId &&
              postHostMessage({
                type: 'error',
                message: adoptError.message || '户型画面准备失败，请重新载入。',
              })
          })
      } else {
        if (data.type === 'vacuum-room-result') {
          clearTimeout(host.vacuumOverlayByKey.get(data.id))
          host.vacuumOverlayByKey.delete(data.id)
          const roomResultMarkerElement = host.map.get(data.id)
          roomResultMarkerElement &&
            ((roomResultMarkerElement.disabled = false), (roomResultMarkerElement.title = data.error || ''))
          data.error && ((host.moduleEmptyElement.hidden = false), (host.moduleEmptyElement.textContent = data.error))
        } else {
          if (data.type === 'range-editor') {
            if (data.flush === true) {
              const rangeEditorFlushError =
                !host.canEditLightRange || !host.isRangeEditorOpen ? '请先打开照射范围编辑。' : ''
              rangeEditorFlushError || host.rangeEditorHandle.flush()
              postHostMessage({
                type: 'range-editor-state',
                active: host.isRangeEditorOpen,
                requestId: data.requestId,
                ...(rangeEditorFlushError
                  ? {
                      error: rangeEditorFlushError,
                    }
                  : {}),
              })
            } else {
              if (data.open === false) {
                host.isRangeEditorSuppressingClose = !!data.requestId
                try {
                  host.rangeEditorHandle?.close()
                } finally {
                  host.isRangeEditorSuppressingClose = false
                }
                data.requestId &&
                  postHostMessage({
                    type: 'range-editor-state',
                    active: false,
                    requestId: data.requestId,
                  })
              } else host.openRangeEditor(data.requestId, data.fixtureId)
            }
          } else {
            if (data.type === 'range-save-result') host.rangeEditorHandle?.setSaveStatus?.(data.error || '')
            else {
              if (
                data.type === 'screensaver-reveal' &&
                data.configId === host.lastAppliedConfigId &&
                host.isStagePresented &&
                host.isPresentedVisible &&
                !document.hidden &&
                !host.isEditing &&
                !host.isAwaitingFloorViewAdjust &&
                !host.isRangeEditorOpen &&
                !host.isControlBusy &&
                !host.hasIdleIconActivity &&
                !host.activePointerDrag &&
                !host.cameraMotionSnapshot &&
                !host.isPresencePressed &&
                !host.mountOptions.floorTransitionActive
              )
                host.mountOptions.revealAfterScreensaver?.()
              else if (data.type === 'activity-state') {
                host.hasPresentedOnce = true
                host.isStageVisible = data.visible === true
                host.isPresentedVisible =
                  data.presentedVisible === undefined ? host.isStageVisible : data.presentedVisible === true
                ;(!host.isStageVisible || !host.isPresentedVisible) &&
                  host.focusExitPointer &&
                  host.releaseFocusExit({
                    pointerId: host.focusExitPointer.pointerId,
                  })
                host.mountOptions.setPresentedVisible?.(host.isPresentedVisible)
                host.syncVacuumMap()
                host.isStageVisible || (host.hasIdleIconActivity = false)
                host.syncAvailability()
              } else {
                if (data.type === 'user-activity') {
                  host.hasIdleIconActivity = false
                  host.furthestFloorOrder = performance.now()
                  host.syncStageVisibility()
                  host.isPointerHeld = data.held === true
                  host.syncIdleHold()
                } else {
                  if (data.type === 'dismiss-focus') {
                    host.idleRotationControl.activity()
                    host.idleIconVisibilityControl.activity()
                    host.stopVacuumFollow(data.immediate !== true)
                    host.exitFocusMode({
                      immediate: data.immediate === true,
                    })
                  } else {
                    if (data.type === 'states') {
                      const haSourceChanged =
                        host.applyHaSource?.(data.haSource, data.haEpoch, data.patch !== true) === true
                      host.switchStatusSource?.(data.haSource)
                      host.updateVacuumHaSession?.(data.haSource, data.haEpoch)
                      const statesArePatch = data.patch === true && !haSourceChanged,
                        stateUpdatePlan = statesArePatch
                          ? host.stateUpdatePlanner.plan(host.options, data.states)
                          : null,
                        snapshotLightState = (patchedEntityId: any) =>
                          JSON.stringify([
                            host.resolveDeviceState(patchedEntityId),
                            host.readLightState(patchedEntityId),
                          ]),
                        lightOnlySnapshotMap = new Map(
                          (stateUpdatePlan?.lightOnlyIds || []).map((lightOnlyId: any) => [
                            lightOnlyId,
                            snapshotLightState(lightOnlyId),
                          ]),
                        )
                      host.deviceStates = statesArePatch
                        ? {
                            ...host.deviceStates,
                            ...(data.states || {}),
                          }
                        : data.states || {}
                      host.syncAirConditionerHistory(stateUpdatePlan)
                      host.observeStatusHistory?.(host.deviceStates, statesArePatch ? data.states || {} : null)
                      for (const patchedLightItem of host.options.lights || [])
                        (!statesArePatch || Object.hasOwn(data.states || {}, patchedLightItem.entityId)) &&
                          host.vector.reconcile(
                            patchedLightItem.entityId,
                            host.resolveDeviceState(patchedLightItem.entityId),
                          )
                      for (const [trackedLightId, previousLightSnapshot] of lightOnlySnapshotMap)
                        snapshotLightState(trackedLightId) === previousLightSnapshot &&
                          stateUpdatePlan!.changed.delete(trackedLightId)
                      ;(!stateUpdatePlan || stateUpdatePlan.changed.size) && host.syncMarkers(stateUpdatePlan)
                    } else {
                      if (data.type === 'number-formats') {
                        // HA 显示精度与弹窗目录上下文变化：只重算温湿度标签与当前聚焦项，避免整场重绘。
                        host.numberFormats = data.formats && typeof data.formats == 'object' ? data.formats : {}
                        host.popupCatalogSource = data.popupCatalogSource
                        host.popupDeviceNames =
                          data.popupDeviceNames && typeof data.popupDeviceNames == 'object' ? data.popupDeviceNames : {}
                        host.linkedDeviceNames =
                          data.linkedDeviceNames && typeof data.linkedDeviceNames == 'object'
                            ? data.linkedDeviceNames
                            : {}
                        host.syncMarkers()
                        host.updateDevicePanel?.()
                      } else if (data.type === 'status-history-states') {
                        // 同款：只把整份历史快照存下来并预热迟滞记忆，不改渲染结果、不主动重算（渲染仍读 `states`）。
                        const historySourceChanged =
                          host.applyHaSource?.(data.haSource, data.haEpoch, data.patch !== true) === true
                        host.switchStatusSource?.(data.haSource)
                        host.updateVacuumHaSession?.(data.haSource, data.haEpoch)
                        host.statusHistoryStates =
                          data.patch === true && !historySourceChanged
                            ? { ...(host.statusHistoryStates || host.deviceStates), ...(data.states || {}) }
                            : data.states || {}
                        host.seedStatusHistory()
                      } else if (data.type === 'status-history-invalidated') {
                        // 同款：直接转给 reader 清记忆，不立刻重算。
                        host.invalidateStatusHistory(data.entityIds, data.haSource)
                      } else if (data.type === 'control-result') {
                        const controlResultError =
                          data.cancelled === true ? '当前页面不可操作，指令已取消。' : data.error
                        host.mediaControlRequestsByRequestId.has(data.requestId)
                          ? host.settleMediaRequest(data.requestId, controlResultError)
                          : host.coverControlRequestsByRequestId.has(data.requestId)
                            ? host.failCoverRequest(
                                data.requestId,
                                controlResultError,
                                data.momentarySwitchId ?? data.result,
                              )
                            : host.pendingControlRequestsByRequestId.has(data.requestId)
                              ? host.settleClimateRequest(data.requestId, controlResultError)
                              : host.settleControlCommand(
                                  data.requestId,
                                  controlResultError || '',
                                  data.timedOut === true,
                                )
                      } else if (data.type === 'control-dispatched') {
                        const coverDispatchEntry = host.coverControlRequestsByRequestId.get(data.requestId),
                          coverDispatchCallback = coverDispatchEntry?.onDispatch
                        coverDispatchCallback &&
                          ((coverDispatchEntry.onDispatch = null),
                          (coverDispatchEntry.dispatched = true),
                          coverDispatchCallback())
                      } else {
                        if (data.type === 'editor-command' && host.isEditing)
                          try {
                            if (data.command === 'preview-lock-motion' || data.command === 'preview-window-motion') {
                              // 门与窗共用同一条「选中项预览」通道：`id` 自带 `lock:` / `window:` 前缀，命令只决定要校验哪一类。开窗器分支在编辑态由 `window-opener` 类别驱动。
                              const previewKind = data.command === 'preview-window-motion' ? 'window' : 'lock',
                                isWindowOpenerPreview =
                                  previewKind === 'window' && host.selectedSecurityKind === 'window-opener'
                              if (!isWindowOpenerPreview && host.selectedSecurityKind !== previewKind)
                                throw new Error('请先选择对应的门或窗扇。')
                              const previewMotionBindingItem = host.findBindingById(data.id)
                              if (
                                (isWindowOpenerPreview
                                  ? !previewMotionBindingItem?.windowOpener || previewMotionBindingItem.id !== data.id
                                  : previewMotionBindingItem?.deviceKind !== previewKind) ||
                                !previewMotionBindingItem.modelAvailable
                              )
                                throw new Error('请选择可用的门或窗扇模型。')
                              host.selectedLockEntry = {
                                id: data.id,
                                open: data.value !== 'closed',
                              }
                              host.wakeSceneBackground()
                              host.syncCameraInteraction()
                              return
                            } else {
                              if (data.command === 'presence-top-view') {
                                const { floorId: presenceFloorId, box: presenceViewBox } = data.value || {}
                                if (
                                  !presenceViewBox ||
                                  ![presenceViewBox.x, presenceViewBox.y, presenceViewBox.w, presenceViewBox.h].every(
                                    Number.isFinite,
                                  ) ||
                                  presenceViewBox.w <= 0 ||
                                  presenceViewBox.h <= 0
                                )
                                  throw new Error('顶视图范围无效。')
                                const presenceCenterPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x + presenceViewBox.w / 2,
                                    presenceViewBox.y + presenceViewBox.h / 2,
                                    0,
                                  ),
                                  presenceTopLeftPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x,
                                    presenceViewBox.y,
                                    0,
                                  ),
                                  presenceBottomRightPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x + presenceViewBox.w,
                                    presenceViewBox.y + presenceViewBox.h,
                                    0,
                                  )
                                if (!presenceCenterPoint || !presenceTopLeftPoint || !presenceBottomRightPoint)
                                  throw new Error('请选择有效楼层。')
                                const presenceFrameSize = Math.max(
                                  Math.abs(presenceBottomRightPoint.z - presenceTopLeftPoint.z),
                                  Math.abs(presenceBottomRightPoint.x - presenceTopLeftPoint.x) /
                                    (host.canvasElement.clientWidth / Math.max(1, host.canvasElement.clientHeight)),
                                )
                                host.exitFocusMode({
                                  immediate: true,
                                })
                                host.mountOptions.restoreCamera({
                                  mode: 'orthographic',
                                  view: 'top',
                                  topRotation: 0,
                                  position: [
                                    presenceCenterPoint.x,
                                    presenceCenterPoint.y + Math.max(20, presenceFrameSize * 2),
                                    presenceCenterPoint.z,
                                  ],
                                  target: presenceCenterPoint.toArray(),
                                  up: [0, 0, -1],
                                  zoom: 1,
                                  frameSize: presenceFrameSize,
                                })
                              } else {
                                if (data.command === 'presence-3d-view') {
                                  host.mountOptions.setCameraView?.('free')
                                  host.mountOptions.restoreCamera(
                                    host.options.camera ||
                                      host.mountOptions.floorDefaultCamera?.(host.selectedFloorId) ||
                                      host.activeCameraPose,
                                  )
                                } else {
                                  if (data.command === 'presence-preview-walk') {
                                    host.isPresencePressed = data.value === true
                                    host.syncPresenceScene()
                                  } else {
                                    if (data.command === 'presence-show-hit-range') {
                                      host.isPresenceEditing = data.value === true
                                      host.layoutPresenceHitBoxes(true)
                                    } else {
                                      if (data.command === 'edit-follow-camera') {
                                        const followMarkerItem = host.findBindingById(data.id)
                                        if (followMarkerItem?.deviceKind !== 'vacuum') throw new Error('请选择扫地机。')
                                        host.focusMarkerById(data.id, 'edit', true)
                                        // 与 `edit-light-camera` 同一条规则：会话没开成就不许把面板切到调整态。
                                        if (host.panelDisplayMode !== 'edit' || host.focusedItemId !== data.id)
                                          throw new Error('该设备还没同步到 3D 场景，请刷新预览后再调整视角。')
                                        const followCameraTarget =
                                          host.mountOptions.environmentModelPose(
                                            followMarkerItem.floorId,
                                            followMarkerItem.modelId,
                                          )?.center || host.mountOptions.cameraState().target
                                        host.startCameraMotion(
                                          followMarkerItem.followCamera ||
                                            vacuumBirdCamera(
                                              host.options.camera || host.mountOptions.cameraState(),
                                              followCameraTarget,
                                            ),
                                          false,
                                          true,
                                        )
                                      } else {
                                        if (data.command === 'edit-light-camera') {
                                          host.focusMarkerById(data.id, 'edit', true)
                                          // 聚焦没开成会话（条目还没同步进舞台 / 标记缺失）时不能静默成功：宿主会据此把面板切到「调整视角」，随后投影、焦段都会被编辑会话闸门拒绝，表现为「明明在调整，却提示请先进入视角调整」。这里直接报错，面板就会留在未调整态，错误也指向真正的下一步。
                                          if (host.panelDisplayMode !== 'edit' || host.focusedItemId !== data.id)
                                            throw new Error('该设备还没同步到 3D 场景，请刷新预览后再调整视角。')
                                        } else {
                                          if (data.command === 'preview-light-camera')
                                            host.focusMarkerById(data.id, 'preview')
                                          else {
                                            if (data.command === 'preview-device-panel') {
                                              host.focusMarkerById(data.id, 'panel')
                                              // 弹窗没落到面板态（条目未同步 / 模型缺失）时不能静默成功，否则点「在画布上拖拽调整」看起来毫无反应。
                                              if (host.panelDisplayMode !== 'panel' || host.focusedItemId !== data.id)
                                                throw new Error(
                                                  '该设备还没同步到 3D 场景，请刷新预览后再调整弹窗位置。',
                                                )
                                            } else {
                                              if (data.command === 'preview-light-effect') {
                                                if (
                                                  ![
                                                    'brightnessMin',
                                                    'brightnessMax',
                                                    'temperatureMin',
                                                    'temperatureMax',
                                                    'defaults',
                                                  ].includes(data.value)
                                                )
                                                  throw new Error('请选择要预览的效果。')
                                                if (!host.findBindingById(data.id)) throw new Error('灯光按钮已移除。')
                                                if (!host.findBindingById(data.id).entityId)
                                                  throw new Error('请先绑定实体，再预览灯光效果。')
                                                host.focusMarkerById(data.id, 'preview')
                                                host.lightEditPreview = {
                                                  id: data.id,
                                                  kind: data.value,
                                                }
                                                host.applyLightStates({
                                                  preview: true,
                                                })
                                                host.updateDevicePanel()
                                              } else {
                                                if (data.command === 'cancel-light-camera')
                                                  host.exitFocusMode({
                                                    immediate: true,
                                                  })
                                                else {
                                                  // 保存视角以「当前相机」为准，只要条目还在就允许落盘：聚焦可能因模型缺失/标记未命中等原因没能开启编辑会话，此时仍要保存，否则面板会停在「保存视角/取消调整」且毫无反馈。
                                                  if (!host.findBindingById(data.id))
                                                    throw new Error('找不到要保存视角的设备，请重新选择后再调整视角。')
                                                  // 投影 / 焦段只重投影当前相机，不依赖编辑会话：面板已经在调整态时（预览刚刷新、舞台会话丢失）也必须能生效，否则会和面板状态自相矛盾（「请先进入视角调整」）。
                                                  data.command === 'focus-projection' &&
                                                    host.mountOptions.setCameraProjection(data.value)
                                                  data.command === 'focus-focal-length' &&
                                                    host.mountOptions.setCameraFocalLength(data.value)
                                                }
                                              }
                                            }
                                          }
                                        }
                                      }
                                    }
                                  }
                                }
                              }
                            }
                            host.syncCameraInteraction()
                            const editCameraSnapshot = host.applyDefaultCamera()
                            postHostMessage({
                              type: 'edit',
                              action: 'focus-camera',
                              requestId: data.requestId,
                              id: data.id,
                              camera: editCameraSnapshot,
                            })
                            data.command === 'save-light-camera' &&
                              host.exitFocusMode({
                                immediate: true,
                              })
                          } catch (editorCommandError: any) {
                            postHostMessage({
                              type: 'edit',
                              action: 'focus-camera',
                              requestId: data.requestId,
                              error: editorCommandError.message,
                            })
                          }
                        else
                          data.type === 'editor-command' &&
                            host.isAwaitingFloorViewAdjust &&
                            (data.command === 'projection' && host.mountOptions.setCameraProjection(data.value),
                            data.command === 'focal-length' && host.mountOptions.setCameraFocalLength(data.value),
                            host.syncCameraInteraction(),
                            (data.command === 'save-camera' || data.requestId) &&
                              postHostMessage({
                                type: 'edit',
                                action: 'camera',
                                requestId: data.requestId,
                                camera: host.applyDefaultCamera(),
                              }))
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
