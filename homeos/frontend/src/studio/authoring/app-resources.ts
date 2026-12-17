/**
 * 创作态应用的**运行时单例资源**：上下文资源、效果缓存、交互批处理、轨道控制、
 * 预览资源、渲染上下文、资源策略。
 *
 * 这七个模块的共同点：都由 `app-boot.ts` 在装配时创建、随应用生命周期存在，
 * 彼此共享 `StudioAppContext`，且 import 集合相同（唯一消费方是装配层）。
 * 合并后 `app-boot` 只需一条导入。
 */

/* ======================================================================
 * context-resources
 * ====================================================================== */

/**
 * WebGL 上下文资源追踪（`studio-context-resources.js`）。
 *
 * 大户型/反复切楼层时会不停重建几何与材质。正常 `dispose` 由 three 自己释放 GPU 侧对象；
 * 但**上下文丢失**（驱动重置、显存压力、长时间切后台）之后 three 不会替我们走一遍 dispose，
 * 那些仍占着显存的对象就变成悬空资源，恢复上下文时还得整批重建 —— 这正是「再进大户型特别慢」
 * 的来源之一。
 *
 * 做法：给 `EventDispatcher.prototype.addEventListener` 打一层**引用计数**补丁。在 renderer 的
 * 渲染入口（`render` / `compile` / `setRenderTarget` 等）执行期间，把对象上注册的 `dispose`
 * 监听截获下来 —— 凡是渲染期间挂过 dispose 监听、且属于几何/材质/贴图/渲染目标/实例化网格的
 * 对象，都算上下文相关资源；`releaseLostContext` 时就地替它们触发一次 `dispose`。
 *
 * 三条实现约束：
 * - 补丁必须引用计数：多实例/热更新会重复创建 tracker，最后一个走时才还原原函数；
 * - 只在 renderer 的渲染入口内记账，不把页面其它 three 用法的资源算进来；
 * - `releaseLostContext` 只在 `isContextLost` 为真时动手，正常销毁一律走 `dispose`。
 */
import { EventDispatcher } from '/static/vendor/three/0.187.0/three.module.min.js'

/** 渲染期被登记的资源：`callbacks` 是挂在它身上的 dispose 监听集合。 */
interface TrackedResourceRecord {
  callbacks: Set<(event: { type: string; target: unknown }) => void>
  forget: () => void
}

/** 渲染期记账回调：`owner` 在渲染入口执行期间被指向它。 */
type ResourceOwner = (
  resource: unknown,
  listener: (event: { type: string; target: unknown }) => void,
  originalAddEventListener: (this: unknown, type: string, listener: unknown) => void,
) => void

interface DispatcherPatch {
  users: number
  owner: ResourceOwner | null
  originalAddEventListener: (this: unknown, type: string, listener: unknown) => void
  wrapper: (this: unknown, type: string, listener: unknown) => void
}

interface ContextResourceTracker {
  /** 上下文丢失时立即释放渲染期登记的资源（补丁本身保留）。 */
  releaseLostContext(): void
  /** 彻底卸载：清空登记并还原 `addEventListener`（最后一个 tracker 才真正还原）。 */
  dispose(): void
}

/** 补丁是 three 单例原型上的，跨 tracker 实例共享。 */
let dispatcherPatch: DispatcherPatch | null = null

/** 这些对象才值得在上下文丢失时提前 dispose：纯数据对象（Object3D 等）释放了也白释放。 */
function isContextGpuResource(candidateTarget: unknown): boolean {
  const resource = candidateTarget as Record<string, unknown> | null
  if (!resource) return false
  return (
    resource.isBufferGeometry === true ||
    resource.isMaterial === true ||
    resource.isTexture === true ||
    resource.isRenderTarget === true ||
    resource.isInstancedMesh === true
  )
}

function acquireDispatcherPatch(): DispatcherPatch {
  if (dispatcherPatch) {
    dispatcherPatch.users += 1
    return dispatcherPatch
  }
  const dispatcherPrototype = EventDispatcher.prototype as unknown as Record<string, unknown>,
    originalAddEventListener = dispatcherPrototype.addEventListener as (
      this: unknown,
      type: string,
      listener: unknown,
    ) => void,
    nextPatch: DispatcherPatch = {
      users: 1,
      owner: null,
      originalAddEventListener,
      wrapper: () => undefined,
    }
  nextPatch.wrapper = function (this: unknown, type: string, listener: unknown) {
    const activeOwner = nextPatch.owner
    if (activeOwner && type === 'dispose' && isContextGpuResource(this)) {
      const hasListener = (this as { hasEventListener?: (a: string, b: unknown) => boolean }).hasEventListener
      // 已经挂过的监听不重复登记：three 的 hasEventListener 只比 type + listener。
      if (!hasListener || !hasListener.call(this, type, listener))
        activeOwner(this, listener as (event: { type: string; target: unknown }) => void, originalAddEventListener)
    }
    return originalAddEventListener.call(this, type, listener)
  }
  dispatcherPrototype.addEventListener = nextPatch.wrapper
  dispatcherPatch = nextPatch
  return nextPatch
}

function releaseDispatcherPatch(activePatch: DispatcherPatch) {
  activePatch.users -= 1
  if (activePatch.users > 0) return
  const dispatcherPrototype = EventDispatcher.prototype as unknown as Record<string, unknown>
  if (dispatcherPrototype.addEventListener === activePatch.wrapper)
    dispatcherPrototype.addEventListener = activePatch.originalAddEventListener
  activePatch.owner = null
  if (dispatcherPatch === activePatch) dispatcherPatch = null
}

/**
 * 在渲染期登记之外挂 `dispose` 监听（与上游 `addApplicationDisposeListener` 一致）。
 *
 * 反射裁剪的实例代理在 `apply`（可能仍处于渲染记账 owner 下）挂 `dispose` 监听，
 * 若直接 `addEventListener` 会被上下文资源追踪误登记，导致上下文丢失时重复 dispose。
 */
export function addApplicationDisposeListener(
  target: { addEventListener: (type: string, listener: any) => unknown },
  listener: any,
): void {
  const activePatch = dispatcherPatch
  if (!activePatch) {
    target.addEventListener('dispose', listener)
    return
  }
  const previousOwner = activePatch.owner
  activePatch.owner = null
  try {
    target.addEventListener('dispose', listener)
  } finally {
    activePatch.owner = activePatch.users > 0 ? previousOwner : null
  }
}

/**
 * 为一个 `WebGLRenderer` 建立上下文资源追踪。
 *
 * 只包装渲染入口（存在才包），这样其它 three 用法（离屏烘焙、缩略图渲染）不会被误记账。
 */
export function createContextResourceTracker(renderer: Record<string, unknown>): ContextResourceTracker {
  const activePatch = acquireDispatcherPatch(),
    trackedResources = new Map<unknown, TrackedResourceRecord>(),
    wrappedEntries: {
      name: string
      original: (this: unknown, ...callArguments: unknown[]) => unknown
      wrapped: (this: unknown, ...callArguments: unknown[]) => unknown
    }[] = []
  let isDisposed = false

  function forgetResource(trackedResource: unknown) {
    const resourceRecord = trackedResources.get(trackedResource)
    if (!resourceRecord) return
    ;(trackedResource as { removeEventListener?: (type: string, listener: unknown) => void }).removeEventListener?.(
      'dispose',
      resourceRecord.forget,
    )
    trackedResources.delete(trackedResource)
  }

  /** 渲染期登记：同一资源只挂一个 forget，监听按 Set 累积，便于 release 时逐个比对。 */
  const trackResource: ResourceOwner = (trackedResource, listener, originalAddEventListener) => {
    let resourceRecord = trackedResources.get(trackedResource)
    if (!resourceRecord) {
      resourceRecord = {
        callbacks: new Set(),
        forget: () => forgetResource(trackedResource),
      }
      trackedResources.set(trackedResource, resourceRecord)
      originalAddEventListener.call(trackedResource, 'dispose', resourceRecord.forget)
    }
    resourceRecord.callbacks.add(listener)
  }

  for (const renderEntryName of [
    'render',
    'renderBufferDirect',
    'compile',
    'compileAsync',
    'initTexture',
    'setRenderTarget',
    'initRenderTarget',
  ]) {
    const originalEntry = renderer[renderEntryName]
    if (typeof originalEntry !== 'function') continue
    const originalMethod = originalEntry as (this: unknown, ...callArguments: unknown[]) => unknown,
      wrappedMethod = function (this: unknown, ...callArguments: unknown[]) {
        // 其它 tracker 正在记账时直接透传，避免抢走别人的 owner。
        if (activePatch.owner !== null) return originalMethod.apply(this, callArguments)
        activePatch.owner = trackResource
        try {
          return originalMethod.apply(this, callArguments)
        } finally {
          activePatch.owner = null
        }
      }
    renderer[renderEntryName] = wrappedMethod
    wrappedEntries.push({ name: renderEntryName, original: originalMethod, wrapped: wrappedMethod })
  }

  return {
    releaseLostContext() {
      if (isDisposed) return
      const rendererContext = (
        renderer as { getContext?: () => { isContextLost?: () => boolean } | null }
      ).getContext?.()
      if (!rendererContext?.isContextLost?.()) return
      for (const [trackedResource, resourceRecord] of trackedResources) {
        const disposableResource = trackedResource as {
          hasEventListener?: (type: string, listener: unknown) => boolean
          removeEventListener?: (type: string, listener: unknown) => void
        }
        for (const disposeCallback of resourceRecord.callbacks) {
          if (!disposableResource.hasEventListener?.('dispose', disposeCallback)) continue
          disposeCallback({ type: 'dispose', target: trackedResource }),
            disposableResource.removeEventListener?.('dispose', disposeCallback)
        }
        forgetResource(trackedResource)
      }
    },
    dispose() {
      if (isDisposed) return
      isDisposed = true
      for (const trackedResource of trackedResources.keys()) forgetResource(trackedResource)
      for (const { name, original, wrapped } of wrappedEntries)
        renderer[name] === wrapped && (renderer[name] = original)
      releaseDispatcherPatch(activePatch)
    },
  }
}

/* ======================================================================
 * effect-cache
 * ====================================================================== */

/**
 * 静态画面效果缓存（`studio-effect-cache`）。
 *
 * 相机、背景与场景都没变化时，把「不透明体 + 光照」那一帧缓存到带深度纹理的
 * RenderTarget 里，后续帧只重绘动态体（电视画面、喷雾、充电流光等），再贴回缓存帧。
 * 这样静态空镜不再每帧重算整套平面光照 shader，交互中的动画仍然实时。
 *
 * 失败即回退：帧缓冲不完整、超预算、渲染期有改动都会退化成一帧普通渲染，
 * 并把 `failed` 记住，避免在坏驱动上反复尝试。
 */

type EffectCacheStats = {
  captures: number
  replays: number
  fullFrames: number
  failures: number
  bytes: number
}

type EffectCacheOptions = {
  THREE: any
  renderer: any
  /** 读取当前时间（毫秒）；测试可注入。 */
  now?: () => number
  /** 缓存帧允许占用的显存上限，默认 32 MiB。 */
  maxBytes?: number
}

const CACHE_SETTLE_MS = 200
/**
 * 效果缓存相机签名长度：两个 4x4 矩阵（32）+ toneMapping + exposure + layers.mask
 * + background.layers.mask + viewport(x,y,width,height) 共 41 项，按 8 对齐到 48。
 * 字符串型字段（outputColorSpace / background.uuid）不进数组，单独比较。
 */
const CAMERA_KEY_LENGTH = 48

