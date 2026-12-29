/** 启动期设备图层同步：首帧前把车 / 晾衣架 / 风扇 / 车影 / 车门开合按绑定 + 实体状态 memo 化同步一轮，并快照上下文（根 / revision / 配置 / 状态）跳过重复批次。从 `mountStage()` 闭包切出；快照缓存经访问器走宿主 `ctx.startupDeviceSyncSnapshot`。 */

import { syncUnderfloorHeatingVisibility } from '../../devices/climate/underfloor-heating-state'

/** 依赖袋（宿主 `mountStage` 作用域）：`mountOptions` / `deviceStateMemo` 是挂载期不变量；ctx 字段与宿主函数走 getter / 回调现取。 */
export interface StartupDeviceSyncDeps {
  mountOptions: any
  deviceStateMemo: any
  getStartupProgress: () => number
  getOptions: () => any
  getDeviceStates: () => any
  getIsEditing: () => boolean
  getStartupDeviceSyncSnapshot: () => any
  setStartupDeviceSyncSnapshot: (nextSnapshot: any) => void
  syncNasOverlay: () => void
  collectCoverBindings: () => any[]
  getCarCharging: () => any
  getAirerMotion: () => any
  getFanMotion: () => any
  getCarPresence: () => any
  getCarOpenings: () => any
  isReflectionVisible: (modelItem: any) => boolean
  stageModelIndex: any
}

/** 首帧前的设备图层同步：上下文快照未变时整体跳过；逐 sync 器按「绑定 + 实体状态」缓存。 */
export function syncStartupDeviceLayersCore(deps: StartupDeviceSyncDeps) {
  if (deps.getStartupProgress() > 0) return
  deps.syncNasOverlay()
  const mountOptions = deps.mountOptions,
    startupSyncRoot = mountOptions.modelRoot,
    startupSyncRevision = mountOptions.sceneRevision,
    environmentRevision = mountOptions.environmentRevision ?? startupSyncRevision,
    startupSyncDocument = mountOptions.document,
    deviceStates = deps.getDeviceStates(),
    hostOptions = deps.getOptions()
  ;(deps.getStartupDeviceSyncSnapshot()?.root === startupSyncRoot &&
    deps.getStartupDeviceSyncSnapshot().revision === startupSyncRevision &&
    deps.getStartupDeviceSyncSnapshot().environmentRevision === environmentRevision &&
    deps.getStartupDeviceSyncSnapshot().source === startupSyncDocument &&
    deps.getStartupDeviceSyncSnapshot().config === hostOptions &&
    deps.getStartupDeviceSyncSnapshot().states === deviceStates) ||
    // 启动阶段同样按壁挂炉制热状态同步地暖盘管显隐（`syncEnvironmentLayers` 在`startupProgress === 0` 时会提前返回）；编辑态保留楼层开关预览。
    (!deps.getIsEditing() &&
      syncUnderfloorHeatingVisibility({
        root: startupSyncRoot,
        environment: hostOptions.environment,
        states: deviceStates,
      }),
    // 逐 sync 器缓存「绑定 + 实体状态」：状态批次里只有别的实体变了不必重跑外观。context 带上根节点 / revision / 配置对象，重建后不会误用旧绑定。
    deps.deviceStateMemo.run(
      deps.getCarCharging(),
      [startupSyncRoot, environmentRevision, hostOptions],
      deviceStates,
      () => hostOptions.devices?.cars || [],
      (carBindings: any) =>
        deps.getCarCharging().sync({
          root: startupSyncRoot,
          revision: environmentRevision,
          retainedRoots: mountOptions.retainedModelRoots || [],
          bindings: carBindings,
          states: deviceStates,
        }),
    ),
    deps.deviceStateMemo.run(
      deps.getAirerMotion(),
      [startupSyncRoot, environmentRevision, hostOptions],
      deviceStates,
      () => deps.collectCoverBindings().filter((airerSyncBinding: any) => airerSyncBinding.airer),
      (airerBindings: any) =>
        deps.getAirerMotion().sync({
          root: startupSyncRoot,
          revision: environmentRevision,
          bindings: airerBindings,
          states: deviceStates,
          preparing: true,
        }),
    ),
    deps.deviceStateMemo.run(
      deps.getFanMotion(),
      [startupSyncRoot, environmentRevision, hostOptions],
      deviceStates,
      () => hostOptions.environment?.fans || [],
      (fanBindings: any) =>
        deps.getFanMotion().sync({
          root: startupSyncRoot,
          revision: environmentRevision,
          bindings: fanBindings,
          states: deviceStates,
        }),
    ),
    deps.deviceStateMemo.run(
      deps.getCarPresence(),
      [startupSyncRoot, environmentRevision, hostOptions],
      deviceStates,
      () => hostOptions.devices?.cars || [],
      (presenceBindings: any[]) =>
        deps.getCarPresence().sync({
          root: startupSyncRoot,
          retainedRoots: mountOptions.retainedModelRoots || [],
          revision: environmentRevision,
          sceneId: startupSyncDocument?.sceneId,
          bindings: presenceBindings,
          states: deviceStates,
          editing: !!deps.getIsEditing(),
          regionLighting: !!hostOptions?.regionLighting,
          canAnimate: (presenceBinding: any) =>
            deps.isReflectionVisible(deps.stageModelIndex.item(presenceBinding.floorId, presenceBinding.modelId)),
        }),
    ),
    deps.deviceStateMemo.run(
      deps.getCarOpenings(),
      [startupSyncRoot, environmentRevision, hostOptions],
      deviceStates,
      () => hostOptions.devices?.cars || [],
      (openingBindings: any[]) =>
        deps.getCarOpenings().sync({
          root: startupSyncRoot,
          retainedRoots: mountOptions.retainedModelRoots || [],
          revision: environmentRevision,
          sceneId: startupSyncDocument?.sceneId,
          bindings: openingBindings,
          states: deviceStates,
          editing: !!deps.getIsEditing(),
          regionLighting: !!hostOptions?.regionLighting,
          canAnimate: (openingBinding: any) =>
            deps.isReflectionVisible(deps.stageModelIndex.item(openingBinding.floorId, openingBinding.modelId)),
        }),
    ),
    deps.setStartupDeviceSyncSnapshot({
      root: startupSyncRoot,
      revision: startupSyncRevision,
      environmentRevision: environmentRevision,
      source: startupSyncDocument,
      config: hostOptions,
      states: deviceStates,
    }))
}
