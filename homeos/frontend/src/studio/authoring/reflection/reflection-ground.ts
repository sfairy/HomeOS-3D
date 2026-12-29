import {
  GROUND_REFLECTION_FADE_HEIGHT,
  groundReflectionQuality,
  normalizeGroundReflection,
} from '@/studio/bridge/scene/reflection-settings'
import { createMatrixPoseTracker } from '@/studio/shared/util/matrix-pose'
import { createBatchedShaderCompiler } from '../scene/shader-precompile'
import { createReflectionSignature } from './reflection-signature'
import type { ReflectionTargetSize, SizedTarget } from './reflection-types'
import { createReflectionCulling } from './reflection-culling'
import { selectFrameCaptures, REFLECTION_DEFERRED_CAPTURE_GRACE_MS } from './reflection-capture-scheduling'
import { readOwnFloorId, resolveFloorId, isFloorTransitionLeaving, isVisibleWithin } from './reflection-floor-query'
import {
  createReflectionOverlayMaterial,
  hasStaleOnScreenTarget,
  isHighDefinitionTarget,
  isReflectionTargetStale,
  resolveRecordTargetSamples,
  resolveReflectionTargetSize,
  snapshotMatchesTarget,
  syncRecordOverlaySampling,
  adoptLiveCapture,
  createReceiverViewTest,
} from './reflection-overlay'
import { createRefractionMaterialResolver } from './reflection-materials'
import { createReflectionBlur } from './reflection-blur'
import {
  captureReflectionRendererDiff,
  beginReflectionCaptureState,
  restoreReflectionRendererDiff,
} from './reflection-renderer-diff'
import { REFLECTION_IDLE_CAPTURE_FPS, buildReflectionPersistenceStamp } from './reflection-persistence'
import { captureReflectionSnapshot, restoreReflectionSnapshot } from './reflection-cache'

/** 地面反射控制器（一个渲染器一份）：把「当前能看到的平面」当成镜子，用镜像相机把它反过来的画面渲进一张渲染目标，再用地面的 overlay 网格把它贴回地面。 */