export function createEffectCache({
  THREE: three,
  renderer: webglRenderer,
  now: readNowMs = () => performance.now(),
  maxBytes = 32 * 1024 * 1024,
}: EffectCacheOptions) {
  const fullscreenScene = new three.Scene(),
    backgroundScene = new three.Scene(),
    fullscreenCamera = new three.Camera(),
    drawingBufferSize = new three.Vector2(),
    fullscreenGeometry = new three.BufferGeometry()
  fullscreenGeometry.setAttribute('position', new three.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const fullscreenMaterial = new three.ShaderMaterial({
    depthTest: true,
    depthFunc: three.AlwaysDepth,
    depthWrite: true,
    blending: three.NoBlending,
    toneMapped: false,
    uniforms: {
      colorMap: { value: null },
      depthMap: { value: null },
      cacheSize: { value: new three.Vector2(1, 1) },
    },
    vertexShader: 'void main(){gl_Position=vec4(position,1.);}',
    fragmentShader:
      'uniform sampler2D colorMap; uniform sampler2D depthMap; uniform vec2 cacheSize; void main(){vec2 cacheUv=gl_FragCoord.xy/cacheSize;gl_FragColor=texture2D(colorMap,cacheUv);gl_FragDepth=texture2D(depthMap,cacheUv).r;}',
  })
  const fullscreenMesh = new three.Mesh(fullscreenGeometry, fullscreenMaterial)
  ;(fullscreenMesh.frustumCulled = false), fullscreenScene.add(fullscreenMesh)

  let renderTarget: any = null,
    lastBackground: any = null,
    backgroundClone: any = null,
    // 相机签名的两个预分配缓冲（乒乓）：避免每帧拼一个 ~45 元素数组。
    previousCameraKeyScratch: Float64Array | null = null,
    cameraKeyScratch = new Float64Array(CAMERA_KEY_LENGTH),
    previousCameraKeyColorSpace: unknown = null,
    previousCameraKeyBackgroundUuid: unknown = null,
    isCacheValid = false,
    hasCaptureFailed = false,
    isDisposed = false,
    isScreenPass = false,
    cacheChangeCounter = 0,
    lastInvalidateTimestampMs = -Infinity

  // 每帧复用的可见对象分组：平行数组 + 长度游标，替代 `[node, mask]` 元组数组。
  const opaqueNodes: any[] = [],
    opaqueMasks: number[] = [],
    effectNodes: any[] = [],
    effectMasks: number[] = []
  const viewportScratch = new three.Vector4()

  const dynamicObjectsByScene = new Map<any, Set<any>>()
  let dynamicObjectSet = new Set<any>()

  const stats: EffectCacheStats = {
    captures: 0,
    replays: 0,
    fullFrames: 0,
    failures: 0,
    bytes: 0,
  }

  function invalidate() {
    ;(isCacheValid = false), cacheChangeCounter++, (lastInvalidateTimestampMs = readNowMs())
  }

  /** 同步某一场景的动态对象集合；变了就整体失效一次缓存。 */
  function setDynamicObjects(sceneKey: any, objects: any[] = []) {
    if (isDisposed) return false
    const nextSet = new Set(objects.filter((object) => object?.isObject3D)),
      currentSet = dynamicObjectsByScene.get(sceneKey) || new Set<any>()
    if (nextSet.size === currentSet.size && [...nextSet].every((object) => currentSet.has(object))) return false
    nextSet.size ? dynamicObjectsByScene.set(sceneKey, nextSet) : dynamicObjectsByScene.delete(sceneKey),
      (dynamicObjectSet = new Set([...dynamicObjectsByScene.values()].flatMap((set) => [...set]))),
      invalidate()
    return true
  }

  function isDynamicObject(object: any) {
    for (let node = object; node; node = node.parent) if (dynamicObjectSet.has(node)) return true
    return false
  }

  function clear() {
    invalidate(),
      renderTarget?.dispose?.(),
      (renderTarget = null),
      (lastBackground = null),
      (backgroundClone = null),
      (stats.bytes = 0),
      (fullscreenMaterial.uniforms.colorMap.value = null),
      (fullscreenMaterial.uniforms.depthMap.value = null)
  }

  function ensureRenderTarget() {
    webglRenderer.getDrawingBufferSize(drawingBufferSize)
    const sampleCount = Math.min(4, webglRenderer.capabilities.maxSamples || 0),
      requiredBytes = drawingBufferSize.x * drawingBufferSize.y * 8 * (sampleCount + 1)
    if (
      !Number.isFinite(requiredBytes) ||
      requiredBytes > maxBytes ||
      drawingBufferSize.x < 1 ||
      drawingBufferSize.y < 1
    )
      return (clear(), false)
    if (
      renderTarget?.width === drawingBufferSize.x &&
      renderTarget?.height === drawingBufferSize.y &&
      renderTarget.texture.colorSpace === webglRenderer.outputColorSpace
    )
      return true
    clear(),
      (renderTarget = new three.WebGLRenderTarget(drawingBufferSize.x, drawingBufferSize.y, {
        samples: sampleCount,
        // 与画布的 antialias 保持一致：画布开了 MSAA 而缓存没开，回放边缘会明显发硬。
        antialias: webglRenderer.getContext?.()?.getContextAttributes?.()?.antialias === true,
        depthBuffer: true,
        stencilBuffer: false,
        colorSpace: webglRenderer.outputColorSpace,
        depthTexture: new three.DepthTexture(drawingBufferSize.x, drawingBufferSize.y, three.UnsignedIntType),
      })),
      (renderTarget.texture.needsUpdate = true),
      (renderTarget.texture.internalFormat = 'RGBA8'),
      webglRenderer.initRenderTarget(renderTarget),
      (stats.bytes = requiredBytes)
    const glContext = webglRenderer.getContext?.()
    if (glContext) {
      let isFramebufferComplete = false
      try {
        webglRenderer.setRenderTarget(renderTarget),
          (isFramebufferComplete =
            glContext.checkFramebufferStatus(glContext.FRAMEBUFFER) === glContext.FRAMEBUFFER_COMPLETE)
      } finally {
        webglRenderer.setRenderTarget(null)
      }
      if (!isFramebufferComplete) throw new Error('Effect cache framebuffer unavailable')
    }
    ;(fullscreenMaterial.uniforms.colorMap.value = renderTarget.texture),
      (fullscreenMaterial.uniforms.depthMap.value = renderTarget.depthTexture),
      webglRenderer.compile(fullscreenScene, fullscreenCamera)
    return true
  }

  function matchesCameraKeyScratch(previousKey: Float64Array | null, nextKey: Float64Array) {
    if (!previousKey) return false
    for (let keyIndex = 0; keyIndex < CAMERA_KEY_LENGTH; keyIndex++) {
      const nextValue = nextKey[keyIndex],
        previousValue = previousKey[keyIndex]
      if (nextValue === previousValue) continue
      // 前 32 项是两个 4x4 矩阵：允许 ULP 级抖动，否则浮点噪声会让缓存每帧失效。
      if (
        keyIndex < 32 &&
        Number.isFinite(nextValue) &&
        Number.isFinite(previousValue) &&
        Math.abs(nextValue - previousValue) <=
          16 * Number.EPSILON * Math.max(1, Math.abs(nextValue), Math.abs(previousValue))
      )
        continue
      return false
    }
    return true
  }

  function saveRendererState() {
    const viewport = webglRenderer.getViewport(new three.Vector4()),
      scissor = webglRenderer.getScissor(new three.Vector4()),
      scissorTest = webglRenderer.getScissorTest(),
      autoClear = webglRenderer.autoClear,
      shadowAutoUpdate = webglRenderer.shadowMap.autoUpdate,
      shadowNeedsUpdate = webglRenderer.shadowMap.needsUpdate,
      clearAlpha = webglRenderer.getClearAlpha()
    return {
      viewport,
      scissor,
      scissorTest,
      clearAlpha,
      restore() {
        webglRenderer.setClearAlpha?.(clearAlpha),
          webglRenderer.setRenderTarget(null),
          webglRenderer.setViewport(viewport),
          webglRenderer.setScissor(scissor),
          webglRenderer.setScissorTest(scissorTest),
          (webglRenderer.autoClear = autoClear),
          (webglRenderer.shadowMap.autoUpdate = shadowAutoUpdate),
          (webglRenderer.shadowMap.needsUpdate = shadowNeedsUpdate),
          (isScreenPass = false)
      },
    }
  }

  function render(
    scene: any,
    camera: any,
    { enabled = false, background = null }: { enabled?: boolean; background?: any } = {},
  ) {
    if (!background?.visible || !background.material?.visible) background = null
    const renderFullFrame = () => {
      stats.fullFrames++, webglRenderer.render(scene, camera)
    }
    if (
      isDisposed ||
      hasCaptureFailed ||
      !enabled ||
      webglRenderer.getRenderTarget() ||
      (!isCacheValid && readNowMs() - lastInvalidateTimestampMs < CACHE_SETTLE_MS)
    ) {
      renderFullFrame()
      return
    }

    camera.updateWorldMatrix(true, false)
    // ── 相机签名（零分配）──────────────────────────────────────────────────
    // 过去每帧拼一个约 45 元素的数组（展开两个 16 元素矩阵 + `getViewport(new Vector4()).toArray()`），
    // 大场景下这是纯垃圾：每帧 3 个临时对象 + 一次数组扩容。
    // 现在写进预分配 Float64Array，字符串型字段（色彩空间 / 背景 uuid）单独比较。
    let keyCursor = 0
    const matrixWorldElements = camera.matrixWorld.elements
    for (let elementIndex = 0; elementIndex < 16; elementIndex++)
      cameraKeyScratch[keyCursor++] = matrixWorldElements[elementIndex]
    const projectionElements = camera.projectionMatrix.elements
    for (let elementIndex = 0; elementIndex < 16; elementIndex++)
      cameraKeyScratch[keyCursor++] = projectionElements[elementIndex]
    const viewportScratchValue = webglRenderer.getViewport(viewportScratch)
    cameraKeyScratch[keyCursor++] = webglRenderer.toneMapping
    cameraKeyScratch[keyCursor++] = webglRenderer.toneMappingExposure
    cameraKeyScratch[keyCursor++] = camera.layers.mask
    cameraKeyScratch[keyCursor++] = background?.layers?.mask ?? -1
    cameraKeyScratch[keyCursor++] = viewportScratchValue.x
    cameraKeyScratch[keyCursor++] = viewportScratchValue.y
    cameraKeyScratch[keyCursor++] = viewportScratchValue.z
    cameraKeyScratch[keyCursor++] = viewportScratchValue.w
    const cameraKeyColorSpace = webglRenderer.outputColorSpace,
      cameraKeyBackgroundUuid = background?.uuid || ''
    if (
      !matchesCameraKeyScratch(previousCameraKeyScratch, cameraKeyScratch) ||
      previousCameraKeyColorSpace !== cameraKeyColorSpace ||
      previousCameraKeyBackgroundUuid !== cameraKeyBackgroundUuid
    )
      isCacheValid = false

    // ── 可见对象分组（平行数组 + 游标）─────────────────────────────────────
    // 过去是 `[node, mask]` 元组数组：2000 个可见 mesh = 2000 个数组对象/帧。
    // 平行数组复用到容量上限，长度游标表示本帧有效条数。
    let opaqueCount = 0,
      effectCount = 0,
      hasTransmissiveMaterial = false
    scene.traverseVisible((visibleNode: any) => {
      if (visibleNode === background || !visibleNode.material) return
      if (!visibleNode.layers.test(camera.layers)) return
      const nodeMaterial = visibleNode.material
      let mustRedraw = false
      if (Array.isArray(nodeMaterial)) {
        for (const materialEntry of nodeMaterial) {
          if (materialEntry?.transmission > 0) hasTransmissiveMaterial = true
          // transparent 才是「必须逐帧重绘」的判据：transmission 材质可能完全不透明。
          if (materialEntry?.transparent) mustRedraw = true
        }
      } else {
        if (nodeMaterial.transmission > 0) hasTransmissiveMaterial = true
        if (nodeMaterial.transparent) mustRedraw = true
      }
      if (
        mustRedraw ||
        isDynamicObject(visibleNode) ||
        visibleNode.userData.environmentEffect ||
        !visibleNode.isMesh ||
        visibleNode.isSkinnedMesh
      ) {
        effectNodes[effectCount] = visibleNode
        effectMasks[effectCount] = visibleNode.layers.mask
        effectCount++
      } else {
        opaqueNodes[opaqueCount] = visibleNode
        opaqueMasks[opaqueCount] = visibleNode.layers.mask
        opaqueCount++
      }
    })
    // 截断到本帧有效长度：避免上一帧的引用被数组尾部长期持有。
    ;(opaqueNodes.length = opaqueCount), (effectNodes.length = effectCount)
    if (!hasTransmissiveMaterial || !opaqueCount || (!effectCount && !background)) {
      clear(), renderFullFrame()
      return
    }

    const rendererState = saveRendererState(),
      previousOnBeforeRender = scene.onBeforeRender,
      previousBackground = scene.background,
      previousBackgroundLayerMask = background?.layers.mask
    /**
     * 回放分支会为了「只画缓存里的不透明部分」而临时篡改场景状态：
     * `scene.onBeforeRender` 置空、`scene.background` 置 null、不透明对象与背景层的
     * `layers.mask` 清零。这些**必须**在成功与异常路径都恢复，否则：
     * - 区域灯光 `onBeforeRender` 钩子被永久替换成空函数，之后 `sync()` 再也不跑；
     * - 不透明网格的 `layers.mask` 停在 0，下一次全量重绘（窗口缩放 / 失效 / 切层）
     *   会把它们全部跳过 —— 表现为「房子突然消失」。
     * 恢复必须是幂等的：同一次 render 的成功/异常路径只能结算一次。
     */
    let hasSceneStateRestored = false
    const restoreSceneState = () => {
      if (hasSceneStateRestored) return
      hasSceneStateRestored = true
      scene.onBeforeRender = previousOnBeforeRender
      scene.background = previousBackground
      background && (background.layers.mask = previousBackgroundLayerMask ?? 0)
      for (let entryIndex = 0; entryIndex < effectCount; entryIndex++)
        effectNodes[entryIndex].layers.mask = effectMasks[entryIndex]
      for (let entryIndex = 0; entryIndex < opaqueCount; entryIndex++)
        opaqueNodes[entryIndex].layers.mask = opaqueMasks[entryIndex]
      rendererState.restore()
    }
    let capturedInfo: any = null
    try {
      if (!ensureRenderTarget()) {
        renderFullFrame()
        return
      }
      if (!isCacheValid) {
        const captureChangeCounter = cacheChangeCounter
        scene.onBeforeRender = function (...args: any[]) {
          previousOnBeforeRender?.apply(this, args),
            webglRenderer.getRenderTarget() === renderTarget &&
              args[2] === camera &&
              ((() => {
                for (let entryIndex = 0; entryIndex < effectCount; entryIndex++) effectNodes[entryIndex].layers.mask = 0
              })(),
              (webglRenderer.shadowMap.autoUpdate = false),
              (webglRenderer.shadowMap.needsUpdate = false),
              background && ((background.layers.mask = 0), (scene.background = null), webglRenderer.setClearAlpha(0)))
        }
        isScreenPass = true
        webglRenderer.setRenderTarget(renderTarget)
        webglRenderer.render(scene, camera)
        isScreenPass = false
        scene.onBeforeRender = previousOnBeforeRender
        capturedInfo = { ...webglRenderer.info.render }
        if (background) {
          ;(background.layers.mask = previousBackgroundLayerMask),
            (scene.background = previousBackground),
            webglRenderer.setClearAlpha(rendererState.clearAlpha)
        }
        for (let entryIndex = 0; entryIndex < effectCount; entryIndex++)
          effectNodes[entryIndex].layers.mask = effectMasks[entryIndex]
        webglRenderer.setRenderTarget(null),
          webglRenderer.setViewport(rendererState.viewport),
          webglRenderer.setScissor(rendererState.scissor)
        // 捕获期间发生过失效（模型/材质/相机变了）：这一帧作废，直接重绘。
        if (cacheChangeCounter !== captureChangeCounter) {
          renderFullFrame()
          return
        }
        ;(isCacheValid = true),
          // 乒乓：把本帧签名写进 previous 缓冲，下一帧直接与之逐元素比较。
          (previousCameraKeyScratch ??= new Float64Array(CAMERA_KEY_LENGTH)).set(cameraKeyScratch),
          (previousCameraKeyColorSpace = cameraKeyColorSpace),
          (previousCameraKeyBackgroundUuid = cameraKeyBackgroundUuid),
          stats.captures++
      }

      webglRenderer.setScissorTest(false)
      webglRenderer.autoClear = true
      if (background) {
        if (lastBackground !== background) {
          backgroundClone?.removeFromParent(),
            (lastBackground = background),
            (backgroundClone = background.clone(false)),
            (backgroundClone.matrixAutoUpdate = false),
            backgroundScene.add(backgroundClone)
        }
        backgroundClone.matrix.copy(background.matrixWorld),
          (backgroundClone.layers.mask = previousBackgroundLayerMask ?? 0),
          (backgroundClone.visible = true),
          webglRenderer.render(backgroundScene, camera),
          (webglRenderer.autoClear = false),
          (fullscreenMaterial.blending = three.CustomBlending),
          (fullscreenMaterial.blendSrc = three.OneFactor),
          (fullscreenMaterial.blendDst = three.OneMinusSrcAlphaFactor),
          (fullscreenMaterial.blendEquation = three.AddEquation)
      } else {
        fullscreenMaterial.blending = three.NoBlending
      }
      webglRenderer.render(fullscreenScene, fullscreenCamera)
      if (background) background.layers.mask = 0
      for (let entryIndex = 0; entryIndex < opaqueCount; entryIndex++) opaqueNodes[entryIndex].layers.mask = 0
      ;(scene.onBeforeRender = () => {}),
        (scene.background = null),
        (webglRenderer.autoClear = false),
        (webglRenderer.shadowMap.autoUpdate = false),
        (webglRenderer.shadowMap.needsUpdate = false),
        webglRenderer.setViewport(rendererState.viewport),
        webglRenderer.setScissor(rendererState.scissor),
        webglRenderer.setScissorTest(rendererState.scissorTest),
        webglRenderer.render(scene, camera)
      webglRenderer.info.render.calls += (background ? 2 : 1) + (capturedInfo?.calls || 0)
      webglRenderer.info.render.triangles += (background ? 3 : 1) + (capturedInfo?.triangles || 0)
      stats.replays++
    } catch {
      stats.failures++, (hasCaptureFailed = true), clear()
      renderFullFrame()
    } finally {
      restoreSceneState()
    }
  }

  return {
    render,
    invalidate,
    clear,
    stats,
    setDynamicObjects,
    isDynamicObject,
    get active() {
      return isCacheValid && !isDisposed && !hasCaptureFailed
    },
    resetContext() {
      ;(hasCaptureFailed = false), clear()
    },
    get isScreenPass() {
      return isScreenPass && webglRenderer.getRenderTarget() === renderTarget
    },
    dispose() {
      ;(isDisposed = true),
        clear(),
        dynamicObjectsByScene.clear(),
        dynamicObjectSet.clear(),
        fullscreenGeometry.dispose(),
        fullscreenMaterial.dispose()
    },
  }
}

/* ======================================================================
 * interaction-batches
 * ====================================================================== */

/**
 * 交互渲染代理（上游 `studio-interaction-batches.js`，整体重写）。
 *
 * ## 与版本的区别
 *
 * 只是把「同几何同材质」的静态网格合并成 `InstancedMesh`，减少的是 draw call 数量。
 * 换了一个思路：**把静态几何按楼层烘焙成一份合并几何**（`bakeIncrementally`），
 * 每个合并结果是一份独立 `BufferGeometry`，用普通 `Mesh` 渲染；原始网格在渲染前隐藏。
 *
 * 这么换有三个收益：
 *
 * 1. **draw call 数量与网格数量无关**：同一楼层几百个同材质部件烘焙成 1 份几何 = 1 次绘制，
 * 而 `InstancedMesh` 只能合并「同一个 geometry」的网格（家具里几乎不存在）。
 * 2. **烘焙可以后台分片**：`bakeIncrementally` 是生成器，一次只跑 `sliceMs`（默认 2ms），
 * 大户型加载时不再有一次几百毫秒的长任务；烘焙完成的几何按内容键缓存复用。
 * 3. **显存有预算**：几何缓存 `maxBytes`（默认 8MB）封顶，超出按 LRU 逐出，
 * 切层再来时靠缓存命中避免重烘焙。
 *
 * ## 三条必须守住的不变量
 *
 * - **拾取必须看到真实对象树**：代理只在 `render` 期间存在，渲染前后成对地
 * 「隐藏原网格 / 挂上代理」，所以射线检测、动画、面板绑定读到的仍是原始 mesh。
 * - **局部矩阵相对楼层根**：候选的 `matrix` 是「相对楼层根节点」的，不是世界矩阵。
 * 这样楼层整体位移（总览堆叠）时只需重算 `sceneInverse × frame.world × localMatrix`，
 * 不用重烘焙几何。
 * - **内容键决定能否复用**：`cacheKey` 由「几何 token + 相对锚点的矩阵」组成，
 * 锚点取第一个成员的平移量，避免楼层整体挪动导致键变化。
 *
 * 本模块只依赖 `studio-interaction-geometry` 的生成器与字节估算，不直接持有 three 类型。
 */
import { bakeIncrementally, mergedBytes, type BakeSource, type BakeThree } from './scene/interaction-geometry'

/* ─────────────────────────── three.js 最小结构面 ─────────────────────────── */

type Matrix4Like = {
  elements: ArrayLike<number>
  copy(matrix: Matrix4Like): Matrix4Like
  clone(): Matrix4Like
  premultiply(matrix: Matrix4Like): Matrix4Like
  invert(): Matrix4Like
  multiply(matrix: Matrix4Like): Matrix4Like
  multiplyMatrices(left: Matrix4Like, right: Matrix4Like): Matrix4Like
  equals(matrix: Matrix4Like): boolean
  determinant(): number
  makeTranslation(x: number, y: number, z: number): Matrix4Like
}

type FrustumLike = {
  setFromProjectionMatrix(matrix: Matrix4Like): FrustumLike
  intersectsObject(object: Object3DLike): boolean
}

type CameraLike = {
  projectionMatrix: Matrix4Like
  matrixWorldInverse: Matrix4Like
}

type ColorLike = { r: number; g: number; b: number; toArray(): number[] }

type AttributeLike = {
  array: {
    length: number
    constructor: { name: string }
    [index: number]: number
  } | null
  itemSize: number
  count: number
  normalized?: boolean
  version?: number
  isInterleavedBufferAttribute?: boolean
  isGLBufferAttribute?: boolean
}

type BoundsLike = { clone(): BoundsLike }

type GeometryLike = {
  uuid: string
  attributes: Record<string, AttributeLike>
  index: { count: number; array: ArrayLike<number>; version?: number } | null
  drawRange: { start: number; count: number }
  groups: unknown[]
  boundingBox?: BoundsLike | null
  dispose(): void
}

/** 材质按属性名字符串读：`MATERIAL_PROPERTY_KEYS` 里的键都是运行期拼出来的。 */
type MaterialLike = {
  uuid: string
  visible: boolean
  transparent: boolean
  opacity: number
  transmission?: number
  alphaTest?: number
  clippingPlanes?: unknown[] | null
  displacementMap?: unknown
  isShaderMaterial?: boolean
  isRawShaderMaterial?: boolean
  color?: ColorLike
  emissive?: ColorLike
  environmentSourceMaterial?: MaterialLike
  runtimeSourceMaterial?: unknown
  userData: Record<string, unknown>
  [propertyName: string]: unknown
}

type Object3DLike = {
  name?: string
  visible: boolean
  parent: Object3DLike | null
  children: Object3DLike[]
  material: MaterialLike
  geometry: GeometryLike
  layers: { mask: number }
  renderOrder: number
  castShadow: boolean
  receiveShadow: boolean
  frustumCulled: boolean
  matrix: Matrix4Like
  matrixWorld: Matrix4Like
  matrixAutoUpdate: boolean
  userData: Record<string, unknown>
  isMesh?: boolean
  isInstancedMesh?: boolean
  isSkinnedMesh?: boolean
  isBatchedMesh?: boolean
  customDepthMaterial?: unknown
  customDistanceMaterial?: unknown
  onBeforeRender?: unknown
  onAfterRender?: unknown
  count?: number
  instanceMatrix?: { needsUpdate: boolean }
  traverse(callback: (node: Object3DLike) => void): void
  removeFromParent(): void
  dispose?(): void
  setMatrixAt?(index: number, matrix: Matrix4Like): void
}

type SceneLike = {
  matrixWorld: Matrix4Like
  add(object: Object3DLike): unknown
}

/** 代理需要注入的构造器面（`bakeIncrementally` 那 5 个之外再加 5 个）。 */
type BatchesThree = BakeThree & {
  Matrix4: new () => Matrix4Like
  Frustum: new () => FrustumLike
  Mesh: new (geometry: unknown, material: unknown) => Object3DLike
  InstancedMesh: new (geometry: unknown, material: unknown, count: number) => Object3DLike
  /** 只用来取原型上的 `onBeforeRender` / `onAfterRender`：被覆盖过就说明不能合并。 */
  Object3D: { prototype: { onBeforeRender?: unknown; onAfterRender?: unknown } }
}

type DeadlineLike = { didTimeout?: boolean; timeRemaining(): number }
type ScheduledHandle = { kind: 'idle' | 'timer'; id: number }

type FloorId = unknown

/* ─────────────────────────────── 内部状态 ─────────────────────────────── */

/** 候选网格：一次 `prepare` 遍历的产物，跨帧复用（只在 `rev` 变化时重算键）。 */
type Candidate = {
  mesh: Object3DLike
  floor: FloorId
  /** 相对楼层根节点的局部矩阵，不是世界矩阵。 */
  matrix: Matrix4Like
  transformSeen: boolean
  transformSafe: boolean
  /** 任何影响分组/几何/材质的变化都自增；用于「这份分组还新鲜吗」。 */
  rev: number
  geo: GeometryDescriptor | null
  mat: string | null
  materialRef: MaterialLike | null
  props: string
  bake?: boolean
  frame?: FrameRecord | null
  key: string
}

type FrameRecord = {
  node: Object3DLike
  id: number
  world: Matrix4Like
  inverse: Matrix4Like
  safe: boolean
  epoch: number
}

/** 几何指纹：属性表 + 索引 + drawRange 的快照，只在变化时重建。 */
type GeometryDescriptor = {
  attributes: Record<string, AttributeLike>
  count: number
  index: GeometryLike['index']
  indexVersion: number | undefined
  indexArray: ArrayLike<number> | null | undefined
  start: number
  range: number
  descriptors: Array<{
    name: string
    ref: AttributeLike
    version: number | undefined
    array: AttributeLike['array']
    count: number
    size: number
    normalized: boolean | undefined
  }>
  token: number
  canMerge: boolean
  schema: string
}

type MaterialSignatureRecord = {
  source: MaterialLike
  state: unknown
  props: Record<string, unknown>
  signature: string
  r: number | undefined
  g: number | undefined
  b: number | undefined
  er: number | undefined
  eg: number | undefined
  eb: number | undefined
}

/** 烘焙完成的几何缓存项。`refs` 为 0 表示当前没有代理在用它。 */
type GeometryRecord = {
  key: string
  geometry: GeometryLike
  bytes: number
  refs: number
  used: number
  anchor: number[]
}

/** 一次分片烘焙任务：多个分组共享同一份 cacheKey 时只焙一次。 */
type BuildJob = {
  groups: Set<RenderGroup>
  visibleGroups: number
  anchor: number[]
  inputs: BakeSource[]
  cacheKey: string
  bytes: number
  started: boolean
  iterator: Generator<void, GeometryLike, undefined> | null
}

type RenderGroup = {
  key: string
  warm: boolean
  entries: Candidate[]
  versions: number[]
  proxy: Object3DLike | null
  record: GeometryRecord | null
  job: BuildJob | null
  uncullable: boolean
  anchor?: number[]
  localMatrix?: Matrix4Like
}

type InteractionBatchStats = {
  candidates: number
  batches: number
  savedDraws: number
  rebuilds: number
  reusedFrames: number
  matrixUploads: number
  allocations: number
  retired: number
  bytes: number
  fallbacks: number
  groupBuilds: number
  fastFrames: number
  validations: number
  activeBytes: number
  cachedBytes: number
  pendingBytes: number
  pending: number
  ready: number
  cacheHits: number
  cacheMisses: number
  evictions: number
  cancelled: number
  slices: number
  maxSliceMs: number
  workMs: number
  geometryAllocations: number
  geometryDisposals: number
  warmScans: number
  warmVisited: number
  warmReady: number
  warmSkipped: number
  lastError?: string
}

type InteractionBatchesOptions = {
  THREE: BatchesThree
  renderer: { render: (this: unknown, ...args: unknown[]) => unknown }
  scene: SceneLike
  /** 环境材质状态签名；返回 `null` 表示该材质不可批处理。 */
  materialState?: (material: MaterialLike) => string | null
  /** 楼层相机（多楼层总览时不同楼层各有相机）。 */
  getCamera?: (mesh: Object3DLike, camera: CameraLike | null) => CameraLike
  /** 楼层根节点：候选矩阵相对它取，楼层整体位移时不用重烘焙。 */
  getFloorRoot?: ((floor: FloorId, mesh: Object3DLike) => Object3DLike | null) | null
  /** 动态对象判定（电视画面、喷雾、流光、转动部件都不能合并）。 */
  isDynamicObject?: (object: Object3DLike) => boolean
  /**
   * 静态版本号。**只有它能保证「值相同 ⇒ 场景静态不变」时才注入**：
   * 注入后同版本的帧会跳过逐网格校验，直接把上一帧的候选集拿来用。
   * 不注入就是每帧全量校验（更慢，但任何变化都立即生效）。
   */
  getStaticRevision?: (() => unknown) | null
  /** 关闭后完全退回 `InstancedMesh` 合并（同几何才合并），用于排查烘焙问题。 */
  merge?: boolean
  /** 几何缓存总预算。 */
  maxBytes?: number
  /** 未在使用中的几何缓存预算（超出按 LRU 逐出）。 */
  maxCachedBytes?: number
  /** 单次分片的时间片。 */
  sliceMs?: number
  requestFrame?: () => void
  available?: () => boolean
  idleAvailable?: () => boolean
  now?: () => number
  schedule?: (callback: (deadline: DeadlineLike) => void) => ScheduledHandle
  cancel?: (handle: ScheduledHandle) => void
}

/** 缓存项上限：超过就不再新建，直接退回不合并（宁可多几次 draw call，不撑爆显存）。 */
const MAX_CACHED_GROUPS = 192
/** 单个预热分组超过这个数量就跳过：超大分组烘焙一次太贵，留给前台按需做。 */
const MAX_WARM_GROUP_SIZE = 128
/** 分片里「还有空余时间」的判定阈值（ms）。 */
const SLICE_IDLE_BUDGET_MS = 0.35
/** 空间分格边长：同一个 6m 格子里的才允许合批，避免跨房间合成一个巨大代理。 */
const SPATIAL_CELL_METERS = 6

/** 材质里会影响最终像素的标量属性。少一个就会出现「换了颜色但代理没更新」。 */
const MATERIAL_PROPERTY_KEYS = [
  'version',
  'emissiveIntensity',
  'roughness',
  'metalness',
  'side',
  'depthTest',
  'depthWrite',
  'colorWrite',
  'blending',
  'stencilWrite',
  'stencilFunc',
  'stencilRef',
  'stencilFuncMask',
  'stencilWriteMask',
  'stencilFail',
  'stencilZFail',
  'stencilZPass',
  'polygonOffset',
  'polygonOffsetFactor',
  'polygonOffsetUnits',
  'depthFunc',
  'alphaToCoverage',
  'vertexColors',
  'flatShading',
  'wireframe',
  'toneMapped',
] as const

/** 材质里会影响最终像素的贴图属性（比 uuid）。 */
const MATERIAL_TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'envMap',
] as const

