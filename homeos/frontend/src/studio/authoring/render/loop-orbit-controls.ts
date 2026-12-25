/** 渲染循环切片：轨道控制器安装与相机目标/总览包围盒计算（从 render.ts 拆出，行为不变）。 */

import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { finite } from '../loaders/normalization'
import { sceneModelOrigin } from '../plan/courtyard-geometry'
import { MAX_CAMERA_POLAR_ANGLE, constrainCameraPosition } from '../scene/camera-constraints'
import type { StudioAppContext } from '../app/app-context'
import type { StudioRenderContext } from '../app/app-resources'

export function createOrbitControlsSlice(params: {
  appCtx: StudioAppContext
  ctx: StudioRenderContext
  retainedLayerKeySet: Set<string>
  getPreviewFloorMode: () => any
  computeSceneBounds: (boundsOptions?: any) => any
  computeCourtyardBounds: (boundsOptions?: any) => any
  planToWorldPoint: (calibrationFloor?: any, planPoint?: any) => any
  scheduleControlsRestore: () => void
  areLightsEnabled: () => boolean
  resetLightEffectStates: () => any
  sampleLightTransitions: (nowMs: number) => void
  setupSceneShadows: (sceneRoot: any, options?: any) => void
  controlsRestoreOptions: any
  cameraSettings: () => any
  applyOrbitControlSettings: () => void
  getCameraView: () => any
}) {
  const {
    appCtx,
    ctx,
    retainedLayerKeySet,
    getPreviewFloorMode,
    computeSceneBounds,
    computeCourtyardBounds,
    planToWorldPoint,
    scheduleControlsRestore,
    areLightsEnabled,
    resetLightEffectStates,
    sampleLightTransitions,
    setupSceneShadows,
    controlsRestoreOptions,
    cameraSettings,
    getCameraView,
    applyOrbitControlSettings,
  } = params
  function planToWorldForFloor(
    runStudioRenderLoopTargetFloorId: any,
    targetPlanX: any,
    targetPlanY: any,
    floorElevation = 0.1,
  ) {
    const targetFloorRecord = appCtx.studioProject.floors.find(
      (matchingFloor: any) => matchingFloor.id === runStudioRenderLoopTargetFloorId,
    )
    if (!targetFloorRecord) return null
    const floorElevationFloorPixelsPerMeter = targetFloorRecord.scene.calibration?.pixelsPerMeter || 1
    if (getPreviewFloorMode() === 'all') {
      const sortedFloors = [...appCtx.studioProject.floors].sort(
          (firstElevationFloor, secondElevationFloor) => firstElevationFloor.elevation - secondElevationFloor.elevation,
        ),
        stackedFloorWorldPoint = planToWorldPoint(targetFloorRecord, {
          x: targetPlanX,
          y: targetPlanY,
        })
      return new THREE.Vector3(
        stackedFloorWorldPoint.x,
        sortedFloors.indexOf(targetFloorRecord) * appCtx.studioProject.previewFloorGap + floorElevation,
        stackedFloorWorldPoint.z,
      )
    }
    const floorElevationFloorModelOrigin = sceneModelOrigin(targetFloorRecord.scene, targetFloorRecord)
    return new THREE.Vector3(
      (targetPlanX - floorElevationFloorModelOrigin.x) / floorElevationFloorPixelsPerMeter,
      floorElevation,
      (targetPlanY - floorElevationFloorModelOrigin.y) / floorElevationFloorPixelsPerMeter,
    )
  }
  function cameraTargetForFloor(lookupFloorId: any) {
    if (!appCtx.studioProject.floors.some((presentFloor: any) => presentFloor.id === lookupFloorId)) return null
    const targetFloorPpm =
        appCtx.studioProject.floors.find((targetFloorEntry: any) => targetFloorEntry.id === lookupFloorId)?.scene
          .calibration?.pixelsPerMeter || 1,
      floorTargetPoint = planToWorldForFloor(lookupFloorId, 0, 0, 0)!
    return new THREE.Matrix4()
      .makeBasis(
        planToWorldForFloor(lookupFloorId, targetFloorPpm, 0, 0)!.sub(floorTargetPoint),
        new THREE.Vector3(0, 1, 0),
        planToWorldForFloor(lookupFloorId, 0, targetFloorPpm, 0)!.sub(floorTargetPoint),
      )
      .setPosition(floorTargetPoint)
  }
  function computeOverviewBox() {
    const courtyardBounds = computeCourtyardBounds({
      physicalStack: appCtx.studioProject.uniformOverviewStack === true,
    })
    if (courtyardBounds) return courtyardBounds.getCenter(new THREE.Vector3())
    const isOverviewAllFloorsView = getPreviewFloorMode() === 'all'
    if (isOverviewAllFloorsView && appCtx.studioProject.floors.length < 2) return null
    const overviewStackFloors = isOverviewAllFloorsView
        ? appCtx.studioProject.floors
        : appCtx.studioProject.floors.filter((includedFloor: any) => includedFloor.id === appCtx.activeFloorId),
      computeOverviewBoxOverviewBoundsBox = new THREE.Box3()
    let maxFloorElevation = 0
    for (const computeOverviewBoxOverviewFloor of overviewStackFloors)
      for (const overviewWall of computeOverviewBoxOverviewFloor.scene.walls || []) {
        for (const wallPlanPoint of [overviewWall.start, overviewWall.end]) {
          if (!wallPlanPoint || !Number.isFinite(wallPlanPoint.x) || !Number.isFinite(wallPlanPoint.y)) continue
          const wallWorldPoint = isOverviewAllFloorsView
            ? planToWorldPoint(computeOverviewBoxOverviewFloor, wallPlanPoint)
            : {
                x: wallPlanPoint.x,
                z: wallPlanPoint.y,
              }
          computeOverviewBoxOverviewBoundsBox.expandByPoint(new THREE.Vector3(wallWorldPoint.x, 0, wallWorldPoint.z))
        }
        maxFloorElevation = Math.max(
          maxFloorElevation,
          finite(overviewWall.height, computeOverviewBoxOverviewFloor.scene.settings?.wallHeight || 2.8),
        )
      }
    if (computeOverviewBoxOverviewBoundsBox.isEmpty()) return null
    const center = computeOverviewBoxOverviewBoundsBox.getCenter(new THREE.Vector3())
    if (isOverviewAllFloorsView) {
      const floorElevations = overviewStackFloors.map((stackFloor: any) => stackFloor.elevation),
        overviewStackGap =
          appCtx.studioProject.uniformOverviewStack === true
            ? Math.max(...floorElevations) - Math.min(...floorElevations)
            : (appCtx.studioProject.floors.length - 1) * appCtx.studioProject.previewFloorGap
      return ((center.y = overviewStackGap / 2 + maxFloorElevation / 2), center)
    }
    return planToWorldForFloor(appCtx.activeFloorId, center.x, center.z, maxFloorElevation / 2)
  }
  function computeCameraTarget(targetVector: any) {
    const targetScopeKey = getPreviewFloorMode() === 'all' ? 'all' : appCtx.activeFloorId
    if (
      ctx.renderRootRef !== appCtx.sceneRootNode ||
      ctx.renderKeyRef !== appCtx.sceneRevisionCount ||
      ctx.renderViewRef !== targetScopeKey
    ) {
      const floorOverviewBox = computeOverviewBox(),
        computedSceneBounds = floorOverviewBox
          ? null
          : computeSceneBounds({
              excludeModelLayers: retainedLayerKeySet,
            })
      ctx.renderRootRef = appCtx.sceneRootNode
      ctx.renderKeyRef = appCtx.sceneRevisionCount
      ctx.renderViewRef = targetScopeKey
      ctx.viewportBaseCamera =
        floorOverviewBox || (computedSceneBounds.isEmpty() ? null : computedSceneBounds.getCenter(new THREE.Vector3()))
    }
    return (ctx.viewportBaseCamera || targetVector).clone()
  }
  function configureOrbitControls() {
    if (
      (ctx.orbitTargetVector || (ctx.orbitTargetVector = computeCameraTarget(appCtx.orbitControls.target)),
      ctx.orbitTargetAnchor === appCtx.orbitControls)
    )
      return
    const configureOrbitControlsOrbitControls = appCtx.orbitControls,
      activeCamera = appCtx.threeCamera,
      boundControlsUpdate = configureOrbitControlsOrbitControls.update.bind(configureOrbitControlsOrbitControls)
    ctx.orbitTargetAnchor = configureOrbitControlsOrbitControls
    const [orbitFrom, orbitDelta] = [new THREE.Quaternion(), new THREE.Quaternion()],
      [orbitOffset, orbitShift] = [new THREE.Vector3(), new THREE.Vector3()]
    let cachedOrbitShiftPivot: any = null,
      cachedOrbitShiftProject: any = null,
      cachedOrbitShiftScope: any = null,
      cachedOrbitShiftFloorGap: any = null,
      cachedOrbitShiftRuntimeSettings: any = null,
      cachedOrbitShiftOverview: any = null
    const panCameraForward = () => {
        if (
          !ctx.isPerspectiveCameraMode ||
          !activeCamera.isPerspectiveCamera ||
          !ctx.cameraForwardVector ||
          ctx.isSnapshotMode
        )
          return
        const cameraToTargetDirection = configureOrbitControlsOrbitControls.target
            .clone()
            .sub(activeCamera.position)
            .normalize(),
          dot = ctx.cameraForwardVector.clone().sub(activeCamera.position).dot(cameraToTargetDirection)
        !Number.isFinite(dot) ||
          dot <= configureOrbitControlsOrbitControls.minDistance ||
          configureOrbitControlsOrbitControls.target
            .copy(activeCamera.position)
            .addScaledVector(cameraToTargetDirection, dot)
      },
      boundControlsPan = configureOrbitControlsOrbitControls._pan.bind(configureOrbitControlsOrbitControls)
    configureOrbitControlsOrbitControls._pan = (panDeltaX: any, panDeltaY: any) => {
      panCameraForward()
      const zoom = ctx.isPerspectiveCameraMode && activeCamera.isPerspectiveCamera ? activeCamera.zoom : 1
      return boundControlsPan(panDeltaX / zoom, panDeltaY / zoom)
    }
    for (const dollyMethodName of ['_dollyIn', '_dollyOut']) {
      const boundControlsDolly = configureOrbitControlsOrbitControls[dollyMethodName].bind(
        configureOrbitControlsOrbitControls,
      )
      configureOrbitControlsOrbitControls[dollyMethodName] = (dollyDelta: any) => (
        panCameraForward(), boundControlsDolly(dollyDelta)
      )
    }
    const queueControlsRestore = () => {
      appCtx.prewarmState === controlsRestoreOptions &&
        (ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle),
        (ctx.overviewTimeoutHandle = null),
        ctx.isViewTransitioning || (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
    }
    configureOrbitControlsOrbitControls.addEventListener('start', () => {
      ctx.isSnapshotMode || (ctx.isViewTransitioning = true)
    })
    configureOrbitControlsOrbitControls.addEventListener('change', () => {
      ctx.isSnapshotMode ||
        (ctx.isViewTransitioning &&
          areLightsEnabled() &&
          appCtx.prewarmState !== controlsRestoreOptions &&
          (resetLightEffectStates(),
          sampleLightTransitions(performance.now()),
          setupSceneShadows(appCtx.sceneRootNode, {
            rebuildAtlas: false,
          })),
        queueControlsRestore())
    })
    configureOrbitControlsOrbitControls.addEventListener('end', () => {
      ctx.isSnapshotMode || ((ctx.isViewTransitioning = false), queueControlsRestore())
    })
    let orbitEnabledState = configureOrbitControlsOrbitControls.enabled
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enabled', {
      configurable: true,
      get: () => ctx.isOrbitEnabled && !ctx.isSnapshotMode && orbitEnabledState,
      set: (controlsSetState) => {
        orbitEnabledState = controlsSetState === true
      },
    })
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enableRotate', {
      configurable: true,
      get: () => true,
      set() {},
    })
    configureOrbitControlsOrbitControls.update = (controlsDeltaTime: any) => {
      if (
        ctx.isSnapshotMode ||
        configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
        activeCamera !== appCtx.threeCamera
      )
        return false
      ctx.orbitTargetVector || (ctx.orbitTargetVector = computeCameraTarget(configureOrbitControlsOrbitControls.target))
      const orbitQuaternionBefore = orbitFrom.copy(activeCamera.quaternion)
      if (
        getCameraView() === 'top' &&
        (configureOrbitControlsOrbitControls._sphericalDelta.theta ||
          configureOrbitControlsOrbitControls._sphericalDelta.phi)
      ) {
        const cameraTargetOffset = activeCamera.position.clone().sub(configureOrbitControlsOrbitControls.target),
          targetDistance = Math.max(cameraTargetOffset.length(), 0.001)
        if (
          Math.hypot(cameraTargetOffset.x, cameraTargetOffset.z) < targetDistance * 0.00001 &&
          cameraTargetOffset.y > 0
        ) {
          const quaternion = new THREE.Vector3(0, 1, 0).applyQuaternion(activeCamera.quaternion)
          ;(quaternion.y = 0),
            quaternion.normalize(),
            cameraTargetOffset.set(
              -quaternion.x * targetDistance * 0.000001,
              targetDistance,
              -quaternion.z * targetDistance * 0.000001,
            ),
            activeCamera.position.copy(configureOrbitControlsOrbitControls.target).add(cameraTargetOffset)
        }
        activeCamera.up.set(0, 1, 0),
          configureOrbitControlsOrbitControls._quat.identity(),
          configureOrbitControlsOrbitControls._quatInverse.identity(),
          configureOrbitControlsOrbitControls._spherical.setFromVector3(cameraTargetOffset),
          (configureOrbitControlsOrbitControls.minPolarAngle = 0),
          (configureOrbitControlsOrbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE),
          (configureOrbitControlsOrbitControls.minAzimuthAngle = -Infinity),
          (configureOrbitControlsOrbitControls.maxAzimuthAngle = Infinity),
          (cameraSettings().cameraView = 'free'),
          (activeCamera.userData.cameraView = 'free'),
          applyOrbitControlSettings()
      }
      const controlsUpdate = boundControlsUpdate(controlsDeltaTime)
      if (
        ctx.isSnapshotMode ||
        configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
        activeCamera !== appCtx.threeCamera
      )
        return controlsUpdate
      if (ctx.isOrbitEnabled && orbitQuaternionBefore.angleTo(activeCamera.quaternion) > 1e-7) {
        const orbitShiftScope = getPreviewFloorMode(),
          orbitShiftFloorGap = appCtx.pendingRuntimeSettings
            ? appCtx.studioProject?.exportFloorGap
            : appCtx.studioProject?.previewFloorGap,
          isOverviewOrbitShift = !!(
            appCtx.pendingRuntimeSettings &&
            orbitShiftScope === 'all' &&
            appCtx.studioProject?.uniformOverviewStack
          )
        if (
          !cachedOrbitShiftPivot ||
          cachedOrbitShiftProject !== appCtx.studioProject ||
          cachedOrbitShiftScope !== orbitShiftScope ||
          cachedOrbitShiftFloorGap !== orbitShiftFloorGap ||
          cachedOrbitShiftRuntimeSettings !== appCtx.pendingRuntimeSettings ||
          cachedOrbitShiftOverview !== isOverviewOrbitShift
        ) {
          const overviewOrbitPivot = isOverviewOrbitShift ? appCtx.overviewStackController?.getOrbitPivot?.() : null,
            fallbackPivotCenter = overviewOrbitPivot ? null : computeOverviewBox(),
            fallbackPivotBounds =
              overviewOrbitPivot || fallbackPivotCenter
                ? null
                : appCtx.sceneRootNode
                  ? computeSceneBounds({
                      excludeModelLayers: new Set(['items', 'lights']),
                    })
                  : null
          ;(cachedOrbitShiftPivot =
            overviewOrbitPivot?.clone() ||
            fallbackPivotCenter?.clone() ||
            (fallbackPivotBounds && !fallbackPivotBounds.isEmpty()
              ? fallbackPivotBounds.getCenter(new THREE.Vector3())
              : configureOrbitControlsOrbitControls.target.clone())),
            (cachedOrbitShiftProject = appCtx.studioProject),
            (cachedOrbitShiftScope = orbitShiftScope),
            (cachedOrbitShiftFloorGap = orbitShiftFloorGap),
            (cachedOrbitShiftRuntimeSettings = appCtx.pendingRuntimeSettings),
            (cachedOrbitShiftOverview = isOverviewOrbitShift)
        }
        const multiply = orbitDelta.copy(activeCamera.quaternion).multiply(orbitQuaternionBefore.invert()),
          pivotOffset = orbitOffset.copy(cachedOrbitShiftPivot).sub(configureOrbitControlsOrbitControls.target),
          shiftedOffset = orbitShift.copy(pivotOffset).sub(pivotOffset.applyQuaternion(multiply))
        return (
          activeCamera.position.add(shiftedOffset),
          configureOrbitControlsOrbitControls.target.add(shiftedOffset),
          constrainCameraPosition(activeCamera.position, configureOrbitControlsOrbitControls.target),
          activeCamera.lookAt(configureOrbitControlsOrbitControls.target),
          activeCamera.updateMatrixWorld(),
          configureOrbitControlsOrbitControls.dispatchEvent({
            type: 'change',
          }),
          true
        )
      }
      return controlsUpdate
    }
  }
  return { planToWorldForFloor, cameraTargetForFloor, computeOverviewBox, computeCameraTarget, configureOrbitControls }
}
