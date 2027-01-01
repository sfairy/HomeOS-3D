/** 窗帘运动重建（舞台侧）：按当前配置/设备态重算窗帘轨道与同步快照。从 `runtime/core/stage.ts` 的 `mountStage()` 闭包切出，依赖袋 `StageCurtainMotionDeps`。 */

import { coverState } from '../../devices/cover/cover'

/** 依赖袋（宿主 `bootEditor` 作用域）：**每次调用现取**的普通对象，等价于闭包读值。本族切片只读不写（外层写入 0），所以不需要 getter / state 袋；宿主侧每个函数一个同名薄转发器，调用点零改写（函数声明保持提升语义）。 */
interface StageCurtainMotionDeps {
  mountOptions: any
  curtainSyncSnapshot: any
  options: any
  deviceStates: any
  editing: any
  syncCoverIconStates: any
  collectCoverBindings: any
  collectPreviewCovers: any
  trackedCoverBindings: any
  list: any
  curtainMotion: any
  coverFeedback: any
  computeCoverKey: any
  dreamTiltFeedback: any
  tiltPreviewByCoverKey: any
  pruneTiltPreviews: any
  startupProgress: any
  nextCoverFeedbackDelay: any
}

export function rebuildCurtainMotionCore(deps: StageCurtainMotionDeps) {
  const modelRoot = deps.mountOptions.modelRoot,
    sceneRevision = deps.mountOptions.sceneRevision,
    mountedDocument = deps.mountOptions.document
  // 快路径每帧都会走到：配置/设备态对象未变时没有任何图标状态或绑定变化，直接返回，
  // 不再逐帧重跑 syncCoverIconStates（反馈变化由 tick 路径触发，控制/预览路径也会显式调用）。
  // 编辑态会影响分组成员的 is-offline 类，必须进入签名，否则进出编辑态图标状态不会刷新。
  if (
    deps.curtainSyncSnapshot?.config === deps.options &&
    deps.curtainSyncSnapshot.states === deps.deviceStates &&
    deps.curtainSyncSnapshot.editing === deps.editing &&
    deps.curtainSyncSnapshot.root === modelRoot &&
    deps.curtainSyncSnapshot.revision === sceneRevision &&
    deps.curtainSyncSnapshot.source === mountedDocument
  )
    return
  deps.curtainSyncSnapshot = {
    config: deps.options,
    states: deps.deviceStates,
    editing: deps.editing,
    root: modelRoot,
    revision: sceneRevision,
    source: mountedDocument,
  }
  const coverBindings = [...deps.collectCoverBindings(), ...deps.collectPreviewCovers()],
    curtainBindings = coverBindings.filter(
      (curtainBinding) => !curtainBinding.airer && !curtainBinding.windowOpener && !curtainBinding.doorOpener,
    )
  ;(deps.trackedCoverBindings = coverBindings),
    (deps.list = [...new Set(coverBindings.map((coverBinding) => coverBinding.floorId).filter(Boolean))]),
    deps.curtainMotion.setBindings(modelRoot, curtainBindings, sceneRevision)
  // 首次加载 / 配置切换 / 绑定重建后立即用设备当前状态重放帘布开度，不依赖反馈回调首次触发，避免首帧停在预览位置。
  for (const curtainBinding of curtainBindings) {
    const initialCoverSnapshot = coverState(
      curtainBinding.entityId,
      deps.deviceStates[curtainBinding.entityId],
      curtainBinding,
    )
    deps.curtainMotion.setState(curtainBinding.id, initialCoverSnapshot, { immediate: true })
  }
  deps.coverFeedback.retain(coverBindings.map(deps.computeCoverKey))
  const dreamCoverKeys = coverBindings
    .filter((dreamBinding) => dreamBinding.coverKind === 'dream')
    .map(deps.computeCoverKey)
  deps.dreamTiltFeedback.retain(dreamCoverKeys)
  for (const staleCoverKey of deps.tiltPreviewByCoverKey.keys())
    dreamCoverKeys.includes(staleCoverKey) || deps.tiltPreviewByCoverKey.delete(staleCoverKey)
  for (const coverBindingForSync of coverBindings) {
    const coverStateSnapshot = coverState(
      coverBindingForSync.entityId,
      deps.deviceStates[coverBindingForSync.entityId],
      coverBindingForSync,
    )
    coverBindingForSync.coverKind === 'dream' &&
      deps.dreamTiltFeedback.sync(deps.computeCoverKey(coverBindingForSync), {
        ...coverStateSnapshot,
        dream: false,
        overallFeedbackAvailable: true,
        axis: 'blade',
        state: 'open',
        position: coverStateSnapshot.tiltPosition,
        opening: false,
        closing: false,
        moving: false,
      }),
      deps.coverFeedback.sync(deps.computeCoverKey(coverBindingForSync), coverStateSnapshot)
  }
  deps.pruneTiltPreviews(),
    deps.syncCoverIconStates(),
    deps.mountOptions.curtainFrame?.({
      key: deps.curtainMotion.poseKey(),
      structure: deps.curtainMotion.structureKey(),
      poseEntries: deps.curtainMotion.poseEntries?.(),
      structureEntries: deps.curtainMotion.structureEntries?.(),
      floorIds: deps.list,
      hasLocalShadow: deps.curtainMotion.hasLocalShadow,
      moving: deps.startupProgress > 0 && (deps.curtainMotion.isMoving() || deps.nextCoverFeedbackDelay() <= 1000 / 30),
    })
}