/** 深比较：材质状态可能是标量、数组或嵌套数组。 */
function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!Array.isArray(left) || !Array.isArray(right)) return false
  return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
}

/** 存进缓存前把数组复制一份：否则缓存的 `state` 会和调用方手里的活数组同一引用。 */
function cloneValue(value: unknown): unknown {
  return Array.isArray(value) ? value.map(cloneValue) : value
}

function readTextureUuid(value: unknown): string | undefined {
  return (value as { uuid?: string } | null | undefined)?.uuid
}

function requestIdle(callback: (deadline: DeadlineLike) => void): number | null {
  const host = globalThis as unknown as {
    requestIdleCallback?: (cb: (deadline: DeadlineLike) => void, options: { timeout: number }) => number
  }
  return host.requestIdleCallback?.(callback, { timeout: 100 }) ?? null
}

function cancelIdle(id: number) {
  const host = globalThis as unknown as {
    cancelIdleCallback?: (handle: number) => void
  }
  host.cancelIdleCallback?.(id)
}

/**
 * 创建交互渲染代理。
 *
 * 生命周期：`prepare(root, token)` 声明当前场景根 → 每帧 `begin(camera)` 前把代理挂上去、
 * `renderer.render` 结束后自动摘掉并恢复原网格 → `dispose()` 释放全部几何缓存。
 */
