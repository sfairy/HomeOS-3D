/**
 * 舞台窗扇 / 门锁动效的输入计划构造（从 `stage.ts` 的 `mountStage` 闭包拆出）。
 *
 * 两份缓存仍按编辑器实例生命周期存活；ctx / mountOptions / stageModelIndex 通过 getter 惰性读取。
 */
import { coverState } from '../../devices/cover/cover'
import { createWindowOpenerResolver, windowContacts } from '../../devices/window/window'

const EMPTY_STAGE_BINDINGS: any[] = []

export interface StageMotionInputDeps {
  getCtx: () => any
  getMountOptions: () => any
  getStageModelIndex: () => any
  computeCoverKey: (binding: any) => any
  coverFeedback: any
  windowOpenerResolver: ReturnType<typeof createWindowOpenerResolver>
  windowOpenerPreviews: Map<string, any>
  windowOpeners: () => any[]
}

export function createStageMotionInputs(deps: StageMotionInputDeps) {
  const {
    getCtx,
    getMountOptions,
    getStageModelIndex,
    computeCoverKey,
    coverFeedback,
    windowOpenerResolver,
    windowOpenerPreviews,
    windowOpeners,
  } = deps

  /** 窗扇动效的输入：窗磁（布尔）与开窗器（百分比）合并成绑定表；开窗器命中的窗磁要从表里摘掉。 */
  type WindowMotionInputPlan = {
    bindings: any[]
    states: Record<string, any>
    scope?: any
    animateInitial?: boolean
  }
  let windowMotionInputCache: {
    isEditing: boolean
    securityWindows: any[]
    configuredOpeners: any[]
    sceneId: any
    sceneRevision: any
    selectedSecurityKind: any
    selectedWindowId: string | null
    selectedWindowOpen: boolean | null
    deviceStates: any
    coverRevision: number
    plan: WindowMotionInputPlan
  } | null = null
  function buildWindowMotionInput() {
    const securityWindows = getCtx().options.security?.windows || EMPTY_STAGE_BINDINGS,
      configuredOpeners = getCtx().options.environment?.windowOpeners || EMPTY_STAGE_BINDINGS,
      sceneId = getMountOptions().document?.sceneId,
      sceneRevision = getMountOptions().sceneRevision,
      isEditing = getCtx().isEditing === true,
      selectedSecurityKind = isEditing ? getCtx().selectedSecurityKind : null,
      selectedWindowPreview = isEditing ? getCtx().selectedLockEntry : null,
      selectedWindowId =
        isEditing && selectedSecurityKind === 'window' && selectedWindowPreview?.id
          ? String(selectedWindowPreview.id)
          : null,
      selectedWindowOpen = selectedWindowId !== null ? selectedWindowPreview?.open === true : null,
      deviceStates = getCtx().deviceStates,
      usesOpeners = !isEditing && configuredOpeners.length > 0,
      coverRevision = usesOpeners ? coverFeedback.revision : 0,
      cache = windowMotionInputCache
    if (
      cache &&
      cache.isEditing === isEditing &&
      cache.securityWindows === securityWindows &&
      cache.configuredOpeners === configuredOpeners &&
      cache.sceneId === sceneId &&
      cache.sceneRevision === sceneRevision &&
      cache.selectedSecurityKind === selectedSecurityKind &&
      cache.selectedWindowId === selectedWindowId &&
      cache.selectedWindowOpen === selectedWindowOpen &&
      cache.coverRevision === coverRevision
    ) {
      if (isEditing) return cache.plan
      if (!usesOpeners) {
        if (cache.plan.states !== deviceStates) cache.plan.states = deviceStates
        cache.deviceStates = deviceStates
        return cache.plan
      }
      if (cache.deviceStates === deviceStates) return cache.plan
    }
    // 配置态只预览「当前选中的那一扇」：把它的窗磁换成临时实体，按开/关铺一帧目标值。上游 `_0x4bda73('window')` 同口径，其余窗扇保持几何默认开度。
    if (isEditing) {
      windowOpenerResolver.begin(sceneId, [])
      windowOpenerPreviews.clear()
      let plan: WindowMotionInputPlan
      if (!selectedWindowId || !selectedWindowId.startsWith('window:'))
        plan = { bindings: [] as any[], states: {} as Record<string, any> }
      else {
        const selectedWindowBinding = securityWindows.find(
          (securityWindowItem: any) => securityWindowItem.id === selectedWindowId.slice('window:'.length),
        )
        if (!selectedWindowBinding) plan = { bindings: [] as any[], states: {} as Record<string, any> }
        else {
          const previewWindowEntityId = selectedWindowBinding.doorEntityId || '__hb_window_motion_preview__'
          plan = {
            bindings: [
              {
                ...selectedWindowBinding,
                doorSource: 'sensor',
                doorEntityId: previewWindowEntityId,
              },
            ],
            states: {
              [previewWindowEntityId]: {
                state: selectedWindowOpen ? 'open' : 'closed',
                available: true,
              },
            },
            animateInitial: true,
            scope: sceneId,
          }
        }
      }
      windowMotionInputCache = {
        isEditing,
        securityWindows,
        configuredOpeners,
        sceneId,
        sceneRevision,
        selectedSecurityKind,
        selectedWindowId,
        selectedWindowOpen,
        deviceStates,
        coverRevision,
        plan,
      }
      return plan
    }
    if (!configuredOpeners.length) {
      windowOpenerResolver.begin(sceneId, [])
      windowOpenerPreviews.clear()
      const plan: WindowMotionInputPlan = {
        bindings: securityWindows,
        states: deviceStates,
        scope: sceneId,
      }
      windowMotionInputCache = {
        isEditing,
        securityWindows,
        configuredOpeners,
        sceneId,
        sceneRevision,
        selectedSecurityKind,
        selectedWindowId,
        selectedWindowOpen,
        deviceStates,
        coverRevision,
        plan,
      }
      return plan
    }
    const openers = windowOpeners().filter(
      (openerEntry: any) => openerEntry.windowOpener && openerEntry.entityId && openerEntry.modelAvailable,
    )
    windowOpenerResolver.begin(
      sceneId,
      openers.map((openerEntry: any) => openerEntry.id),
    )
    windowOpenerPreviews.clear()
    const contactBindingSet = new Set<any>(),
      windowBindings: any[] = []
    for (const opener of openers) {
      const contacts = windowContacts(
          opener,
          securityWindows,
          getStageModelIndex().window(opener.floorId, opener.modelId),
        ),
        openerCoverState = coverState(opener.entityId, (deviceStates as any)[opener.entityId], {
          coverKind: 'window-opener',
        }),
        openerPreviewState =
          coverFeedback.read(computeCoverKey(opener), {
            position: openerCoverState.position,
            moving: false,
            preview: false,
          }) || {},
        resolved = windowOpenerResolver.resolve(opener, contacts, deviceStates, openerCoverState, openerPreviewState)
      contacts.forEach((contact) => contactBindingSet.add(contact))
      windowOpenerPreviews.set(opener.modelId + ':' + opener.floorId, resolved)
      windowBindings.push({
        ...opener,
        doorEntityId: opener.entityId,
        openingPosition: resolved.position,
        directPosition: resolved.direct,
        poseMoving: resolved.moving,
        duration: contacts[0]?.duration ?? 0.7,
      })
    }
    const plan: WindowMotionInputPlan = {
      bindings: [
        ...securityWindows.filter((securityWindow: any) => !contactBindingSet.has(securityWindow)),
        ...windowBindings,
      ],
      states: deviceStates,
      scope: sceneId,
    }
    windowMotionInputCache = {
      isEditing,
      securityWindows,
      configuredOpeners,
      sceneId,
      sceneRevision,
      selectedSecurityKind,
      selectedWindowId,
      selectedWindowOpen,
      deviceStates,
      coverRevision,
      plan,
    }
    return plan
  }

  let lockMotionInputCache: {
    isEditing: boolean
    hasSelectedLockEntry: boolean
    selectedSecurityKind: any
    selectedLockId: string | null
    selectedLockOpen: boolean | null
    lockBindingList: any[]
    doorOpenerList: any[]
    deviceStates: any
    plan: { bindings: any[]; states: Record<string, any> }
  } | null = null
  function buildLockMotionInput() {
    const lockBindingList = getCtx().options.security?.locks || EMPTY_STAGE_BINDINGS,
      doorOpenerList = getCtx().options.environment?.doorOpeners || EMPTY_STAGE_BINDINGS,
      isEditing = getCtx().isEditing === true,
      hasSelectedLockEntry = !!getCtx().selectedLockEntry,
      selectedSecurityKind = isEditing ? getCtx().selectedSecurityKind : null,
      selectedLockEntry = isEditing && selectedSecurityKind === 'lock' ? getCtx().selectedLockEntry : null,
      selectedLockId = selectedLockEntry?.id ? String(selectedLockEntry.id) : null,
      selectedLockOpen = selectedLockId !== null ? selectedLockEntry?.open === true : null,
      deviceStates = getCtx().deviceStates,
      overridesStates = selectedLockId !== null,
      cache = lockMotionInputCache
    if (
      cache &&
      cache.isEditing === isEditing &&
      cache.hasSelectedLockEntry === hasSelectedLockEntry &&
      cache.selectedSecurityKind === selectedSecurityKind &&
      cache.selectedLockId === selectedLockId &&
      cache.selectedLockOpen === selectedLockOpen &&
      cache.lockBindingList === lockBindingList &&
      cache.doorOpenerList === doorOpenerList
    ) {
      if (!overridesStates) {
        if (cache.plan.states !== deviceStates) cache.plan.states = deviceStates
        cache.deviceStates = deviceStates
        return cache.plan
      }
      if (cache.deviceStates === deviceStates) return cache.plan
    }
    const doorKey = (floorId: unknown, modelId: unknown) => JSON.stringify([floorId || '', modelId || ''])
    if (isEditing && !hasSelectedLockEntry) {
      const plan = { bindings: EMPTY_STAGE_BINDINGS, states: {} as Record<string, any> }
      lockMotionInputCache = {
        isEditing,
        hasSelectedLockEntry,
        selectedSecurityKind,
        selectedLockId,
        selectedLockOpen,
        lockBindingList,
        doorOpenerList,
        deviceStates,
        plan,
      }
      return plan
    }
    const openerByDoorKey = new Map<string, any>()
    for (const doorOpenerEntry of doorOpenerList)
      openerByDoorKey.set(doorKey(doorOpenerEntry.floorId, doorOpenerEntry.modelId), doorOpenerEntry)
    /** 门锁绑定挂上同扇开门器；仅有开门器没有门磁的门也要进动画列表。 */
    const withDoorOpeners = (bindings: any[]) => {
      const coveredDoorKeys = new Set<string>(),
        enriched = bindings.map((lockBinding: any) => {
          const key = doorKey(lockBinding.floorId, lockBinding.modelId)
          coveredDoorKeys.add(key)
          return {
            ...lockBinding,
            doorOpener: openerByDoorKey.get(key) || null,
          }
        })
      for (const doorOpenerEntry of doorOpenerList) {
        const key = doorKey(doorOpenerEntry.floorId, doorOpenerEntry.modelId)
        if (coveredDoorKeys.has(key)) continue
        coveredDoorKeys.add(key)
        enriched.push({
          id: doorOpenerEntry.id,
          floorId: doorOpenerEntry.floorId,
          modelId: doorOpenerEntry.modelId,
          motionSource: doorOpenerEntry.motionSource,
          openPercent: doorOpenerEntry.openPercent,
          duration: doorOpenerEntry.travelSeconds ? Math.max(0.2, Number(doorOpenerEntry.travelSeconds) || 0.7) : 0.7,
          doorOpener: doorOpenerEntry,
        })
      }
      return enriched
    }
    let plan: { bindings: any[]; states: Record<string, any> }
    if (!isEditing || selectedSecurityKind !== 'lock' || !selectedLockId) {
      plan = {
        bindings: withDoorOpeners(lockBindingList),
        states: deviceStates,
      }
    } else {
      const replace = selectedLockId.replace(/^lock:/, ''),
        selectedLockBinding = lockBindingList.find((matchedLock: any) => matchedLock.id === replace)
      if (!selectedLockBinding)
        plan = {
          bindings: withDoorOpeners(lockBindingList),
          states: deviceStates,
        }
      else {
        const lockPreviewEntityId = selectedLockBinding.doorEntityId || '__hb_lock_motion_preview__',
          lockPreviewEntry = {
            ...selectedLockBinding,
            doorEntityId: lockPreviewEntityId,
          }
        plan = {
          bindings: withDoorOpeners(
            lockBindingList.map((lockPreviewBinding: any) =>
              lockPreviewBinding === selectedLockBinding ? lockPreviewEntry : lockPreviewBinding,
            ),
          ),
          states: {
            ...deviceStates,
            [lockPreviewEntityId]: {
              state: selectedLockOpen ? 'open' : 'closed',
              available: true,
            },
          },
        }
      }
    }
    lockMotionInputCache = {
      isEditing,
      hasSelectedLockEntry,
      selectedSecurityKind,
      selectedLockId,
      selectedLockOpen,
      lockBindingList,
      doorOpenerList,
      deviceStates,
      plan,
    }
    return plan
  }

  return { buildWindowMotionInput, buildLockMotionInput }
}