export function createGroundReflections({
  THREE: three,
  renderer: renderer,
  scene: scene,
  getRoot: getRoot,
  syncLighting: syncLighting,

  getFloorCamera: getFloorCamera = (fallbackCamera: any, _floorId: any) => fallbackCamera,
  getStateKey: getStateKey = () => '',
  getSceneRevision: getSceneRevision = null,
  persistentCache: persistentCache = null,
  canSettle: canSettle = () => true,
  getPersistentState: getPersistentState = (_floorId: any) => null,
  getPersistentMaterialState: getPersistentMaterialState = (_material: any = null) => null,
  floorLighting: floorLighting = false,
  detail: detail = null,

  detailMaxResolution: detailMaxResolution = null,
  passes: passes = null,
  cull: cull = true,

  blur: blur = null,

  fadeHeight: fadeHeight = GROUND_REFLECTION_FADE_HEIGHT,

  maxResumeCapturesPerFrame: maxResumeCapturesPerFrame = Infinity,
  maxCapturesPerFrame: maxCapturesPerFrame = null,
  requestFrame: requestFrame = () => {},
  onTargetResize: onTargetResize = () => {},
  onTargetSize: onTargetSize = () => {},
  inactiveBudget: inactiveBudget = 32 * 1024 * 1024,
  maxInactiveRecords: maxInactiveRecords = 4,
  insideIdleMs: insideIdleMs = Infinity,
  viewportResolution: resolveViewportResolution = null,
  lazyInactive = false,
}: any) {
  let interactionQualityLevel = 0
  const settings = {
      ...normalizeGroundReflection(),
      fps: REFLECTION_IDLE_CAPTURE_FPS,
    },
    viewportScratch = new three.Vector4(),
    /** 视口自适应分辨率：外观档作为上限，按当前视口像素面积分档。 */
    effectiveResolution = () => {
      if (!resolveViewportResolution) return settings.resolution
      const target = renderer.getRenderTarget?.() || renderer.domElement,
        viewport = renderer.getCurrentViewport?.(viewportScratch),
        width = viewport ? Math.min(viewport.z, target?.width ?? Infinity) : (target?.width ?? 0),
        height = viewport ? Math.min(viewport.w, target?.height ?? Infinity) : (target?.height ?? 0)
      return resolveViewportResolution(width, height, false, settings.resolution)
    },
    /** 非位姿脏帧每帧重新捕获的地面反射记录上限（见 `maxCapturesPerFrame` 选项）。
     *  高画质档默认每帧 1 条，256 档 2 条；相机位姿变化时始终整批重捕，不受该预算限制。 */
    resolveCaptureBudget = () =>
      Number.isFinite(maxCapturesPerFrame)
        ? Math.max(1, Math.floor(Number(maxCapturesPerFrame)))
        : interactionQualityLevel >= 1 || settings.resolution > 256
          ? 1
          : 2,
    culling = createReflectionCulling(three, fadeHeight),
    reflectionSignature = persistentCache ? createReflectionSignature(three) : null,
    stats = {
      captures: 0,
      renders: 0,
      filterPasses: 0,
      lastMs: 0,
      totalMs: 0,
      allocations: 0,
      reuses: 0,
      cachedRecords: 0,
      cachedBytes: 0,
      expiredRecords: 0,
      inCapture: false,

      candidateBuilds: 0,
      programPreparations: 0,
      lastDrawCalls: 0,
      lastTriangles: 0,
      windowPixels: 0,
      windowImages: 0,
      motionReuses: 0,
      trial: null as unknown,
      culling: null as unknown,
      /** 本帧实际捕获条数与耗时（诊断用）。 */
      frameCaptures: 0,
      frameMs: 0,
      targetWidth: 0,
      targetHeight: 0,

      persistenceRetainedBytes: 0,
      persistencePeakBytes: 0,
      persistenceKeyMs: 0,
      persistentHits: 0,
    },
    { getRefractionFreeMaterial, cloneReflectionMaterial, disposeMaterialClones } = createRefractionMaterialResolver({
      material: (sourceMaterial) => passes?.material(sourceMaterial) || sourceMaterial,
    }),
    fadeRecordByMaterial = new Map(),
    reflectionUniforms = {
      groundReflectionPlane: {
        value: new three.Vector4(0, 1, 0, 0),
      },
      groundReflectionViewToWorld: {
        value: new three.Matrix4(),
      },
      groundReflectionFadeHeight: {
        value: fadeHeight,
      },
    },
    fadeArrayByInput = new WeakMap(),
    reflectionCameraBySource = new WeakMap(),
    scratchWorldPosition = new three.Vector3(),
    scratchWorldNormal = new three.Vector3(),
    scratchLookTarget = new three.Vector3(),
    scratchPlane = new three.Plane(),
    scratchPlaneVector = new three.Vector4(),
    scratchSignVector = new three.Vector4(),
    scratchProjectionMatrix = new three.Matrix4(),
    receiverViewTest = createReceiverViewTest(three),
    _reflectionClearColor = new three.Color(),
    /** 幕帘模型 key → 节点：`movedModels` 用局部包围盒做共享捕获的增量脏区判断。 */
    curtainByModelKey = new Map<any, any>(),
    movedMotionObjects = new Set<any>(),
    scratchMovedBounds = new three.Box3()
  let sharedCaptureTarget: any = null,
    blurScratchTarget: any = null,
    movedMotionBoundsByObject = new WeakMap<object, any>()
  /** 共享裁剪/滤镜用的无深度无 MSAA 目标（与上游 `Ve(res, true)` 对齐）。 */
  function resizeTargetIfStale(target: SizedTarget, targetSize: ReflectionTargetSize) {
    if (!isReflectionTargetStale(target, targetSize)) return false
    target.setSize(targetSize.width, targetSize.height)
    onTargetResize()
    return true
  }
  function ensureCaptureScratchTarget(existing: any, targetSize: ReflectionTargetSize): any {
    if (!existing) return createPlainRenderTarget(targetSize)
    resizeTargetIfStale(existing, targetSize)
    return existing
  }
  /** 记录目标尺寸过期时 setSize；目标重建（MSAA/mipmap 配置随分辨率档位变化）单独处理。 */
  function ensureRecordTargetSize(target: SizedTarget, targetSize: ReflectionTargetSize) {
    if (!isReflectionTargetStale(target, targetSize)) return
    target.setSize(targetSize.width, targetSize.height)
    onTargetResize()
  }
  function recordTargetConfigMatches(target: any, targetSize: ReflectionTargetSize, sharedCapture: boolean) {
    const highDefinition = isHighDefinitionTarget(targetSize),
      maxSamples = renderer.capabilities?.maxSamples || 0,
      expectedSamples = resolveRecordTargetSamples(sharedCapture, maxSamples)
    return Boolean(
      target &&
        target.samples === expectedSamples &&
        !!target.texture?.generateMipmaps === highDefinition &&
        (!highDefinition || target.texture?.minFilter === three.LinearMipmapLinearFilter),
    )
  }
  function disposeCaptureScratchTargets() {
    blurScratchTarget?.dispose?.()
    blurScratchTarget = null
    sharedCaptureTarget?.dispose?.()
    sharedCaptureTarget = null
  }
  /** 取「捕获这一帧该用哪个材质」：先去掉折射，再按需要叠一层高度淡出。 */
  function resolveFadeMaterial(baseMaterial: any) {
    const refractionFreeMaterialNode = getRefractionFreeMaterial(baseMaterial)
    if (!(fadeHeight > 0) || !refractionFreeMaterialNode || refractionFreeMaterialNode.isShaderMaterial)
      return refractionFreeMaterialNode
    let fadeRecord = fadeRecordByMaterial.get(refractionFreeMaterialNode)

    if (
      (fadeRecord &&
        fadeRecord.version !== refractionFreeMaterialNode.version &&
        (fadeRecord.copy.copy(refractionFreeMaterialNode),
        (fadeRecord.copy.needsUpdate = true),
        (fadeRecord.version = refractionFreeMaterialNode.version)),
      !fadeRecord)
    ) {
      const fadedClone = cloneReflectionMaterial(refractionFreeMaterialNode)

      fadedClone.onBeforeCompile = function (shader, webglRenderer) {
        refractionFreeMaterialNode.onBeforeCompile!.call(this, shader, webglRenderer),
          Object.assign(shader.uniforms, reflectionUniforms),
          (shader.vertexShader =
            'uniform vec4 groundReflectionPlane;\nuniform mat4 groundReflectionViewToWorld;\nvarying float vGroundReflectionHeight;\n' +
            shader.vertexShader),
          (shader.vertexShader = shader.vertexShader.replace(
            '#include <project_vertex>',
            '#include <project_vertex>\n          vGroundReflectionHeight = dot(groundReflectionPlane, groundReflectionViewToWorld * mvPosition);',
          )),
          (shader.fragmentShader =
            'uniform float groundReflectionFadeHeight;\nvarying float vGroundReflectionHeight;\n' +
            shader.fragmentShader),
          (shader.fragmentShader = shader.fragmentShader.replace(
            '#include <dithering_fragment>',
            '#include <dithering_fragment>\n          float groundReflectionFade = 1.0 - smoothstep(0.0, groundReflectionFadeHeight, max(0.0, vGroundReflectionHeight));\n          if (groundReflectionFade <= 0.001) discard;\n          gl_FragColor.a *= groundReflectionFade;\n          ' +
              (!refractionFreeMaterialNode.transparent || refractionFreeMaterialNode.premultipliedAlpha
                ? 'gl_FragColor.rgb *= groundReflectionFade;'
                : ''),
          ))
      }
      fadedClone.customProgramCacheKey = () =>
        refractionFreeMaterialNode.customProgramCacheKey!() + '|reflection-root-fade-v1'
      fadeRecord = {
        copy: fadedClone,
        version: refractionFreeMaterialNode.version,
        release() {
          refractionFreeMaterialNode.removeEventListener('dispose', fadeRecord.release),
            fadeRecordByMaterial.delete(refractionFreeMaterialNode),
            fadedClone.dispose()
        },
      }
      refractionFreeMaterialNode.addEventListener('dispose', fadeRecord.release)
      fadeRecordByMaterial.set(refractionFreeMaterialNode, fadeRecord)
    }
    const resolvedMaterial = fadeRecord.copy
    for (const colorProperty of ['color', 'emissive'])
      resolvedMaterial[colorProperty] &&
        (refractionFreeMaterialNode as any)[colorProperty] &&
        resolvedMaterial[colorProperty].copy((refractionFreeMaterialNode as any)[colorProperty])
    for (const materialProperty of [
      'opacity',
      'emissiveIntensity',
      'roughness',
      'metalness',
      'map',
      'alphaMap',
      'lightMap',
      'lightMapIntensity',
      'aoMap',
      'aoMapIntensity',
      'visible',
    ])
      materialProperty in refractionFreeMaterialNode &&
        (resolvedMaterial[materialProperty] = (refractionFreeMaterialNode as any)[materialProperty])
    return (passes?.aliasMaterial?.(baseMaterial, resolvedMaterial), resolvedMaterial)
  }
  function resolveFadeMaterials(materialInput: any, materialCache: any) {
    if (materialCache.has(materialInput)) return materialCache.get(materialInput)
    if (!Array.isArray(materialInput)) {
      const resolvedMaterial = resolveFadeMaterial(materialInput)
      return (materialCache.set(materialInput, resolvedMaterial), resolvedMaterial)
    }
    let arrayRecord = fadeArrayByInput.get(materialInput)
    arrayRecord ||
      ((arrayRecord = {
        next: [] as any[],
      }),
      fadeArrayByInput.set(materialInput, arrayRecord))
    arrayRecord.next.length = materialInput.length
    let hasMaterialChanged = false
    for (let materialIndex = 0; materialIndex < materialInput.length; materialIndex++) {
      arrayRecord.next[materialIndex] = resolveFadeMaterials(materialInput[materialIndex], materialCache)
      hasMaterialChanged ||= arrayRecord.next[materialIndex] !== materialInput[materialIndex]
    }
    const resolvedInput = hasMaterialChanged ? arrayRecord.next : materialInput
    return (materialCache.set(materialInput, resolvedInput), resolvedInput)
  }
  const cameraPose = createMatrixPoseTracker()
  let activeRecords: any = [],
    currentRoot: any = null,
    rootFirstChild: any = null,
    shouldRefresh = true,
    /** 上一帧收尾时仍有记录待捕获（预算轮转 / 推迟）：只续帧，不当成「状态变了」整批重标脏。 */
    hasFollowUp = false,
    lastRenderTimeMs = -Infinity,
    lastCameraSignature = 0,
    lastLightingSignature = '',
    isDisposed = false,
    lastReceiverSignature = '',
    receiverMeshes: any = [],
    changeRevisionCount = 0,
    lastSceneRevision: any,
    isSuspended = false,
    isResumePending = false,
    resumeStartedAtMs: any = null,
    suspendStartedAtMs: any = null

  const qualityPreset = () => groundReflectionQuality(effectiveResolution()),
    usesReflectionBlur = () => blur ?? qualityPreset().blur,
    isDetailEnabled = () =>
      !!detail &&
      (interactionQualityLevel >= 1 ||
        effectiveResolution() <= (detailMaxResolution ?? qualityPreset().detailMaxResolution))
  const resumeFadeDurationMs = 160
  let presentationGain = 1,
    throttleTimer: any = null,
    outsideFloorId: any = null,
    visibleFloorId: any = null,
    usageCounter = 0,
    insideEnabled = true,
    resumeRecordSet: any = null
  /** 运动期被预算推迟的记录：记录首次被推迟的时间，用于宽限后隐藏。 */
  const deferredSinceByRecord = new Map<any, number>()
  const recordsBySource = new Map(),
    floorChangeCountByFloorId = new Map(),
    persistenceByteBudget = 64 * 1024 * 1024
  let insideExpiryTimer: any = null,
    isPersistenceSettled = false,
    persistenceStartupRequested = false,
    propagationCount = 0,
    persistenceRetainedBytes = 0
  let heightByFloorId = new Map(),
    lightsByFloorId = new Map(),
    nodeEntries: any = [],
    cachedTreeRoot: any = null,
    cachedTreeFirstChild: any = null,
    cachedTreeRevision: any
  function rebuildNodeEntries(treeRoot: any, treeRevision: any) {
    if (
      getSceneRevision &&
      cachedTreeRoot === treeRoot &&
      cachedTreeFirstChild === treeRoot.children[0] &&
      cachedTreeRevision === treeRevision
    )
      return
    nodeEntries = []
    curtainByModelKey.clear()
    movedMotionObjects.clear()
    movedMotionBoundsByObject = new WeakMap()
    cachedTreeRoot = treeRoot
    cachedTreeFirstChild = treeRoot.children[0]
    cachedTreeRevision = treeRevision
    const collectNodeEntry = (treeNode: any, parentEntryIndex = -1) => {
      if (treeNode.userData.reflectionOverlay) return
      if (treeNode.userData.environmentModelType === 'curtain') {
        const curtainKey = JSON.stringify([treeNode.userData.environmentFloorId, treeNode.userData.environmentModelId])
        curtainByModelKey.set(curtainKey, curtainByModelKey.has(curtainKey) ? null : treeNode)
      }
      const selfIndex = nodeEntries.length,
        sceneEntry = {
          object: treeNode,
          parent: parentEntryIndex,
          end: 0,
          id: '',
        }
      nodeEntries.push(sceneEntry)
      for (const traversedChild of treeNode.children) collectNodeEntry(traversedChild, selfIndex)
      sceneEntry.end = nodeEntries.length
    }
    collectNodeEntry(treeRoot)
    stats.candidateBuilds = (stats.candidateBuilds || 0) + 1
  }
  function tryPrepareProgram(programRecord: any, compileCamera: any, poseStale = false) {
    if (!renderer.compile || !renderer.extensions?.has('KHR_parallel_shader_compile')) return true
    const glInstance = renderer.getContext()
    if (glInstance.isContextLost()) return false
    // 首次出画（或目标重建后尚未拿到有效贴图）直接捕获，不再等待分帧着色器预热。
    // 否则新开启地面反射时要等整批反射材质程序异步链接完才真正渲染第一条记录，
    // 叠加恢复期的捕获预算，体感就是「开启后倒影加载很久」。
    // 相机位姿帧同理：场景版本变化会让预热重新开始，若因此推迟捕获，
    // 旋转期间倒影会停在旧相机位姿（甩尾），所以位姿帧一律立即捕获。
    if (!programRecord.captureRevision || programRecord.capturedPose == null || poseStale) {
      programRecord.programWork = {
        context: glInstance,
        revision: lastSceneRevision,
        compiler: null,
        deadline: 0,
        done: true,
      }
      return true
    }
    let programWork = programRecord.programWork
    if (!programWork || programWork.context !== glInstance || programWork.revision !== lastSceneRevision) {
      programRecord.programWork = programWork = {
        context: glInstance,
        revision: lastSceneRevision,
        compiler: createBatchedShaderCompiler(renderer, scene, compileCamera, {
          visibleOnly: true,
          respectCameraLayers: false,
        }),
        // 旧贴图仍然可见，预热最多占用 0.7s：超时直接同步捕获，不能无限推迟倒影更新。
        deadline: performance.now() + 700,
        done: false,
      }
      stats.programPreparations = (stats.programPreparations || 0) + 1
    }
    if (programWork.done) return true
    try {
      const sliceDeadline = performance.now() + 4
      for (;;) {
        if (performance.now() >= programWork.deadline) break
        const stepResult = programWork.compiler.step()
        if (stepResult === 'completed' || stepResult === 'aborted' || stepResult === 'invalid') {
          programWork.compiler = null
          return (programWork.done = true)
        }
        if (stepResult === 'waiting') return false
        if (performance.now() >= sliceDeadline) return false
      }
    } catch {
      /* 准备失败不阻塞渲染：让首帧按需编译。 */
    }
    programWork.compiler = null
    return (programWork.done = true)
  }
  const objectIdByObject = new WeakMap()
  let objectIdSequence = 0
  function getObjectId(targetObject: any) {
    return targetObject
      ? (objectIdByObject.has(targetObject) || objectIdByObject.set(targetObject, ++objectIdSequence),
        objectIdByObject.get(targetObject))
      : 0
  }

  function geometrySignature(mesh: any) {
    const meshGeometry = mesh.geometry
    return [
      meshGeometry.uuid,
      getObjectId(meshGeometry.index),
      meshGeometry.index?.version,
      ...Object.entries(meshGeometry.attributes).flatMap(([attributeName, attribute]) => {
        const signatureAttribute = attribute as {
          version?: number
          data?: { version?: number }
          count?: number
        }
        return [
          attributeName,
          getObjectId(signatureAttribute),
          signatureAttribute.version,
          signatureAttribute.data?.version,
          signatureAttribute.count,
        ]
      }),
      meshGeometry.drawRange.start,
      meshGeometry.drawRange.count,
    ].join('|')
  }
  function isEligibleReceiver(candidateObject: any) {
    for (let walkedNode = candidateObject; walkedNode; walkedNode = walkedNode.parent)
      if (walkedNode.userData.courtyardSurface || walkedNode.userData.courtyardFoundation) return false
    return (
      candidateObject.userData.backgroundThemeHidden !== true ||
      candidateObject.userData.groundReflectionReceiver === true
    )
  }
  function cancelInsideExpiry() {
    clearTimeout(insideExpiryTimer)
    insideExpiryTimer = null
  }
  function disposeRecord(recordToDispose: any) {
    if (!recordToDispose || recordToDispose.dead) return
    recordToDispose.dead = true
    const disposedReceivers = recordToDispose.receivers?.length
      ? recordToDispose.receivers
      : [
          {
            source: recordToDispose.source,
            geometry: recordToDispose.geometry,
            overlay: recordToDispose.overlay,
          },
        ]
    for (const receiver of disposedReceivers) {
      try {
        receiver.geometry?.removeEventListener?.('dispose', recordToDispose.onSourceDispose)
      } catch {
        /* geometry 可能已销毁 */
      }
      receiver.overlay?.removeFromParent?.()
      receiver.overlay?.geometry?.dispose?.()
      // 同一条记录的多块铺面共用一份 overlay 材质：只释放一次。
      receiver.overlay !== recordToDispose.overlay && (receiver.overlay.material = null)
    }
    recordToDispose.pendingSnapshot?.release()
    recordToDispose.overlay?.removeFromParent?.()
    recordToDispose.overlay?.geometry?.dispose?.()
    ;(recordToDispose.material || recordToDispose.overlay?.material)?.dispose?.()
    recordToDispose.restoredTexture?.dispose?.()
    recordToDispose.map?.dispose?.()
    recordsBySource.delete(recordToDispose.source)
  }
  function trimRecordCache(forceExpireInside = false) {
    const activeRecordSet = new Set(activeRecords),
      reclaimCandidates = [...recordsBySource.values()]
        .filter((candidateRecord) => !activeRecordSet.has(candidateRecord))
        .sort((recordA, recordB) => recordB.used - recordA.used)
    let totalBytes = 0,
      keptCount = 0
    for (const candidate of reclaimCandidates) {
      const candidateBytes =
          (lazyInactive ? 1 : candidate.map.width * candidate.map.height) *
          (12 * (1 + candidate.map.samples) + (lazyInactive ? 0 : candidate.restoredTexture ? 8 : 0)),
        shouldExpireInside = forceExpireInside && !insideEnabled && candidate.kind === 'inside'
      if (
        shouldExpireInside ||
        candidate.dead ||
        keptCount >= maxInactiveRecords ||
        totalBytes + candidateBytes > inactiveBudget
      ) {
        shouldExpireInside && stats.expiredRecords++
        disposeRecord(candidate)
        continue
      }
      totalBytes += candidateBytes
      keptCount++
    }
    stats.cachedRecords = keptCount
    stats.cachedBytes = totalBytes
    !insideEnabled &&
    [...recordsBySource.values()].some(
      (cachedRecord) => !activeRecordSet.has(cachedRecord) && cachedRecord.kind === 'inside',
    )
      ? !isDisposed &&
        insideExpiryTimer === null &&
        Number.isFinite(insideIdleMs) &&
        (insideExpiryTimer = setTimeout(
          () => {
            ;(insideExpiryTimer = null), !isDisposed && !insideEnabled && trimRecordCache(true)
          },
          Math.max(0, insideIdleMs),
        ))
      : cancelInsideExpiry()
  }
  /**
   * 把一组灯序列化成签名串。
   *
   * 逐帧调用（反射更新每帧都会重算）。旧实现每盏灯 `map` 里再建一个 40 元素数组并
   * `join`，30 盏灯就是每帧 60+ 个临时数组。这里改成直接拼字符串，**产出与旧实现逐字符一致**
   * （字段顺序、`,` 分隔、灯之间 `;` 分隔都不变），只是不再分配中间数组。
   */
  function buildLightingSignature(lights: any) {
    let signature = ''
    for (const light of lights) {
      signature +=
        light.uuid +
        ',' +
        isVisibleWithin(light) +
        ',' +
        light.intensity +
        ',' +
        light.color?.r +
        ',' +
        light.color?.g +
        ',' +
        light.color?.b +
        ',' +
        light.distance +
        ',' +
        light.decay +
        ',' +
        light.angle +
        ',' +
        light.penumbra
      const lightMatrix = light.matrixWorld.elements
      for (let elementIndex = 0; elementIndex < 16; elementIndex++) signature += ',' + lightMatrix[elementIndex]
      const targetMatrix = light.target?.matrixWorld.elements
      if (targetMatrix)
        for (let elementIndex = 0; elementIndex < 16; elementIndex++) signature += ',' + targetMatrix[elementIndex]
      signature += ';'
    }
    return signature
  }
  // 跨灯集合的扁平数组：只在 `lightsByFloorId` 整体重建后才需要重算。
  let flattenedLightsSource = null as Map<string, any[]> | null
  let flattenedLights: any[] = []
  function allFloorLights() {
    if (flattenedLightsSource === lightsByFloorId) return flattenedLights
    flattenedLightsSource = lightsByFloorId
    const nextLights: any[] = []
    for (const floorLights of lightsByFloorId.values())
      for (const floorLight of floorLights) nextLights.push(floorLight)
    flattenedLights = nextLights
    return nextLights
  }
  /** 「该楼层没有灯」的共享空数组：`|| []` 每帧都会新建一个空数组，破坏引用比较。 */
  const EMPTY_LIGHTS: any[] = []
  /** 逐楼层灯签名表（每帧复用，clear + set）。 */
  const lightingSignatureByFloor = new Map<string, string>()
  function recordStateKey(stateRecord: any) {
    return (
      visibleFloorId ??
      (stateRecord.kind === 'outside' && outsideFloorId !== null
        ? outsideFloorId
        : resolveFloorId(stateRecord.source) || null)
    )
  }
  function recordLightingSignature(targetRecord: any, signatureByFloor: any) {
    const recordFloorId = recordStateKey(targetRecord)
    return [...heightByFloorId]
      .filter(
        ([entryFloorKey]) =>
          !floorLighting || recordFloorId === null || !entryFloorKey || entryFloorKey === recordFloorId,
      )
      .map(([lookupFloorKey]) => signatureByFloor.get(lookupFloorKey))
      .join('|')
  }
  const isOnVisibleFloor = (targetNode: any) => visibleFloorId === null || resolveFloorId(targetNode) === visibleFloorId
  function isOnOutsideFloor(outsideSource: any) {
    if (outsideFloorId === null) return true
    for (let outsideNode = outsideSource; outsideNode; outsideNode = outsideNode.parent) {
      const ancestorFloorId = outsideNode.userData?.floorId || outsideNode.userData?.regionFloorId
      if (ancestorFloorId) return ancestorFloorId === outsideFloorId
    }
    return false
  }
  const drawingBufferScratch = new three.Vector2(),
    resolveTargetSize = (resolutionPx: number) =>
      resolveReflectionTargetSize(renderer, resolutionPx, drawingBufferScratch),
    createPlainRenderTarget = (targetSize: ReflectionTargetSize) =>
      new three.WebGLRenderTarget(targetSize.width, targetSize.height, {
        type: three.HalfFloatType,
        depthBuffer: false,
        samples: 0,
      }),
    /** 与上游 `Ve(res, sharedCapture)` 对齐：共享捕获用无深度无 MSAA 目标；记录目标保留 2×MSAA，
     *  否则倒影里的栏杆 / 墙角 / 细线在关闭后置模糊时会呈现明显锯齿。高画质档（短边 > 256）额外
     *  开启 mipmap + 各向异性，避免掠射角闪烁。 */
    createRecordRenderTarget = (targetSize: ReflectionTargetSize, sharedCapture: boolean) => {
      const highDefinition = isHighDefinitionTarget(targetSize),
        maxSamples = renderer.capabilities?.maxSamples || 0,
        samples = resolveRecordTargetSamples(sharedCapture, maxSamples),
        target = new three.WebGLRenderTarget(targetSize.width, targetSize.height, {
          type: three.HalfFloatType,
          depthBuffer: !sharedCapture,
          samples,
          generateMipmaps: highDefinition,
          minFilter: highDefinition ? three.LinearMipmapLinearFilter : three.LinearFilter,
          magFilter: three.LinearFilter,
        }),
        maxAnisotropy = Math.max(1, Math.floor(renderer.capabilities?.getMaxAnisotropy?.() || 1))
      if (highDefinition) {
        target.texture.generateMipmaps = true
        target.texture.minFilter = three.LinearMipmapLinearFilter
        target.texture.magFilter = three.LinearFilter
        target.texture.anisotropy = Math.min(4, maxAnisotropy)
      }
      return target
    },
    reflectionResolve = createReflectionBlur(three, renderer),
    renderTargetWithScissor = (target: any, cropPixels: number[] | null) => {
      cropPixels && (target.scissor.set(...cropPixels), (target.scissorTest = true))
      try {
        renderer.setRenderTarget(target)
      } finally {
        cropPixels && ((target.scissorTest = false), target.scissor.set(0, 0, target.width, target.height))
      }
    }
  function disposeAllRecords() {
    cancelInsideExpiry()
    resumeRecordSet = null
    for (const storedRecord of [...recordsBySource.values()]) disposeRecord(storedRecord)
    activeRecords = []
    receiverMeshes = []
    stats.cachedRecords = stats.cachedBytes = 0
  }
  function rebuildRecords(sceneRevision: any) {
    const resolvedRoot = getRoot()
    if (!resolvedRoot) {
      disposeAllRecords()
      currentRoot = rootFirstChild = cachedTreeRoot = null
      nodeEntries = []
      return
    }
    rebuildNodeEntries(resolvedRoot, sceneRevision)
    ;(!getSceneRevision ||
      lastSceneRevision !== sceneRevision ||
      currentRoot !== resolvedRoot ||
      rootFirstChild !== resolvedRoot.children[0]) &&
      ((receiverMeshes = []),
      resolvedRoot.traverse((traversedReceiver: any) => {
        traversedReceiver.isMesh &&
          !traversedReceiver.userData.floorPlanGroundShadow &&
          traversedReceiver.userData.batchedWallContactShadowCount == null &&
          (traversedReceiver.userData.regionReceiverKind === 'floor' ||
            traversedReceiver.userData.exportRole === 'background') &&
          receiverMeshes.push(traversedReceiver)
      }))
    const receiverSignature = receiverMeshes
      .map((receiverEntry: any) => receiverEntry.uuid + ':' + (isEligibleReceiver(receiverEntry) ? 1 : 0))
      .join('|')
    if (
      lastSceneRevision === sceneRevision &&
      currentRoot === resolvedRoot &&
      rootFirstChild === resolvedRoot.children[0] &&
      receiverSignature === lastReceiverSignature &&
      activeRecords.every((knownRecord: any) =>
        knownRecord.receivers?.every(
          (receiver: any) => receiver.source.parent && !knownRecord.dead && isEligibleReceiver(receiver.source),
        ),
      )
    )
      return
    for (const staleRecord of activeRecords) {
      for (const staleReceiver of staleRecord.receivers || [{ overlay: staleRecord.overlay }]) {
        staleReceiver.overlay.visible = false
        staleReceiver.overlay.removeFromParent()
      }
    }
    activeRecords = []
    lastSceneRevision = sceneRevision
    currentRoot = resolvedRoot
    rootFirstChild = resolvedRoot.children[0]
    lastReceiverSignature = receiverSignature
    currentRoot.updateWorldMatrix(true, true)
    heightByFloorId = new Map()
    lightsByFloorId = new Map()
    const heightBox = new three.Box3()
    currentRoot.traverse((traversedNode: any) => {
      if (traversedNode.userData?.reflectionOverlay || traversedNode.userData?.environmentEffect) return
      const traversedFloorId = resolveFloorId(traversedNode)
      if (
        (traversedNode.isLight &&
          (lightsByFloorId.has(traversedFloorId) || lightsByFloorId.set(traversedFloorId, []),
          lightsByFloorId.get(traversedFloorId).push(traversedNode)),
        !traversedNode.isMesh || !traversedNode.geometry)
      )
        return
      traversedNode.geometry.boundingBox || traversedNode.geometry.computeBoundingBox()
      traversedNode.isInstancedMesh && traversedNode.computeBoundingBox()
      const localBounds = traversedNode.isInstancedMesh
          ? traversedNode.boundingBox
          : traversedNode.geometry.boundingBox,
        topWorldY =
          traversedNode.isSkinnedMesh || traversedNode.morphTargetInfluences?.length
            ? Infinity
            : localBounds
              ? heightBox.copy(localBounds).applyMatrix4(traversedNode.matrixWorld).max.y
              : Infinity
      heightByFloorId.set(traversedFloorId, Math.max(heightByFloorId.get(traversedFloorId) ?? -Infinity, topWorldY))
    })
    // 同层同姿态的铺面盖板（`floorFinishKind`）合并成一条记录：共享一次捕获与材质，
    // 高差台面（trialLevel）的裁剪共享捕获依赖这个分组（对齐上游）。
    const receiverGroups = new Map<any, { sources: any[]; kind: string }>()
    for (const sourceMesh of receiverMeshes) {
      if (!isEligibleReceiver(sourceMesh)) continue
      const receiverKind = sourceMesh.userData.exportRole === 'background' ? 'outside' : 'inside'
      if (
        isFloorTransitionLeaving(sourceMesh) ||
        !isOnVisibleFloor(sourceMesh) ||
        (settings.mode !== 'all' && receiverKind !== settings.mode) ||
        (receiverKind === 'inside' && !insideEnabled) ||
        (receiverKind === 'outside' && !isOnOutsideFloor(sourceMesh))
      )
        continue
      const receiverGroupKey =
        receiverKind === 'inside' && sourceMesh.userData.floorFinishKind != null
          ? [
              sourceMesh.parent?.uuid,
              resolveFloorId(sourceMesh),
              sourceMesh.position.y,
              ...sourceMesh.quaternion.toArray(),
              ...sourceMesh.scale.toArray(),
            ].join('|')
          : sourceMesh
      receiverGroups.has(receiverGroupKey) || receiverGroups.set(receiverGroupKey, { sources: [], kind: receiverKind })
      receiverGroups.get(receiverGroupKey)!.sources.push(sourceMesh)
    }
    for (const { sources, kind: receiverKind } of receiverGroups.values()) {
      const sourceMesh = sources[0],
        sourceBounds = new three.Box3().setFromObject(sourceMesh),
        sourceHeight = sourceBounds.max.y,
        sourceKey = sources.map((groupSource: any) => geometrySignature(groupSource)).join(';')
      let record = recordsBySource.get(sourceMesh)
      if (
        (record &&
          (record.dead ||
            record.key !== sourceKey ||
            record.geometry !== sourceMesh.geometry ||
            record.receivers?.length !== sources.length ||
            record.receivers?.some(
              (receiver: any, receiverIndex: number) => receiver.source !== sources[receiverIndex],
            )) &&
          (disposeRecord(record), (record = null)),
        record)
      ) {
        const reflectionUniform = record.overlay?.material?.uniforms?.reflection
        if (reflectionUniform && record.map?.texture && reflectionUniform.value !== record.map.texture) {
          reflectionUniform.value = record.map.texture
        }
        record.height = sourceHeight
        record.used = ++usageCounter
        record.hasCapture = false
        for (const receiver of record.receivers) {
          receiver.overlay.position.copy(receiver.source.position)
          receiver.overlay.quaternion.copy(receiver.source.quaternion)
          receiver.overlay.scale.copy(receiver.source.scale)
          receiver.source.parent?.add(receiver.overlay)
        }
        activeRecords.push(record)
        stats.reuses++
        continue
      }
      const targetSize = resolveTargetSize(effectiveResolution()),
        sharedCapture = usesReflectionBlur() && !!sourceMesh.userData.trialLevel,
        reflectionTarget = createRecordRenderTarget(targetSize, sharedCapture),
        reflectionMatrix = new three.Matrix4(),
        reflectionMaterial = createReflectionOverlayMaterial(three, {
          texture: reflectionTarget.texture,
          matrix: reflectionMatrix,
          strength: settings.strength,
          size: reflectionTarget,
        }),
        receiverOverlays = sources.map(
          (groupSource: any) => new three.Mesh(groupSource.geometry.clone(), reflectionMaterial),
        ),
        receivers = sources.map((groupSource: any, receiverIndex: number) => {
          const overlayMesh = receiverOverlays[receiverIndex]
          return (
            overlayMesh.position.copy(groupSource.position),
            overlayMesh.quaternion.copy(groupSource.quaternion),
            overlayMesh.scale.copy(groupSource.scale),
            (overlayMesh.renderOrder = 1),
            (overlayMesh.userData.environmentEffect = true),
            (overlayMesh.userData.reflectionOverlay = true),
            (overlayMesh.userData.externalModelSharedGeometry =
              overlayMesh.userData.externalModelSharedMaterial =
              overlayMesh.userData.externalModelSharedTextures =
                true),
            {
              source: groupSource,
              geometry: groupSource.geometry,
              overlay: overlayMesh,
              eligible: false,
            }
          )
        })
      record = {
        source: sourceMesh,
        receivers: receivers,
        geometry: sourceMesh.geometry,
        kind: receiverKind,
        height: sourceHeight,
        overlay: receiverOverlays[0],
        material: reflectionMaterial,
        map: reflectionTarget,
        matrix: reflectionMatrix,
        key: sourceKey,
        used: ++usageCounter,
        state: '',
        dead: false,
        hasCapture: false,
        sharedCapture: sharedCapture,
        nativeCapture: !floorLighting,
        clipFrustum: null,
        motionDirty: false,
        offscreenPose: null,
      }
      record.onSourceDispose = () => {
        // 源几何被销毁时立刻释放整条记录，避免贴图/克隆几何悬空。
        disposeRecord(record)
      }
      for (const receiver of receivers) receiver.geometry.addEventListener('dispose', record.onSourceDispose)
      recordsBySource.set(sourceMesh, record)
      stats.allocations++
      receivers.forEach((receiver: any) => receiver.source.parent?.add(receiver.overlay))
      activeRecords.push(record)
    }
    activeRecords.length && (isDetailEnabled() && detail.prepare(currentRoot), passes?.prepare(currentRoot))
    trimRecordCache()
    shouldRefresh = true
  }
  function shouldShowRecord(recordToCheck: any) {
    return (
      isOnVisibleFloor(recordToCheck.source) &&
      (settings.mode === 'all' || settings.mode === recordToCheck.kind) &&
      (recordToCheck.kind !== 'inside' || insideEnabled) &&
      (recordToCheck.kind !== 'outside' || isOnOutsideFloor(recordToCheck.source))
    )
  }
  function configure(nextSettings: any) {
    const normalizedSettings = normalizeGroundReflection(nextSettings)
    if (
      normalizedSettings.mode === settings.mode &&
      normalizedSettings.resolution === settings.resolution &&
      normalizedSettings.strength === settings.strength
    )
      return false
    const hasResolutionChanged = settings.resolution !== normalizedSettings.resolution,
      hasModeChanged = settings.mode !== normalizedSettings.mode
    // 分辨率变化不销毁记录：render() 里按目标尺寸原地 setSize，重捕完成前沿用旧纹理，
    // 否则运动起止（256 ↔ 512）每次都会整批重建渲染目标并让倒影消失一拍。
    return (
      Object.assign(settings, normalizedSettings),
      (normalizedSettings.mode === 'off' || normalizedSettings.strength === 0) &&
        (disposeAllRecords(), (rootFirstChild = null)),
      hasModeChanged && (rootFirstChild = null),
      (shouldRefresh ||= hasResolutionChanged || hasModeChanged),
      requestFrame(),
      true
    )
  }
  function updateReflectionCamera(sourceCamera: any, mirrorPlane: any, textureMatrix: any) {
    let reflectionCamera = reflectionCameraBySource.get(sourceCamera)
    reflectionCamera ||
      ((reflectionCamera = sourceCamera.clone(false)), reflectionCameraBySource.set(sourceCamera, reflectionCamera))
    reflectionCamera.layers.mask = sourceCamera.layers.mask
    for (const cameraProperty of [
      'near',
      'far',
      'zoom',
      'fov',
      'aspect',
      'focus',
      'filmGauge',
      'filmOffset',
      'left',
      'right',
      'top',
      'bottom',
      'coordinateSystem',
    ])
      cameraProperty in sourceCamera && (reflectionCamera[cameraProperty] = sourceCamera[cameraProperty])
    const cameraWorldPosition = scratchWorldPosition.setFromMatrixPosition(sourceCamera.matrixWorld),
      cameraForward = scratchWorldNormal.setFromMatrixColumn(sourceCamera.matrixWorld, 2).negate().normalize()
    cameraWorldPosition.addScaledVector(mirrorPlane.normal, -2 * mirrorPlane.distanceToPoint(cameraWorldPosition))
    cameraForward.reflect(mirrorPlane.normal)
    reflectionCamera.position.copy(cameraWorldPosition)
    reflectionCamera.up.setFromMatrixColumn(sourceCamera.matrixWorld, 1).normalize().reflect(mirrorPlane.normal)
    reflectionCamera.lookAt(scratchLookTarget.copy(cameraWorldPosition).add(cameraForward))
    reflectionCamera.updateMatrixWorld(true)
    reflectionCamera.projectionMatrix.copy(sourceCamera.projectionMatrix)
    reflectionCamera.projectionMatrix.elements[8] *= -1
    reflectionCamera.projectionMatrix.elements[12] *= -1
    textureMatrix
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(reflectionCamera.projectionMatrix)
      .multiply(reflectionCamera.matrixWorldInverse)
    const planeInCameraSpace = scratchPlane.copy(mirrorPlane).applyMatrix4(reflectionCamera.matrixWorldInverse),
      clipPlaneVector = scratchPlaneVector.set(
        planeInCameraSpace.normal.x,
        planeInCameraSpace.normal.y,
        planeInCameraSpace.normal.z,
        planeInCameraSpace.constant,
      ),
      projectionElements = reflectionCamera.projectionMatrix.elements,
      signVector = scratchSignVector
        .set(Math.sign(clipPlaneVector.x), Math.sign(clipPlaneVector.y), 1, 1)
        .applyMatrix4(scratchProjectionMatrix.copy(reflectionCamera.projectionMatrix).invert())
    return (
      clipPlaneVector.multiplyScalar(2 / clipPlaneVector.dot(signVector)),
      (projectionElements[2] = clipPlaneVector.x - projectionElements[3]),
      (projectionElements[6] = clipPlaneVector.y - projectionElements[7]),
      (projectionElements[10] = clipPlaneVector.z - projectionElements[11]),
      (projectionElements[14] = clipPlaneVector.w - projectionElements[15]),
      reflectionCamera.projectionMatrixInverse.copy(reflectionCamera.projectionMatrix).invert(),
      reflectionCamera
    )
  }
  function buildPersistenceKey(persistenceRecord: any, persistenceCamera: any) {
    if (!reflectionSignature) return null
    try {
      const receiverGeometrySignature =
          persistenceRecord.source.userData.floorFinishKind == null
            ? []
            : [
                (persistenceRecord.receivers || [])
                  .filter((receiver: any) => receiver.eligible)
                  .map((receiver: any) => [
                    receiver.source.geometry.boundingBox?.min.toArray(),
                    receiver.source.geometry.boundingBox?.max.toArray(),
                    receiver.source.matrixWorld.toArray(),
                  ]),
              ],
        persistenceSignature = reflectionSignature({
          scene: scene,
          renderer: renderer,
          camera: persistenceCamera,
          state: getPersistentState(recordStateKey(persistenceRecord)),
          insideOnly: persistenceRecord.kind === 'inside',
          scope: recordStateKey(persistenceRecord),
          materialState: getPersistentMaterialState,
          captureGeometry: (captureSource: any) => detail?.get(captureSource) || captureSource.geometry,
          settings: [
            settings,
            passes?.options,
            passes ? [passes.stats.batches, passes.stats.bytes, passes.stats.pending] : null,
            floorLighting,
            blur,
            fadeHeight,
            cull,
            visibleFloorId,
            outsideFloorId,
            persistenceRecord.kind,
            persistenceRecord.source.matrixWorld.toArray(),
            [...persistenceRecord.plane.normal.toArray(), persistenceRecord.plane.constant],
            getFloorCamera(persistenceCamera, persistenceRecord.source).matrixWorld.toArray(),
            getFloorCamera(persistenceCamera, persistenceRecord.source).projectionMatrix.toArray(),
            ...receiverGeometrySignature,
          ],
        })
      return persistenceSignature && persistenceSignature.length <= 1024 * 1024 ? persistenceSignature : null
    } catch {
      return null
    }
  }
  const reflectionQueueKey = (queueRecord: any) =>
    resolveFloorId(queueRecord.source) + ':' + queueRecord.kind + ':' + activeRecords.indexOf(queueRecord)
  function enqueuePersistenceCapture(persistenceRecord: any, persistenceKey: any) {
    if (
      !persistenceKey ||
      !persistentCache ||
      persistenceRecord.restoredTexture ||
      !renderer.readRenderTargetPixelsAsync
    )
      return
    const persistenceTarget = persistenceRecord.map,
      persistenceMatrix = persistenceRecord.matrix.clone(),
      persistenceBytes = persistenceTarget.width * persistenceTarget.height * 12 * (1 + persistenceTarget.samples)
    if (persistenceRetainedBytes + persistenceBytes > persistenceByteBudget) return
    persistenceRetainedBytes += persistenceBytes
    stats.persistenceRetainedBytes = persistenceRetainedBytes
    stats.persistencePeakBytes = Math.max(stats.persistencePeakBytes || 0, persistenceRetainedBytes)
    const snapshotHandle = {
      map: persistenceTarget,
      released: false,
      release() {
        snapshotHandle.released ||
          ((snapshotHandle.released = true),
          (persistenceRetainedBytes -= persistenceBytes),
          (stats.persistenceRetainedBytes = persistenceRetainedBytes),
          persistenceTarget !== persistenceRecord.map && persistenceTarget.dispose(),
          persistenceRecord.pendingSnapshot === snapshotHandle && (persistenceRecord.pendingSnapshot = null))
      },
    }
    persistenceRecord.pendingSnapshot = snapshotHandle
    const isPersistenceValid = () =>
      !isDisposed &&
      !persistenceRecord.dead &&
      !snapshotHandle.released &&
      (typeof document === 'undefined' || !document.hidden)
    persistentCache.enqueue(
      reflectionQueueKey(persistenceRecord),
      persistenceKey,
      () =>
        captureReflectionSnapshot(
          three,
          renderer,
          {
            map: persistenceTarget,
            matrix: persistenceMatrix,
          },
          isPersistenceValid,
        ),
      isPersistenceValid,
      snapshotHandle.release,
    )
  }
  function canUseIncrementalMotion(floorIds: any, movedObjectSet: Set<any> | null): boolean {
    if (
      !movedObjectSet?.size ||
      !Array.isArray(floorIds) ||
      !floorIds.length ||
      !floorLighting ||
      !cull ||
      shouldRefresh ||
      isSuspended ||
      !isPersistenceSettled ||
      resumeRecordSet ||
      activeRecords.length < 2 ||
      !activeRecords.every(
        (motionRecord: any) =>
          motionRecord.sharedCapture &&
          !motionRecord.nativeCapture &&
          motionRecord.clipFrustum &&
          (motionRecord.hasCapture || motionRecord.offscreenPose === lastCameraSignature),
      )
    )
      return false
    for (const movedObject of movedObjectSet)
      if (!movedObject?.isObject3D || !movedObject.parent || !floorIds.includes(resolveFloorId(movedObject)))
        return false
    for (const movedObject of movedObjectSet) movedMotionObjects.add(movedObject)
    return true
  }
  /** 模型移动后的共享捕获增量脏区：只重捕与移动包围盒相交（或首次追踪）的裁剪视锥。 */
  function processMovedMotion(currentPose: number) {
    let allBoxesTracked = true
    for (const movedObject of movedMotionObjects) {
      let attachedAncestor = movedObject
      while (attachedAncestor && attachedAncestor !== currentRoot) attachedAncestor = attachedAncestor.parent
      if (!attachedAncestor) {
        movedMotionBoundsByObject.delete(movedObject)
        allBoxesTracked = false
        continue
      }
      movedObject.updateWorldMatrix(true, true)
      scratchMovedBounds.setFromObject(movedObject, movedObject.userData.environmentModelType === 'curtain')
      if (
        scratchMovedBounds.isEmpty() ||
        !Number.isFinite(scratchMovedBounds.min.lengthSq() + scratchMovedBounds.max.lengthSq())
      ) {
        movedMotionBoundsByObject.delete(movedObject)
        allBoxesTracked = false
        continue
      }
      const previousBounds = movedMotionBoundsByObject.get(movedObject)
      if (!previousBounds) {
        movedMotionBoundsByObject.set(movedObject, scratchMovedBounds.clone().expandByScalar(2e-3))
        allBoxesTracked = false
      } else {
        scratchMovedBounds.expandByScalar(2e-3)
        for (const activeRecord of activeRecords) {
          if (activeRecord.offscreenPose === currentPose || activeRecord.motionDirty) continue
          const clipFrustum = activeRecord.clipFrustum
          ;(!clipFrustum ||
            clipFrustum.intersectsBox(previousBounds) ||
            clipFrustum.intersectsBox(scratchMovedBounds)) &&
            (activeRecord.motionDirty = true)
        }
        previousBounds.copy(scratchMovedBounds)
      }
    }
    movedMotionObjects.clear()
    for (const activeRecord of activeRecords)
      activeRecord.offscreenPose !== currentPose &&
        (allBoxesTracked
          ? activeRecord.motionDirty || (stats.motionReuses = (stats.motionReuses || 0) + 1)
          : (activeRecord.motionDirty = true))
  }

  function render(camera: any, { worldMatricesCurrent: worldMatricesCurrent = false } = {}) {
    if (isDisposed || stats.inCapture || !camera) return
    if (isSuspended) {
      if (suspendStartedAtMs === null) return
      const fadeOutProgress = Math.min(1, Math.max(0, (performance.now() - suspendStartedAtMs) / 240))
      for (const fadingRecord of activeRecords) {
        let isUnderRoot = false
        for (let ancestorNode = fadingRecord.source; ancestorNode; ancestorNode = ancestorNode.parent)
          if (ancestorNode === getRoot()) {
            isUnderRoot = true
            break
          }
        const fadingReceivers = fadingRecord.receivers || [
          { source: fadingRecord.source, overlay: fadingRecord.overlay, fadeOutVisible: true },
        ]
        if (
          fadeOutProgress === 1 ||
          !isUnderRoot ||
          fadingRecord.dead ||
          !fadingRecord.hasCapture ||
          !fadingRecord.fadeOutStrength
        ) {
          fadingReceivers.forEach((fadingReceiver: any) => {
            fadingReceiver.overlay.visible = false
            fadingReceiver.overlay.removeFromParent()
          })
          continue
        }
        fadingRecord.source.updateWorldMatrix(true, false)
        fadingRecord.matrix
          .copy(fadingRecord.fadeOutMatrix)
          .multiply(fadingRecord.fadeOutFrame)
          .multiply(new three.Matrix4().copy(fadingRecord.source.matrixWorld).invert())
        fadingRecord.overlay.material.uniforms.strength.value = fadingRecord.fadeOutStrength * (1 - fadeOutProgress)
        for (const fadingReceiver of fadingReceivers) {
          if (fadingReceiver.fadeOutVisible === false) {
            fadingReceiver.overlay.visible = false
            continue
          }
          fadingReceiver.overlay.position.copy(fadingReceiver.source.position)
          fadingReceiver.overlay.quaternion.copy(fadingReceiver.source.quaternion)
          fadingReceiver.overlay.scale.copy(fadingReceiver.source.scale)
          fadingReceiver.overlay.parent !== fadingReceiver.source.parent &&
            fadingReceiver.source.parent.add(fadingReceiver.overlay)
          fadingReceiver.overlay.updateWorldMatrix(true, false)
          fadingReceiver.overlay.visible = isVisibleWithin(
            fadingRecord.kind === 'outside' ? fadingReceiver.source.parent : fadingReceiver.source,
          )
        }
      }
      fadeOutProgress < 1 ? requestFrame() : (suspendStartedAtMs = null)
      return
    }
    if (
      settings.mode === 'off' ||
      settings.strength === 0 ||
      (worldMatricesCurrent ||
        (scene.matrixWorldAutoUpdate && scene.updateMatrixWorld(), camera.updateWorldMatrix(true, false)),
      rebuildRecords(getSceneRevision?.()),
      !currentRoot)
    )
      return
    if (!activeRecords.length) {
      shouldRefresh = hasFollowUp = false
      isResumePending = false
      resumeRecordSet = null
      resumeStartedAtMs = null
      clearTimeout(throttleTimer)
      throttleTimer = null
      return
    }
    const resumeProgress = isResumePending
      ? 0
      : resumeStartedAtMs === null
        ? 1
        : Math.min(1, (performance.now() - resumeStartedAtMs) / resumeFadeDurationMs)
    resumeProgress < 1 ? requestFrame() : (resumeStartedAtMs = null)
    receiverViewTest.update(camera)
    for (const activeRecord of activeRecords) {
      if (!activeRecord.sourceFrame?.equals(activeRecord.source.matrixWorld)) {
        activeRecord.sourceFrame = (activeRecord.sourceFrame || new three.Matrix4()).copy(
          activeRecord.source.matrixWorld,
        )
        activeRecord.source.geometry.boundingBox || activeRecord.source.geometry.computeBoundingBox()
        const geometryBounds = activeRecord.source.geometry.boundingBox,
          geometrySize = geometryBounds.getSize(new three.Vector3()),
          thinAxis =
            geometrySize.x <= geometrySize.y && geometrySize.x <= geometrySize.z
              ? 'x'
              : geometrySize.y <= geometrySize.z
                ? 'y'
                : 'z',
          planeNormal = new three.Vector3()
        planeNormal[thinAxis] = 1
        planeNormal.applyMatrix3(new three.Matrix3().getNormalMatrix(activeRecord.sourceFrame)).normalize()
        const planeCenter = geometryBounds.getCenter(new three.Vector3())
        planeCenter[thinAxis] = planeNormal.y < 0 ? geometryBounds.min[thinAxis] : geometryBounds.max[thinAxis]
        planeNormal.y < 0 && planeNormal.negate()
        activeRecord.plane = (activeRecord.plane || new three.Plane()).setFromNormalAndCoplanarPoint(
          planeNormal,
          planeCenter.applyMatrix4(activeRecord.sourceFrame),
        )
        activeRecord.height = new three.Box3().copy(geometryBounds).applyMatrix4(activeRecord.sourceFrame).max.y
        shouldRefresh = true
      }
      const planeCaptureAllowed =
          shouldShowRecord(activeRecord) &&
          activeRecord.plane.distanceToPoint(getFloorCamera(camera, activeRecord.source).position) > 0,
        recordReceivers = activeRecord.receivers || [
          { source: activeRecord.source, overlay: activeRecord.overlay, eligible: false },
        ]
      let recordEligible = false
      for (const receiver of recordReceivers) {
        const receiverEligible =
          planeCaptureAllowed &&
          !isFloorTransitionLeaving(receiver.source) &&
          isVisibleWithin(activeRecord.kind === 'outside' ? receiver.source.parent : receiver.source)
        receiverEligible && !receiver.eligible && (shouldRefresh = true)
        receiver.eligible = receiverEligible
        receiver.overlay.visible = receiverEligible && activeRecord.hasCapture
        recordEligible ||= receiverEligible
      }
      activeRecord.eligible = recordEligible
      activeRecord.onScreen = receiverViewTest.includes(activeRecord)
      activeRecord.coverage = activeRecord.onScreen ? receiverViewTest.coverage(activeRecord) : 0
      activeRecord.presentationBaseStrength = settings.strength * resumeProgress
      activeRecord.overlay.material.uniforms.strength.value = activeRecord.presentationBaseStrength * presentationGain
      // 交互降档期关闭 5 点锐化采样（地面覆盖面积大、多 4 次各向异性采样开销明显），
      // 松手恢复后按实际贴图尺寸还原，静置清晰度不受影响。
      syncRecordOverlaySampling(activeRecord, interactionQualityLevel === 0)
    }
    if (!activeRecords.length) return
    const frameStartMs = performance.now(),
      cameraSignature = cameraPose.observe(camera.matrixWorld, camera.projectionMatrix),
      hasCameraChanged = cameraSignature !== lastCameraSignature,
      currentTargetSize = resolveTargetSize(effectiveResolution())
    onTargetSize(currentTargetSize.width, currentTargetSize.height)
    stats.targetWidth = currentTargetSize.width
    stats.targetHeight = currentTargetSize.height
    // 检查清晰度档位变化（256 ↔ 512/768/1024）时的目标配置（MSAA/mipmap/各向异性）是否需要重建；
    // 配置变更无法靠 setSize 生效，这里重建并让记录在下一轮按新目标重捕。
    for (const configRecord of activeRecords) {
      if (recordTargetConfigMatches(configRecord.map, currentTargetSize, !!configRecord.sharedCapture)) continue
      const previousTarget = configRecord.map
      configRecord.map = createRecordRenderTarget(currentTargetSize, !!configRecord.sharedCapture)
      configRecord.pendingSnapshot?.release?.()
      configRecord.pendingSnapshot = null
      configRecord.restoredTexture?.dispose?.()
      configRecord.restoredTexture = null
      configRecord.overlay.material.uniforms.reflection.value = configRecord.map.texture
      previousTarget?.dispose?.()
      configRecord.hasCapture = false
      configRecord.capturedPose = null
      deferredSinceByRecord.delete(configRecord)
      shouldRefresh = true
    }
    // 只标脏、不在这里 setSize：setSize 会释放 GL 纹理，受每帧预算推迟的记录会空白一拍；
    // 真正的 setSize 推迟到该记录被捕获的那一刻。
    hasStaleOnScreenTarget(activeRecords, currentTargetSize) && (shouldRefresh = true)
    const lightingSignature =
        getStateKey() +
        '|' +
        changeRevisionCount +
        '|' +
        buildLightingSignature(lightsByFloorId.get('') || EMPTY_LIGHTS) +
        '|' +
        (floorLighting ? '' : buildLightingSignature(allFloorLights())),
      stateChanged = shouldRefresh || hasCameraChanged || lightingSignature !== lastLightingSignature
    lightingSignatureByFloor.clear()
    for (const perFloorKey of heightByFloorId.keys())
      lightingSignatureByFloor.set(
        perFloorKey,
        perFloorKey +
          ':' +
          (floorChangeCountByFloorId.get(perFloorKey) || 0) +
          ':' +
          (floorLighting ? buildLightingSignature(lightsByFloorId.get(perFloorKey) || EMPTY_LIGHTS) : ''),
      )
    const stateKeyByRecord = new Map()
    // 屏幕外的记录不进本轮捕获：capturedPose 保持旧值，回到视野时按位姿不一致补捕。
    // 整批失效时把 state 清空：被预算推迟的记录靠 state 不一致留在脏集里，捕获后才回写，
    // 轮转一圈就收敛；否则只能把「还要续帧」当成「状态变了」，每帧整批重标脏、永不静置。
    for (const offscreenRecord of activeRecords)
      offscreenRecord.eligible && !offscreenRecord.onScreen && (offscreenRecord.offscreenPose = cameraSignature)
    movedMotionObjects.size && processMovedMotion(cameraSignature)
    let dirtyRecords = activeRecords.filter((eligibleRecord: any) => {
      if (!eligibleRecord.eligible || !eligibleRecord.onScreen) return false
      const stateKey = recordLightingSignature(eligibleRecord, lightingSignatureByFloor)
      stateChanged && (eligibleRecord.state = null)
      return (
        stateKeyByRecord.set(eligibleRecord, stateKey),
        eligibleRecord.state !== stateKey ||
          (eligibleRecord.hasCapture && eligibleRecord.capturedPose !== cameraSignature) ||
          eligibleRecord.motionDirty
      )
    })
    if (resumeRecordSet) {
      const pendingResumeRecords = dirtyRecords.filter((deferredRecord: any) => !resumeRecordSet.has(deferredRecord)),
        // 相机位姿变化或记录位姿过期时不能按条限流：未轮到的记录会继续展示旧位姿贴图，
        // 旋转时就是「甩尾」。此时直接结束恢复期的错峰状态，本帧整批重捕。
        hasPoseStaleRecord =
          hasCameraChanged ||
          dirtyRecords.some(
            (resumePoseRecord: any) =>
              !resumePoseRecord.hasCapture || resumePoseRecord.capturedPose !== cameraSignature,
          )
      if (hasPoseStaleRecord) {
        resumeRecordSet = null
      } else if (!pendingResumeRecords.length) {
        resumeRecordSet = null
      } else {
        // 恢复后首次出画的记录不再按每帧条数限流：多楼层 / 室内外记录本帧一起捕获，
        // 避免倒影要等好几帧才逐条出现；已捕获过的记录仍按 maxResumeCapturesPerFrame 错峰重捕。
        const firstCaptureRecords = pendingResumeRecords.filter((firstRecord: any) => !firstRecord.captureRevision)
        dirtyRecords = firstCaptureRecords.length
          ? firstCaptureRecords
          : pendingResumeRecords.slice(0, Math.max(1, maxResumeCapturesPerFrame))
        if (!dirtyRecords.length) {
          hasFollowUp = false
          return
        }
      }
    }
    /** 本轮因每帧预算被推迟的记录数：>0 时必须在收尾处继续 requestFrame。 */
    let budgetDeferredCount = 0
    const candidateDirtyRecords = dirtyRecords
    // 相机位姿变化 / 记录位姿过期 / 首次捕获必须整批重捕：沿用旧贴图会产生旋转「甩尾」。
    // 只有相机位姿没变、仅状态或灯光变脏的帧才按覆盖面积 / 上帧耗时走预算轮转，
    // 被推迟记录靠 deferredCount 逐渐升高优先级，且贴图位姿始终与当前相机一致。
    const requiresPoseCapture = dirtyRecords.some(
      (poseStaleRecord: any) => !poseStaleRecord.hasCapture || poseStaleRecord.capturedPose !== cameraSignature,
    )
    const captureSelection = selectFrameCaptures(dirtyRecords, {
      budget: resolveCaptureBudget(),
      forceAll: hasCameraChanged || requiresPoseCapture,
    })
    budgetDeferredCount = captureSelection.deferred
    dirtyRecords = captureSelection.records
    const selectedCaptureSet = new Set<any>(dirtyRecords)
    for (const candidateRecord of candidateDirtyRecords)
      selectedCaptureSet.has(candidateRecord)
        ? (candidateRecord.deferredCount = 0)
        : (candidateRecord.deferredCount = (candidateRecord.deferredCount || 0) + 1)
    // 只有「仅动态物体变脏」（灯光/状态签名没变）的闲时更新才受 12fps 节流；显式状态、灯光或场景变化
    // 必须立即重捕，不能被节流拖到最多 83ms 后才响应。
    if (!stateChanged && !hasFollowUp && frameStartMs - lastRenderTimeMs < 1000 / settings.fps) {
      throttleTimer === null &&
        (throttleTimer = setTimeout(
          () => {
            throttleTimer = null
            requestFrame()
          },
          1000 / settings.fps - (frameStartMs - lastRenderTimeMs),
        ))
      return
    }
    // 交互降档也不能跳过位姿帧：反射倒影必须与当前相机帧同步更新，
    // 隔帧重捕会让倒影晚一帧（旋转时表现为「甩尾」）。降档只降低非位姿脏帧的捕获预算/S采样开销。
    // Q06：差分记录本轮实际改动的 renderer/scene 字段，避免每帧全量 save/restore
    // viewport/scissor（捕获路径并不改它们）与未触碰的布尔位。
    const rendererDiff = captureReflectionRendererDiff(renderer, scene, _reflectionClearColor),
      visibilityRestores: any = [],
      materialRestores: any = [],
      geometryRestores: any = [],
      wallMeshes: any = [],
      floorNodeEntries: any = [],
      allInside = dirtyRecords.every((allInsideRecord: any) => allInsideRecord.kind === 'inside')
    const persistenceKeyByRecord = new Map()
    if (persistentCache && !isPersistenceSettled && canSettle() && (persistentCache.available?.() ?? true)) {
      for (const persistenceRecord of dirtyRecords)
        if (!persistenceRecord.persistenceCaptured) {
          const persistenceStamp = buildReflectionPersistenceStamp([
            cameraPose.key(),
            lightingSignature,
            stateKeyByRecord.get(persistenceRecord),
            propagationCount,
            detail?.stats.prepared,
            passes?.stats.bytes,
            passes?.stats.pending,
            settings,
          ])
          if (persistenceStamp !== persistenceRecord.persistenceStamp) {
            const persistenceKeyStartMs = performance.now()
            persistenceRecord.persistenceKey = buildPersistenceKey(persistenceRecord, camera)
            persistenceRecord.persistenceStamp = persistenceStamp
            stats.persistenceKeyMs = (stats.persistenceKeyMs || 0) + performance.now() - persistenceKeyStartMs
          }
          persistenceKeyByRecord.set(persistenceRecord, persistenceRecord.persistenceKey)
        }
    }
    let isCaptureDeferred = false,
      hasCaptured = false,
      frameCaptureCount = 0
    culling.reset()
    const captureStartMs = performance.now()
    stats.inCapture = true
    stats.lastDrawCalls = stats.lastTriangles = 0
    stats.windowPixels = stats.windowImages = 0
    try {
      const materialCache = new Map(),
        prepareNode = (candidateNode: any, nodeId: any, ancestorId: any) => {
          if (!candidateNode.visible) return false
          if (
            (candidateNode !== currentRoot && visibleFloorId !== null && nodeId && nodeId !== visibleFloorId) ||
            candidateNode.userData.floorTransitionLeaving ||
            candidateNode.name === 'interaction3d-curtain-shadow-refresh' ||
            candidateNode.userData.reflectionOverlay ||
            ['background', 'grid', 'outline'].includes(candidateNode.userData.exportRole) ||
            candidateNode.userData.regionReceiverKind === 'floor' ||
            candidateNode.userData.environmentEffect ||
            candidateNode.userData.presenceId != null ||
            (allInside && candidateNode.userData.reflectionRole === 'wall')
          )
            return (
              visibilityRestores.push([candidateNode, candidateNode.visible]), (candidateNode.visible = false), false
            )
          candidateNode !== currentRoot &&
            nodeId &&
            nodeId !== ancestorId &&
            floorNodeEntries.push({
              object: candidateNode,
              id: nodeId,
            })
          candidateNode.userData.reflectionRole === 'wall' && wallMeshes.push(candidateNode)
          cull && culling.add(candidateNode, !floorLighting, nodeId)
          const detailGeometry = isDetailEnabled() ? detail.get(candidateNode) : null
          if (
            (detailGeometry &&
              (geometryRestores.push([candidateNode, candidateNode.geometry]),
              (candidateNode.geometry = detailGeometry)),
            candidateNode.isMesh && candidateNode.material)
          ) {
            const originalMaterial = candidateNode.material,
              materialForRender = resolveFadeMaterials(originalMaterial, materialCache)
            materialForRender !== originalMaterial &&
              (materialRestores.push([candidateNode, originalMaterial]), (candidateNode.material = materialForRender))
          }
          return true
        },
        prepareFloorNodes = (subtreeRoot: any, enclosingFloorId = '', fallbackFloorId = '') => {
          if (subtreeRoot === currentRoot) {
            for (const hideRecord of activeRecords)
              for (const hideReceiver of hideRecord.receivers || [{ overlay: hideRecord.overlay }])
                hideReceiver.overlay.visible &&
                  (visibilityRestores.push([hideReceiver.overlay, true]), (hideReceiver.overlay.visible = false))
            for (let entryIndex = 0; entryIndex < nodeEntries.length; ) {
              const nodeEntry = nodeEntries[entryIndex],
                parentEntry = nodeEntries[nodeEntry.parent]
              nodeEntry.id = String(
                readOwnFloorId(nodeEntry.object) || (parentEntry ? parentEntry.id : fallbackFloorId),
              )
              const parentFloorId = parentEntry
                ? parentEntry.object === currentRoot
                  ? ''
                  : parentEntry.id
                : enclosingFloorId
              entryIndex = prepareNode(nodeEntry.object, nodeEntry.id, parentFloorId) ? entryIndex + 1 : nodeEntry.end
            }
            return
          }
          const nodeFloorId = String(readOwnFloorId(subtreeRoot) || fallbackFloorId)
          if (prepareNode(subtreeRoot, nodeFloorId, enclosingFloorId)) {
            for (const childNode of subtreeRoot.children) prepareFloorNodes(childNode, nodeFloorId, nodeFloorId)
          }
        }
      let isScenePrepared = false
      beginReflectionCaptureState(renderer, scene, rendererDiff)
      for (const captureRecord of dirtyRecords) {
        captureRecord.hasCapture = false
        captureRecord.motionDirty = false
        captureRecord.offscreenPose = null
        const nextSharedCapture = usesReflectionBlur() && !!captureRecord.source.userData.trialLevel
        if (captureRecord.sharedCapture !== nextSharedCapture || captureRecord.nativeCapture !== !floorLighting) {
          captureRecord.sharedCapture = nextSharedCapture
          captureRecord.nativeCapture = !floorLighting
          // 从共享无深度目标切回原生捕获时，记录贴图必须带深度/MSAA；重建一次并在本轮重捕。
          if (!nextSharedCapture && (!captureRecord.map.depthBuffer || captureRecord.map.samples === 0)) {
            captureRecord.pendingSnapshot?.release()
            captureRecord.restoredTexture?.dispose()
            captureRecord.restoredTexture = null
            const previousTarget = captureRecord.map
            captureRecord.map = createRecordRenderTarget(resolveTargetSize(effectiveResolution()), false)
            previousTarget?.dispose?.()
            captureRecord.overlay.material.uniforms.reflection.value = captureRecord.map.texture
          }
        }
        const capturedCamera = updateReflectionCamera(
          getFloorCamera(camera, captureRecord.source),
          captureRecord.plane,
          captureRecord.matrix,
        )
        if (
          (reflectionUniforms.groundReflectionPlane.value.set(
            captureRecord.plane.normal.x,
            captureRecord.plane.normal.y,
            captureRecord.plane.normal.z,
            captureRecord.plane.constant,
          ),
          reflectionUniforms.groundReflectionViewToWorld.value.copy(capturedCamera.matrixWorld),
          cull && !culling.prepare(captureRecord, capturedCamera))
        ) {
          // 本轮没有内容可画（overlay 不显示），顺手对齐尺寸，否则尺寸过期会让每帧都判定需要刷新。
          ensureRecordTargetSize(captureRecord.map, currentTargetSize)
          captureRecord.offscreenPose = cameraSignature
          captureRecord.state = stateKeyByRecord.get(captureRecord)
          captureRecord.preparedPose = cameraSignature
          captureRecord.preparedStateKey = lightingSignature
          resumeRecordSet?.add(captureRecord)
          continue
        }
        if (persistentCache && !isPersistenceSettled && !captureRecord.persistenceChecked) {
          const queuedPersistenceKey = persistenceKeyByRecord.get(captureRecord) || null
          if (((captureRecord.persistenceChecked = true), queuedPersistenceKey)) {
            const persistenceQueueKey = reflectionQueueKey(captureRecord),
              cachedSnapshot = persistentCache.peek(persistenceQueueKey, queuedPersistenceKey)
            if (
              snapshotMatchesTarget(cachedSnapshot, currentTargetSize) &&
              cachedSnapshot.matrix.every(
                (matrixEntry: any, matrixIndex: any) => matrixEntry === captureRecord.matrix.elements[matrixIndex],
              )
            ) {
              const restoredSnapshot = restoreReflectionSnapshot(three, cachedSnapshot)
              if (restoredSnapshot) {
                captureRecord.restoredTexture?.dispose()
                captureRecord.restoredTexture = restoredSnapshot
                captureRecord.overlay.material.uniforms.reflection.value = restoredSnapshot
                captureRecord.hasCapture = true
                hasCaptured = true
                captureRecord.capturedPose = captureRecord.preparedPose = cameraSignature
                captureRecord.capturedStateKey = captureRecord.preparedStateKey = lightingSignature
                captureRecord.state = stateKeyByRecord.get(captureRecord)
                resumeRecordSet?.add(captureRecord)
                captureRecord.persistenceCaptured = true
                captureRecord.lastCaptureMs = 0
                stats.persistentHits = (stats.persistentHits || 0) + 1
                ensureRecordTargetSize(captureRecord.map, currentTargetSize)
                frameCaptureCount++
                continue
              }
            }
            cachedSnapshot && persistentCache.discard(persistenceQueueKey)
          }
        }
        ensureRecordTargetSize(captureRecord.map, currentTargetSize)
        captureRecord.pendingSnapshot?.map === captureRecord.map &&
          ((captureRecord.map = createRecordRenderTarget(currentTargetSize, captureRecord.sharedCapture)),
          (captureRecord.overlay.material.uniforms.reflection.value =
            captureRecord.restoredTexture || captureRecord.map.texture))
        captureRecord.restoredTexture &&
          captureRecord.map &&
          !captureRecord.pendingSnapshot &&
          (captureRecord.overlay.material.uniforms.reflection.value = captureRecord.restoredTexture)
        captureRecord.restoredTexture &&
          captureRecord.pendingSnapshot &&
          (captureRecord.restoredTexture.dispose(),
          (captureRecord.restoredTexture = null),
          (captureRecord.overlay.material.uniforms.reflection.value = captureRecord.map.texture))
        isScenePrepared || (prepareFloorNodes(scene), (isScenePrepared = true))
        const captureRecordStartMs = performance.now()
        const temporarilyHidden: any[] = []
        try {
          const requiredFloorId = recordStateKey(captureRecord)
          if ((cull && culling.apply(requiredFloorId), requiredFloorId !== null)) {
            for (const { object: boundaryNode, id: boundaryFloorId } of floorNodeEntries)
              boundaryNode.visible &&
                boundaryFloorId !== requiredFloorId &&
                (temporarilyHidden.push(boundaryNode), (boundaryNode.visible = false))
          }
          if (captureRecord.kind === 'inside') {
            for (const wallNode of wallMeshes)
              wallNode.visible && (temporarilyHidden.push(wallNode), (wallNode.visible = false))
          }
          const shouldBeginPasses =
              !!passes &&
              (!captureRecord.sharedCapture ||
                captureRecord.nativeCapture ||
                passes.options?.small !== false ||
                passes.stats?.batches !== 0),
            sharedCaptureTargetForRecord = captureRecord.sharedCapture
              ? (sharedCaptureTarget = ensureCaptureScratchTarget(sharedCaptureTarget, currentTargetSize))
              : null
          if (
            (ensureRecordTargetSize(captureRecord.map, currentTargetSize),
            shouldBeginPasses && passes.begin(scene, capturedCamera, currentTargetSize.height, requiredFloorId),
            syncLighting(capturedCamera),
            renderTargetWithScissor(
              sharedCaptureTargetForRecord || captureRecord.map,
              cull ? culling.cropPixels : null,
            ),
            (rendererDiff.changedTarget = true),
            !tryPrepareProgram(
              captureRecord,
              capturedCamera,
              !captureRecord.hasCapture || captureRecord.capturedPose !== cameraSignature,
            ))
          ) {
            isCaptureDeferred = true
            captureRecord.state = null
            continue
          }
          ;(!captureRecord.sharedCapture ||
            captureRecord.nativeCapture ||
            !renderer.autoClearColor ||
            !renderer.autoClearDepth) &&
            renderer.clear()
          renderer.render(scene, capturedCamera)
          stats.renders++
          const renderedCrop = cull ? culling.cropPixels : null
          stats.windowPixels =
            (stats.windowPixels || 0) +
            (renderedCrop ? renderedCrop[2] * renderedCrop[3] : currentTargetSize.width * currentTargetSize.height)
          stats.windowImages = (stats.windowImages || 0) + 1
          stats.lastDrawCalls += renderer.info?.render.calls || 0
          stats.lastTriangles += renderer.info?.render.triangles || 0
        } finally {
          passes?.restore()
          culling.restore()
          for (const restoredNode of temporarilyHidden) restoredNode.visible = true
        }
        if (usesReflectionBlur()) {
          blurScratchTarget = ensureCaptureScratchTarget(blurScratchTarget, currentTargetSize)
          const blurCrop = cull ? culling.cropPixels : null,
            blurSource = captureRecord.sharedCapture ? sharedCaptureTarget : captureRecord.map,
            shouldClearBlur = !captureRecord.sharedCapture || captureRecord.nativeCapture || !renderer.autoClearColor
          reflectionResolve.pass(blurSource, blurScratchTarget, currentTargetSize, true, blurCrop, shouldClearBlur)
          rendererDiff.changedTarget = true
          stats.filterPasses = (stats.filterPasses || 0) + 1
          reflectionResolve.pass(
            blurScratchTarget,
            captureRecord.map,
            currentTargetSize,
            false,
            blurCrop,
            shouldClearBlur,
          )
          rendererDiff.changedTarget = true
          stats.filterPasses = (stats.filterPasses || 0) + 1
        }
        adoptLiveCapture(captureRecord)
        stats.captures++
        captureRecord.hasCapture = true
        hasCaptured = true
        captureRecord.captureRevision = (captureRecord.captureRevision || 0) + 1
        !captureRecord.persistenceCaptured &&
          !isPersistenceSettled &&
          enqueuePersistenceCapture(captureRecord, persistenceKeyByRecord.get(captureRecord))
        captureRecord.persistenceCaptured = true
        captureRecord.persistenceKey = null
        captureRecord.capturedPose = captureRecord.preparedPose = cameraSignature
        captureRecord.capturedStateKey = captureRecord.preparedStateKey = lightingSignature
        resumeRecordSet?.add(captureRecord)
        captureRecord.state = stateKeyByRecord.get(captureRecord)
        captureRecord.lastCaptureMs = performance.now() - captureRecordStartMs
        frameCaptureCount++
      }
      isResumePending &&
        hasCaptured &&
        ((isResumePending = false), (resumeStartedAtMs = performance.now()), requestFrame())
      const hasPendingCaptures =
        resumeRecordSet &&
        activeRecords.some(
          (uncapturedRecord: any) =>
            uncapturedRecord.eligible && uncapturedRecord.onScreen && !resumeRecordSet.has(uncapturedRecord),
        )
      shouldRefresh = false
      hasFollowUp =
        isCaptureDeferred ||
        budgetDeferredCount > 0 ||
        !!hasPendingCaptures ||
        activeRecords.some(
          (changedPoseRecord: any) =>
            changedPoseRecord.eligible &&
            changedPoseRecord.onScreen &&
            changedPoseRecord.hasCapture &&
            (changedPoseRecord.capturedPose !== cameraSignature ||
              changedPoseRecord.capturedStateKey !== lightingSignature),
        )
      hasPendingCaptures || (resumeRecordSet = null)
      hasFollowUp && requestFrame()
      lastRenderTimeMs = frameStartMs
      lastCameraSignature = cameraSignature
      lastLightingSignature = lightingSignature
    } finally {
      passes?.restore()
      culling.restore()
      stats.culling = {
        ...culling.stats,
      }
      ;(sharedCaptureTarget || stats.trial) &&
        (stats.trial = {
          shared: activeRecords.filter((sharedRecord: any) => sharedRecord.sharedCapture).length,
          depth:
            activeRecords.filter((depthRecord: any) => depthRecord.map.depthBuffer).length +
            +(sharedCaptureTarget ? 1 : 0),
          samples: sharedCaptureTarget?.samples || 0,
        })
      for (const [geometryMesh, savedGeometry] of geometryRestores) geometryMesh.geometry = savedGeometry
      for (const [visibilityObject, previousVisible] of visibilityRestores) visibilityObject.visible = previousVisible
      for (const [materialMesh, savedMaterial] of materialRestores) materialMesh.material = savedMaterial
      // 非位姿脏帧的有限预算轮转会把单条记录的重捕间隔拉长到最多数帧；
      // 宽限按降档级别放大，避免低帧率设备在轮到时把倒影隐藏/闪烁。
      // 位姿帧已强制整批捕获，不会落入旧位姿贴图的宽限分支。
      const deferredGraceMs = REFLECTION_DEFERRED_CAPTURE_GRACE_MS * (interactionQualityLevel >= 1 ? 2.5 : 1)
      for (const restoredRecord of activeRecords) {
        const isPoseCurrent = restoredRecord.capturedPose === cameraSignature
        if (isPoseCurrent || !restoredRecord.eligible || !restoredRecord.onScreen || !restoredRecord.hasCapture)
          deferredSinceByRecord.delete(restoredRecord)
        else deferredSinceByRecord.has(restoredRecord) || deferredSinceByRecord.set(restoredRecord, frameStartMs)
        const deferredSince = deferredSinceByRecord.get(restoredRecord),
          isWithinDeferredGrace = deferredSince !== undefined && frameStartMs - deferredSince <= deferredGraceMs
        for (const restoredReceiver of restoredRecord.receivers || [
          { overlay: restoredRecord.overlay, eligible: restoredRecord.eligible },
        ])
          restoredReceiver.overlay.visible =
            restoredReceiver.eligible && restoredRecord.hasCapture && (isPoseCurrent || isWithinDeferredGrace)
        syncRecordOverlaySampling(restoredRecord, interactionQualityLevel === 0)
      }
      restoreReflectionRendererDiff(renderer, scene, rendererDiff)
      syncLighting(camera)
      stats.inCapture = false
      stats.lastMs = performance.now() - captureStartMs
      stats.totalMs += stats.lastMs
      stats.frameCaptures = frameCaptureCount
      stats.frameMs = stats.lastMs
    }
  }
  return {
    settings: settings,
    stats: stats,
    render: render,
    configure: configure,
    allowPersistence() {
      if (isDisposed || isPersistenceSettled || !canSettle()) return
      if (!persistenceStartupRequested && persistentCache?.available?.()) {
        const hasStartupReceiver = activeRecords.some(
          (startupRecord: any, startupIndex: number) =>
            startupIndex < 8 && startupRecord.eligible && !startupRecord.persistenceCaptured,
        )
        if (hasStartupReceiver) {
          persistenceStartupRequested = true
          shouldRefresh = true
          requestFrame()
          return
        }
      }
      isPersistenceSettled = true
      persistentCache?.presented?.()
    },
    setInsideEnabled(enabled: any) {
      const nextInsideEnabled = enabled !== false
      if (!(isDisposed || nextInsideEnabled === insideEnabled)) {
        if (((insideEnabled = nextInsideEnabled), cancelInsideExpiry(), !nextInsideEnabled)) {
          for (const insideRecord of recordsBySource.values()) {
            insideRecord.kind === 'inside' &&
              (insideRecord.receivers || [{ overlay: insideRecord.overlay }]).forEach((insideReceiver: any) => {
                ;(insideReceiver.overlay.visible = false), insideReceiver.overlay.removeFromParent()
              })
            insideRecord.fadeOutStrength = 0
            insideRecord.pendingSnapshot?.release()
          }
        }
        rootFirstChild = null
        shouldRefresh = true
        clearTimeout(throttleTimer)
        throttleTimer = null
        requestFrame()
      }
    },
    setVisibleFloor(nextFloorId: any) {
      const normalizedFloorId = nextFloorId == null ? null : String(nextFloorId)
      if (normalizedFloorId !== visibleFloorId) {
        visibleFloorId = normalizedFloorId
        for (const floorRecord of activeRecords)
          isOnVisibleFloor(floorRecord.source) ||
            (floorRecord.receivers || [{ overlay: floorRecord.overlay }]).forEach((floorReceiver: any) => {
              floorReceiver.overlay.visible = false
              floorReceiver.overlay.removeFromParent()
            })
        rootFirstChild = null
        shouldRefresh = true
        requestFrame()
      }
    },
    setOutsideFloor(nextOutsideFloorId: any) {
      const normalizedOutsideFloorId = nextOutsideFloorId == null ? null : String(nextOutsideFloorId)
      if (normalizedOutsideFloorId !== outsideFloorId) {
        outsideFloorId = normalizedOutsideFloorId
        for (const outsideRecord of activeRecords)
          outsideRecord.kind === 'outside' &&
            !isOnOutsideFloor(outsideRecord.source) &&
            (outsideRecord.receivers || [{ overlay: outsideRecord.overlay }]).forEach((outsideReceiver: any) => {
              outsideReceiver.overlay.visible = false
            })
        rootFirstChild = null
        shouldRefresh = true
        requestFrame()
      }
    },
    setPresentationGain(requestedGain: any) {
      const normalizedGain = Math.min(1, Math.max(0, Number.isFinite(requestedGain) ? requestedGain : 1))
      if (!(isDisposed || normalizedGain === presentationGain)) {
        presentationGain = normalizedGain
        for (const strengthRecord of activeRecords)
          strengthRecord.overlay.material.uniforms.strength.value =
            (strengthRecord.presentationBaseStrength ?? settings.strength) * normalizedGain
        requestFrame()
      }
    },
    /** 交互期自适应分级：只影响非位姿脏帧的捕获预算与 overlay 锐化采样开销；
     *  位姿帧始终整批同步重捕，避免旋转时出现倒影「甩尾」。级别变化不标脏记录。 */
    setInteractionQualityLevel(level: any) {
      const nextLevel = Math.max(0, Math.min(3, Math.floor(Number(level) || 0)))
      if (nextLevel === interactionQualityLevel) return
      interactionQualityLevel = nextLevel
      // 只唤醒一帧刷新 overlay 采样参数，不标脏记录，避免降档/恢复瞬间触发额外全量重捕。
      requestFrame()
    },
    isPrepared: () =>
      isDisposed ||
      isSuspended ||
      settings.mode === 'off' ||
      settings.strength === 0 ||
      (!shouldRefresh &&
        !hasFollowUp &&
        activeRecords.every(
          (checkedRecord: any) =>
            !checkedRecord.eligible ||
            !checkedRecord.onScreen ||
            (checkedRecord.preparedPose === lastCameraSignature &&
              checkedRecord.preparedStateKey === lastLightingSignature),
        )),
    setSuspended(suspended: any, { fade: fade = false, fadeIn: fadeIn = true } = {}) {
      const shouldSuspend = suspended === true
      if (isSuspended === shouldSuspend) {
        if (shouldSuspend) {
          for (const hiddenRecord of activeRecords)
            (hiddenRecord.receivers || [{ overlay: hiddenRecord.overlay }]).forEach((hiddenReceiver: any) => {
              hiddenReceiver.overlay.visible = false
              hiddenReceiver.overlay.removeFromParent()
            })
        }
        shouldSuspend && !fade && (suspendStartedAtMs = null)
        return
      }
      propagationCount++
      isSuspended = shouldSuspend
      resumeStartedAtMs = null
      isResumePending = !isSuspended && fadeIn
      resumeRecordSet = !isSuspended && Number.isFinite(maxResumeCapturesPerFrame) ? new Set() : null
      suspendStartedAtMs = isSuspended && fade ? performance.now() : null
      for (const suspendRecord of activeRecords) {
        const suspendReceivers = suspendRecord.receivers || [
          { overlay: suspendRecord.overlay, eligible: suspendRecord.eligible },
        ]
        if (isSuspended && fade) {
          let hasVisibleReceiver = false
          for (const suspendReceiver of suspendReceivers) {
            suspendReceiver.fadeOutVisible = suspendReceiver.overlay.visible
            hasVisibleReceiver ||= suspendReceiver.fadeOutVisible
          }
          suspendRecord.fadeOutStrength = hasVisibleReceiver
            ? suspendRecord.overlay.material.uniforms.strength.value
            : 0
          suspendRecord.fadeOutMatrix = suspendRecord.matrix.clone()
          suspendRecord.source.updateWorldMatrix(true, false)
          suspendRecord.fadeOutFrame = suspendRecord.source.matrixWorld.clone()
        }
        suspendReceivers.forEach((suspendReceiver: any) => {
          suspendReceiver.overlay.visible = false
          suspendReceiver.overlay.removeFromParent()
        })
      }
      shouldRefresh = true
      isSuspended || (rootFirstChild = null)
      requestFrame()
    },
    get records() {
      return activeRecords
    },
    invalidate() {
      shouldRefresh = true
      propagationCount++
    },
    invalidateContext() {
      if (!isDisposed) {
        propagationCount++
        isPersistenceSettled = true
        disposeCaptureScratchTargets()
        persistentCache?.presented?.()
        clearTimeout(throttleTimer)
        throttleTimer = null
        for (const cachedRecord of recordsBySource.values()) {
          cachedRecord.pendingSnapshot?.release()
          cachedRecord.hasCapture = false
          cachedRecord.state = null
          cachedRecord.programWork = null
          ;(cachedRecord.receivers || [{ overlay: cachedRecord.overlay }]).forEach((cachedReceiver: any) => {
            cachedReceiver.overlay.visible = false
          })
        }
        resumeRecordSet = !isSuspended && Number.isFinite(maxResumeCapturesPerFrame) ? new Set() : null
        suspendStartedAtMs = null
        shouldRefresh = true
        lastRenderTimeMs = -Infinity
        requestFrame()
      }
    },
    movedModels(changedFloorIds: any = null, movedModelEntries: any = []) {
      if (!floorLighting || !activeRecords.some((motionRecord: any) => motionRecord.sharedCapture))
        return this.changed(changedFloorIds)
      const movedObjectSet = new Set<any>(
        (movedModelEntries || []).map((modelEntry: any) =>
          curtainByModelKey.get(JSON.stringify([modelEntry.floorId, modelEntry.modelId])),
        ),
      )
      this.changed(changedFloorIds, movedObjectSet)
    },
    mayReflect(targetObject: any) {
      if (isDisposed || isSuspended || settings.mode === 'off') return false
      const targetFloorId = resolveFloorId(targetObject)
      return activeRecords.some(
        (reflectionRecord: any) =>
          shouldShowRecord(reflectionRecord) &&
          !isFloorTransitionLeaving(reflectionRecord.source) &&
          (recordStateKey(reflectionRecord) === null || recordStateKey(reflectionRecord) === targetFloorId),
      )
    },
    changed(changedFloorIds: any = null, movedObjectSet: Set<any> | null = null) {
      if (isDisposed) return
      propagationCount++
      if (canUseIncrementalMotion(changedFloorIds, movedObjectSet)) return
      if (movedObjectSet)
        for (const movedObject of movedObjectSet) movedObject && movedMotionBoundsByObject.delete(movedObject)
      if (changedFloorIds == null) changeRevisionCount++
      else
        for (const changedFloorId of new Set(changedFloorIds)) {
          if (!changedFloorId || !heightByFloorId.has(String(changedFloorId))) {
            changeRevisionCount++
            continue
          }
          floorChangeCountByFloorId.set(
            String(changedFloorId),
            (floorChangeCountByFloorId.get(String(changedFloorId)) || 0) + 1,
          )
        }
    },
    dispose() {
      isDisposed = true
      nodeEntries = []
      cachedTreeRoot = null
      movedMotionObjects.clear()
      curtainByModelKey.clear()
      deferredSinceByRecord.clear()
      for (const fadedRecord of [...fadeRecordByMaterial.values()]) fadedRecord.release()
      culling.dispose()
      disposeCaptureScratchTargets()
      passes?.dispose()
      detail?.dispose()
      clearTimeout(throttleTimer)
      disposeAllRecords()
      reflectionResolve.dispose()

      disposeMaterialClones()
      floorChangeCountByFloorId.clear()
      heightByFloorId.clear()
      lightsByFloorId.clear()
    },
  }
}