export function createInteractionBatches({
  THREE: three,
  renderer,
  scene,
  materialState = () => null,
  getCamera = (_mesh, camera) => camera as CameraLike,
  getFloorRoot = null,
  isDynamicObject = () => false,
  getStaticRevision = null,
  merge = true,
  maxBytes = 8 * 1024 * 1024,
  maxCachedBytes = maxBytes,
  sliceMs = 2,
  requestFrame = () => {},
  available = () => typeof document === 'undefined' || !document.hidden,
  idleAvailable = available,
  now = () => performance.now(),
  schedule = (callback) => {
    const idleId = requestIdle(callback)
    if (idleId !== null) return { kind: 'idle', id: idleId }
    const timerId = setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), 4)
    return { kind: 'timer', id: timerId as unknown as number }
  },
  cancel = (handle) => {
    if (handle.kind === 'idle') cancelIdle(handle.id)
    else clearTimeout(handle.id)
  },
}: InteractionBatchesOptions) {
  let disposed = false,
    preparedRoot: unknown = null,
    preparedRevisionToken: unknown = null,
    candidates: Candidate[] = [],
    /** 上一帧校验通过的候选（快速路径复用）。 */
    validCandidates: Candidate[] = [],
    /** 上一帧可见候选的 `[候选, rev]` 快照：与这一帧比对决定要不要重建分组。 */
    lastVisiblePairs: Array<[Candidate, number]> = [],
    validatedRevision: unknown = null,
    prewarmRoots: Object3DLike[] = [],
    prewarmRevision: unknown = null,
    requestedPrewarmRevision: unknown = null,
    prewarm: { iterator: Generator<void, void, undefined> } | null = null,
    scheduledHandle: ScheduledHandle | null = null,
    idCounter = 0,
    usedCounter = 0,
    epoch = 0

  let frameByNode = new WeakMap<Object3DLike, FrameRecord>(),
    materialSignatureByMaterial = new WeakMap<MaterialLike, MaterialSignatureRecord>(),
    geometryDescriptorByGeometry = new WeakMap<GeometryLike, GeometryDescriptor>()

  const groupByKey = new Map<string, RenderGroup>(),
    recordByKey = new Map<string, GeometryRecord>(),
    pendingJobs: BuildJob[] = [],
    jobByCacheKey = new Map<string, BuildJob>(),
    warmGroups = new Set<RenderGroup>(),
    frustumByFloor = new Map<FloorId, FrustumLike>(),
    hiddenMeshes: Object3DLike[] = [],
    addedProxies: Object3DLike[] = [],
    sceneInverse = new three.Matrix4(),
    floorLocalMatrix = new three.Matrix4()

  const stats: InteractionBatchStats = {
    candidates: 0,
    batches: 0,
    savedDraws: 0,
    rebuilds: 0,
    reusedFrames: 0,
    matrixUploads: 0,
    allocations: 0,
    retired: 0,
    bytes: 0,
    fallbacks: 0,
    groupBuilds: 0,
    fastFrames: 0,
    validations: 0,
    activeBytes: 0,
    cachedBytes: 0,
    pendingBytes: 0,
    pending: 0,
    ready: 0,
    cacheHits: 0,
    cacheMisses: 0,
    evictions: 0,
    cancelled: 0,
    slices: 0,
    maxSliceMs: 0,
    workMs: 0,
    geometryAllocations: 0,
    geometryDisposals: 0,
    warmScans: 0,
    warmVisited: 0,
    warmReady: 0,
    warmSkipped: 0,
  }

  function isVisibleInTree(object: Object3DLike) {
    for (let node: Object3DLike | null = object; node; node = node.parent) if (!node.visible) return false
    return true
  }

  /** 能否参与合并：任何「渲染时会变」或「不是普通静态网格」的情况都排除。 */
  function isBatchable(mesh: Object3DLike) {
    const prototype = three.Object3D.prototype
    return Boolean(
      mesh.isMesh &&
        !mesh.isInstancedMesh &&
        !mesh.isSkinnedMesh &&
        !mesh.isBatchedMesh &&
        !Array.isArray(mesh.material) &&
        mesh.geometry?.attributes?.position &&
        !Object.keys((mesh.geometry as unknown as { morphAttributes?: object }).morphAttributes ?? {}).length &&
        !mesh.children.length &&
        !mesh.customDepthMaterial &&
        !mesh.customDistanceMaterial &&
        mesh.onBeforeRender === prototype.onBeforeRender &&
        mesh.onAfterRender === prototype.onAfterRender &&
        !mesh.userData.environmentEffect &&
        !mesh.userData.computerScreen &&
        !mesh.userData.televisionScreen,
    )
  }

  /* ── 渲染期接管 ── */

  function restoreBatches() {
    for (const mesh of hiddenMeshes) mesh.visible = true
    for (const proxy of addedProxies) proxy.removeFromParent()
    ;(hiddenMeshes.length = 0), (addedProxies.length = 0)
  }

  const originalRender = renderer.render,
    wrappedRender = function (this: unknown, ...renderArgs: unknown[]) {
      const previousHidden = hiddenMeshes.slice(),
        previousProxies = addedProxies.slice()
      restoreBatches()
      try {
        return originalRender.apply(this, renderArgs)
      } finally {
        if ((restoreBatches(), !disposed)) {
          for (const mesh of previousHidden) {
            mesh.visible = false
            hiddenMeshes.push(mesh)
          }
          for (const proxy of previousProxies) {
            scene.add(proxy)
            addedProxies.push(proxy)
          }
        }
      }
    }
  renderer.render = wrappedRender

  /* ── 统计与预算 ── */

  function recomputeStats() {
    stats.activeBytes = stats.cachedBytes = stats.ready = 0
    for (const record of recordByKey.values())
      record.refs ? (stats.activeBytes += record.bytes) : (stats.cachedBytes += record.bytes)
    for (const group of groupByKey.values()) if (group.proxy) stats.ready++
    stats.pending = pendingJobs.length
  }

  function disposeRecord(record: GeometryRecord) {
    record.geometry.dispose()
    recordByKey.delete(record.key)
    stats.bytes -= record.bytes
    stats.geometryDisposals++
    stats.evictions++
  }

  /** 按 LRU 逐出没人用的几何缓存，直到新需求放得下。 */
  function evict(neededBytes = 0, neededSlots = 0) {
    recomputeStats()
    const reclaimable = [...recordByKey.values()]
      .filter((record) => !record.refs)
      .sort((left, right) => left.used - right.used)
    for (const record of reclaimable) {
      if (
        stats.cachedBytes <= maxCachedBytes &&
        stats.bytes + neededBytes <= maxBytes &&
        recordByKey.size + pendingJobs.length + neededSlots <= MAX_CACHED_GROUPS
      )
        break
      stats.cachedBytes -= record.bytes
      disposeRecord(record)
    }
  }

  function cancelSchedule() {
    if (!scheduledHandle) return
    cancel(scheduledHandle)
    scheduledHandle = null
  }

  function cancelJob(job: BuildJob) {
    const jobIndex = pendingJobs.indexOf(job)
    if (jobIndex < 0) return
    pendingJobs.splice(jobIndex, 1),
      jobByCacheKey.delete(job.cacheKey),
      job.iterator?.return?.(undefined as never),
      (stats.bytes -= job.bytes),
      (stats.pendingBytes -= job.bytes)
    if (job.started) stats.geometryDisposals++
    for (const group of job.groups) group.job = null
    job.groups.clear(), stats.cancelled++
  }

  /** 把一个分组的代理撤下来；分片任务没人要了就一起取消。 */
  function detachGroup(group: RenderGroup) {
    group.proxy?.removeFromParent()
    if (group.job) {
      const job = group.job
      ;(group.job = null),
        job.groups.delete(group),
        group.warm || job.visibleGroups--,
        job.groups.size || cancelJob(job)
    }
    if (!group.proxy) return
    if (group.record) {
      group.record.refs--
      group.record.used = ++usedCounter
    } else group.proxy.dispose?.()
    ;(group.proxy = null), stats.retired++
  }

  function cancelPrewarm() {
    prewarm?.iterator.return?.(undefined as never),
      (prewarm = null),
      (prewarmRoots = []),
      (prewarmRevision = requestedPrewarmRevision = null)
    for (const group of warmGroups) detachGroup(group)
    warmGroups.clear(), pendingJobs.length || cancelSchedule(), recomputeStats()
  }

  function clearAll() {
    restoreBatches(), cancelSchedule(), cancelPrewarm()
    for (const group of groupByKey.values()) detachGroup(group)
    groupByKey.clear(),
      (frameByNode = new WeakMap()),
      (validCandidates = []),
      (lastVisiblePairs = []),
      (validatedRevision = null),
      recomputeStats()
  }

  /* ── 候选与指纹 ── */

  function makeCandidate(mesh: Object3DLike): Candidate | null {
    if (!isBatchable(mesh)) return null
    let owner: Object3DLike | null = mesh
    while (owner && !owner.userData.environmentModelId) owner = owner.parent
    if (!owner) return null
    return {
      mesh,
      floor: owner.userData.environmentFloorId as FloorId,
      matrix: new three.Matrix4(),
      transformSeen: false,
      transformSafe: false,
      rev: 0,
      geo: null,
      mat: null,
      materialRef: null,
      props: '',
      key: '',
    }
  }

  function prepare(root: Object3DLike | null, revisionToken?: unknown) {
    if (disposed || (preparedRoot === root && preparedRevisionToken === revisionToken)) return
    clearAll(), (preparedRoot = root), (preparedRevisionToken = revisionToken), (candidates = [])
    root?.traverse((node) => {
      const candidate = makeCandidate(node)
      if (candidate) candidates.push(candidate)
    })
    stats.candidates = candidates.length
  }

  /** 矩阵是否只含旋转 + 均匀缩放：斜切/非均匀缩放会让相对矩阵分解失真。 */
  function isOrthogonalMatrix(matrix: Matrix4Like) {
    if (matrix.determinant() <= 0) return false
    const elements = matrix.elements,
      axisLength = (offset: number) => Math.hypot(elements[offset], elements[offset + 1], elements[offset + 2])
    for (const [firstAxis, secondAxis] of [
      [0, 4],
      [0, 8],
      [4, 8],
    ]) {
      if (
        Math.abs(
          elements[firstAxis] * elements[secondAxis] +
            elements[firstAxis + 1] * elements[secondAxis + 1] +
            elements[firstAxis + 2] * elements[secondAxis + 2],
        ) >
        axisLength(firstAxis) * axisLength(secondAxis) * 1e-7
      )
        return false
    }
    return true
  }

  /** 楼层根的世界矩阵 / 逆矩阵按 epoch 缓存：一帧内多次取同一个楼层根只算一次。 */
  function frameFor(node: Object3DLike): FrameRecord {
    let frame = frameByNode.get(node)
    frame ||
      ((frame = {
        node,
        id: ++idCounter,
        world: new three.Matrix4(),
        inverse: new three.Matrix4(),
        safe: false,
        epoch: -1,
      }),
      frameByNode.set(node, frame))
    if (frame.epoch !== epoch) {
      frame.world.copy(node.matrixWorld)
      frame.safe = isOrthogonalMatrix(frame.world)
      frame.inverse.copy(frame.world).invert()
      frame.epoch = epoch
    }
    return frame
  }

  function geometryDescriptor(geometry: GeometryLike, perFrame: Map<GeometryLike, GeometryDescriptor>) {
    const cachedInFrame = perFrame.get(geometry)
    if (cachedInFrame) return cachedInFrame
    const reused = geometryDescriptorByGeometry.get(geometry)
    const stillSame = Boolean(
      reused &&
        reused.attributes === geometry.attributes &&
        reused.count === Object.keys(geometry.attributes).length &&
        reused.index === geometry.index &&
        reused.indexVersion === geometry.index?.version &&
        reused.indexArray === geometry.index?.array &&
        reused.start === geometry.drawRange.start &&
        reused.range === geometry.drawRange.count &&
        reused.descriptors.every((entry) => {
          const attribute = geometry.attributes[entry.name]
          return (
            attribute === entry.ref &&
            attribute.version === entry.version &&
            attribute.array === entry.array &&
            attribute.count === entry.count &&
            attribute.itemSize === entry.size &&
            attribute.normalized === entry.normalized
          )
        }),
    )
    if (stillSame && reused) {
      perFrame.set(geometry, reused)
      return reused
    }
    const sortedAttributes = Object.entries(geometry.attributes).sort(([left], [right]) => left.localeCompare(right)),
      position = geometry.attributes.position,
      normal = geometry.attributes.normal,
      tangent = geometry.attributes.tangent,
      // 能否合并取决于：position/normal/tangent 的 itemSize、完整 drawRange、全部属性等长同型。
      canMerge =
        position.itemSize === 3 &&
        (!normal || normal.itemSize === 3) &&
        (!tangent || tangent.itemSize === 4) &&
        geometry.drawRange.start === 0 &&
        geometry.drawRange.count >= (geometry.index?.count ?? position.count) &&
        sortedAttributes.every(
          ([, attribute]) =>
            !attribute.isInterleavedBufferAttribute &&
            !attribute.isGLBufferAttribute &&
            attribute.array &&
            attribute.itemSize <= 4 &&
            attribute.count === position.count,
        ),
      schema = JSON.stringify([
        !!geometry.index,
        sortedAttributes.map(([name, attribute]) => [
          name,
          attribute.itemSize,
          attribute.normalized,
          attribute.array?.constructor.name,
        ]),
      ])
    const descriptor: GeometryDescriptor = {
      attributes: geometry.attributes,
      count: sortedAttributes.length,
      index: geometry.index,
      indexVersion: geometry.index?.version,
      indexArray: geometry.index?.array,
      start: geometry.drawRange.start,
      range: geometry.drawRange.count,
      descriptors: sortedAttributes.map(([name, attribute]) => ({
        name,
        ref: attribute,
        version: attribute.version,
        array: attribute.array,
        count: attribute.count,
        size: attribute.itemSize,
        normalized: attribute.normalized,
      })),
      token: ++idCounter,
      canMerge,
      schema,
    }
    geometryDescriptorByGeometry.set(geometry, descriptor), perFrame.set(geometry, descriptor)
    return descriptor
  }

  function materialSignature(
    material: MaterialLike,
    perFrame: Map<MaterialLike, string | null>,
  ): string | null | undefined {
    if (perFrame.has(material)) return perFrame.get(material)
    let signature: string | null = null
    if (
      material.visible &&
      !material.transparent &&
      material.opacity === 1 &&
      !((material.transmission ?? 0) > 0) &&
      !((material.alphaTest ?? 0) > 0) &&
      !material.clippingPlanes?.length &&
      !material.displacementMap &&
      !material.isShaderMaterial &&
      !material.isRawShaderMaterial
    ) {
      let source = material,
        environmentState: string | null = ''
      if (material.environmentSourceMaterial) {
        ;(environmentState = materialState(material)), (source = material.environmentSourceMaterial)
      }
      if (environmentState !== null && !source.runtimeSourceMaterial) {
        let cached = materialSignatureByMaterial.get(material)
        const color = material.color,
          emissive = material.emissive
        if (
          !cached ||
          cached.source !== source ||
          !deepEqual(cached.state, environmentState) ||
          cached.r !== color?.r ||
          cached.g !== color?.g ||
          cached.b !== color?.b ||
          cached.er !== emissive?.r ||
          cached.eg !== emissive?.g ||
          cached.eb !== emissive?.b ||
          MATERIAL_PROPERTY_KEYS.some((key) => cached!.props[key] !== material[key]) ||
          MATERIAL_TEXTURE_KEYS.some((key) => cached!.props[key] !== material[key])
        ) {
          const props: Record<string, unknown> = {}
          for (const key of MATERIAL_PROPERTY_KEYS) props[key] = material[key]
          for (const key of MATERIAL_TEXTURE_KEYS) props[key] = material[key]
          cached = {
            source,
            state: cloneValue(environmentState),
            props,
            signature: JSON.stringify([
              source.uuid,
              environmentState,
              color?.toArray(),
              emissive?.toArray(),
              MATERIAL_PROPERTY_KEYS.map((key) => material[key]),
              MATERIAL_TEXTURE_KEYS.map((key) => readTextureUuid(material[key])),
            ]),
            r: color?.r,
            g: color?.g,
            b: color?.b,
            er: emissive?.r,
            eg: emissive?.g,
            eb: emissive?.b,
          }
          materialSignatureByMaterial.set(material, cached)
        }
        signature = cached.signature
      }
    }
    perFrame.set(material, signature)
    return signature
  }

  function frustumFor(mesh: Object3DLike, floor: FloorId, camera: CameraLike | null) {
    if (!frustumByFloor.has(floor)) {
      const floorCamera = getCamera(mesh, camera)
      frustumByFloor.set(
        floor,
        new three.Frustum().setFromProjectionMatrix(
          new three.Matrix4().multiplyMatrices(floorCamera.projectionMatrix, floorCamera.matrixWorldInverse),
        ),
      )
    }
    return frustumByFloor.get(floor)!
  }

  /* ── 代理生成 ── */

  function buildProxy(group: RenderGroup, geometry: GeometryLike, record: GeometryRecord | null) {
    const firstMesh = group.entries[0].mesh,
      proxy = record
        ? new three.Mesh(geometry as unknown, firstMesh.material as unknown)
        : new three.InstancedMesh(firstMesh.geometry as unknown, firstMesh.material as unknown, group.entries.length)
    if (record) {
      record.refs++
      record.used = ++usedCounter
      proxy.matrix.makeTranslation(
        group.anchor![0] - record.anchor[0],
        group.anchor![1] - record.anchor[1],
        group.anchor![2] - record.anchor[2],
      )
    } else {
      group.entries.forEach((entry, instanceIndex) => proxy.setMatrixAt?.(instanceIndex, entry.matrix))
      if (proxy.instanceMatrix) proxy.instanceMatrix.needsUpdate = true
      stats.matrixUploads++
    }
    ;(proxy.name = record ? 'prepared-static-parts' : 'prepared-static-instances'),
      (proxy.userData.interactionRenderProxy = true),
      (proxy.matrixAutoUpdate = false),
      (proxy.frustumCulled = false),
      (proxy.castShadow = firstMesh.castShadow),
      (proxy.receiveShadow = firstMesh.receiveShadow),
      (proxy.layers.mask = firstMesh.layers.mask),
      (proxy.renderOrder = firstMesh.renderOrder),
      (proxy.userData.floorId = group.entries[0].floor),
      (proxy.userData.environmentFloorId = group.entries[0].floor),
      // 局部矩阵两条路径都要留：`begin()` 每帧用它把代理摆回楼层根坐标系。
      (group.localMatrix = proxy.matrix.clone()),
      (group.proxy = proxy),
      (group.record = record),
      stats.allocations++,
      stats.groupBuilds++
  }

  /* ── 分片调度 ── */

  function scheduleIfNeeded() {
    if (disposed || scheduledHandle || (!pendingJobs.length && !prewarm)) return
    if (!available()) return
    if (!(pendingJobs.some((job) => job.visibleGroups > 0) || idleAvailable())) return
    scheduledHandle = schedule(runSlice)
  }

  function runSlice(deadline: DeadlineLike) {
    scheduledHandle = null
    if (disposed || !available()) return
    const sliceStarted = now()
    let builtSomething = false,
      activeJob: BuildJob | null = null
    stats.slices++
    try {
      while (
        now() - sliceStarted < sliceMs &&
        (deadline.didTimeout || deadline.timeRemaining() > SLICE_IDLE_BUDGET_MS)
      ) {
        if ((prewarm || warmGroups.size) && prewarmRevision !== getStaticRevision?.()) cancelPrewarm()
        const job = (activeJob =
          pendingJobs.find((candidateJob) => candidateJob.visibleGroups > 0) ||
          (pendingJobs.length && idleAvailable() ? pendingJobs[0] : null))
        if (!job) {
          if (!prewarm || !idleAvailable()) break
          prewarm.iterator.next().done && (prewarm = null)
          continue
        }
        if (!job.started) {
          // 生成器第一次 next 才真正分配缓冲，所以「开始烘焙」的计数放在这里。
          ;(job.started = true), stats.geometryAllocations++
          job.iterator = bakeIncrementally(three, job.inputs) as unknown as Generator<void, GeometryLike, undefined>
        }
        const step = job.iterator!.next()
        if (!step.done) continue
        pendingJobs.splice(pendingJobs.indexOf(job), 1),
          jobByCacheKey.delete(job.cacheKey),
          (stats.pendingBytes -= job.bytes)
        const record: GeometryRecord = {
          key: job.cacheKey,
          geometry: step.value,
          bytes: job.bytes,
          refs: 0,
          used: ++usedCounter,
          anchor: job.anchor,
        }
        recordByKey.set(record.key, record)
        for (const group of job.groups) {
          group.job = null
          if (group.warm) warmGroups.delete(group), stats.warmReady++
          else buildProxy(group, record.geometry, record), (builtSomething = true)
        }
        job.groups.clear()
      }
    } catch (error) {
      // 烘焙失败只影响当前这一个任务：撤回它，其余候选下一帧还会重新发起。
      activeJob ? (cancelJob(activeJob), stats.fallbacks++) : cancelPrewarm()
      stats.lastError = String(error)
      console.error('Incremental geometry build failed', error)
    } finally {
      const sliceDuration = now() - sliceStarted
      ;(stats.workMs += sliceDuration),
        (stats.maxSliceMs = Math.max(stats.maxSliceMs, sliceDuration)),
        evict(),
        recomputeStats(),
        builtSomething && requestFrame(),
        scheduleIfNeeded()
    }
  }

  /* ── 分组与烘焙 ── */

  function createGroup(key: string, entries: Candidate[], warm = false): RenderGroup | null {
    const group: RenderGroup = {
      key,
      warm,
      entries: entries.slice(),
      versions: entries.map((entry) => entry.rev),
      proxy: null,
      record: null,
      job: null,
      uncullable: entries.some((entry) => !entry.mesh.frustumCulled),
    }
    const mergeable =
      merge &&
      entries.every(
        (entry) =>
          entry.bake &&
          entry.geo?.canMerge &&
          (['position', 'normal', 'tangent'] as const).every((attributeName) => {
            const attribute = entry.mesh.geometry.attributes[attributeName]
            return !attribute || (attribute.array instanceof Float32Array && !attribute.normalized)
          }),
      )
    if (!mergeable) {
      if (warm) return null
      // 不能烘焙时退回行为：只有同一份 geometry 才用 InstancedMesh 合并。
      if (entries.every((entry) => entry.mesh.geometry === entries[0].mesh.geometry)) {
        buildProxy(group, entries[0].mesh.geometry, null)
        return group
      }
      stats.fallbacks++
      return null
    }
    const inputs: BakeSource[] = entries.map((entry) => ({
      geometry: entry.mesh.geometry as unknown as BakeSource['geometry'],
      matrix: entry.matrix.clone() as unknown as BakeSource['matrix'],
      box: (entry.mesh.geometry.boundingBox ?? null) as unknown as BakeSource['box'],
    }))
    group.anchor = Array.from(inputs[0].matrix.elements as ArrayLike<number>).slice(12, 15)
    // 内容键：几何 token + 相对锚点的矩阵。锚点抵消楼层整体位移，键因此可跨楼层复用。
    const cacheKey = JSON.stringify(
        entries.map((entry, entryIndex) => {
          const elements = Array.from(inputs[entryIndex].matrix.elements as ArrayLike<number>)
          for (let axis = 0; axis < 3; axis++) elements[12 + axis] -= group.anchor![axis]
          return [entry.geo!.token, elements]
        }),
      ),
      cachedRecord = recordByKey.get(cacheKey)
    if (cachedRecord) {
      if (!warm) stats.cacheHits++, buildProxy(group, cachedRecord.geometry, cachedRecord)
      return group
    }
    const runningJob = jobByCacheKey.get(cacheKey)
    if (runningJob) {
      ;(group.job = runningJob), runningJob.groups.add(group), warm || runningJob.visibleGroups++
      return group
    }
    const estimatedBytes = mergedBytes(inputs)
    if (warm) {
      recomputeStats()
      if (
        stats.bytes + estimatedBytes > maxBytes ||
        stats.cachedBytes + stats.pendingBytes + estimatedBytes > maxCachedBytes ||
        recordByKey.size + pendingJobs.length >= MAX_CACHED_GROUPS
      ) {
        stats.warmSkipped++
        return null
      }
    } else {
      // 前台任务优先：可回收的先回收，还放不下就取消没有可见分组的后台任务。
      for (const pendingJob of [...pendingJobs]) {
        if (stats.bytes + estimatedBytes <= maxBytes && recordByKey.size + pendingJobs.length < MAX_CACHED_GROUPS) break
        pendingJob.visibleGroups || cancelJob(pendingJob)
      }
      evict(estimatedBytes, 1)
    }
    if (stats.bytes + estimatedBytes > maxBytes || recordByKey.size + pendingJobs.length >= MAX_CACHED_GROUPS) {
      stats.fallbacks++
      return null
    }
    stats.cacheMisses++,
      (stats.bytes += estimatedBytes),
      (stats.pendingBytes += estimatedBytes),
      (group.job = {
        groups: new Set([group]),
        visibleGroups: warm ? 0 : 1,
        anchor: group.anchor!,
        inputs,
        cacheKey,
        bytes: estimatedBytes,
        started: false,
        iterator: null,
      }),
      pendingJobs.push(group.job),
      jobByCacheKey.set(cacheKey, group.job)
    return group
  }

  /** 用这一帧的可见候选重建分组表；内容没变的分组原样留着（代理没重建）。 */
  function rebuildGroups(visible: Candidate[]) {
    const byKey = new Map<string, Candidate[]>()
    for (const candidate of visible)
      byKey.has(candidate.key) || byKey.set(candidate.key, []), byKey.get(candidate.key)!.push(candidate)
    for (const [key, group] of groupByKey) {
      const current = byKey.get(key),
        stale =
          !current ||
          current.length < 2 ||
          current.length !== group.entries.length ||
          current.some(
            (candidate, index) => candidate !== group.entries[index] || candidate.rev !== group.versions[index],
          )
      stale && (detachGroup(group), groupByKey.delete(key))
    }
    const keptKeys = new Set<string>()
    for (const [key, current] of byKey) {
      if (current.length < 2) continue
      let group = groupByKey.get(key)
      const stale =
        !group ||
        current.length !== group.entries.length ||
        current.some(
          (candidate, index) => candidate !== group!.entries[index] || candidate.rev !== group!.versions[index],
        )
      if (stale) {
        if (group) detachGroup(group), groupByKey.delete(key)
        group = createGroup(key, current) ?? undefined
        if (group) groupByKey.set(key, group)
      }
      if (group) keptKeys.add(key)
    }
    for (const [key, group] of groupByKey) keptKeys.has(key) || (detachGroup(group), groupByKey.delete(key))
    ;(lastVisiblePairs = visible.map((candidate) => [candidate, candidate.rev])),
      stats.rebuilds++,
      evict(),
      recomputeStats(),
      scheduleIfNeeded()
  }

  /* ── 逐候选校验 ── */

  function validateCandidate(
    candidate: Candidate,
    materialSignatures: Map<MaterialLike, string | null>,
    geometryDescriptors: Map<GeometryLike, GeometryDescriptor>,
  ) {
    const mesh = candidate.mesh
    if (!isBatchable(mesh) || isDynamicObject(mesh) || !isVisibleInTree(mesh) || !mesh.layers.mask) return false
    const floorRoot = getFloorRoot?.(candidate.floor, mesh) ?? null,
      frame = frameFor(floorRoot || (scene as unknown as Object3DLike))
    if (!frame.safe) return false
    if (floorRoot) {
      // 相对楼层根：楼层整体位移只影响 frame.world，不用重烘焙。
      floorLocalMatrix.copy(mesh.matrix)
      let ancestor: Object3DLike | null = mesh.parent
      for (; ancestor && ancestor !== floorRoot; ancestor = ancestor.parent)
        floorLocalMatrix.premultiply(ancestor.matrix)
      if (ancestor !== floorRoot) return false
    } else floorLocalMatrix.multiplyMatrices(frame.inverse, mesh.matrixWorld)
    if (
      ((!candidate.transformSeen || !candidate.matrix.equals(floorLocalMatrix)) &&
        (candidate.matrix.copy(floorLocalMatrix),
        (candidate.transformSeen = true),
        (candidate.transformSafe = isOrthogonalMatrix(candidate.matrix)),
        candidate.rev++),
      !candidate.transformSafe)
    )
      return false
    const signature = materialSignature(mesh.material, materialSignatures)
    if (signature === null || signature === undefined) return false
    const descriptor = geometryDescriptor(mesh.geometry, geometryDescriptors),
      // 材质自己实现了 onBeforeCompile（且不是区域材质）时，烘焙出来的几何会缺那段注入。
      bakeable =
        !Object.hasOwn(mesh.material, 'onBeforeCompile') ||
        Boolean(
          mesh.material.userData?.plan2RegionMaterial ||
            mesh.material.environmentSourceMaterial?.userData?.plan2RegionMaterial,
        ),
      elements = candidate.matrix.elements,
      // 空间分格：只允许同一格里的合批，否则整个户型会合成一个巨大代理。
      cell = merge
        ? String(Math.floor(elements[12] / SPATIAL_CELL_METERS) + ',' + Math.floor(elements[14] / SPATIAL_CELL_METERS))
        : '',
      props = [
        frame.id,
        mesh.layers.mask,
        mesh.renderOrder,
        Number(mesh.castShadow),
        Number(mesh.receiveShadow),
        Number(mesh.frustumCulled),
        cell,
      ].join('/')
    if (
      candidate.geo === descriptor &&
      candidate.mat === signature &&
      candidate.props === props &&
      candidate.materialRef === mesh.material &&
      candidate.bake === bakeable
    )
      return true
    ;(candidate.geo = descriptor),
      (candidate.mat = signature),
      (candidate.materialRef = mesh.material),
      (candidate.props = props),
      (candidate.bake = bakeable),
      (candidate.frame = frame),
      candidate.rev++,
      (candidate.key = JSON.stringify([
        candidate.floor,
        merge && bakeable && descriptor.canMerge ? descriptor.schema : mesh.geometry.uuid,
        signature,
        props,
      ]))
    return true
  }

  /* ── 每帧驱动 ── */

  function begin(camera: CameraLike | null = null) {
    if ((restoreBatches(), (stats.batches = stats.savedDraws = 0), disposed)) return
    sceneInverse.copy(scene.matrixWorld).invert(), frustumByFloor.clear(), epoch++
    const materialSignatures = new Map<MaterialLike, string | null>(),
      geometryDescriptors = new Map<GeometryLike, GeometryDescriptor>(),
      staticRevision = getStaticRevision?.()
    ;(prewarm || warmGroups.size) && getStaticRevision && prewarmRevision !== staticRevision && cancelPrewarm()
    const visible: Candidate[] = []
    if (getStaticRevision && validatedRevision !== null && staticRevision === validatedRevision) {
      // 静态版本没变：跳过逐网格校验，直接用上一帧的候选集（只重做视锥剔除）。
      stats.fastFrames++
      for (const candidate of validCandidates)
        (merge ||
          !camera ||
          !candidate.mesh.frustumCulled ||
          frustumFor(candidate.mesh, candidate.floor, camera).intersectsObject(candidate.mesh)) &&
          visible.push(candidate)
    } else {
      stats.validations++
      validCandidates = []
      for (const candidate of candidates) {
        if (!validateCandidate(candidate, materialSignatures, geometryDescriptors)) continue
        validCandidates.push(candidate)
        ;(merge ||
          !camera ||
          !candidate.mesh.frustumCulled ||
          frustumFor(candidate.mesh, candidate.floor, camera).intersectsObject(candidate.mesh)) &&
          visible.push(candidate)
      }
      validatedRevision = staticRevision
    }
    visible.length !== lastVisiblePairs.length ||
    visible.some(
      (candidate, index) => candidate !== lastVisiblePairs[index][0] || candidate.rev !== lastVisiblePairs[index][1],
    )
      ? rebuildGroups(visible)
      : stats.reusedFrames++
    for (const group of groupByKey.values()) {
      const proxy = group.proxy
      if (!proxy) continue
      const frame = frameFor(group.entries[0].frame!.node)
      if (!frame.safe) continue
      proxy.matrix.multiplyMatrices(sceneInverse, frame.world).multiply(group.localMatrix!),
        proxy.matrixWorld.multiplyMatrices(scene.matrixWorld, proxy.matrix)
      const inFrustum =
        !merge ||
        !camera ||
        group.uncullable ||
        frustumFor(proxy, group.entries[0].floor, camera).intersectsObject(proxy)
      for (const entry of group.entries) (entry.mesh.visible = false), hiddenMeshes.push(entry.mesh)
      inFrustum && (scene.add(proxy), addedProxies.push(proxy), stats.batches++),
        (stats.savedDraws += group.entries.length - (inFrustum ? 1 : 0))
    }
    groupByKey.size || (evict(), recomputeStats())
    scheduleIfNeeded()
  }

  /* ── 预热 ── */

  function* walkNodes(node: Object3DLike): Generator<Object3DLike, void, undefined> {
    yield node
    for (const child of node.children) yield* walkNodes(child)
  }

  /** 预热扫描：只把「会变成合并分组」的几何烘焙进缓存，不生成任何代理。 */
  function* prewarmScan(roots: Object3DLike[]): Generator<void, void, undefined> {
    const materialSignatures = new Map<MaterialLike, string | null>(),
      geometryDescriptors = new Map<GeometryLike, GeometryDescriptor>()
    stats.warmScans++
    for (const root of roots) {
      const byKey = new Map<string, Candidate[]>()
      for (const node of walkNodes(root)) {
        const candidate = makeCandidate(node)
        stats.warmVisited++
        if (
          candidate &&
          validateCandidate(candidate, materialSignatures, geometryDescriptors) &&
          (byKey.has(candidate.key) || byKey.set(candidate.key, []), byKey.get(candidate.key)!.push(candidate))
        )
          yield
        else yield
      }
      for (const [key, entries] of byKey) {
        if (entries.length > MAX_WARM_GROUP_SIZE) {
          stats.warmSkipped++
          yield
          continue
        }
        if (entries.length > 1) {
          const group = createGroup(key, entries, true)
          group?.job && warmGroups.add(group)
        }
        yield
      }
    }
  }

  function prewarmFloors(roots: Object3DLike[], revision?: unknown) {
    if (disposed || !getStaticRevision) return
    if (
      requestedPrewarmRevision === revision &&
      roots.length === prewarmRoots.length &&
      roots.every((root, index) => root === prewarmRoots[index])
    ) {
      scheduleIfNeeded()
      return
    }
    cancelPrewarm(), (prewarmRoots = roots.slice()), (requestedPrewarmRevision = revision)
    if (roots.length) {
      prewarmRevision = getStaticRevision()
      prewarm = { iterator: prewarmScan(prewarmRoots) }
    }
    scheduleIfNeeded()
  }

  return {
    prepare,
    begin,
    restore: restoreBatches,
    prewarm: prewarmFloors,
    cancelPrewarm,
    stats,
    dispose() {
      if (disposed) return
      ;(disposed = true), clearAll()
      for (const record of [...recordByKey.values()]) disposeRecord(record)
      recomputeStats(),
        (candidates = []),
        (preparedRoot = null),
        (preparedRevisionToken = null),
        (materialSignatureByMaterial = new WeakMap()),
        (geometryDescriptorByGeometry = new WeakMap()),
        (frameByNode = new WeakMap()),
        renderer.render === wrappedRender && (renderer.render = originalRender)
    },
  }
}

/* ======================================================================
 * orbit-controls
 * ====================================================================== */

/**
 * OrbitControls 本地包装（B6）。
 *
 * vendor 的 0.187.0 没有 `rotateSmoothing` / `rotateSmoothingThreshold` /
 * `touchDragThreshold` 这三个字段，直接赋值等于写进对象但没人读：
 * 视觉上就是「没有平滑」，触屏还会被 1px 抖动带跑。这里在包装层实现：
 *
 * - `_rotateLeft/_rotateUp` 只累积目标增量，由 `update(dt)` 按指数平滑消费；
 * - damping 按 `dt` 归一化，120Hz 与 60Hz 的手感一致；
 * - 触摸移动小于 `touchDragThreshold` 时拦截事件，避免误触旋转。
 */
type StudioOrbitControlsOptions = {
  rotateSmoothing?: number
  rotateSmoothingThreshold?: number
  touchDragThreshold?: number
}

/**
 * 松手后的惯性滑行剩余量低于这两个值就直接停：剩下的总位移约 1px，肉眼看不出「提前停」，
 * 但 vendor 只在每帧位移 < 1e-3 世界单位时才报静止，按阻尼衰减要多渲染约 2s 的亚像素帧。
 */
const GLIDE_STOP_RADIANS = 0.002
const GLIDE_STOP_PAN = 0.001
/** vendor `_STATE.NONE`：没有按住的指针（拖拽中剩余增量里还有未消费的输入，不能截断）。 */
const ORBIT_STATE_NONE = -1

/** 包装层与调用方读写的 vendor 私有字段：@types/three 只声明公开 API（其余字段由泛型 C 原样透传）。 */
type RotatableOrbitControls = {
  dampingFactor?: number
  state?: number
  _sphericalDelta: { theta: number; phi: number }
  _panOffset?: { lengthSq(): number; set(x: number, y: number, z: number): unknown }
  _quat: { identity(): unknown }
  _quatInverse: { identity(): unknown }
  _rotateLeft: (angle: number) => void
  _rotateUp: (angle: number) => void
  update: (deltaSeconds?: number | null) => unknown
  dispose?: () => void
}

type OrbitControlsConstructor = new (camera: never, domElement: HTMLElement) => object

function settleSphericalGlide(sphericalDelta: RotatableOrbitControls['_sphericalDelta']) {
  sphericalDelta &&
    Math.abs(sphericalDelta.theta) < GLIDE_STOP_RADIANS &&
    Math.abs(sphericalDelta.phi) < GLIDE_STOP_RADIANS &&
    (sphericalDelta.theta = sphericalDelta.phi = 0)
}

export function createStudioOrbitControls<C extends OrbitControlsConstructor>(
  OrbitControlsClass: C,
  camera: ConstructorParameters<C>[0],
  domElement: HTMLElement,
  { rotateSmoothing = 8, rotateSmoothingThreshold = 0.000001, touchDragThreshold = 0 }: StudioOrbitControlsOptions = {},
) {
  const controls = new OrbitControlsClass(camera, domElement) as InstanceType<C> & RotatableOrbitControls,
    baseDampingFactor = Number(controls.dampingFactor) || 0.22,
    baseRotateLeft = controls._rotateLeft.bind(controls),
    baseRotateUp = controls._rotateUp.bind(controls),
    baseUpdate = controls.update.bind(controls)
  let pendingTheta = 0,
    pendingPhi = 0,
    touchStart: { x: number; y: number; moved: boolean } | null = null

  // 输入只入队，统一在 update 里按时间消费。
  controls._rotateLeft = (angle: number) => {
    pendingTheta += angle
  }
  controls._rotateUp = (angle: number) => {
    pendingPhi += angle
  }

  controls.update = (deltaSeconds: number | null = null) => {
    const deltaTime = Math.max(
        1 / 240,
        Math.min(1 / 20, Number.isFinite(deltaSeconds as number) ? Number(deltaSeconds) : 1 / 60),
      ),
      smoothingAlpha = rotateSmoothing > 0 ? 1 - Math.exp(-rotateSmoothing * deltaTime) : 1,
      appliedTheta = pendingTheta * smoothingAlpha,
      appliedPhi = pendingPhi * smoothingAlpha
    ;(pendingTheta -= appliedTheta), (pendingPhi -= appliedPhi)
    Math.abs(pendingTheta) < rotateSmoothingThreshold && (pendingTheta = 0)
    Math.abs(pendingPhi) < rotateSmoothingThreshold && (pendingPhi = 0)
    appliedTheta && baseRotateLeft(appliedTheta), appliedPhi && baseRotateUp(appliedPhi)
    // 阻尼原本按「每次 update 衰减 22%」写死，帧率翻倍衰减也翻倍；
    // 用 60Hz 等效换算回本帧的衰减系数。
    controls.dampingFactor =
      deltaTime === 1 / 60 ? baseDampingFactor : 1 - Math.pow(1 - baseDampingFactor, deltaTime * 60)
    try {
      return baseUpdate(deltaSeconds)
    } finally {
      controls.dampingFactor = baseDampingFactor
      stopSubPixelGlide()
    }
  }

  function stopSubPixelGlide() {
    if (controls.state !== ORBIT_STATE_NONE || pendingTheta || pendingPhi) return
    settleSphericalGlide(controls._sphericalDelta)
    const panOffset = controls._panOffset
    panOffset && panOffset.lengthSq() < GLIDE_STOP_PAN * GLIDE_STOP_PAN && panOffset.set(0, 0, 0)
  }

  if (touchDragThreshold > 0) {
    const handleTouchPointerDown = (pointerEvent: PointerEvent) => {
        pointerEvent.pointerType === 'touch' &&
          (touchStart = { x: pointerEvent.clientX, y: pointerEvent.clientY, moved: false })
      },
      handleTouchPointerMove = (pointerEvent: PointerEvent) => {
        if (!touchStart || pointerEvent.pointerType !== 'touch' || touchStart.moved) return
        // 捕获阶段先于 OrbitControls 的监听器执行：阈值内直接吞掉，防止误旋转。
        if (Math.hypot(pointerEvent.clientX - touchStart.x, pointerEvent.clientY - touchStart.y) < touchDragThreshold) {
          pointerEvent.stopImmediatePropagation()
          return
        }
        touchStart.moved = true
      },
      handleTouchPointerEnd = () => {
        touchStart = null
      },
      touchListenerOptions = { capture: true } as const
    domElement.addEventListener('pointerdown', handleTouchPointerDown, touchListenerOptions)
    domElement.addEventListener('pointermove', handleTouchPointerMove, touchListenerOptions)
    domElement.addEventListener('pointerup', handleTouchPointerEnd, touchListenerOptions)
    domElement.addEventListener('pointercancel', handleTouchPointerEnd, touchListenerOptions)
    const baseDispose = controls.dispose?.bind(controls)
    controls.dispose = () => {
      domElement.removeEventListener('pointerdown', handleTouchPointerDown, touchListenerOptions),
        domElement.removeEventListener('pointermove', handleTouchPointerMove, touchListenerOptions),
        domElement.removeEventListener('pointerup', handleTouchPointerEnd, touchListenerOptions),
        domElement.removeEventListener('pointercancel', handleTouchPointerEnd, touchListenerOptions),
        baseDispose?.()
    }
  }

  return Object.assign(controls, {
    rotateSmoothing,
    rotateSmoothingThreshold,
    touchDragThreshold,
  }) as InstanceType<C> &
    Pick<RotatableOrbitControls, '_quat' | '_quatInverse' | '_sphericalDelta'> &
    Required<StudioOrbitControlsOptions>
}

/* ======================================================================
 * preview-resources
 * ====================================================================== */

/**
 * 预览资源的延后回收（`studio-preview-resources`）。
 *
 * 编辑器重建预览场景时，旧资源不能立刻释放（正在渲染的帧还持有引用），
 * 统一挂到交接队列，等下一次安全的空闲点再销毁。
 */

type PreviewResourceHandoff = {
  /** 把资源排进回收队列；交接阶段已结束则返回 false。 */
  retire: (resource: any) => boolean
  /** 在交接区内执行任务；任务抛错时仍会清理队列。 */
  run: <T>(task: () => T, flushAfter?: boolean) => T
  /** 立即清空队列。 */
  release: () => void
}

export function createPreviewResourceHandoff(disposeResource: (resource: any) => void): PreviewResourceHandoff {
  let isHandingOff = false
  const pendingResources = new Set<any>()

  function flushPending() {
    const resources = [...pendingResources]
    pendingResources.clear()
    for (const resource of resources) disposeResource(resource)
  }

  return {
    retire(resource) {
      if (isHandingOff) return false
      pendingResources.add(resource)
      return true
    },
    run(task, flushAfter = true) {
      // 已在交接中，或明确要求「先回收再直接跑」，都不再包裹一层交接。
      if (isHandingOff || (flushPending(), !flushAfter)) return task()
      isHandingOff = true
      let didSucceed = false
      try {
        const result = task()
        didSucceed = true
        return result
      } finally {
        isHandingOff = false
        didSucceed || flushPending()
      }
    },
    release: flushPending,
  }
}

/* ======================================================================
 * render-context
 * ====================================================================== */

/**
 * StudioRenderContext —— `studio-app.ts` 的 `runStudioRenderLoop` 宿主闭包里可变状态的显式上下文。
 *
 * 由 `ops/studio/studio_state_context.mjs --emit-ctx` 依据宿主 `let` 声明生成（可手工润色）：
 * 字段顺序 / 类型 / 初值一一对应。**纯字面量初值**已搬进工厂；**初值依赖宿主作用域**的字段
 * 只放占位值（`undefined` / `false` / `0` / `""`），由宿主在**原 `let` 位置**写回真值，
 * 因此不会出现「先读到占位值」的窗口。
 *
 * 显式字段类型（禁止 `{[key:string]: any}` 开放袋子）。类型按「能精确就精确」推导：
 * 29/72 个字段是精确类型（原注解 / `ReturnType<typeof f>` / `InstanceType<typeof X>` / 字面量）；
 * 其余 43 个退 `any`：宿主里本就不自足（原文件自己的 `: any` 注解，或本地私有类型）。
 * **不要**把退化成 `any` 的 receiver 当小事 —— 宿主里 `ctx.x.items.map(cb)` 一旦 receiver 是 `any`，
 * `cb` 就退化成隐式 `any`（`TS7006`），精确类型的价值正是在这里。
 */
interface StudioRenderContext {
  unusedRenderHandle: any
  lastRenderSignature: string
  cacheEpoch: number
  lastStateJson: string
  unusedRenderState: any
  unusedRenderCounter: number
  floorRetentionService: any
  sceneRetentionService: any
  releaseCurtains: any
  releaseTelevisionScreens: any
  releaseStartupDeviceSync: any
  shouldRefreshGeometry: boolean
  geometryRootRef: any
  geometryKeyRef: any
  shadowLights: any
  geometryBoxes: any
  backgroundBoundaries: any
  invalidationBounds: any
  isBackgroundVisible: any
  isOrbitEnabled: boolean
  cameraRootRef: any
  cameraFirstChildRef: any
  syncTargets: any
  cameraRestoreState: any
  savedCameraState: any
  orbitTargetVector: any
  orbitTargetAnchor: any
  hasBaseLightingApplied: boolean
  renderRootRef: any
  renderKeyRef: any
  renderViewRef: any
  viewportBaseCamera: any
  overviewStackOption: any
  transitionRange: any
  cameraViewMode: string
  shouldEnablePan: boolean
  shouldEnableZoom: boolean
  isPerspectiveCameraMode: boolean
  cameraForwardVector: any
  isSnapshotMode: boolean
  isRenderLoopOverviewMode: boolean
  isViewTransitioning: boolean
  stereoSampleIndex: number
  lastViewOffsetSignature: string
  cameraMotionSpec: any
  renderTickCounter: number
  reflectionPassCounter: number
  overviewTimeoutHandle: any
  isEntranceComplete: boolean
  hasControlsRestored: boolean
  isPresentationRunning: boolean
  presentationHandle: any
  pendingCameraState: any
  pendingTransitionSpec: any
  shouldResetCamera: boolean
  runStudioRenderLoopLightsByItemKey: any
  lightRecordsByItemKey: any
  reflectionModeIndex: any
  isReflectionEnabled: any
  previousReflectionEnabled: any
  isReflectionDisabled: any
  reflectionDetailMode: any
  isShadowReady: boolean
  hasEffectsPrepared: boolean
  isStartupPresentationDone: boolean
  shouldStartPresentation: any
  isReflectionsSuspended: boolean
  shouldSuspendReflections: boolean
  hasShadowBoost: boolean
  shadowBoostStart: any
  isShadowBoostActive: boolean
  previousSceneSnapshot: any
  /** 外观面板未夹紧的地面反射设置（闲/动预算夹紧前的基准）。 */
  appearanceGroundReflection: Record<string, unknown> | null
}

export function createStudioRenderContext(): StudioRenderContext {
  return {
    unusedRenderHandle: null,
    lastRenderSignature: '',
    cacheEpoch: 0,
    lastStateJson: '{}',
    unusedRenderState: null,
    unusedRenderCounter: 1,
    floorRetentionService: null,
    sceneRetentionService: null,
    releaseCurtains: null,
    releaseTelevisionScreens: null,
    releaseStartupDeviceSync: null,
    shouldRefreshGeometry: false,
    geometryRootRef: undefined,
    geometryKeyRef: undefined,
    shadowLights: [],
    geometryBoxes: [],
    backgroundBoundaries: [],
    invalidationBounds: [],
    isBackgroundVisible: undefined,
    isOrbitEnabled: false,
    cameraRootRef: undefined,
    cameraFirstChildRef: undefined,
    syncTargets: [],
    cameraRestoreState: undefined,
    savedCameraState: undefined,
    orbitTargetVector: undefined,
    orbitTargetAnchor: undefined,
    hasBaseLightingApplied: false,
    renderRootRef: undefined,
    renderKeyRef: undefined,
    renderViewRef: undefined,
    viewportBaseCamera: null,
    overviewStackOption: undefined,
    transitionRange: null,
    cameraViewMode: 'free',
    shouldEnablePan: true,
    shouldEnableZoom: true,
    isPerspectiveCameraMode: false,
    cameraForwardVector: null,
    isSnapshotMode: false,
    isRenderLoopOverviewMode: false,
    isViewTransitioning: false,
    stereoSampleIndex: 0,
    lastViewOffsetSignature: '',
    cameraMotionSpec: null,
    renderTickCounter: 0,
    reflectionPassCounter: 0,
    overviewTimeoutHandle: null,
    isEntranceComplete: false,
    hasControlsRestored: false,
    isPresentationRunning: false,
    presentationHandle: null,
    pendingCameraState: undefined,
    pendingTransitionSpec: undefined,
    shouldResetCamera: false,
    runStudioRenderLoopLightsByItemKey: undefined,
    lightRecordsByItemKey: undefined,
    reflectionModeIndex: undefined,
    isReflectionEnabled: undefined,
    previousReflectionEnabled: undefined,
    isReflectionDisabled: undefined,
    reflectionDetailMode: undefined,
    isShadowReady: false,
    hasEffectsPrepared: false,
    isStartupPresentationDone: false,
    shouldStartPresentation: undefined,
    isReflectionsSuspended: false,
    shouldSuspendReflections: false,
    hasShadowBoost: false,
    shadowBoostStart: null,
    isShadowBoostActive: true,
    previousSceneSnapshot: [],
    appearanceGroundReflection: null,
  }
}

/* ======================================================================
 * resource-policy
 * ====================================================================== */

/**
 * 交互式预览（3D 场景）的资源策略：按设备能力给接触阴影、反射、动效定预算。
 * 桌面端（G=true）才启用这些预算，移动端走更保守的默认值。
 *
 * WaveUI-C：运动路径保持锐利/省预算；闲时/近场可升 anisotropy、反射分辨率与接触影。
 * 禁止默认 perf-low / 永久全局砍阴影。
 */
import { urlFlag } from './render-kit/url-flags'
import {
  STUDIO_COMPAT_MAX_PIXEL_RATIO,
  STUDIO_COMPAT_REFLECTION_RESOLUTION,
  STUDIO_COMPAT_SUN_SHADOW_MAP_SIZE,
  isStudioCompatMode,
} from './gpu-compat'

export const interactionResourcePolicy = Object.freeze({
  contactShadows: Object.freeze({
    /** 运动 / 冷启动预算（嵌入式舞台）。 */
    resolution: 512,
    surfaceResolution: 128,
    maxSurfaceLevels: 16,
    /** 闲时升一档：脚下接触影更软，不改运动路径。 */
    idleResolution: 1024,
    idleSurfaceResolution: 256,
  }),
  reflections: Object.freeze({
    /** 运动中上限（低端/拖拽时保帧）。 */
    maxResolution: 256,
    /** 闲时 / 高端墙板：大墙面地板清晰到 512（外观设置仍可自行选 256/512/768）。 */
    idleMaxResolution: 512,
    inactiveBudget: 8388608,
    maxInactiveRecords: 2,
    insideIdleMs: 10000,
  }),
  textures: Object.freeze({
    motionAnisotropy: 4,
    idleAnisotropy: 16,
  }),
  motion: Object.freeze({
    // 桌面清晰优先；低端墙板仍可通过 appearance.motionRenderScale / performanceMode 下调。
    maxPixelRatio: 1.5,
    maxSamples: 2,
  }),
  reuseLightMatrices: true,
  stageSunShadow: Object.freeze({
    enabled: true,
    mapSize: 1024,
    // VSM 在 1m 级墙面上很容易出漏光条纹：负 bias 收一点自阴影，normalBias 撑开
    // 大平面的采样偏移。
    bias: -0.0006,
    normalBias: 0.02,
  }),
})

/**
 * 反射分辨率预算：运动压到 maxResolution；闲时恢复外观档（含 512/768，不压低用户更高档）。
 * 低端设备全程卡在 maxResolution。`idleMaxResolution` 文档化为闲时目标上限参考。
 *
 * 兼容模式（GPU 崩溃熔断，见 `studio-gpu-compat.ts`）再压到 256：反射是每帧多一趟
 * 全屏捕获 + 一条额外的 resolve，是最容易把 GPU 看门狗拖超时的可选项。
 */
export function resolveReflectionResolution(isIdle: boolean, appearanceResolution: number): number {
  const { maxResolution } = interactionResourcePolicy.reflections
  if (isStudioCompatMode()) {
    return Math.min(appearanceResolution || STUDIO_COMPAT_REFLECTION_RESOLUTION, STUDIO_COMPAT_REFLECTION_RESOLUTION)
  }
  if (isLowEndDevice() || !isIdle) return Math.min(appearanceResolution, maxResolution)
  return appearanceResolution
}

/** 贴图各向异性：闲时升到设备上限夹紧后的 idle 档；运动维持较低预算。 */
export function resolveTextureAnisotropy(isIdle: boolean, deviceMax = 1): number {
  const budget = isIdle
    ? interactionResourcePolicy.textures.idleAnisotropy
    : interactionResourcePolicy.textures.motionAnisotropy
  return Math.min(Math.max(1, deviceMax || 1), budget)
}

/**
 * 太阳光阴影贴图分辨率（B12）。
 *
 * 舞台沿用 `stageSunShadow` 的静态预算；编辑器默认 2048，移动端/低端设备降到 1024
 * （阴影边缘略糊，但首帧阴影图渲染成本减半）。
 */
export function resolveSunShadowMapSize(isEmbedStageMode: boolean): number {
  if (isEmbedStageMode) return interactionResourcePolicy.stageSunShadow.mapSize
  // 兼容模式：阴影图渲染是场景重建里最贵的一趟，先降到 1024（边缘略糊，但先不崩）。
  if (isStudioCompatMode()) return STUDIO_COMPAT_SUN_SHADOW_MAP_SIZE
  return isLowEndDevice() ? 1024 : 2048
}

/**
 * 编辑器（非嵌入舞台）一帧内允许烘焙几层接触阴影。
 *
 * 旧值 `Infinity`：多层户型的冷启动会在**一帧**里连做 N 次「1024² 接触图 + 表面图集」
 * 全屏烘焙。GPU 看门狗按「单次提交耗时」判超时，这种一帧几十毫秒起步的提交正是它的
 * 目标，崩了之后浏览器还会把 GPU 进程降级成 `--use-gl=disabled`（3D 直接不可用）。
 * 拆帧对最终结果没有影响：控制器把剩余楼层放回待办并 requestFrame，只是多几帧才补齐。
 */
export const EDITOR_CONTACT_SHADOW_CAPTURES_PER_SYNC = 2

/** 移动端 / 低端设备判定：粗指针、<=4GB 内存或 <=4 逻辑核都按低端处理。 */
function isLowEndDevice(): boolean {
  if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return true
  if (typeof navigator === 'undefined') return false
  const memoryGb = Number(navigator.deviceMemory)
  const logicalCores = Number(navigator.hardwareConcurrency)
  return (memoryGb > 0 && memoryGb <= 4) || (logicalCores > 0 && logicalCores <= 4)
}

export function idleRenderPixelRatio(renderScale: number): number {
  const devicePixelRatio = globalThis.devicePixelRatio || 1
  const flag = urlFlag('dpr-cap')
  if (flag === 'legacy') return clampCompatPixelRatio(Math.min(devicePixelRatio, 1.6) * renderScale)
  const cap = Number(flag)
  const limit = flag !== null && Number.isFinite(cap) && cap >= 0.5 ? cap : 2
  return clampCompatPixelRatio(Math.min(Math.min(devicePixelRatio, limit) * renderScale, limit))
}

/**
 * 兼容模式的像素比封顶（GPU 崩溃熔断，见 `studio-gpu-compat.ts`）。
 *
 * DPR 2 时像素数是 DPR 1 的 4 倍，是 GPU 负载最直接的一阶项；放在这里是因为所有
 * 渲染档位最终都经过 `idleRenderPixelRatio`，一处收口比在每个调用点各写一次可靠。
 */
function clampCompatPixelRatio(ratio: number): number {
  if (!isStudioCompatMode()) return ratio
  return Math.min(ratio, STUDIO_COMPAT_MAX_PIXEL_RATIO)
}
