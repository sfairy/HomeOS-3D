import { createRenderLightIndex } from '@/studio/bridge/scene/render-light-index'
import { layerLightFailed, layerLightRecovered } from '../../shared/degradation'
import { createStripWallVisibility, stripLightLtcTextures } from '../lights/strip-light'
import { captureRendererTargetState, restoreRendererTargetState } from '../render-kit/renderer-state'

interface ShadowCopyBox {
  min: { x: number; y: number; z?: number }
  max: { x: number; y: number; z?: number }
  /** `THREE.Box3` 上有这个标量字段；二维 box 没有。 */
  isBox3?: boolean
}

/** 只用到 three 纹理的数组层标记。 */
interface ShadowCopyTexture {
  isDataArrayTexture?: boolean
}

/** 只用到 three 渲染器状态与纹理属性表的这一小部分。 */
interface ShadowCopyRenderer {
  getContext?(): unknown
  properties: {
    get(texture: ShadowCopyTexture): { __webglTexture?: WebGLTexture }
  }
  state: {
    bindFramebuffer(target: number, framebuffer: WebGLFramebuffer | null): void
    setScissorTest(enabled: boolean): void
  }
  copyTextureToTexture(
    source: ShadowCopyTexture,
    target: ShadowCopyTexture,
    sourceBox: ShadowCopyBox,
    targetOrigin: { x: number; y: number; z?: number },
  ): void
}

export interface ShadowTextureCopy {
  /** 把 `source` 的 `sourceBox` 区域拷到 `target` 的 `targetOrigin`（`z` 为数组层）。 */
  copy(
    source: ShadowCopyTexture,
    target: ShadowCopyTexture,
    sourceBox: ShadowCopyBox,
    targetOrigin: { x: number; y: number; z?: number },
  ): void
  release(): void
}

function createFallbackCopy(renderer: ShadowCopyRenderer): ShadowTextureCopy {
  return {
    copy: (source, target, sourceBox, targetOrigin) =>
      renderer.copyTextureToTexture(source, target, sourceBox, targetOrigin),
    release() {},
  }
}

export function createShadowTextureCopy(renderer: ShadowCopyRenderer): ShadowTextureCopy {
  const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined
  // WebGL1（或上下文已销毁）没有 blit，直接给 three 的逐纹理路径。
  if (!gl || typeof gl.blitFramebuffer !== 'function') return createFallbackCopy(renderer)
  let readFramebuffer: WebGLFramebuffer | null = null,
    drawFramebuffer: WebGLFramebuffer | null = null

  function release() {
    readFramebuffer && gl?.deleteFramebuffer(readFramebuffer),
      drawFramebuffer && gl?.deleteFramebuffer(drawFramebuffer),
      (readFramebuffer = drawFramebuffer = null)
  }

  function attachLayer(target: number, texture: ShadowCopyTexture, layer: number) {
    const webglTexture = renderer.properties.get(texture).__webglTexture
    if (!webglTexture) throw new Error('阴影复制纹理尚未分配')
    if (texture.isDataArrayTexture) gl!.framebufferTextureLayer(target, gl!.COLOR_ATTACHMENT0, webglTexture, 0, layer)
    else gl!.framebufferTexture2D(target, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, webglTexture, 0)
  }

  return {
    release,
    copy(source, target, sourceBox, targetOrigin) {
      if (gl.isContextLost()) throw new Error('显卡上下文丢失，取消阴影复制')
      const previousReadFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
        previousDrawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
        wasScissorTestEnabled = gl.isEnabled(gl.SCISSOR_TEST)
      try {
        if (
          ((readFramebuffer ||= gl.createFramebuffer()),
          (drawFramebuffer ||= gl.createFramebuffer()),
          !readFramebuffer || !drawFramebuffer)
        )
          throw new Error('无法创建阴影复制缓冲')
        // 用 three 的 state 而不是裸 gl 调用：它能保证 three 内部的缓存跟着一起失效。
        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer)
        renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFramebuffer)
        renderer.state.setScissorTest(false)
        const copyWidth = sourceBox.max.x - sourceBox.min.x,
          copyHeight = sourceBox.max.y - sourceBox.min.y,
          // 与上游一致：`max.z - min.z` 就是层数（`[0,1]` 表示 1 层），不要再 +1。
          copyLayers = sourceBox.isBox3 ? (sourceBox.max.z || 0) - (sourceBox.min.z || 0) : 1
        for (let layerIndex = 0; layerIndex < copyLayers; layerIndex++) {
          attachLayer(gl.READ_FRAMEBUFFER, source, (sourceBox.min.z || 0) + layerIndex)
          attachLayer(gl.DRAW_FRAMEBUFFER, target, (targetOrigin.z || 0) + layerIndex)
          gl.blitFramebuffer(
            sourceBox.min.x,
            sourceBox.min.y,
            sourceBox.max.x,
            sourceBox.max.y,
            targetOrigin.x,
            targetOrigin.y,
            targetOrigin.x + copyWidth,
            targetOrigin.y + copyHeight,
            gl.COLOR_BUFFER_BIT,
            gl.NEAREST,
          )
        }
      } finally {
        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, previousReadFramebuffer)
        renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousDrawFramebuffer)
        renderer.state.setScissorTest(wasScissorTestEnabled)
      }
    },
  }
}

/**
 * 分层方向光阴影（上游 `studio-floor-directional-shadow.js`，）。
 *
 * ## 问题
 *
 * 一张方向光阴影贴图是**整栋楼共用**的。大户型里楼下的树、楼上的挑檐都在同一张图上，
 * 512×512 分到每层只剩几十个像素，阴影边缘全是锯齿。只能加大贴图尺寸，显存跟着涨。
 *
 * ## 做法
 *
 * 1. 每层算出自己的**投影裁剪矩形**：把该层的投影物体包围盒投到光空间，取并集，外扩 padding，
 * 再按 32 的整数倍对齐（纹理块对齐，避免每次微调都重分配）；
 * 2. 所有层的裁剪矩形取最大宽度/高度，分配一张 **`DataArrayTexture`**（层数 = 楼层数）；
 * 3. 逐层把方向光移到「该层锚点空间」重新渲染阴影，只画这一层；
 * 4. 着色器按当前楼层取对应层，并用 `cropUv` 把坐标映射回裁剪矩形。
 *
 * 效果：每层都拿满了整张图的分辨率，总显存只涨「层数 × 裁剪面积」，且裁剪矩形是紧贴几何的。
 *
 * ## 为什么带「保留已离开楼层」的 `retainDetachedFloors`
 *
 * 切层瞬间旧层还在淡出（`floorTransitionLeaving`），如果立刻把它的层从纹理数组里拿掉，
 * 淡出的那几帧会采样到别的层的阴影 —— 表现为「楼层切换时阴影闪一下」。默认保留同签名的旧层。
 *
 * 本项目的 three 是浏览器直载的外部模块，编译期只有宽泛的影子声明，所以这里用最小结构化
 * 接口描述用到的部分。
 */

/** 阴影裁剪矩形（像素坐标，左上原点）。 */
interface ShadowCrop {
  x: number
  y: number
  width: number
  height: number
}

interface ShadowCropPlan {
  /** 对齐后的统一裁剪宽度（所有层共用）。 */
  width: number
  /** 对齐后的统一裁剪高度（所有层共用）。 */
  height: number
  crops: ShadowCrop[]
}

/** 可参与投影计算的顶点。 */
interface ShadowPoint {
  x: number
  y: number
  z: number
  clone(): ShadowPoint
  set(x: number, y: number, z: number): ShadowPoint
  applyMatrix4(matrix: unknown): ShadowPoint
}

interface ShadowBox3 {
  min: ShadowPoint
  max: ShadowPoint
  isEmpty(): boolean
  clone(): ShadowBox3
  applyMatrix4(matrix: unknown): ShadowBox3
  union(box: ShadowBox3): ShadowBox3
  intersectsBox?(box: ShadowBox3): boolean
}

/** `THREE.Vector4` 的最小契约（裁剪 UV）。 */
interface ShadowVector4 {
  toArray(array: unknown, offset?: number): number[]
}

/** 投影物体（网格 / 实例化网格 / 蒙皮网格）。 */
interface FloorShadowObject {
  isInstancedMesh?: boolean
  isSkinnedMesh?: boolean
  isMesh?: boolean
  castShadow?: boolean
  receiveShadow?: boolean
  visible?: boolean
  matrixWorld: FloorMatrix4
  parent?: FloorShadowObject | null
  userData?: Record<string, unknown>
  geometry?: {
    boundingBox?: ShadowBox3 | null
    computeBoundingBox?(): void
  } | null
  boundingBox?: ShadowBox3 | null
  computeBoundingBox?(): void
  traverse?(callback: (node: FloorShadowObject) => void): void
}

/** 一个楼层的阴影源。 */
interface FloorShadowSource {
  id: string
  anchor: FloorLightNode
  bounds: ShadowBox3
  shadowObjects: FloorShadowObject[]
  frameFromAnchor: FloorMatrix4
  /** 由 `planProjections` 填：该层在光空间的投影矩阵。 */
  projection?: FloorMatrix4 | null
  /** 由 `planFloorShadowCrops` 填：该层在阴影图里占的矩形。 */
  crop?: ShadowCrop
  /** 影响阴影的「光照签名」，用来判断旧层能否复用。 */
  signature?: string
  layer?: number
  /** 以下字段在「已经渲染进纹理数组」之后才存在（`captureFloor` 产出）。 */
  cropUv?: ShadowVector4
  light?: FloorLightNode
  matrix?: FloorMatrix4
  anchorWorld?: FloorMatrix4
  bias?: number
  normalBias?: number
  intensity?: number
}

/** `THREE.Vector2` / `Vector3` / `Vector4` / `Color` 的粗略面。 */
interface ShadowVec2 {
  x: number
  y: number
}

interface FloorShadowThree {
  Matrix4: new () => FloorMatrix4
  Vector4: new (
    x?: number,
    y?: number,
    z?: number,
    w?: number,
  ) => { toArray(array: unknown, offset?: number): number[] }
  Vector3: new (x?: number, y?: number, z?: number) => ShadowPoint
  Vector2: new (x?: number, y?: number) => ShadowVec2
  Box2: new (min?: ShadowVec2, max?: ShadowVec2) => unknown
  Box3: new (min?: ShadowPoint, max?: ShadowPoint) => ShadowBox3
  Color: new (color?: number) => unknown
  WebGLRenderTarget: new (width: number, height: number, options?: Record<string, unknown>) => ShadowRenderTarget
  WebGLArrayRenderTarget: new (
    width: number,
    height: number,
    depth: number,
    options?: Record<string, unknown>,
  ) => ShadowArrayRenderTarget
  RGFormat: number
  HalfFloatType: number
  LinearFilter: number
}

interface ShadowRenderTarget {
  texture?: unknown
  depth?: number
  dispose(): void
}

interface ShadowArrayRenderTarget extends ShadowRenderTarget {
  texture: { generateMipmaps?: boolean }
  depth: number
}

/** `THREE.DirectionalLight` 的最小契约（含 `shadow` 子系统）。 */
export interface FloorDirectionalLight extends Omit<FloorLightNode, 'target'> {
  position: { set(x: number, y: number, z: number): void; clone(): unknown; applyMatrix4(matrix: unknown): unknown }
  target: {
    position: { set(x: number, y: number, z: number): void; clone(): unknown; applyMatrix4(matrix: unknown): unknown }
    updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void
  }
  shadow: {
    map: ShadowRenderTarget | null
    mapPass: ShadowRenderTarget | null
    matrix: FloorMatrix4
    camera: { projectionMatrix: { elements: ArrayLike<number> } }
    mapSize: { x: number; y: number; toArray(): number[] }
    radius: number
    blurSamples: number
    bias: number
    normalBias: number
    intensity: number
    autoUpdate: boolean
    needsUpdate: boolean
    updateMatrices(light: unknown): void
  }
  updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void
}

interface ShadowRenderer {
  getRenderTarget(): unknown
  getActiveCubeFace?(): number
  getActiveMipmapLevel?(): number
  getViewport(target: unknown): unknown
  getScissor(target: unknown): unknown
  getScissorTest(): boolean
  getClearColor(target: unknown): unknown
  getClearAlpha(): number
  setRenderTarget(target: unknown, cubeFace?: number, mipLevel?: number): void
  setViewport(viewport: unknown): void
  setScissor(scissor: unknown): void
  setScissorTest(enabled: boolean): void
  setClearColor(color: unknown, alpha?: number): void
  clear?(color: boolean, depth: boolean, stencil: boolean): void
  initRenderTarget(target: unknown): void
  copyTextureToTexture(source: unknown, target: unknown, sourceBox: unknown, targetOrigin: unknown): void
}

interface FloorDirectionalShadowOptions {
  THREE: FloorShadowThree
  renderer: ShadowRenderer
  scene: { updateMatrixWorld(force: boolean): void; traverse(callback: (node: FloorShadowObject) => void): void }
  /** 真正渲染阴影图（内部会 `light.shadow.updateMatrices` + `renderer.render`）。 */
  renderDepth(light: FloorDirectionalLight): void
  requestFrame(): void
  /** 楼层淡出期间保留旧层，避免切换时阴影闪烁。 */
  retainDetachedFloors?: boolean
  /** 楼层锚点空间 → 世界空间（切层动画中的中间态）。 */
  getFloorFrame?(floorId: string): FloorMatrix4
  /** 纹理拷贝（默认 three 的 `copyTextureToTexture`；WebGL2 下可换成 blit 版）。 */
  copyTexture?(source: unknown, target: unknown, sourceBox: unknown, targetOrigin: unknown): void
}

export interface FloorDirectionalShadow {
  entries: Map<string, FloorShadowSource>
  stats: {
    captures: number
    layers: number
    bytes: number
    fullBytes: number
    width: number
    height: number
    scratchTargets: number
    /** 最近一次构建收集到的楼层分组数。为 0 说明场景里没有按楼层分组的根节点。 */
    floors: number
    /** 是否找到可用的方向光（`isDirectionalLight && castShadow`）。为 0 时整条链路不会建层。 */
    sun: number
    /** 最近一次构建的结论：`built` / `no-sun` / `no-floor-groups` / `disabled` / `stale`。 */
    reason: string
  }
  readonly texture: unknown
  sync(enabled?: boolean): void
  build(root: unknown, isStillValid: () => boolean, waitFrame: () => Promise<void>): Promise<void>
  buildSteps(
    root: unknown,
    /** 返回 false 表示这次构建已被新的一轮取代：立刻停手，别把半成品写回去。 */
    isStillValid: () => boolean,
    options?: { reuse?: boolean },
  ): Generator<undefined, void, undefined>
  forgetFloor(floorId: string): void
  refresh(bounds: unknown): boolean
  release(): void
  dispose(): void
}

/** 裁剪矩形按 32 像素对齐：纹理块对齐，切换/微调时不必重新分配整张图。 */
const CROP_ALIGN = 32

/**
 * 规划每层的阴影裁剪矩形（纯函数）。
 *
 * 输入是「每层的投影物体」，输出「统一裁剪尺寸 + 每层在阴影图里的矩形」。所有坐标都是
 * 光空间 → [0,1] → 乘 mapSize，因此与贴图分辨率无关，可以在建图之前先算出来。
 *
 * 两个退化情况：
 * - 某层没有任何投影物体 → 给 1×1 的最小矩形（保证着色器采样不越界）；
 * - 顶点坐标出现 `NaN` / `Infinity`（模型矩阵坏了）→ 给整张图的矩形（宁可糊，不可黑屏）。
 */
export function planFloorShadowCrops(
  sources: ReadonlyArray<FloorShadowSource>,
  fallbackProjection: FloorMatrix4,
  mapSize: ShadowVec2,
  padding = 16,
): ShadowCropPlan {
  const mapWidth = Math.max(1, Math.floor(mapSize.x)),
    mapHeight = Math.max(1, Math.floor(mapSize.y)),
    rawCrops = sources.map((source) => {
      let minX = mapWidth,
        minY = mapHeight,
        maxX = 0,
        maxY = 0,
        hasBounds = false
      for (const object of source.shadowObjects || []) {
        const boundsSource = object.isInstancedMesh || object.isSkinnedMesh ? object : object.geometry
        if (!boundsSource) continue
        if (object.isSkinnedMesh || !boundsSource.boundingBox) boundsSource.computeBoundingBox?.()
        const boundingBox = boundsSource.boundingBox
        if (!boundingBox || boundingBox.isEmpty()) continue
        const worldMatrix = (source.projection || fallbackProjection).clone().multiply(object.matrixWorld),
          corner = boundingBox.min.clone()
        // 八个角都要投：只投 min/max 两个角在旋转后的光空间里会漏掉最外侧的角。
        for (const x of [boundingBox.min.x, boundingBox.max.x]) {
          for (const y of [boundingBox.min.y, boundingBox.max.y]) {
            for (const z of [boundingBox.min.z, boundingBox.max.z]) {
              corner.set(x, y, z).applyMatrix4(worldMatrix)
              if (!Number.isFinite(corner.x + corner.y)) {
                return { x: 0, y: 0, right: mapWidth, top: mapHeight }
              }
              ;(minX = Math.min(minX, corner.x * mapWidth)),
                (minY = Math.min(minY, corner.y * mapHeight)),
                (maxX = Math.max(maxX, corner.x * mapWidth)),
                (maxY = Math.max(maxY, corner.y * mapHeight)),
                (hasBounds = true)
            }
          }
        }
      }
      if (!hasBounds) return { x: 0, y: 0, right: 1, top: 1 }
      const x = Math.max(0, Math.min(mapWidth - 1, Math.floor(minX - padding))),
        y = Math.max(0, Math.min(mapHeight - 1, Math.floor(minY - padding)))
      return {
        x,
        y,
        right: Math.max(x + 1, Math.min(mapWidth, Math.ceil(maxX + padding))),
        top: Math.max(y + 1, Math.min(mapHeight, Math.ceil(maxY + padding))),
      }
    }),
    width = Math.min(
      mapWidth,
      Math.ceil(Math.max(1, ...rawCrops.map((crop) => crop.right - crop.x)) / CROP_ALIGN) * CROP_ALIGN,
    ),
    height = Math.min(
      mapHeight,
      Math.ceil(Math.max(1, ...rawCrops.map((crop) => crop.top - crop.y)) / CROP_ALIGN) * CROP_ALIGN,
    ),
    // 每层都居中：贴边裁剪会让方向光在楼层边缘产生「漏光条」。
    crops = rawCrops.map((crop) => ({
      x: Math.max(0, Math.min(mapWidth - width, Math.floor((crop.x + crop.right - width) / 2))),
      y: Math.max(0, Math.min(mapHeight - height, Math.floor((crop.y + crop.top - height) / 2))),
      width,
      height,
    }))
  return { width, height, crops }
}

export function createFloorDirectionalShadow({
  THREE,
  renderer,
  scene,
  renderDepth,
  requestFrame,
  retainDetachedFloors = false,
  getFloorFrame = () => new THREE.Matrix4(),
  copyTexture = (...args) => renderer.copyTextureToTexture(...args),
}: FloorDirectionalShadowOptions): FloorDirectionalShadow {
  let light: FloorDirectionalLight | null = null,
    lightCastShadow = true,
    arrayTarget: ShadowArrayRenderTarget | null = null,
    userEnabled = true,
    disposed = false,
    scratchMap: ShadowRenderTarget | null = null,
    scratchMapPass: ShadowRenderTarget | null = null,
    scratchTarget: ShadowRenderTarget | null = null,
    scratchTimer: ReturnType<typeof setTimeout> | null = null
  const stats = {
      captures: 0,
      layers: 0,
      bytes: 0,
      fullBytes: 0,
      width: 0,
      height: 0,
      scratchTargets: 0,
      floors: 0,
      sun: 0,
      reason: '',
    },
    entries = new Map<string, FloorShadowSource>()

  function resolveLight(): FloorDirectionalLight | null {
    if (!light) {
      scene.traverse((node) => {
        const candidate = node as unknown as FloorDirectionalLight
        if (!light && candidate.isDirectionalLight && candidate.castShadow) {
          light = candidate
          lightCastShadow = !!candidate.castShadow
        }
      })
    }
    return light
  }

  function sync(enabled = true) {
    userEnabled = enabled
    if (!userEnabled && !light) return
    const resolved = resolveLight()
    if (!resolved) return
    // 接管阴影图期间必须把方向光自身的 `castShadow` 关掉：否则 three 会在每帧末尾用
    // 它自己的阴影图再渲染一次，把我们的数组纹理覆盖掉（表现为阴影忽明忽暗）。
    resolved.castShadow = userEnabled && arrayTarget ? false : lightCastShadow
  }

  function clearScratch() {
    if (scratchTimer) clearTimeout(scratchTimer)
    scratchTimer = null
    scratchMap?.dispose()
    scratchMapPass?.dispose()
    scratchMap = scratchMapPass = null
    stats.scratchTargets = 0
  }

  /** 切层后延迟释放临时缓冲：立刻释放会让 GPU 在下一帧还在用这块内存（驱动会同步等待）。 */
  function scheduleClearScratch() {
    if (scratchTimer) clearTimeout(scratchTimer)
    scratchTimer = setTimeout(clearScratch, 750)
    ;(scratchTimer as unknown as { unref?: () => void }).unref?.()
  }

  function withFloorLight<T>(source: FloorShadowSource, fn: (frame: FloorMatrix4) => T): T {
    const resolved = light!,
      savedPosition = resolved.position.clone(),
      savedTargetPosition = resolved.target.position.clone()
    source.anchor.updateWorldMatrix?.(true, false)
    const frame = source.frameFromAnchor
      ? new THREE.Matrix4().multiplyMatrices(source.anchor.matrixWorld!, source.frameFromAnchor)
      : getFloorFrame(source.id)
    try {
      resolved.position.applyMatrix4(frame), resolved.target.position.applyMatrix4(frame)
      resolved.updateWorldMatrix(true, false), resolved.target.updateWorldMatrix(true, false)
      return fn(frame)
    } finally {
      ;(resolved.position as unknown as { copy(v: unknown): void }).copy(savedPosition),
        (resolved.target.position as unknown as { copy(v: unknown): void }).copy(savedTargetPosition),
        resolved.updateWorldMatrix(true, false),
        resolved.target.updateWorldMatrix(true, false)
    }
  }

  /** 把方向光逐层「挪」到该层锚点空间，记录每层的阴影投影矩阵。 */
  function planProjections(sources: ReadonlyArray<FloorShadowSource>): ShadowCropPlan {
    const resolved = light!
    scene.updateMatrixWorld(true), resolved.target.updateWorldMatrix(true, false)
    const savedMatrix = resolved.shadow.matrix.clone()
    try {
      for (const source of sources) {
        withFloorLight(source, () => {
          resolved.shadow.updateMatrices(resolved)
          source.projection = resolved.shadow.matrix.clone()
        })
      }
      return planFloorShadowCrops(
        sources,
        resolved.shadow.matrix,
        resolved.shadow.mapSize,
        Math.max(16, Math.ceil(resolved.shadow.radius * 2 + 4)),
      )
    } finally {
      resolved.shadow.matrix.copy(savedMatrix)
    }
  }

  /** 收集楼层：每层一个锚点（最外层带 `floorId` 的容器）+ 该层的投影物体 + 世界包围盒。 */
  function collectFloors(root: unknown): FloorShadowSource[] {
    const byFloor = new Map<string, FloorShadowSource>()
    ;(root as { traverse?: (cb: (node: FloorShadowObject) => void) => void })?.traverse?.((object) => {
      if (!object.isMesh || !object.geometry) return
      const floorId = objectFloorId(object as unknown as FloorLightNode)
      if (!floorId) return
      if (!byFloor.has(floorId)) {
        // 锚点必须是「楼层容器」而不是网格本身：网格会随家具移动，容器才是楼层坐标系。
        // 正在淡出的旧层（`floorTransitionLeaving`）不参与，否则会把两层阴影叠在一起。
        let anchorNode: FloorShadowObject = object
        for (let parent = object.parent; parent && parent !== (scene as unknown); parent = parent.parent) {
          if (parent.userData?.floorId === floorId && parent.userData?.floorTransitionLeaving === undefined) {
            anchorNode = parent
            break
          }
        }
        byFloor.set(floorId, {
          id: floorId,
          anchor: anchorNode as unknown as FloorLightNode,
          bounds: new THREE.Box3(),
          shadowObjects: [],
          frameFromAnchor: anchorNode.matrixWorld.clone().invert().multiply(getFloorFrame(floorId)),
        })
      }
      if (object.castShadow || object.receiveShadow) byFloor.get(floorId)!.shadowObjects.push(object)
      const boundsSource = object.isInstancedMesh ? object : object.geometry
      if (!boundsSource.boundingBox) boundsSource.computeBoundingBox?.()
      if (boundsSource.boundingBox) {
        byFloor.get(floorId)!.bounds.union(boundsSource.boundingBox.clone().applyMatrix4(object.matrixWorld))
      }
    })
    return [...byFloor.values()]
  }

  /** 逐层渲染阴影并拷进数组纹理的第 `layer` 层。 */
  function captureFloor(source: FloorShadowSource, target: ShadowArrayRenderTarget, layer: number): FloorShadowSource {
    const shadow = light!.shadow,
      savedState = {
        map: shadow.map,
        mapPass: shadow.mapPass,
        matrix: shadow.matrix.clone(),
        cast: light!.castShadow,
        auto: shadow.autoUpdate,
        needs: shadow.needsUpdate,
        floor: light!.userData?.lightFloorId,
        target: renderer.getRenderTarget(),
        face: renderer.getActiveCubeFace?.() || 0,
        mip: renderer.getActiveMipmapLevel?.() || 0,
        viewport: renderer.getViewport(new THREE.Vector4()),
        scissor: renderer.getScissor(new THREE.Vector4()),
        scissorTest: renderer.getScissorTest(),
        clear: renderer.getClearColor(new THREE.Color()),
        alpha: renderer.getClearAlpha(),
      }
    ;(shadow.map = scratchMap),
      (shadow.mapPass = scratchMapPass),
      (shadow.autoUpdate = false),
      (shadow.needsUpdate = true),
      (light!.castShadow = false),
      ((light!.userData as Record<string, unknown>).lightFloorId = source.id)
    try {
      // 1×1 的临时 target 只为「让 three 绑一个非空 framebuffer」，真正的阴影图由
      // `shadow.map`（下面拷成层）承接。
      scratchTarget ||= new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true, stencilBuffer: false })
      renderer.setRenderTarget(scratchTarget)
      withFloorLight(source, () => renderDepth(light!))
      stats.captures += 1
      if (!shadow.map?.texture) throw new Error('分层基础阴影未生成')
      const crop = source.crop!
      copyTexture(
        shadow.map.texture,
        target.texture,
        new THREE.Box2(new THREE.Vector2(crop.x, crop.y), new THREE.Vector2(crop.x + crop.width, crop.y + crop.height)),
        new THREE.Vector3(0, 0, layer),
      )
      source.anchor.updateWorldMatrix?.(true, false)
      const anchorWorld = source.anchor.matrixWorld!.clone()
      return {
        ...source,
        light: light as unknown as FloorLightNode,
        layer,
        // UV 归一化：着色器拿到的是 [0,1] 的裁剪矩形，不依赖贴图分辨率。
        cropUv: new THREE.Vector4(
          crop.x / shadow.mapSize!.x,
          crop.y / shadow.mapSize!.y,
          crop.width / shadow.mapSize!.x,
          crop.height / shadow.mapSize!.y,
        ),
        matrix: shadow.matrix.clone(),
        anchorWorld,
        // 包围盒换到「当前锚点空间」：切层动画期间锚点会动，用旧世界坐标做视锥剔除会误剔。
        bounds: anchorWorld
          ? source.bounds
              .clone()
              .applyMatrix4(
                new THREE.Matrix4().multiplyMatrices(source.anchor.matrixWorld!, anchorWorld.clone().invert()),
              )
          : source.bounds,
        bias: shadow.bias,
        normalBias: shadow.normalBias,
        intensity: shadow.intensity,
      }
    } finally {
      ;(scratchMap = shadow.map),
        (scratchMapPass = shadow.mapPass),
        (stats.scratchTargets = Number(!!scratchMap) + Number(!!scratchMapPass)),
        (shadow.map = savedState.map),
        (shadow.mapPass = savedState.mapPass),
        shadow.matrix.copy(savedState.matrix),
        (shadow.autoUpdate = savedState.auto),
        (shadow.needsUpdate = savedState.needs),
        (light!.castShadow = savedState.cast),
        renderer.setRenderTarget(savedState.target, savedState.face, savedState.mip),
        renderer.setViewport(savedState.viewport),
        renderer.setScissor(savedState.scissor),
        renderer.setScissorTest(savedState.scissorTest),
        renderer.setClearColor(savedState.clear, savedState.alpha)
      if (savedState.floor === undefined) delete (light!.userData as Record<string, unknown>).lightFloorId
      else (light!.userData as Record<string, unknown>).lightFloorId = savedState.floor
    }
  }

  function* buildSteps(
    root: unknown,
    isStillValid: () => boolean,
    { reuse = false }: { reuse?: boolean } = {},
  ): Generator<undefined, void, undefined> {
    if (disposed) return
    const resolved = resolveLight()
    // 灰盒验收的三个「为什么没建层」：没太阳 / 缓冲被关 / 这次构建已被新的一轮取代。
    ;(stats.sun = resolved ? 1 : 0), (stats.floors = 0)
    if (!resolved) {
      stats.reason = 'no-sun'
      return
    }
    if (!userEnabled) {
      stats.reason = 'disabled'
      return
    }
    if (!isStillValid()) {
      stats.reason = 'stale'
      return
    }
    scene.updateMatrixWorld(true)
    const floors = collectFloors(root)
    stats.floors = floors.length
    if (!floors.length) {
      // release() 不会清 reason，所以「为什么没建层」能留到下一轮给灰盒看。
      stats.reason = 'no-floor-groups'
      if (!retainDetachedFloors) api.release()
      return
    }
    // 光照签名：位置/投影/贴图参数任何一项变了，旧层的阴影就不再有效。
    const signature = JSON.stringify([
        light!.position.clone(),
        light!.target.position.clone(),
        Array.from(light!.shadow.camera.projectionMatrix.elements),
        light!.shadow.mapSize.toArray(),
        light!.shadow.radius,
        light!.shadow.blurSamples,
        light!.shadow.bias,
        light!.shadow.normalBias,
        light!.shadow.intensity,
      ]),
      floorIds = new Set(floors.map((floor) => floor.id)),
      // 淡出中的旧层：签名一致才保留（换了天气/太阳角度就必须重建）。
      retained = retainDetachedFloors
        ? [...entries.values()].filter((entry) => !floorIds.has(entry.id) && entry.signature === signature)
        : [],
      planned = floors.map((floor) => {
        const existing = entries.get(floor.id)
        return reuse &&
          existing?.signature === signature &&
          existing.anchor === floor.anchor &&
          existing.shadowObjects.length === floor.shadowObjects.length &&
          existing.shadowObjects.every((object, index) => object === floor.shadowObjects[index])
          ? existing
          : floor
      }),
      changed = planned.filter((floor) => entries.get(floor.id) !== floor)
    // 没有变化且层数对得上：什么都不用做（每帧调用也不会重渲染阴影）。
    if (!changed.length && arrayTarget && arrayTarget.depth === planned.length + retained.length) return

    const mapSize = light!.shadow.mapSize,
      plan = planProjections(changed)
    changed.forEach((floor, index) => {
      floor.crop = plan.crops[index]
      floor.signature = signature
    })
    planned.push(...retained)
    const width = Math.max(plan.width, ...planned.map((floor) => floor.crop!.width)),
      height = Math.max(plan.height, ...planned.map((floor) => floor.crop!.height)),
      target = new THREE.WebGLArrayRenderTarget(width, height, planned.length, {
        format: THREE.RGFormat,
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      })
    target.texture.generateMipmaps = false
    const nextEntries: FloorShadowSource[] = [],
      savedTarget = renderer.getRenderTarget(),
      savedClearColor = renderer.getClearColor(new THREE.Color()),
      savedClearAlpha = renderer.getClearAlpha()
    try {
      renderer.initRenderTarget(target)
      for (let layer = 0; layer < planned.length; layer++) {
        if (disposed || !userEnabled || !isStillValid()) return
        const floor = planned[layer],
          crop = floor.crop!,
          // 裁剪矩形对齐到统一尺寸后，可能超出贴图边界：往里夹，靠 `cropUv` 补偿偏移。
          clampedCrop: ShadowCrop = {
            x: Math.min(crop.x, mapSize.x - width),
            y: Math.min(crop.y, mapSize.y - height),
            width,
            height,
          }
        if (entries.get(floor.id) === floor) {
          // 复用的层：直接从旧数组纹理整块拷过来。
          renderer.setRenderTarget(target, layer)
          renderer.setClearColor(0xffffff, 1)
          renderer.clear?.(true, false, false)
          copyTexture(
            arrayTarget!.texture,
            target.texture,
            new THREE.Box3(
              new THREE.Vector3(0, 0, floor.layer!),
              new THREE.Vector3(crop.width, crop.height, floor.layer! + 1),
            ),
            new THREE.Vector3(crop.x - clampedCrop.x, crop.y - clampedCrop.y, layer),
          )
          nextEntries.push({
            ...floor,
            layer,
            crop: clampedCrop,
            cropUv: new THREE.Vector4(
              clampedCrop.x / mapSize.x,
              clampedCrop.y / mapSize.y,
              width / mapSize.x,
              height / mapSize.y,
            ),
          })
        } else {
          nextEntries.push(captureFloor({ ...floor, crop: clampedCrop }, target, layer))
        }
        renderer.setRenderTarget(savedTarget), renderer.setClearColor(savedClearColor, savedClearAlpha)
        yield
      }
      if (disposed || !userEnabled || !isStillValid()) return
      arrayTarget?.dispose(), (arrayTarget = target), entries.clear()
      for (const entry of nextEntries) entries.set(entry.id, entry)
      // 方向光自己的阴影图此刻已经没用了，留着只是占显存。
      light!.shadow.map?.dispose(),
        light!.shadow.mapPass?.dispose(),
        (light!.shadow.map = null),
        (light!.shadow.mapPass = null),
        (light!.shadow.needsUpdate = true),
        (stats.layers = planned.length),
        // RG16F = 每像素 4 字节。
        (stats.bytes = width * height * planned.length * 4),
        (stats.fullBytes = mapSize.x * mapSize.y * planned.length * 4),
        (stats.width = width),
        (stats.height = height),
        (stats.reason = 'built'),
        sync(userEnabled),
        requestFrame()
    } finally {
      renderer.setRenderTarget(savedTarget),
        renderer.setClearColor(savedClearColor, savedClearAlpha),
        arrayTarget !== target && target.dispose(),
        scheduleClearScratch()
    }
  }

  const api: FloorDirectionalShadow = {
    entries,
    stats,
    get texture() {
      return arrayTarget?.texture || null
    },
    sync,
    async build(root, isStillValid, waitFrame) {
      for (const _step of api.buildSteps(root, isStillValid)) await waitFrame()
    },
    buildSteps,
    forgetFloor(floorId) {
      entries.delete(floorId)
    },
    /** 阴影外的区域重算（拖动家具/改层高后调用）；返回 false 表示裁剪矩形不够用了。 */
    refresh(bounds: unknown) {
      if (!userEnabled || !arrayTarget || !light) return true
      const isAnchorVisible = (entry: FloorShadowSource) => {
        for (let node: FloorLightNode | null | undefined = entry.anchor; node; node = node.parent) {
          if (node.visible === false) return false
          if (node === (scene as unknown as FloorLightNode)) return true
        }
        return false
      }
      const visibleEntries = [...entries.values()].filter(
        (entry) =>
          isAnchorVisible(entry) &&
          (bounds === null ||
            (bounds as { some?: (test: (box: ShadowBox3) => boolean) => boolean }).some?.(
              (box) =>
                box.intersectsBox?.(
                  entry.bounds
                    .clone()
                    .applyMatrix4(
                      new THREE.Matrix4().multiplyMatrices(
                        entry.anchor.matrixWorld!,
                        (entry as unknown as { anchorWorld: FloorMatrix4 }).anchorWorld.clone().invert(),
                      ),
                    ),
                ) === true,
            )),
      )
      if (!visibleEntries.length) return true
      const plan = planProjections(visibleEntries)
      // 只要有一层的新裁剪矩形超出了现有层尺寸，就必须整张重建（不能局部放大一层）。
      if (
        visibleEntries.some((entry, index) => {
          const plannedCrop = plan.crops[index],
            currentCrop = entry.crop!
          return (
            plannedCrop.x < currentCrop.x ||
            plannedCrop.y < currentCrop.y ||
            plannedCrop.x + plannedCrop.width > currentCrop.x + currentCrop.width ||
            plannedCrop.y + plannedCrop.height > currentCrop.y + currentCrop.height
          )
        })
      ) {
        return false
      }
      try {
        for (const entry of visibleEntries) entries.set(entry.id, captureFloor(entry, arrayTarget, entry.layer!))
      } finally {
        scheduleClearScratch()
      }
      return true
    },
    release() {
      arrayTarget?.dispose(),
        (arrayTarget = null),
        clearScratch(),
        scratchTarget?.dispose(),
        (scratchTarget = null),
        entries.clear(),
        (stats.layers = stats.bytes = stats.fullBytes = stats.width = stats.height = 0),
        (stats.floors = 0)
      if (light) (light.castShadow = lightCastShadow), (light.shadow.needsUpdate = true)
    },
    dispose() {
      ;(disposed = true), api.release(), (light = null)
    },
  }
  return api
}

/**
 * 方向光阴影的采样函数（插在 `lights_fragment_begin` 之后 / `RE_Direct` 之前）。
 *
 * 用 variance shadow map：单层 RG16F 存「深度均值 + 方差」，靠一次 `texture()` 就能软阴影，
 * 省掉 PCF 的多次采样（层数一多，PCF 的采样成本会翻倍）。
 */
export function floorDirectionalShader(): string {
  return `
#ifdef HB_FLOOR_LIGHTS
uniform highp sampler2DArray userFloorDirectionalMap;
float userFloorDirectionalShadow() {
  vec4 params=userFloorSun[4];
  if(params.z<0.5 || !receiveShadow)return 1.0;
  mat4 matrix=mat4(userFloorSun[0],userFloorSun[1],userFloorSun[2],userFloorSun[3]);
  vec4 coord=matrix*(vUserShadowWorldPosition+vec4(vUserShadowWorldNormal*params.w,0.0));
  coord.xyz/=coord.w;coord.z+=params.x;
  if(coord.x<0.0 || coord.y<0.0 || coord.x>1.0 || coord.y>1.0 || coord.z>1.0)return 1.0;
  vec2 croppedUv=(coord.xy-userFloorSun[5].xy)/userFloorSun[5].zw;
  if(croppedUv.x<0.0 || croppedUv.y<0.0 || croppedUv.x>1.0 || croppedUv.y>1.0)return 1.0;
  vec2 distribution=texture(userFloorDirectionalMap,vec3(croppedUv,userFloorHeader.z)).rg;
  float mean=distribution.x,variance=distribution.y*distribution.y;
  #ifdef USE_REVERSED_DEPTH_BUFFER
    float hardShadow=step(mean,coord.z);
  #else
    float hardShadow=step(coord.z,mean);
  #endif
  float shadow=1.0;
  if(hardShadow!=1.0){
    variance=max(variance,0.0000001);float d=coord.z-mean;
    float p=clamp((variance/(variance+d*d)-0.3)/0.65,0.0,1.0);shadow=max(hardShadow,p);
  }
  return mix(1.0,shadow,params.y);
}
#endif
`
}

/** `THREE.Matrix4` 的最小契约。 */
export interface FloorMatrix4 {
  elements: ArrayLike<number> & { [index: number]: number }
  copy(matrix: FloorMatrix4): FloorMatrix4
  clone(): FloorMatrix4
  multiply(matrix: FloorMatrix4): FloorMatrix4
  multiplyMatrices(first: FloorMatrix4, second: FloorMatrix4): FloorMatrix4
  invert(): FloorMatrix4
  identity(): FloorMatrix4
  extractRotation(matrix: FloorMatrix4): FloorMatrix4
  premultiply(matrix: FloorMatrix4): FloorMatrix4
  toArray(array: Float32Array, offset?: number): number[]
  equals(matrix: FloorMatrix4): boolean
}

export interface FloorVector4 {
  toArray(array: Float32Array, offset?: number): number[]
}

/** 场景里会被本模块读写的节点（灯光 / 网格 / 楼层锚点）。 */
export interface FloorLightNode {
  userData?: Record<string, unknown>
  parent?: FloorLightNode | null
  children?: FloorLightNode[]
  visible?: boolean
  layers?: { mask: number; test(mask: number): boolean }
  isMesh?: boolean
  isSpotLight?: boolean
  isRectAreaLight?: boolean
  isDirectionalLight?: boolean
  castShadow?: boolean
  intensity?: number
  distance?: number
  angle?: number
  penumbra?: number
  decay?: number
  color?: { r: number; g: number; b: number }
  width?: number
  height?: number
  matrixWorld?: FloorMatrix4
  target?: { matrixWorld?: FloorMatrix4 }
  traverse(callback: (node: FloorLightNode) => void): void
  updateWorldMatrix?(updateParents: boolean, updateChildren: boolean): void
  addEventListener?(type: string, listener: (event: FloorChildEvent) => void): void
  removeEventListener?(type: string, listener: (event: FloorChildEvent) => void): void
}

interface FloorChildEvent {
  type: string
  child: FloorLightNode
}

/** `THREE.PerspectiveCamera` 的最小契约。 */
export interface FloorCamera {
  matrixWorldInverse: FloorMatrix4
  matrixWorld: FloorMatrix4
  layers: { mask: number }
}

/** 射灯阴影条目（由 `studio-floor-directional-shadow` / `studio-shadow-atlas` 产出）。 */
export interface FloorShadowEntry {
  matrix: FloorMatrix4
  rect: FloorVector4
  lightWorld?: FloorMatrix4 | null
  bias: number
  intensity: number
  normalBias: number
}

/** 方向光条目（同上）。 */
export interface FloorSunEntry {
  light: FloorLightNode
  layer: number
  anchor: FloorLightNode
  anchorWorld: FloorMatrix4
  frameFromAnchor?: FloorMatrix4 | null
  matrix: FloorMatrix4
  cropUv?: FloorVector4 | null
  bias: number
  intensity: number
  normalBias: number
}

interface FloorLightsThree {
  Matrix4: new () => FloorMatrix4
  Vector4: new (x: number, y: number, z: number, w: number) => FloorVector4
}

interface FloorLightGL {
  UNIFORM_BUFFER: number
  DYNAMIC_DRAW: number
  MAX_UNIFORM_BLOCK_SIZE: number
  bindBufferBase?: (target: number, index: number, buffer: WebGLBuffer | null) => void
  getParameter(parameter: number): number
  isContextLost?(): boolean
  createBuffer(): WebGLBuffer | null
  deleteBuffer(buffer: WebGLBuffer): void
  bindBuffer(target: number, buffer: WebGLBuffer | null): void
  bufferData(target: number, size: number, usage: number): void
  bufferSubData(target: number, offset: number, data: Float32Array, sourceOffset: number, length: number): void
}

interface FloorBuffer {
  buffer: WebGLBuffer | null
  data: Float32Array
  uploaded: Float32Array
  count: number
  lights: FloorLightNode[]
}

export interface FloorLightBuffer {
  readonly capacity: number
  /** 硬件支持且每层灯数都没超容量。 */
  readonly available: boolean
  readonly enabled: boolean
  prepare(sceneRoot: FloorLightNode | null): void
  setEnabled(enabled: boolean): void
  /** 重算并上传；返回参与光照的灯数。 */
  update(
    sceneRoot: FloorLightNode | null,
    camera: FloorCamera,
    shadowEntries: ReadonlyMap<string, FloorShadowEntry>,
    sunEntries?: ReadonlyMap<string, FloorSunEntry>,
  ): number | undefined
  bind(
    object: FloorLightNode | null,
    sceneRoot: FloorLightNode | null,
    camera: FloorCamera,
    shadowEntries: ReadonlyMap<string, FloorShadowEntry>,
    sunEntries: ReadonlyMap<string, FloorSunEntry>,
  ): void
  invalidateFrame(): void
  /** 临时隐藏其它楼层（截图 / 单层导出用），`fn` 返回后恢复。 */
  withFloor<T>(object: FloorLightNode | null, sceneRoot: FloorLightNode | null, fn: () => T): T
  release(): void
  dispose(): void
}

/** 每盏灯占用的 float 数（10 个 `vec4`）。 */
const LIGHT_PARAM_FLOATS = 40
/** 头部 + 方向光块合起来占的 float 数（1 个 `vec4` + 9 个 `vec4`）。 */
const RESERVED_FLOATS = 40
/**
 * 找到节点所属楼层。
 *
 * 四种字段都认：`lightFloorId`（灯自带）、`floorId`（楼层容器）、`environmentFloorId`
 * （室外环境）、`regionFloorId`（区域划分）。灯常常挂在「楼层 → 区域 → 灯具」三层里，
 * 所以必须一路往上找，而不是只看自己。
 */
export function objectFloorId(object: FloorLightNode | null | undefined): string {
  for (let node = object; node; node = node.parent) {
    const userData = node.userData || {},
      floorId = userData.lightFloorId || userData.floorId || userData.environmentFloorId || userData.regionFloorId
    if (floorId) return String(floorId)
  }
  return ''
}
/**
 * 面光（灯带）的墙体可见性（`strip-wall-visibility.ts`）。
 *
 * `prepare` 在楼层缓冲重扫场景时拿到全部网格；`lookup` 返回这盏面光在遮挡距离图集里的行，
 * 写进面光槽位里空着的分量（27 / 31 / 35 / 39）。
 */
export interface FloorAreaVisibility {
  prepare(meshes: ReadonlyArray<{ object: FloorLightNode; floor: string }>): void
  lookup(light: FloorLightNode, floorId: string): { tile: number } | null
  dispose(): void
}

/** 任一祖先不可见 → 这盏灯不该被算进去（点掉某个区域的显隐开关时用）。 */
function isNodeVisible(node: FloorLightNode): boolean {
  for (let current: FloorLightNode | null | undefined = node; current; current = current.parent) {
    if (current.visible === false) return false
  }
  return true
}

/** 会写进缓冲的灯：可见且亮着。关灯不占槽位。 */
function isActiveLight(light: FloorLightNode) {
  return isNodeVisible(light) && (light.intensity || 0) > 0
}

function incrementCount(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) || 0) + 1)
}

/** 墙体遮挡距离图：27 = 是否启用，31 = 图集行号。 */
function writeAreaVisibility(
  data: Float32Array,
  base: number,
  visibility: ReturnType<FloorAreaVisibility['lookup']> | undefined,
) {
  data[base + 27] = visibility ? 1 : 0
  data[base + 31] = visibility?.tile ?? 0
  data[base + 35] = 0
  data[base + 39] = 0
}

export function createFloorLightBuffer({
  THREE,
  gl,
  areaVisibility,
}: {
  THREE: FloorLightsThree
  gl: FloorLightGL | null | undefined
  areaVisibility?: FloorAreaVisibility
}): FloorLightBuffer {
  // 头部 + 方向光块共 160 字节，每盏灯 160 字节；封顶 96 盏（再多就该靠阴影贴图而不是逐灯算了）。
  const capacity =
      gl && gl.bindBufferBase
        ? Math.min(96, Math.floor(((gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) || 0) - 160) / 160))
        : 0,
    buffers = new Map<string, FloorBuffer>(),
    // 灯 → 被本模块接管前的 `layers.mask`。接管后清零，退出时逐个还原。
    savedLayerMasks = new Map<FloorLightNode, number>()
  let lastUpdatedScene: FloorLightNode | null = null,
    lastUpdatedCamera: FloorCamera | null = null,
    lastBoundBuffer: WebGLBuffer | null = null,
    userEnabled = true,
    enabled = capacity > 0,
    preparedScene: FloorLightNode | null = null,
    allFloorsFit = true,
    structureDirty = true,
    listenTargets: FloorLightNode[] = [],
    floorLights: FloorLightNode[] = [],
    floorMeshes: Array<{ object: FloorLightNode; floor: string }> = [],
    sunLightCandidates: FloorLightNode[] = [],
    interactionProxies = new Set<FloorLightNode>()
  const cameraInverse = new THREE.Matrix4(),
    scratchMatrix = new THREE.Matrix4(),
    rotationMatrix = new THREE.Matrix4()

  const isInteractionProxy = (node: FloorLightNode | null | undefined) =>
    !!node?.isMesh && node.userData?.interactionRenderProxy === true && !node.children?.length

  const onChildChange = (event: FloorChildEvent) => {
    if (isInteractionProxy(event.child)) {
      if (event.type === 'childadded') interactionProxies.add(event.child)
      else interactionProxies.delete(event.child)
    } else {
      // 非代理节点增删会改变楼层归属/灯数，只能整棵重扫。
      structureDirty = true
    }
  }

  function detachListeners() {
    for (const target of listenTargets) {
      target.removeEventListener?.('childadded', onChildChange)
      target.removeEventListener?.('childremoved', onChildChange)
    }
    listenTargets = []
  }
  function ensureBuffer(floorId: string): FloorBuffer {
    let floorBuffer = buffers.get(floorId)
    if (!floorBuffer) {
      floorBuffer = {
        buffer: null,
        data: new Float32Array(RESERVED_FLOATS + capacity * LIGHT_PARAM_FLOATS),
        uploaded: new Float32Array(RESERVED_FLOATS + capacity * LIGHT_PARAM_FLOATS),
        count: 0,
        lights: [],
      }
      buffers.set(floorId, floorBuffer)
    }
    return floorBuffer
  }

  function upload(floorBuffer: FloorBuffer) {
    const freshBuffer = !floorBuffer.buffer
    if (!floorBuffer.buffer) {
      floorBuffer.buffer = gl!.createBuffer()
      if (!floorBuffer.buffer) throw new Error('无法创建分层灯光缓冲')
      gl!.bindBuffer(gl!.UNIFORM_BUFFER, floorBuffer.buffer)
      gl!.bufferData(gl!.UNIFORM_BUFFER, floorBuffer.data.byteLength, gl!.DYNAMIC_DRAW)
    }
    let bound = freshBuffer

    function uploadRange(offset: number, length: number) {
      const end = offset + length
      if (!freshBuffer) {
        let unchanged = true
        for (let index = offset; index < end; index++) {
          if (floorBuffer.uploaded[index] !== floorBuffer.data[index]) {
            unchanged = false
            break
          }
        }
        if (unchanged) return
      }
      if (!bound) {
        gl!.bindBuffer(gl!.UNIFORM_BUFFER, floorBuffer.buffer)
        bound = true
      }
      gl!.bufferSubData(gl!.UNIFORM_BUFFER, offset * 4, floorBuffer.data, offset, length)
      for (let index = offset; index < end; index++) floorBuffer.uploaded[index] = floorBuffer.data[index]
    }

    // 只传「头部 + 已用灯位」，尾部未用的灯位一直是 0，不必每帧重传。
    uploadRange(0, 4 + floorBuffer.count * LIGHT_PARAM_FLOATS)
    uploadRange(4 + capacity * LIGHT_PARAM_FLOATS, 36)
    if (bound) gl!.bindBuffer(gl!.UNIFORM_BUFFER, null)
  }

  /**
   * 重扫场景，收集灯 / 网格 / 方向光候选，并校正每盏灯的 `layers.mask`。
   *
   * 结构没变（同一棵树、没有 childadded/childremoved）时直接返回，避免每帧 traverse。
   */
  function prepare(sceneRoot: FloorLightNode | null) {
    if (preparedScene === sceneRoot && !structureDirty) return
    detachListeners()
    preparedScene = sceneRoot
    structureDirty = false
    floorLights = []
    floorMeshes = []
    sunLightCandidates = []
    interactionProxies.clear()
    const managedLights = new Set<FloorLightNode>(),
      lightCountByFloor = new Map<string, number>()
    sceneRoot?.traverse((node) => {
      // 交互代理（只用于点击判定的合并几何）不参与光照收集，但它的增删要单独跟踪。
      if (isInteractionProxy(node)) {
        interactionProxies.add(node)
        return
      }
      listenTargets.push(node)
      node.addEventListener?.('childadded', onChildChange)
      node.addEventListener?.('childremoved', onChildChange)
      if (node.isMesh) floorMeshes.push({ object: node, floor: objectFloorId(node) })
      if (node.isDirectionalLight) sunLightCandidates.push(node)
      if ((!node.isSpotLight && !node.isRectAreaLight) || !node.userData?.lightItemId) return
      floorLights.push(node)
      managedLights.add(node)
      const floorId = objectFloorId(node)
      // 容量按「当前会进缓冲的灯」计：关灯不占槽，否则一屋子关着的灯带会把整层退回无遮挡的原生面光。
      if (isActiveLight(node)) incrementCount(lightCountByFloor, floorId)
      if (!savedLayerMasks.has(node)) savedLayerMasks.set(node, node.layers?.mask ?? 0)
    })

    // 已经消失的楼层（拆掉/换层）连同它的 GPU 缓冲一起回收，否则每改一次户型漏一份缓冲。
    const liveFloorIds = new Set<string>([
      '',
      ...floorLights.map((light) => objectFloorId(light)),
      ...floorMeshes.map((mesh) => mesh.floor),
    ])
    for (const [floorId, floorBuffer] of buffers) {
      if (liveFloorIds.has(floorId)) continue
      if (floorBuffer.buffer) gl!.deleteBuffer(floorBuffer.buffer)
      buffers.delete(floorId)
      lastBoundBuffer = null
    }

    areaVisibility?.prepare(floorMeshes)
    allFloorsFit = [...lightCountByFloor.values()].every((count) => count <= capacity)
    enabled = userEnabled && capacity > 0 && allFloorsFit

    // 被本模块接管的灯在启用期间 `layers.mask = 0`（不参与 three 常规光照）；
    // 一旦不再被管理（灯被删掉/换成普通灯），必须把原始 mask 还回去，否则这盏灯永远不亮。
    for (const [light, originalMask] of savedLayerMasks) {
      if (managedLights.has(light)) {
        if (light.layers) light.layers.mask = enabled ? 0 : originalMask
      } else {
        if (light.layers) light.layers.mask = originalMask
        savedLayerMasks.delete(light)
      }
    }
  }

  function applyManagedLayerMasks(nextEnabled: boolean) {
    if (enabled === nextEnabled) return
    enabled = nextEnabled
    for (const [light, originalMask] of savedLayerMasks) {
      if (light.layers) light.layers.mask = enabled ? 0 : originalMask
    }
  }

  /** 按本帧实际会写入的灯重算容量：开关变化时也能进出分层路径（不能只靠 prepare 的结构快照）。 */
  function refreshActiveCapacity() {
    const activeByFloor = new Map<string, number>()
    for (const light of floorLights) {
      if (isActiveLight(light)) incrementCount(activeByFloor, objectFloorId(light))
    }
    allFloorsFit = [...activeByFloor.values()].every((count) => count <= capacity)
    applyManagedLayerMasks(userEnabled && capacity > 0 && allFloorsFit)
  }

  function update(
    sceneRoot: FloorLightNode | null,
    camera: FloorCamera,
    shadowEntries: ReadonlyMap<string, FloorShadowEntry>,
    sunEntries: ReadonlyMap<string, FloorSunEntry> = new Map(),
  ) {
    if (gl!.isContextLost?.()) return
    for (const floorBuffer of buffers.values()) {
      ;(floorBuffer.count = 0), (floorBuffer.data[0] = floorBuffer.data[1] = 0), (floorBuffer.lights.length = 0)
    }
    prepare(sceneRoot)
    const cameraInverseElements = camera.matrixWorldInverse.elements
    ;(lastUpdatedScene = sceneRoot), (lastUpdatedCamera = camera), cameraInverse.copy(camera.matrixWorldInverse)

    refreshActiveCapacity()
    if (!enabled) return

    let lightCount = 0
    for (const light of floorLights) {
      if (
        !isNodeVisible(light) ||
        ((savedLayerMasks.get(light) ?? 0) & camera.layers.mask) === 0 ||
        !((light.intensity || 0) > 0)
      ) {
        continue
      }
      ensureBuffer(objectFloorId(light)).lights.push(light)
    }

    for (const floorBuffer of buffers.values()) {
      // 射灯在前、面光在后：着色器按 `header.x`（射灯数）切分循环区间，顺序错了就会
      // 用 `SpotLight` 的结构去读面光的槽位。
      floorBuffer.lights.sort(
        (first, second) => Number(second.isSpotLight === true) - Number(first.isSpotLight === true),
      )
      for (const light of floorBuffer.lights) {
        const lightIndex = floorBuffer.count++
        if (lightIndex >= capacity) throw new Error(`单层灯光超过缓冲容量 ${capacity}`)
        const data = floorBuffer.data,
          base = 4 + lightIndex * LIGHT_PARAM_FLOATS,
          shadowEntry = shadowEntries.get(
            `${String(light.userData?.lightFloorId || '')}:${String(light.userData?.lightItemId)}`,
          )
        if (shadowEntry) {
          scratchMatrix.copy(shadowEntry.matrix)
          if (shadowEntry.lightWorld) {
            scratchMatrix.multiply(shadowEntry.lightWorld).multiply(rotationMatrix.copy(light.matrixWorld!).invert())
          }
          scratchMatrix.toArray(data, base)
          shadowEntry.rect.toArray(data, base + 16)
          data[base + 20] = shadowEntry.bias
          data[base + 21] = shadowEntry.intensity
          data[base + 22] = 1
          data[base + 23] = shadowEntry.normalBias
        } else {
          data.fill(0, base, base + 24)
        }

        const worldElements = light.matrixWorld!.elements,
          targetElements = light.target?.matrixWorld?.elements || worldElements,
          worldX = worldElements[12],
          worldY = worldElements[13],
          worldZ = worldElements[14],
          directionX = worldX - targetElements[12],
          directionY = worldY - targetElements[13],
          directionZ = worldZ - targetElements[14],
          viewDirectionX =
            cameraInverseElements[0] * directionX +
            cameraInverseElements[4] * directionY +
            cameraInverseElements[8] * directionZ,
          viewDirectionY =
            cameraInverseElements[1] * directionX +
            cameraInverseElements[5] * directionY +
            cameraInverseElements[9] * directionZ,
          viewDirectionZ =
            cameraInverseElements[2] * directionX +
            cameraInverseElements[6] * directionY +
            cameraInverseElements[10] * directionZ,
          directionLength = Math.hypot(viewDirectionX, viewDirectionY, viewDirectionZ) || 1
        data[base + 24] =
          cameraInverseElements[0] * worldX +
          cameraInverseElements[4] * worldY +
          cameraInverseElements[8] * worldZ +
          cameraInverseElements[12]
        data[base + 25] =
          cameraInverseElements[1] * worldX +
          cameraInverseElements[5] * worldY +
          cameraInverseElements[9] * worldZ +
          cameraInverseElements[13]
        data[base + 26] =
          cameraInverseElements[2] * worldX +
          cameraInverseElements[6] * worldY +
          cameraInverseElements[10] * worldZ +
          cameraInverseElements[14]
        data[base + 27] = light.distance || 0
        data[base + 28] = viewDirectionX / directionLength
        data[base + 29] = viewDirectionY / directionLength
        data[base + 30] = viewDirectionZ / directionLength
        data[base + 31] = Math.cos(light.angle || 0)
        data[base + 32] = (light.color?.r || 0) * (light.intensity || 0)
        data[base + 33] = (light.color?.g || 0) * (light.intensity || 0)
        data[base + 34] = (light.color?.b || 0) * (light.intensity || 0)
        data[base + 35] = Math.cos((light.angle || 0) * (1 - (light.penumbra || 0)))
        data[base + 36] = light.decay || 0
        if (light.isRectAreaLight) {
          // 面光没有「方向 + 圆锥」，它的槽位换成两个半轴向量（宽/高各一半）。
          const rectRotation = rotationMatrix.multiplyMatrices(camera.matrixWorldInverse, light.matrixWorld!)
          scratchMatrix.extractRotation(rectRotation)
          const rotationElements = scratchMatrix.elements,
            halfWidth = (light.width || 0) * 0.5,
            halfHeight = (light.height || 0) * 0.5
          ;(data[base + 28] = rotationElements[0] * halfWidth),
            (data[base + 29] = rotationElements[1] * halfWidth),
            (data[base + 30] = rotationElements[2] * halfWidth),
            (data[base + 36] = rotationElements[4] * halfHeight),
            (data[base + 37] = rotationElements[5] * halfHeight),
            (data[base + 38] = rotationElements[6] * halfHeight),
            writeAreaVisibility(data, base, areaVisibility?.lookup(light, objectFloorId(light))),
            floorBuffer.data[1]++
        } else {
          floorBuffer.data[0]++
        }
        lightCount += 1
      }
    }

    // 没有灯的楼层也要有缓冲（着色器统一按 `objectFloorId` 取桶，取不到会退回 ""）。
    for (const { floor } of floorMeshes) ensureBuffer(floor)
    ensureBuffer('')

    const sunCandidates = sunLightCandidates
      .filter((light) => isNodeVisible(light) && (light.layers?.test(camera.layers.mask) ?? true))
      .sort((first, second) => Number(second.castShadow) - Number(first.castShadow))

    for (const [floorId, floorBuffer] of buffers) {
      const sunEntry = sunEntries.get(floorId),
        sunBase = 4 + capacity * LIGHT_PARAM_FLOATS
      floorBuffer.data.fill(0, sunBase)
      floorBuffer.data[2] = sunEntry?.layer || 0
      floorBuffer.data[3] = sunEntry ? sunCandidates.indexOf(sunEntry.light) : -1
      rotationMatrix.identity()
      if (sunEntry?.frameFromAnchor) {
        // 方向光跟着楼层锚点转（旋转户型时阴影方向要一起转），但太阳的**朝向**是世界的：
        // 先取锚点旋转，再折算回世界再进相机空间。
        sunEntry.anchor.updateWorldMatrix?.(true, false)
        scratchMatrix.multiplyMatrices(sunEntry.anchor.matrixWorld!, sunEntry.frameFromAnchor)
        rotationMatrix.extractRotation(scratchMatrix)
        rotationMatrix.premultiply(camera.matrixWorldInverse).multiply(camera.matrixWorld)
      }
      const sunRotationElements = rotationMatrix.elements
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
          floorBuffer.data[sunBase + 24 + row * 4 + column] = sunRotationElements[row * 4 + column]
        }
      }
      if (sunEntry) {
        sunEntry.anchor.updateWorldMatrix?.(true, false)
        // 阴影矩阵在「锚点空间」里算，这里换算到当前相机空间。
        scratchMatrix
          .copy(sunEntry.matrix)
          .multiply(sunEntry.anchorWorld)
          .multiply(rotationMatrix.copy(sunEntry.anchor.matrixWorld!).invert())
        scratchMatrix.toArray(floorBuffer.data, sunBase)
        floorBuffer.data[sunBase + 16] = sunEntry.bias
        floorBuffer.data[sunBase + 17] = sunEntry.intensity
        floorBuffer.data[sunBase + 18] = 1
        floorBuffer.data[sunBase + 19] = sunEntry.normalBias
        ;(sunEntry.cropUv || new THREE.Vector4(0, 0, 1, 1)).toArray(floorBuffer.data, sunBase + 20)
      }
      upload(floorBuffer)
    }
    lastBoundBuffer = null
    return lightCount
  }

  function setEnabled(nextEnabled: boolean) {
    userEnabled = !!nextEnabled
    enabled = userEnabled && capacity > 0 && allFloorsFit
    for (const [light, originalMask] of savedLayerMasks) {
      if (light.layers) light.layers.mask = enabled ? 0 : originalMask
    }
  }

  function release() {
    for (const floorBuffer of buffers.values()) {
      if (floorBuffer.buffer) gl!.deleteBuffer(floorBuffer.buffer)
    }
    buffers.clear(), (lastBoundBuffer = null), (lastUpdatedScene = null), (lastUpdatedCamera = null)
  }

  function bind(
    object: FloorLightNode | null,
    sceneRoot: FloorLightNode | null,
    camera: FloorCamera,
    shadowEntries: ReadonlyMap<string, FloorShadowEntry>,
    sunEntries: ReadonlyMap<string, FloorSunEntry>,
  ) {
    if (!enabled) return
    // 相机没动、场景没换就不用重算：切层那一下所有材质都要 `bind`，不缓存会算 N 次。
    if (
      lastUpdatedScene !== sceneRoot ||
      lastUpdatedCamera !== camera ||
      !cameraInverse.equals(camera.matrixWorldInverse)
    ) {
      update(sceneRoot, camera, shadowEntries, sunEntries)
    }
    const floorBuffer = buffers.get(objectFloorId(object)) || buffers.get('')
    if (floorBuffer?.buffer && lastBoundBuffer !== floorBuffer.buffer) {
      gl!.bindBufferBase!(gl!.UNIFORM_BUFFER, 0, floorBuffer.buffer)
      lastBoundBuffer = floorBuffer.buffer
    }
  }

  return {
    capacity,
    get available() {
      return capacity > 0 && allFloorsFit
    },
    get enabled() {
      return enabled
    },
    prepare,
    setEnabled,
    update,
    bind,
    invalidateFrame() {
      ;(lastUpdatedScene = null), (lastBoundBuffer = null)
    },
    withFloor<T>(object: FloorLightNode | null, sceneRoot: FloorLightNode | null, fn: () => T): T {
      prepare(sceneRoot)
      const targetFloor = objectFloorId(object),
        hiddenNodes: FloorLightNode[] = []
      // 交互代理是合并几何，它的 `floorId` 不一定跟所在层一致，所以按 `objectFloorId` 判。
      for (const { object: mesh, floor } of floorMeshes) {
        if (mesh.visible && floor !== targetFloor) {
          hiddenNodes.push(mesh)
          mesh.visible = false
        }
      }
      for (const proxy of interactionProxies) {
        if (proxy.visible && objectFloorId(proxy) !== targetFloor) {
          hiddenNodes.push(proxy)
          proxy.visible = false
        }
      }
      try {
        return fn()
      } finally {
        for (const node of hiddenNodes) node.visible = true
      }
    },
    release,
    dispose() {
      setEnabled(false), release(), areaVisibility?.dispose()
      savedLayerMasks.clear(), detachListeners(), (preparedScene = null)
      ;(floorLights = []), (floorMeshes = []), (sunLightCandidates = []), interactionProxies.clear()
    },
  }
}

/**
 * 材质 `onBeforeCompile` 里注入的 uniform 块声明。
 *
 * `capacity` 必须与 `createFloorLightBuffer` 里的容量一致：`std140` 的数组长度是编译期常量，
 * 数组开小了，灯多的楼层会在着色器里读到相邻块的数据（表现为颜色乱跳）。
 */
export function floorLightShaderPars(capacity: number): string {
  return `
#ifdef HB_FLOOR_LIGHTS
layout(std140) uniform UserFloorLights { vec4 userFloorHeader; vec4 userFloorData[${capacity * 10}]; vec4 userFloorSun[9]; };
vec4 userFloorValue(int index,int column) {return userFloorData[index*10+column];}
SpotLight getUserFloorLight(int index) {
  SpotLight light; vec4 p=userFloorValue(index,6),d=userFloorValue(index,7),c=userFloorValue(index,8);
  light.position=p.xyz;light.distance=p.w;light.direction=d.xyz;light.coneCos=d.w;
  light.color=c.rgb;light.penumbraCos=c.w;light.decay=userFloorValue(index,9).x;return light;
}
#ifdef HB_FLOOR_AREA_LIGHTS
RectAreaLight getUserFloorArea(int index) {
  RectAreaLight light;light.position=userFloorValue(index,6).xyz;light.halfWidth=userFloorValue(index,7).xyz;
  light.color=userFloorValue(index,8).xyz;light.halfHeight=userFloorValue(index,9).xyz;return light;
}
uniform highp sampler2D userStripVisibility;
uniform vec2 userStripVisibilityLayout;
// Polar wall-distance row of an area light (strip-wall-visibility.ts): texels 0-1 hold the ray
// origins, origin count and influence radius; texel 2+bin holds, per origin, the distance to the
// first wall along that azimuth. A point farther than the wall is behind it.
float userStripBinVisibility(int bin,int row,int channel,float distanceToPoint) {
  vec4 hits=texelFetch(userStripVisibility,ivec2(2+bin,row),0);
  float hit=channel==0?hits.r:(channel==1?hits.g:hits.b);
  return 1.0-smoothstep(hit+0.02,hit+0.12,distanceToPoint);
}
// Blends the two nearest azimuth bins so wall edges and grazing rays don't alias into speckles.
float userStripRayVisibility(vec2 origin,vec2 point,int row,int channel) {
  vec2 ray=point-origin;
  float distanceToPoint=length(ray);
  if(distanceToPoint<1e-3) return 1.0;
  int bins=int(userStripVisibilityLayout.y+0.5);
  float position=(atan(ray.y,ray.x)+PI)/(2.0*PI)*float(bins)-0.5,lower=floor(position);
  int first=int(lower),second=first+1;
  first=first<0?first+bins:first;second=second>=bins?second-bins:second;
  return mix(userStripBinVisibility(first,row,channel,distanceToPoint),userStripBinVisibility(second,row,channel,distanceToPoint),position-lower);
}
// The sample point is pushed along the surface normal so a wall face picks the room it faces.
float userFloorAreaVisibility(int index,vec3 worldPosition,vec3 worldNormal) {
  if(userFloorValue(index,6).w<0.5||userStripVisibilityLayout.x<0.5) return 1.0;
  int row=int(userFloorValue(index,7).w+0.5);
  vec2 normalXZ=dot(worldNormal,worldNormal)>1e-8?normalize(worldNormal).xz:vec2(0.0);
  vec2 point=worldPosition.xz+normalXZ*0.12;
  vec4 head0=texelFetch(userStripVisibility,ivec2(0,row),0),head1=texelFetch(userStripVisibility,ivec2(1,row),0);
  float fade=1.0-smoothstep(head1.w*0.9,head1.w,distance(point,head0.xy));
  if(fade<=0.0) return 0.0;
  // 任一射线起点能看到片元就保留光照：灯带端点常顶进墙里，三起点取平均会把整灯乘暗。
  float visible=userStripRayVisibility(head0.xy,point,row,0);
  if(head1.z>1.5) visible=max(visible,max(userStripRayVisibility(head0.zw,point,row,1),userStripRayVisibility(head1.xy,point,row,2)));
  return visible*fade;
}
#endif
#endif
`
}

/**
 * 直接光照循环（插在 `lights_fragment_begin` 之后）。
 *
 * 射灯用 `header.x` 做上界、面光区间从 `header.x` 到 `header.x + header.y`
 * ——这就是上面「射灯必须排在前面」的着色器侧契约。
 */
export function floorLightShaderLoop(): string {
  return `
#if defined(HB_FLOOR_LIGHTS) && defined(RE_Direct)
  for(int floorLightIndex=0;floorLightIndex<int(userFloorHeader.x);floorLightIndex++) {
    SpotLight floorLight=getUserFloorLight(floorLightIndex);
    getSpotLightInfo(floorLight,geometryPosition,directLight);
    vec4 shadowParams=userFloorValue(floorLightIndex,5);
    mat4 shadowMatrix=mat4(userFloorValue(floorLightIndex,0),userFloorValue(floorLightIndex,1),userFloorValue(floorLightIndex,2),userFloorValue(floorLightIndex,3));
    vec4 shadowCoord=shadowMatrix*(vUserShadowWorldPosition+vec4(vUserShadowWorldNormal*shadowParams.w,0.0));
    directLight.color *= (directLight.visible && receiveShadow) ? getUserSpotAtlasShadow(userFloorValue(floorLightIndex,4),shadowParams,shadowCoord) : 1.0;
    #ifdef HB_SKIP_ZERO_SPOT_LIGHT
    if(dot(directLight.color,directLight.color)>0.0) {
    #endif
    RE_Direct(directLight,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
    #ifdef HB_SKIP_ZERO_SPOT_LIGHT
    }
    #endif
  }
#endif
#if defined(HB_FLOOR_AREA_LIGHTS) && defined(RE_Direct_RectArea)
  for(int floorAreaIndex=int(userFloorHeader.x);floorAreaIndex<int(userFloorHeader.x+userFloorHeader.y);floorAreaIndex++) {
    RectAreaLight floorArea=getUserFloorArea(floorAreaIndex);
    floorArea.color *= userFloorAreaVisibility(floorAreaIndex,vUserShadowWorldPosition.xyz,vUserShadowWorldNormal);
    if(dot(floorArea.color,floorArea.color)<=0.0) continue;
    RE_Direct_RectArea(floorArea,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
  }
#endif
`
}

/**
 * 分层灯光的 GLSL 补丁（图集采样段 / 顶点段 / `lights_fragment_begin`）。
 *
 * 从 `studio-shadow-atlas.ts` 拆出来的：那边已经很大，
 * 而这一整段只依赖 `THREE.ShaderChunk` 的**字符串结构**，与图集的控制面（分配、渲染、
 * 回退状态机）完全解耦。补丁本身不持有任何运行期状态，失败一律通过 `onIncompatible`
 * 回调上报，由控制器决定退回原生逐灯。
 */

/** 只用到 `ShaderChunk` 里的字符串模板。 */
type ThreeShaderChunkOwner = { ShaderChunk: Record<string, string> }

/**
 * 片元着色器里的图集采样段。
 *
 * 要同时服务两条路径：
 * - 常规路径：每盏射灯一组 varying（或数据纹理）；
 * - 分层路径（`HB_FLOOR_LIGHTS`）：层数一多 varying 必然超限，参数改从 `std140` 的
 * `UserSpotShadowParameters` 块里按灯槽位取，纹理单元只留图集本身。
 *
 * 所以整段（包括 `getUserSpotAtlasShadow`）都跟着闸门一起放宽到 `HB_FLOOR_LIGHTS`：
 * 分层路径下 `NUM_SPOT_LIGHTS` 往往是 0（灯都被楼层缓冲接管、`layers.mask` 已清零），
 * 只用 `NUM_SPOT_LIGHTS > 0` 会把这几个函数整段裁掉，分层灯光循环就编不过。
 */
export function buildAtlasFragmentChunk() {
  return `
#if NUM_SPOT_LIGHTS > 0 || defined(HB_FLOOR_LIGHTS)
  uniform sampler2D userSpotShadowAtlas;
  uniform float userSpotShadowAtlasEnabled;
  #if NUM_SPOT_LIGHTS > USER_SPOT_SHADOW_VERTEX_LIMIT || defined(HB_FLOOR_LIGHTS)
    varying vec4 vUserShadowWorldPosition;
    varying vec3 vUserShadowWorldNormal;
    #if NUM_SPOT_LIGHTS <= USER_SPOT_SHADOW_BUFFER_LIMIT
      layout(std140) uniform UserSpotShadowParameters {
        vec4 userSpotShadowBuffer[ USER_SPOT_SHADOW_BUFFER_LIMIT * 6 ];
      };
      vec4 userSpotShadowValue( int slot, int column ) {
        return userSpotShadowBuffer[ slot * 6 + column ];
      }
    #else
      uniform highp sampler2D userSpotShadowData;
      vec4 userSpotShadowValue( int slot, int column ) {
        return texelFetch( userSpotShadowData, ivec2( column, slot ), 0 );
      }
    #endif
  #else
    uniform vec4 userSpotShadowRect[ NUM_SPOT_LIGHTS ];
    uniform vec4 userSpotShadowParams[ NUM_SPOT_LIGHTS ];
    varying vec4 vUserSpotShadowCoord[ NUM_SPOT_LIGHTS ];
  #endif

  float getUserSpotAtlasShadow( vec4 atlasRect, vec4 shadowParams, vec4 shadowCoord ) {
    if ( userSpotShadowAtlasEnabled < 0.5 || shadowParams.z < 0.5 ) return 1.0;
    if ( shadowCoord.w <= 0.0 ) return 1.0;
    shadowCoord.xyz /= shadowCoord.w;
    shadowCoord.z += shadowParams.x;
    bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0
      && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
    if ( ! inFrustum || shadowCoord.z > 1.0 ) return 1.0;
    vec2 atlasUv = atlasRect.xy + clamp( shadowCoord.xy, 0.0, 1.0 ) * atlasRect.zw;
    vec2 distribution = texture2D( userSpotShadowAtlas, atlasUv ).rg;
    float mean = distribution.x;
    // The stock VSM Chebyshev tail turns half-float depth steps from a
    // 256px local-light map into several visible contour rings. Preserve the
    // authored VSM blur, but use its deviation only to size one bounded edge
    // transition. This keeps the same single texture sample and removes the
    // long probability tail that made furniture shadows look layered.
    float softness = clamp( abs( distribution.y ) * 0.35, 0.0007, 0.004 );
    // A slope-scaled receiver guard keeps the newly bounded edge from
    // exposing quantized self-shadow stripes on cabinet fronts and tabletops.
    // It changes only the depth comparison, not the map resolution or sample
    // count, and is capped tightly so real contact shadows stay attached.
    // Cover the complete soft transition at equal depth, then add only a
    // small slope allowance. This prevents the half-float map's depth bands
    // from reappearing on large floors or through transparent glass, while
    // keeping the allowance proportional to the authored penumbra.
    float receiverGuard = softness + clamp( fwidth( shadowCoord.z ) * 1.5, 0.0002, 0.0015 );
    #ifdef USE_REVERSED_DEPTH_BUFFER
      float occludedDistance = mean - shadowCoord.z;
    #else
      float occludedDistance = shadowCoord.z - mean;
    #endif
    // The atlas contains only solid architectural occluders. Once a receiver
    // is safely behind a wall, collapse the remaining VSM depth transition
    // quickly instead of letting it extend through nearby cabinet backs and
    // reveal half-float depth rows. The authored blur in atlas UV space still
    // keeps the wall silhouette soft; this only removes light bleeding behind
    // the blocker. Equality and the complete receiver guard remain lit.
    float blockerTransition = max( softness * 0.5, 0.00035 );
    float shadow = 1.0 - smoothstep(
      receiverGuard,
      receiverGuard + blockerTransition,
      occludedDistance
    );
    return mix( 1.0, shadow, shadowParams.y );
  }
#endif
`
}
export function buildAtlasVertexParsChunk() {
  return `
#if NUM_SPOT_LIGHTS > 0 || defined(HB_FLOOR_LIGHTS)
  #if NUM_SPOT_LIGHTS > USER_SPOT_SHADOW_VERTEX_LIMIT || defined(HB_FLOOR_LIGHTS)
    varying vec4 vUserShadowWorldPosition;
    varying vec3 vUserShadowWorldNormal;
  #else
    uniform mat4 userSpotShadowMatrix[ NUM_SPOT_LIGHTS ];
    uniform vec4 userSpotShadowParams[ NUM_SPOT_LIGHTS ];
    varying vec4 vUserSpotShadowCoord[ NUM_SPOT_LIGHTS ];
  #endif
#endif
`
}
export function buildAtlasVertexChunk() {
  return `
#if NUM_SPOT_LIGHTS > 0 || defined(HB_FLOOR_LIGHTS)
  #if NUM_SPOT_LIGHTS > USER_SPOT_SHADOW_VERTEX_LIMIT || defined(HB_FLOOR_LIGHTS)
    vUserShadowWorldPosition = worldPosition;
    vUserShadowWorldNormal = inverseTransformDirection( transformedNormal, viewMatrix );
  #else
    vec3 userShadowWorldNormal = inverseTransformDirection( transformedNormal, viewMatrix );
    vec4 userShadowWorldPosition;
    #pragma unroll_loop_start
    for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) {
      userShadowWorldPosition = worldPosition + vec4( userShadowWorldNormal * userSpotShadowParams[ i ].w, 0.0 );
      vUserSpotShadowCoord[ i ] = userSpotShadowMatrix[ i ] * userShadowWorldPosition;
    }
    #pragma unroll_loop_end
  #endif
#endif
`
}
/**
 * `lights_pars_begin` 的分层改动。
 *
 * 分层路径下 `NUM_SPOT_LIGHTS` / `NUM_RECT_AREA_LIGHTS` 通常是 0（灯被楼层缓冲接管、
 * `layers.mask` 已清零），但着色器仍要能用 `SpotLight` / `RectAreaLight` 这两个结构体
 * （`getUserFloorLight` 里构造），所以把闸门放宽到 `HB_FLOOR_*`。
 *
 * **只靠 `#ifndef HB_FLOOR_*` 把整条 uniform 数组删掉是错的**：三层里只要还有任何一盏
 * 射灯留在相机图层上（没被楼层缓冲接管的灯、刚建好尚未屏蔽的灯、超预算的灯），
 * `NUM_SPOT_LIGHTS > 0`，three 自己的直接光循环仍在遍历 `spotLights[ i ]`，
 * 而声明被删掉 → `'spotLights' : undeclared identifier`，整支片元着色器编不过。
 * 正确做法是把数组重新套回它本来的闸门 `#if NUM_SPOT_LIGHTS > 0`：
 * 计数为 0 时不会出现 `spotLights[ 0 ]` 这种非法零长数组，计数 > 0 时声明照旧存在。
 *
 * LTC 查找表改名成 `userLtc1` / `userLtc2`（见 `renameLtcSamplers`）。
 */
export function patchLightsParsBegin(THREE: ThreeShaderChunkOwner) {
  return renameLtcSamplers(THREE.ShaderChunk.lights_pars_begin)
    .replace('#if NUM_SPOT_LIGHTS > 0', '#if NUM_SPOT_LIGHTS > 0 || defined(HB_FLOOR_LIGHTS)')
    .replace('#if NUM_RECT_AREA_LIGHTS > 0', '#if NUM_RECT_AREA_LIGHTS > 0 || defined(HB_FLOOR_AREA_LIGHTS)')
    .replace(
      'uniform RectAreaLight rectAreaLights[ NUM_RECT_AREA_LIGHTS ];',
      '#if NUM_RECT_AREA_LIGHTS > 0\nuniform RectAreaLight rectAreaLights[ NUM_RECT_AREA_LIGHTS ];\n#endif',
    )
    .replace(
      'uniform SpotLight spotLights[ NUM_SPOT_LIGHTS ];',
      '#if NUM_SPOT_LIGHTS > 0\nuniform SpotLight spotLights[ NUM_SPOT_LIGHTS ];\n#endif',
    )
  // 注意：零强度聚光灯的跳过**不在**这里 —— `lights_pars_begin` 只有声明，没有循环。
  // 循环在 `lights_fragment_begin`，由 `guardZeroContributionSpotLights` 注入
  // `HB_SKIP_ZERO_SPOT_LIGHT` 守卫（见本文件下方）。在 pars 里找循环串是做无用功。
}
/**
 * 面光的 LTC 查找表换成本模块自己的 uniform。
 *
 * three 每次刷新灯光 uniform 都会执行 `ltc_1.value = lights.state.rectAreaLTC1`，
 * 而这个值只在**原生**面光数 > 0 时才被赋上纹理；分层路径把灯带的 `layers.mask` 清零后
 * 原生面光数恒为 0，`ltc_1` 每帧被写回 null —— 镜面项为零、漫反射项读到空纹理。
 * 改名后 three 写它自己的 `ltc_1`（着色器里已不存在），我们的 `userLtc1/2` 不受影响。
 */
function renameLtcSamplers(chunk: string) {
  return chunk.replaceAll('ltc_1', 'userLtc1').replaceAll('ltc_2', 'userLtc2')
}
export function patchLightsPhysicalPars(THREE: ThreeShaderChunkOwner) {
  return renameLtcSamplers(THREE.ShaderChunk.lights_physical_pars_fragment).replaceAll(
    '#if NUM_RECT_AREA_LIGHTS > 0',
    '#if NUM_RECT_AREA_LIGHTS > 0 || defined(HB_FLOOR_AREA_LIGHTS)',
  )
}
/** 定位灯光着色器里「聚光灯直接光」那一段分支，返回 [start, end) 半开区间。
 *
 * 不能简单截到 `#if ( NUM_DIR_LIGHTS > 0 )`：r186 的灯光链在聚光灯与平行光之间还夹了一段
 * 「太阳光」（NUM_SUN_LIGHTS），那段里同样只有一次 RE_Direct，一路截过去会让分支内的调用点
 * 计数变成 2，守卫就会误判成「three.js 改版」。因此这里先取聚光灯分支自己的
 * `#pragma unroll_loop_end` 与收尾 `#endif`，再从 `#endif` 之后找同级的下一个灯光块边界。
 *
 * @returns {{start: number, end: number} | null} 结构不匹配时返回 null，由调用方决定如何报错。
 */
function spotLightBlockRange(lightsShader: string) {
  const spotBlockStart = lightsShader.indexOf('#if ( NUM_SPOT_LIGHTS > 0 )')
  if (spotBlockStart < 0) return null
  const loopEnd = lightsShader.indexOf('#pragma unroll_loop_end', spotBlockStart)
  if (loopEnd < 0) return null
  const spotEndif = lightsShader.indexOf('#endif', loopEnd)
  if (spotEndif < 0) return null
  const nextLightBlock = lightsShader.indexOf('#if ( NUM_', spotEndif + '#endif'.length)
  return {
    start: spotBlockStart,
    end: nextLightBlock >= 0 ? nextLightBlock : spotEndif + '#endif'.length,
  }
}
function guardZeroContributionSpotLights(lightsShader: string) {
  const blockRange = spotLightBlockRange(lightsShader),
    directLightCall =
      'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );',
    spotLightBranch = blockRange ? lightsShader.slice(blockRange.start, blockRange.end) : ''

  if (!blockRange || spotLightBranch.split(directLightCall).length !== 2)
    throw new Error('当前 Three.js 聚光灯反射 Shader 与零贡献优化不兼容。')
  const guardedCall =
    '\n    #ifdef HB_SKIP_ZERO_SPOT_LIGHT\n      if ( dot( directLight.color, directLight.color ) > 0.0 ) {\n    #endif\n      ' +
    directLightCall +
    '\n    #ifdef HB_SKIP_ZERO_SPOT_LIGHT\n      }\n    #endif'
  return (
    lightsShader.slice(0, blockRange.start) +
    spotLightBranch.replace(directLightCall, guardedCall) +
    lightsShader.slice(blockRange.end)
  )
}
/**
 * 生成 `lights_fragment_begin` 的补丁版本。
 *
 * 补丁依赖 three 的 chunk 结构（锚点字符串）；three 改版或有人动过 chunk 时补丁必须**跳过**
 * 而不是抛错：调用方（`createSpotShadowAtlasController`）拿到原样 chunk 后会把分层灯光整体
 * 退回原生逐灯，场景还能正常出光。直接抛错会让整条灯光构建中断，而捕获到上层又只是
 * 「3D 初始化失败」——两者都远不如退化。
 *
 * @param onIncompatible 补丁被跳过时的回调（消息给日志/诊断用，不抛）。
 */
export function patchLightsFragmentBegin(
  THREE: ThreeShaderChunkOwner,
  onIncompatible: (message: string) => void = () => {},
) {
  const spotShadowLoopSnippet =
      '\n\t\t#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )',
    atlasShadowPatch = `
    #if defined( USE_USER_SPOT_SHADOW_ATLAS )
    {
      #if NUM_SPOT_LIGHTS > USER_SPOT_SHADOW_VERTEX_LIMIT || defined(HB_FLOOR_LIGHTS)
        // A fixed pair of interpolants avoids the per-light varying limit.
        // Float32 data also avoids moving that limit to fragment uniforms.
        vec4 userShadowRect = userSpotShadowValue( UNROLLED_LOOP_INDEX, 4 );
        vec4 userShadowParams = userSpotShadowValue( UNROLLED_LOOP_INDEX, 5 );
        mat4 userShadowMatrix = mat4( userSpotShadowValue( UNROLLED_LOOP_INDEX, 0 ), userSpotShadowValue( UNROLLED_LOOP_INDEX, 1 ),
          userSpotShadowValue( UNROLLED_LOOP_INDEX, 2 ), userSpotShadowValue( UNROLLED_LOOP_INDEX, 3 ) );
        // Keep the interpolated vertex normal unnormalized, preserving bias.
        vec4 userSpotShadowCoord = userShadowMatrix *
          ( vUserShadowWorldPosition + vec4( vUserShadowWorldNormal * userShadowParams.w, 0.0 ) );
      #else
        vec4 userShadowRect = userSpotShadowRect[ i ];
        vec4 userShadowParams = userSpotShadowParams[ i ];
        vec4 userSpotShadowCoord = vUserSpotShadowCoord[ i ];
      #endif
      directLight.color *= ( directLight.visible && receiveShadow )
        ? getUserSpotAtlasShadow( userShadowRect, userShadowParams, userSpotShadowCoord )
        : 1.0;
    }
    #endif
`,
    /**
     * 方向光那一段的补丁。
     *
     * 分层阴影的方向光矩阵是在「楼层锚点空间」里算的，旋转户型 / 楼层堆叠预览时世界空间
     * 已经变了，这里用 `userFloorSun[6..8]`（锚点旋转）把 three 自己的方向折回锚点空间，
     * 再乘本层方向光的阴影因子。`userFloorHeader.w` 是本层方向光在 `userFloorSun` 里的槽位，
     * 只有它对应的那一轮循环才乘阴影，别的平行光不受影响。
     */
    directionalPatch = `getDirectionalLightInfo( directionalLight, directLight );
#if defined(HB_FLOOR_LIGHTS)
 directLight.direction = normalize(mat3(userFloorSun[6].xyz,userFloorSun[7].xyz,userFloorSun[8].xyz)*directLight.direction);
 if(UNROLLED_LOOP_INDEX == int(userFloorHeader.w)) directLight.color *= userFloorDirectionalShadow();
#endif`,
    lightsFragmentBegin = THREE.ShaderChunk.lights_fragment_begin,
    /** 跳过补丁：上报原因并原样返回 chunk（退原生逐灯的入口）。 */
    skipPatch = (message: string) => (onIncompatible(message), lightsFragmentBegin)
  if (!lightsFragmentBegin.includes(spotShadowLoopSnippet))
    return skipPatch('当前 Three.js 灯光 Shader 与阴影图集不兼容，已退回原生逐灯阴影。')
  if (!lightsFragmentBegin.includes('getDirectionalLightInfo( directionalLight, directLight );'))
    return skipPatch('当前 Three.js 方向光 Shader 与分层阴影不兼容，已退回原生逐灯阴影。')
  if (!lightsFragmentBegin.includes('#if ( NUM_DIR_LIGHTS > 0 )'))
    return skipPatch('当前 Three.js 平行光 Shader 与分层阴影不兼容，已退回原生逐灯阴影。')
  const patchedLightsFragment = lightsFragmentBegin
    .replace('getDirectionalLightInfo( directionalLight, directLight );', '' + directionalPatch)
    // 分层灯光的直接光循环排在 three 自己的点光/聚光灯/平行光之前：它们共用
    // `directLight` 与 `reflectedLight`，顺序只影响加法次序，不影响结果。
    .replace('#if ( NUM_DIR_LIGHTS > 0 )', '' + floorLightShaderLoop() + '\n#if ( NUM_DIR_LIGHTS > 0 )')
    .replace(spotShadowLoopSnippet, '' + atlasShadowPatch + spotShadowLoopSnippet)
  try {
    return guardZeroContributionSpotLights(patchedLightsFragment)
  } catch (guardError) {
    // 零贡献优化只是性能项：结构对不上就丢掉它，补丁本身仍然可用。
    return (
      onIncompatible(
        `零贡献聚光灯优化已跳过：${guardError instanceof Error ? guardError.message : String(guardError)}`,
      ),
      patchedLightsFragment
    )
  }
}

/** 聚光阴影图集的方块打包：按尺寸降序逐行排布，放不下就把图集边长翻倍重试。 */
const DEFAULT_TILE_GUTTER = 1

interface PackingTile {
  index: number
  size: number
}

export interface PlacedAtlasTile extends PackingTile {
  x: number
  y: number
}

export function toPositiveInt(input: unknown, fallback = 0) {
  const parsed = Math.floor(Number(input))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function nextPowerOfTwo(requestedValue: unknown) {
  let result = 1
  const powerOfTwo = Math.max(1, Math.ceil(Number(requestedValue) || 1))
  for (; result < powerOfTwo; ) result *= 2
  return result
}

function packTilesIntoAtlas(tiles: PackingTile[], atlasSize: number, gutter: number): PlacedAtlasTile[] | null {
  let cursorX = gutter,
    cursorY = gutter,
    rowHeight = 0
  const placed: PlacedAtlasTile[] = []
  for (const tile of tiles) {
    const tileSize = tile.size
    if (
      (cursorX + tileSize + gutter > atlasSize &&
        ((cursorX = gutter), (cursorY += rowHeight + gutter * 2), (rowHeight = 0)),
      cursorY + tileSize + gutter > atlasSize)
    )
      return null
    placed.push({
      ...tile,
      x: cursorX,
      y: cursorY,
    }),
      (cursorX += tileSize + gutter * 2),
      (rowHeight = Math.max(rowHeight, tileSize))
  }
  return placed
}

export function packSpotShadowAtlasTiles(
  tileSizes: unknown[] = [],
  maxAtlasSize = 4096,
  tileGutter = DEFAULT_TILE_GUTTER,
): { size: number; tiles: PlacedAtlasTile[] } | null {
  const atlasLimit = toPositiveInt(maxAtlasSize, 4096),
    gutterPx = Math.max(0, Math.floor(Number(tileGutter) || 0)),
    entries = tileSizes
      .map((size, index) => ({
        index: index,
        size: toPositiveInt(size),
      }))
      .filter((entry) => entry.size > 0 && entry.size + gutterPx * 2 <= atlasLimit)
      .sort((entryA, entryB) => entryB.size - entryA.size || entryA.index - entryB.index)
  if (entries.length !== tileSizes.length) return null
  if (!entries.length) return { size: 1, tiles: [] }
  const totalArea = entries.reduce((sum, tileEntry) => sum + (tileEntry.size + gutterPx * 2) ** 2, 0)
  let atlasSizeCandidate = nextPowerOfTwo(Math.max(entries[0].size + gutterPx * 2, Math.sqrt(totalArea)))
  for (; atlasSizeCandidate <= atlasLimit; ) {
    const candidateLayout = packTilesIntoAtlas(entries, atlasSizeCandidate, gutterPx)
    if (candidateLayout) {
      const orderedTiles = new Array<PlacedAtlasTile>(tileSizes.length)
      for (const placedTile of candidateLayout) orderedTiles[placedTile.index] = placedTile
      return { size: atlasSizeCandidate, tiles: orderedTiles }
    }
    atlasSizeCandidate *= 2
  }
  return null
}

function spotLightKey(lightObject: any) {
  const floorId = String(lightObject?.userData?.lightFloorId || ''),
    itemId = String(lightObject?.userData?.lightItemId || '')
  return itemId ? floorId + ':' + itemId : ''
}
function collectShadowLights(searchRoot: any, { includeHidden: includeHidden = true } = {}) {
  const lights: any = []
  return (
    searchRoot?.traverse((object: any) => {
      !object.isSpotLight ||
        object.userData?.shadowCandidate !== true ||
        !spotLightKey(object) ||
        (!includeHidden && object.visible === false) ||
        (Number(object.userData?.lightBrightness || 0) <= 0 && object.userData?.prewarmShadow !== true) ||
        lights.push(object)
    }),
    lights
  )
}
function isShadowableMaterial(material: any) {
  return !!(
    material &&
    (material.isMeshStandardMaterial ||
      material.isMeshPhysicalMaterial ||
      material.isMeshLambertMaterial ||
      material.isMeshPhongMaterial ||
      material.isMeshToonMaterial)
  )
}
/** 图集里一盏灯占的矩形（像素坐标）。 */
interface AtlasTile {
  index: number
  size: number
  x: number
  y: number
}
/** 图集里一盏灯的采样参数：着色器按这 6 个 `vec4` 做投影与采样。 */
interface SpotShadowEntry extends FloorShadowEntry {
  /** 生成该条目时对应的灯对象；离开楼层后仍要能反查它属于哪层。 */
  light: FloorLightNode | null
  tile: AtlasTile
  /** 灯的世界矩阵：分层缓冲要用它把「锚点空间里的阴影矩阵」折回当前相机空间。 */
  lightWorld: FloorMatrix4
  /** `syncRenderLights` 复用的 `vec4`，避免每帧新建。 */
  uniformParams?: FloorVector4
}
/** 只用来触发一次渲染的临时网格（`renderDepth` 借它进 `onBeforeRender`）。 */
interface DepthCaptureMesh {
  geometry: { setAttribute(name: string, attribute: unknown): void; dispose(): void }
  material: { colorWrite: boolean; depthWrite: boolean; dispose(): void }
  layers: { mask: number }
  frustumCulled: boolean
  onBeforeRender: () => void
}
function disposeShadowTargets(disposedLight: any) {
  disposedLight?.shadow?.map?.dispose?.(),
    disposedLight?.shadow?.mapPass?.dispose?.(),
    disposedLight?.shadow && ((disposedLight.shadow.map = null), (disposedLight.shadow.mapPass = null))
}
/** 聚光灯阴影图集控制器的外部依赖。
 *
 * 四个 Three.js 上下文标成可选是有意的：构造时会在下面显式校验并抛出可读错误，
 * 这样「不传参数直接调用」拿到的是中文提示而不是解构报错。
 */
type SpotShadowAtlasOptions = {
  THREE?: any
  renderer?: any
  scene?: any
  camera?: any
  /** 请求下一帧。 */
  requestFrame?: () => void
  /** 图集彻底失败（已回退到逐灯阴影）时回调，调用方借此重排原生阴影。 */
  onFallback?: (root: unknown) => void
  /** 是否允许建图集（例如性能吃紧时返回 false）。 */
  canBuild?: () => boolean
  /** 合图集的延迟（毫秒），用来把开销摊到空闲帧。 */
  buildDelay?: number
  /** 建完是否同步等待 GPU。 */
  syncBeforeRender?: boolean
  /** 楼层淡出期间保留已离开楼层的阴影层，避免切层闪烁。 */
  retainDetachedFloors?: boolean
  /** 楼层锚点空间 → 当前世界空间（楼层堆叠预览用）。 */
  getFloorFrame?: (floorId: string) => FloorMatrix4
}

export function createSpotShadowAtlasController({
  THREE: three,
  renderer: renderer,
  scene: scene,
  camera: camera,
  requestFrame: requestFrame = () => {},
  onFallback: onFallback = () => {},
  canBuild: canBuild = () => true,
  buildDelay: buildDelay = 80,
  syncBeforeRender: syncBeforeRender = false,
  retainDetachedFloors: retainDetachedFloors = false,
  getFloorFrame: getFloorFrame,
}: SpotShadowAtlasOptions = {}) {
  if (!three || !renderer || !scene || !camera) throw new Error('创建阴影图集时缺少 Three.js 渲染上下文。')
  /**
   * 灯光 shader 补丁被跳过的原因（空串表示补丁生效）。
   *
   * 必须在下面的 `const {…} = …` 之前声明：`patchLightsFragmentBegin` 在解构表达式里执行，
   * 它只能通过回调把结论带出来。
   */
  let shaderPatchFailure = ''
  const uniforms = {
      userSpotShadowAtlas: {
        value: null as any,
      },
      userSpotShadowAtlasEnabled: { value: 0 },
      userSpotShadowMatrix: {
        value: [] as any[],
      },
      userSpotShadowRect: {
        value: [] as any[],
      },
      userSpotShadowParams: {
        value: [] as any[],
      },
      userSpotShadowData: { value: null as any },
      // 分层方向光的阴影数组纹理；分层路径关闭时保持 null（着色器那一段被 `#ifdef` 裁掉）。
      userFloorDirectionalMap: {
        value: null as unknown,
      },
    },
    // 每盏聚光灯默认要占用 5 个 varying（矩阵 4 列 + 参数 vec4），顶点着色器能同时表达的
    // 灯数上限就是「可用 varying 向量数」减去基础骨架预留的余量。超过这个上限时改用
    // sampler2D(texelFetch) 或 `std140` 的 UBO 搬运参数，把顶点 stage 的 varying 压到固定的两个。
    glContext = renderer.getContext?.(),
    maxVaryingVectors = toPositiveInt(glContext?.getParameter?.(glContext.MAX_VARYING_VECTORS), 16),
    maxVertexVaryingLights = Math.max(0, maxVaryingVectors - 16),
    shadowParameters: ShadowParameterBuffer = createShadowParameterBuffer(glContext),
    sharedDefinesChunk = `
#ifndef USE_USER_SPOT_SHADOW_ATLAS
  #define USE_USER_SPOT_SHADOW_ATLAS 1
#endif
#ifndef USER_SPOT_SHADOW_VERTEX_LIMIT
  #define USER_SPOT_SHADOW_VERTEX_LIMIT ${maxVertexVaryingLights}
#endif
#ifndef USER_SPOT_SHADOW_BUFFER_LIMIT
  #define USER_SPOT_SHADOW_BUFFER_LIMIT ${shadowParameters.capacity}
#endif
`,
    stripVisibility = createStripWallVisibility(three, renderer, stripLightLtcTextures(three, renderer)),
    floorLights: FloorLightBuffer = createFloorLightBuffer({
      THREE: three,
      gl: glContext,
      areaVisibility: stripVisibility,
    }),
    patchedLightsFragment = patchLightsFragmentBegin(three, (message) => {
      shaderPatchFailure = message
    }),
    patchedLightsParsBegin = patchLightsParsBegin(three),
    patchedLightsPhysicalPars = patchLightsPhysicalPars(three),
    textureCopy: ShadowTextureCopy = createShadowTextureCopy(renderer),
    /**
     * 分层方向光阴影。
     *
     * `renderDepth` 是「只渲染这一层方向光的深度」的入口（见 `renderFloorDepth`）：
     * 分层路径要把方向光逐层挪到楼层锚点空间再渲一次，渲染整帧会把可见色也画一遍，
     * 又多花几十毫秒，所以这里只在阴影 pass 里渲。
     */
    directionalShadow: FloorDirectionalShadow = createFloorDirectionalShadow({
      THREE: three,
      renderer: renderer,
      scene: scene,
      renderDepth: renderFloorDepth,
      requestFrame: requestFrame,
      retainDetachedFloors: retainDetachedFloors,
      getFloorFrame: getFloorFrame,
      copyTexture: textureCopy.copy,
    }),
    // 方向光条目在 `directionalShadow.entries` 里是「逐楼层」的，字段在捕获后才补齐；
    // 分层缓冲区只读其中已补齐的那几个，所以这里直接按 `FloorSunEntry` 视图传入。
    sunEntries = directionalShadow.entries as unknown as ReadonlyMap<string, FloorSunEntry>,
    entryByLightKey = new Map<string, SpotShadowEntry>()
  let atlasTarget: any = null,
    scratchTarget: any = null,
    preparedMaterialSet = new WeakSet(),
    pendingRoot: any = null,
    // setEnabled / 预算翻转时 pendingRoot 可能还是 null，但仍要把 HB_FLOOR_* 从材质上摘掉，
    // 否则分层缓冲已关、着色器还在读空 UBO，灯带面光会整场消失。
    lastPreparedRoot: typeof pendingRoot = null,
    /**
     * `prepareRoot` 的遍历门：同一个 root 在同一「材质世代」里只需要走一次。
     *
     * `prepareMaterial` 本身对已准备的材质是幂等的，但 traverse 本身不便宜：
     * 灯光渐变（每帧一次 `syncUniforms`）会连续 20–40 帧全树遍历上万节点。
     * 用 WeakMap 记录「root → 已准备的世代」：渲染根与构建根交替出现也不会退化成
     * 每帧两次全树遍历。`preparedTreeRevision` 在换树 / 换材质时自增。
     */
    preparedRootRevision = new WeakMap<object, number>(),
    preparedTreeRevision = 0,
    buildTimer: ReturnType<typeof setTimeout> | number = 0,
    revision = 0,
    isBuilding = false,
    isDirty = false,
    isDisposed = false,
    isWebglLost = false,
    isEnabled = true,
    isBudgetAvailable = true,
    // 图集彻底失败后的回退态：分层灯光与图集一起停用，直到下一次 schedule 再试一次。
    isFallback = false,
    // 补丁结构与当前 three 不匹配：这不是「这次建图失败」，重试也不会变好，必须永久锁死。
    isPatchIncompatible = false,
    shadowDataTexture: any = null,
    syncedLights: any = null,
    syncedEntries: (SpotShadowEntry | undefined)[] = [],
    previousLights: any = [],
    previousEntries: (SpotShadowEntry | undefined)[] = [],
    depthScene: { add(child: unknown): void } | null = null,
    depthMesh: DepthCaptureMesh | null = null
  const scratchMatrix = new three.Matrix4(),
    scratchVector = new three.Vector4(),
    // 逐灯 uniform 的三个复用池（按灯序号取用，避免同一帧内互相别名）。
    spotMatrixPool: any[] = [],
    spotRectPool: any[] = [],
    spotParamPool: any[] = []
  /** 取复用池里的第 index 个对象，缺则按需创建（池只增不减，容量与灯数同级）。 */
  function pooledScratch(pool: any[], index: number, create: () => any) {
    return (pool[index] ??= create())
  }
  let lightIndex = syncBeforeRender ? createRenderLightIndex() : null,
    lastLightIndexStats = ''

  // 补丁没进着色器就绝不能开分层路径：分层循环不存在，而灯又被 `layers.mask = 0` 从原生
  // 路径里摘掉了 —— 结果是整场只剩环境光，且 three 不会报任何错。这里直接锁死在原生逐灯。
  if (shaderPatchFailure) {
    ;(isPatchIncompatible = true),
      (isFallback = true),
      floorLights.setEnabled(false),
      (renderer.domElement.dataset.lightingFallback = 'shader-patch'),
      (document.documentElement.dataset.lightingFallback = 'shader-patch'),
      console.error(`[studio-lighting] ${shaderPatchFailure}`),
      globalThis.window?.HomeOSLog?.error?.(shaderPatchFailure, {
        phase: 'studio-lighting-patch',
        code: 'STUDIO_LIGHTING_PATCH_INCOMPATIBLE',
      })!
  }

  /**
   * 只渲染一层方向光的阴影贴图。
   *
   * 做法和 three 自己的 `shadowMap.render` 一样，但借一个「只有 9 个零顶点」的临时场景
   * 触发 `onBeforeRender`：`renderer.render` 一进来就立刻执行我们塞进去的阴影 pass，
   * 不画任何可见几何。`colorWrite`/`depthWrite` 关掉后连那次 clear 都省了。
   */
  function renderFloorDepth(directionalLight: FloorDirectionalLight) {
    if (!depthScene) {
      const captureScene = new three.Scene() as { add(child: unknown): void }
      const captureMesh = new three.Mesh(new three.BufferGeometry(), new three.MeshBasicMaterial())
      captureMesh.geometry.setAttribute('position', new three.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3)),
        (captureMesh.frustumCulled = false),
        (captureMesh.material.colorWrite = false),
        (captureMesh.material.depthWrite = false),
        (depthMesh = captureMesh),
        (depthScene = captureScene),
        captureScene.add(captureMesh)
    }
    const captureMesh = depthMesh as DepthCaptureMesh,
      captureScene = depthScene
    captureMesh.layers.mask = camera.layers.mask
    const shadowMapState = {
      enabled: renderer.shadowMap.enabled,
      autoUpdate: renderer.shadowMap.autoUpdate,
      needsUpdate: renderer.shadowMap.needsUpdate,
    }
    scene.updateMatrixWorld(true),
      camera.updateMatrixWorld(true),
      directionalLight.target?.updateWorldMatrix?.(true, false)
    let captureError: unknown = null
    captureMesh.onBeforeRender = () => {
      try {
        ;(renderer.shadowMap.enabled = true),
          (renderer.shadowMap.needsUpdate = true),
          // 渲染本层阴影时其它楼层必须隐藏，否则「隔层漏光」会重新出现在阴影图里。
          floorLights.withFloor(directionalLight as unknown as FloorLightNode, scene, () =>
            renderer.shadowMap.render([directionalLight], scene, camera),
          )
      } catch (error) {
        captureError = error
      }
    }
    try {
      ;(renderer.shadowMap.autoUpdate = false), renderer.render(captureScene, camera)
      if (captureError) throw captureError
    } finally {
      ;(captureMesh.onBeforeRender = () => {}), Object.assign(renderer.shadowMap, shadowMapState)
    }
  }

  /**
   * 参数灯数超出 varying 上限时，把矩阵/rect/params 写进 `std140` 的 UBO；
   * 连 UBO 都放不下才退回 6 列 Float32 数据纹理（行号就是灯槽位，列 0..3 是矩阵列、
   * 4 是 rect、5 是 params，供顶点与片元 texelFetch）。
   */
  function updateShadowParameters() {
    const matrixValues = uniforms.userSpotShadowMatrix.value
    if (floorLights.enabled) return
    const domElement = renderer.domElement
    ;(domElement.dataset.spotShadowTextureUnits = String(
      matrixValues.length
        ? matrixValues.length > Math.max(maxVertexVaryingLights, shadowParameters.capacity)
          ? 2
          : 1
        : 0,
    )),
      (domElement.dataset.shadowParameterSource = matrixValues.length
        ? matrixValues.length <= maxVertexVaryingLights
          ? 'vertex-uniforms'
          : matrixValues.length <= shadowParameters.capacity
            ? 'uniform-buffer'
            : 'data-texture'
        : 'none')
    if (matrixValues.length <= maxVertexVaryingLights) return
    if (matrixValues.length <= shadowParameters.capacity) {
      shadowParameters.update(matrixValues, uniforms.userSpotShadowRect.value, uniforms.userSpotShadowParams.value),
        // three 自己的 UBO 绑定点在更高的编号上，这里回到 0 号点重新绑一次，
        // 免得上一帧别的 pass 把 0 号点指向了别的缓冲。
        shadowParameters.bind()
      return
    }
    const textureHeight = nextPowerOfTwo(matrixValues.length)
    ;(!shadowDataTexture || shadowDataTexture.image.height < textureHeight) &&
      (shadowDataTexture?.dispose(),
      (shadowDataTexture = new three.DataTexture(
        new Float32Array(6 * textureHeight * 4),
        6,
        textureHeight,
        three.RGBAFormat,
        three.FloatType,
      )),
      (shadowDataTexture.minFilter = shadowDataTexture.magFilter = three.NearestFilter),
      (shadowDataTexture.generateMipmaps = false),
      (shadowDataTexture.name = 'HomeOS spot shadow parameters'),
      (uniforms.userSpotShadowData.value = shadowDataTexture))
    const data = shadowDataTexture.image.data,
      rectValues = uniforms.userSpotShadowRect.value,
      paramValues = uniforms.userSpotShadowParams.value
    for (let lightCursor = 0; lightCursor < matrixValues.length; lightCursor++)
      matrixValues[lightCursor].toArray(data, lightCursor * 24),
        rectValues[lightCursor].toArray(data, lightCursor * 24 + 16),
        paramValues[lightCursor].toArray(data, lightCursor * 24 + 20)
    shadowDataTexture.needsUpdate = true
  }
  /**
   * 顺着材质来源链判断是否已经挂过图集补丁。共享材质会被克隆、克隆体又会再被引用，
   * 只看单层 environmentSourceMaterial 会漏判，于是这里沿 runtimeSourceMaterial /
   * environmentSourceMaterial 一路回溯，命中即说明当前材质复用了已准备好的着色器。
   */
  function materialUsesPreparedSource(material: any) {
    const visited = new Set()
    for (let current = material; current && !visited.has(current); ) {
      if ((visited.add(current), preparedMaterialSet.has(current))) return true
      current = current.runtimeSourceMaterial || current.environmentSourceMaterial
    }
    return false
  }
  function buildMaterialDefines(material: any) {
    const defines: Record<string, unknown> = {
      ...(material.defines || {}),
      USE_USER_SPOT_SHADOW_ATLAS: 1,
      USER_SPOT_SHADOW_VERTEX_LIMIT: maxVertexVaryingLights,
      USER_SPOT_SHADOW_BUFFER_LIMIT: shadowParameters.capacity,
    }
    return (
      syncBeforeRender && material.isMeshStandardMaterial && (defines.HB_SKIP_ZERO_SPOT_LIGHT = 1),
      // 分层灯光接管期间，three 自己那两套「按灯数展开」的直接光路径必须整段让路，
      // 否则同一盏灯会被算两遍（原生的 + 楼层缓冲的）。
      floorLights.enabled
        ? ((defines.HB_FLOOR_LIGHTS = 1), (defines.HB_FLOOR_AREA_LIGHTS = 1))
        : (delete defines.HB_FLOOR_LIGHTS, delete defines.HB_FLOOR_AREA_LIGHTS),
      defines
    )
  }
  function setAtlasEnabled(enabled: any) {
    uniforms.userSpotShadowAtlasEnabled.value =
      enabled && isEnabled && isBudgetAvailable && !isFallback && entryByLightKey.size ? 1 : 0
  }
  /**
   * 材质级的逐对象绑定钩子。
   *
   * 注意 three 对 `material.onBeforeRender` 传的是
   * `(renderer, scene, camera, geometry, object, group)` —— 第 5 个参数是**对象**而不是材质，
   * 正好是 `floorLights.bind` 需要的「当前这个网格属于哪层」。每个材质各自持有一份
   * 楼层 UBO 的绑定，切层那一下不必再重编着色器。
   */
  function attachFloorLightBinding(material: any) {
    const previousOnBeforeRender = material.onBeforeRender
    material.onBeforeRender = function (this: unknown, ...args: unknown[]) {
      previousOnBeforeRender?.apply(this, args),
        floorLights.bind(
          args[4] as FloorLightNode,
          args[1] as FloorLightNode,
          args[2] as FloorCamera,
          entryByLightKey,
          sunEntries,
        )
    }
  }
  function prepareMaterial(materialToPrepare: any) {
    if (!isShadowableMaterial(materialToPrepare)) return
    if (preparedMaterialSet.has(materialToPrepare)) {
      // 分层灯光的开关会随容量/预算翻转，已经编过的材质只要刷一下 defines 就行。
      !!materialToPrepare.defines?.HB_FLOOR_LIGHTS !== floorLights.enabled &&
        ((materialToPrepare.defines = buildMaterialDefines(materialToPrepare)), (materialToPrepare.needsUpdate = true))
      return
    }
    if (materialUsesPreparedSource(materialToPrepare)) {
      ;(materialToPrepare.defines = buildMaterialDefines(materialToPrepare)),
        (materialToPrepare.needsUpdate = true),
        preparedMaterialSet.add(materialToPrepare),
        attachFloorLightBinding(materialToPrepare)
      return
    }
    preparedMaterialSet.add(materialToPrepare), attachFloorLightBinding(materialToPrepare)
    const previousOnBeforeCompile = materialToPrepare.onBeforeCompile,
      previousCacheKey = materialToPrepare.customProgramCacheKey?.bind(materialToPrepare)
    ;(materialToPrepare.defines = buildMaterialDefines(materialToPrepare)),
      (materialToPrepare.onBeforeCompile = (shader: any, rendererInstance: any) => {
        previousOnBeforeCompile?.call(materialToPrepare, shader, rendererInstance),
          Object.assign(shader.uniforms, uniforms, stripVisibility.uniforms),
          (shader.vertexShader =
            sharedDefinesChunk +
            shader.vertexShader
              .replace(
                '#include <shadowmap_pars_vertex>',
                '#include <shadowmap_pars_vertex>\n' + buildAtlasVertexParsChunk(),
              )
              .replace(
                '#include <worldpos_vertex>',
                three.ShaderChunk.worldpos_vertex.replace('#if ', '#if defined( USE_USER_SPOT_SHADOW_ATLAS ) || '),
              )
              .replace('#include <shadowmap_vertex>', '#include <shadowmap_vertex>\n' + buildAtlasVertexChunk())),
          (shader.fragmentShader =
            sharedDefinesChunk +
            shader.fragmentShader
              .replace(
                '#include <lights_pars_begin>',
                patchedLightsParsBegin + floorLightShaderPars(floorLights.capacity),
              )
              .replace('#include <lights_physical_pars_fragment>', patchedLightsPhysicalPars)
              .replace(
                '#include <shadowmap_pars_fragment>',
                '#include <shadowmap_pars_fragment>\n' + buildAtlasFragmentChunk() + '\n' + floorDirectionalShader(),
              )
              .replace('#include <lights_fragment_begin>', patchedLightsFragment))
      }),
      (materialToPrepare.customProgramCacheKey = () =>
        (previousCacheKey?.() || '') + '|user-spot-shadow-atlas-v17-strip-visibility'),
      (materialToPrepare.needsUpdate = true)
  }
  const materialCloneBySource = new WeakMap(),
    materialCloneSet = new Set<{ dispose: () => void }>()
  function cloneSharedMaterial(sourceMaterial: any) {
    if (
      !isShadowableMaterial(sourceMaterial) ||
      materialCloneSet.has(sourceMaterial) ||
      materialUsesPreparedSource(sourceMaterial)
    )
      return sourceMaterial
    let materialClone = materialCloneBySource.get(sourceMaterial)
    return (
      materialClone ||
        ((materialClone = sourceMaterial.clone()),
        (materialClone.onBeforeCompile = sourceMaterial.onBeforeCompile),
        (materialClone.customProgramCacheKey = sourceMaterial.customProgramCacheKey),
        materialCloneBySource.set(sourceMaterial, materialClone),
        materialCloneSet.add(materialClone)),
      materialClone
    )
  }
  /**
   * 给整棵树挂补丁。
   *
   * 这里**不能**跳过 `receiveShadow === false` 的网格：分层灯光接管后 three 自己的
   * `NUM_SPOT_LIGHTS` 会是 0，没挂补丁的材质会直接不参与这些灯的光照。不接收阴影只影响
   * `receiveShadow` 那个 uniform，不影响是否参与光照。
   */
  function prepareRoot(root: any) {
    if (isDisposed || !root) return
    // 同一 root + 同一材质世代：这次全树遍历可以直接跳过。
    if (preparedRootRevision.get(root) === preparedTreeRevision) return
    preparedRootRevision.set(root, preparedTreeRevision)
    lastPreparedRoot = root
    root.traverse((child: any) => {
      if (!child.isMesh) return
      ;(child.userData.externalModelSharedMaterial ||
        child.userData.sofaSharedMaterial ||
        child.userData.rugSharedMaterial ||
        child.userData.architectureSharedMaterial) &&
        (child.material = Array.isArray(child.material)
          ? child.material.map(cloneSharedMaterial)
          : cloneSharedMaterial(child.material))
      const materials = Array.isArray(child.material) ? child.material : child.material ? [child.material] : []
      for (const candidateMaterial of materials) prepareMaterial(candidateMaterial)
    })
  }
  function collectActiveLights(activeRoot: any) {
    return collectShadowLights(activeRoot, { includeHidden: false })
  }
  function syncUniforms(syncRoot = pendingRoot) {
    if (isDisposed) return 0
    prepareRoot(syncRoot), (syncedLights = null)
    const matrixUniforms = uniforms.userSpotShadowMatrix.value,
      rectUniforms = uniforms.userSpotShadowRect.value,
      paramUniforms = uniforms.userSpotShadowParams.value
    ;(matrixUniforms.length = 0), (rectUniforms.length = 0), (paramUniforms.length = 0)
    let activeLightCount = 0
    for (const light of collectActiveLights(syncRoot)) {
      const lightEntry = entryByLightKey.get(spotLightKey(light))
      if (lightEntry)
        matrixUniforms.push(lightEntry.matrix),
          rectUniforms.push(lightEntry.rect),
          paramUniforms.push(
            // 就地写入复用池：原来每灯每帧 new Matrix4/Vector4×3，灯光渐变时是一串持续分配。
            pooledScratch(spotParamPool, activeLightCount, () => new three.Vector4()).set(
              lightEntry.bias,
              lightEntry.intensity,
              1,
              lightEntry.normalBias,
            ),
          )
      else
        matrixUniforms.push(pooledScratch(spotMatrixPool, activeLightCount, () => new three.Matrix4())),
          rectUniforms.push(pooledScratch(spotRectPool, activeLightCount, () => new three.Vector4())),
          paramUniforms.push(pooledScratch(spotParamPool, activeLightCount, () => new three.Vector4()).set(0, 0, 0, 0))
      activeLightCount++
      isBudgetAvailable && !isFallback && (light.castShadow = false)
    }
    updateShadowParameters(), (uniforms.userSpotShadowAtlas.value = atlasTarget?.texture || null), setAtlasEnabled(true)
    // 计数改单趟累加：`filter()` 每次 sync 都要新建一个数组。
    let enabledLightCount = 0
    for (const lightParam of paramUniforms) if (lightParam.z > 0.5) enabledLightCount++
    return ((renderer.domElement.dataset.activeSpotShadows = String(enabledLightCount)), enabledLightCount)
  }
  function syncRenderLights(renderedScene: any, renderedCamera: any) {
    if (isDisposed || isWebglLost || !renderedScene || !renderedCamera) return
    if (floorLights.enabled)
      try {
        directionalShadow.sync(floorLights.enabled),
          (uniforms.userFloorDirectionalMap.value = directionalShadow.texture)
        const activeUserLightCount = floorLights.update(renderedScene, renderedCamera, entryByLightKey, sunEntries)
        // update/prepare 可能因单层超容量把 enabled 翻成 false：此时 UBO 已不可用，
        // 必须立刻摘掉材质上的 HB_FLOOR_*，否则面光只读空缓冲、场景里灯带全黑。
        if (!floorLights.enabled) {
          prepareRoot(renderedScene),
            (syncedLights = null),
            console.warn('分层灯光缓冲超容量，恢复原生灯光。'),
            layerLightFailed(new Error('分层灯光缓冲超容量'))
        } else {
          layerLightRecovered() // 此前回退过才算恢复
          ;(renderer.domElement.dataset.activeUserLights = String(activeUserLightCount ?? 0)),
            (renderer.domElement.dataset.spotShadowTextureUnits = '1'),
            (renderer.domElement.dataset.shadowParameterSource = 'floor-buffer'),
            (renderer.domElement.dataset.floorDirectionalShadow = JSON.stringify(directionalShadow.stats))
          return
        }
      } catch (floorError) {
        // 分层缓冲在驱动上不可用（UBO 分配失败 / 超容量）：退回原生灯光并重编译材质。
        floorLights.setEnabled(false),
          floorLights.release(),
          prepareRoot(renderedScene),
          (syncedLights = null),
          console.warn('分层灯光缓冲不可用，恢复原生灯光。', floorError),
          layerLightFailed(floorError)
      }
    directionalShadow.sync(false), shadowParameters.bind()
    lightIndex ||= createRenderLightIndex()
    const renderLights = previousLights,
      renderEntries = previousEntries
    renderLights.length = renderEntries.length = 0
    for (const renderLight of lightIndex.read(renderedScene, renderedCamera)) renderLights.push(renderLight)
    const lightIndexStats = lightIndex.stats.builds + ':' + lightIndex.stats.sorts
    lightIndexStats !== lastLightIndexStats &&
      ((lastLightIndexStats = lightIndexStats),
      (renderer.domElement.dataset.lightIndexBuilds = String(lightIndex.stats.builds)),
      (renderer.domElement.dataset.lightIndexSorts = String(lightIndex.stats.sorts)))
    let isSame = syncedLights?.length === renderLights.length
    for (let changeIndex = 0; changeIndex < renderLights.length; changeIndex++)
      renderEntries.push(entryByLightKey.get(spotLightKey(renderLights[changeIndex]))),
        (renderLights[changeIndex] !== syncedLights?.[changeIndex] ||
          renderEntries[changeIndex] !== syncedEntries[changeIndex]) &&
          (isSame = false)
    if (isSame) return
    ;(previousLights = syncedLights || []),
      (previousEntries = syncedEntries),
      (syncedLights = renderLights),
      (syncedEntries = renderEntries)
    const matrixValues = uniforms.userSpotShadowMatrix.value,
      rectValues = uniforms.userSpotShadowRect.value,
      paramValues = uniforms.userSpotShadowParams.value
    matrixValues.length = rectValues.length = paramValues.length = 0
    for (const lightSource of renderEntries)
      matrixValues.push(lightSource?.matrix || scratchMatrix),
        rectValues.push(lightSource?.rect || scratchVector),
        paramValues.push(
          lightSource
            ? (lightSource.uniformParams ||= new three.Vector4(
                lightSource.bias,
                lightSource.intensity,
                1,
                lightSource.normalBias,
              ))
            : scratchVector,
        )
    updateShadowParameters()
  }
  function createAtlasTarget(targetSize: any) {
    const textureTarget = new three.WebGLRenderTarget(targetSize, targetSize, {
      format: three.RGFormat,
      type: three.HalfFloatType,
      minFilter: three.LinearFilter,
      magFilter: three.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
    return (
      (textureTarget.texture.name = 'HomeOS shared spot shadow atlas'),
      (textureTarget.texture.generateMipmaps = false),
      textureTarget
    )
  }
  function clearAtlasTarget(target: any) {
    const previousTarget = renderer.getRenderTarget(),
      previousClearColor = renderer.getClearColor(new three.Color()).clone(),
      previousClearAlpha = renderer.getClearAlpha()
    renderer.setRenderTarget(target),
      renderer.setClearColor(16777215, 1),
      renderer.clear(true, false, false),
      renderer.setRenderTarget(previousTarget),
      renderer.setClearColor(previousClearColor, previousClearAlpha)
  }
  async function yieldToScheduler() {
    return globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((resolve) => setTimeout(resolve, 0))
  }
  /** 建图集的一步：先拷图集里那盏灯的瓦片，再让分层方向光逐层渲一遍。 */
  function* rebuildAtlasSteps(
    buildRoot: any,
    buildRevision: any,
    { reuse = false, immediate = false }: { reuse?: boolean; immediate?: boolean } = {},
  ): Generator<undefined, void, undefined> {
    if (isDisposed || isWebglLost || !isBudgetAvailable || isBuilding || buildRevision !== revision) return
    if (!buildRoot) {
      isDirty = false
      return
    }
    if (!immediate && !canBuild()) {
      scheduleBuild(160)
      return
    }
    isDirty = false
    const shadowLights = collectShadowLights(buildRoot),
      buildFloorIds = new Set<string>(),
      retainedEntries: SpotShadowEntry[] = []
    buildRoot.traverse((builtObject: FloorLightNode) => {
      builtObject.isMesh && buildFloorIds.add(objectFloorId(builtObject))
    })
    if (retainDetachedFloors)
      for (const retainedEntry of entryByLightKey.values())
        retainedEntry.light &&
          !buildFloorIds.has(objectFloorId(retainedEntry.light)) &&
          retainedEntries.push(retainedEntry)
    const retainedLightSet = new Set(retainedEntries.map((retainedEntry) => retainedEntry.light)),
      atlasLights = [...shadowLights, ...retainedEntries.map((retainedEntry) => retainedEntry.light)]
    // 仅灯光参数变了（比如调亮度）时不必重渲阴影：把旧瓦片原地搬到新图集，再只重建
    // 分层方向光。这一步省掉的是「每盏灯一次 shadow map 渲染」，切灯效时最明显。
    if (
      reuse &&
      atlasTarget &&
      entryByLightKey.size === atlasLights.length &&
      shadowLights.every(
        (shadowLight: unknown) => entryByLightKey.get(spotLightKey(shadowLight))?.light === shadowLight,
      )
    ) {
      yield* directionalShadow.buildSteps(buildRoot, () => buildRevision === revision && !isDisposed && !isWebglLost, {
        reuse: true,
      }),
        syncUniforms(buildRoot),
        requestFrame()
      return
    }
    const maxTextureSize = toPositiveInt(renderer.capabilities?.maxTextureSize, 4096),
      lightMapSizes = atlasLights.map((atlasLight) => toPositiveInt(atlasLight?.shadow?.mapSize?.x, 256)),
      layout = atlasLights.length
        ? packSpotShadowAtlasTiles(lightMapSizes, maxTextureSize)
        : {
            size: 1,
            tiles: [] as AtlasTile[],
          }
    if (!layout)
      throw new Error('当前设备最大阴影图集 ' + maxTextureSize + 'px 无法容纳 ' + atlasLights.length + ' 盏灯。')
    let nextAtlasTarget: any = null
    const nextEntryByLightKey = new Map<string, SpotShadowEntry>(),
      previousRenderTarget = renderer.getRenderTarget()
    isBuilding = true
    try {
      prepareRoot(buildRoot),
        (nextAtlasTarget = createAtlasTarget(layout.size)),
        renderer.initRenderTarget(nextAtlasTarget),
        clearAtlasTarget(nextAtlasTarget),
        (scratchTarget ||= new three.WebGLRenderTarget(1, 1, {
          depthBuffer: true,
          stencilBuffer: false,
        })),
        setAtlasEnabled(false)
      for (let lightCursor = 0; lightCursor < atlasLights.length; lightCursor += 1) {
        if (buildRevision !== revision) return
        const activeLight = atlasLights[lightCursor] as any,
          targetTile = layout.tiles[lightCursor] as AtlasTile,
          lightKey = spotLightKey(activeLight),
          previousEntry = entryByLightKey.get(lightKey)
        if (
          previousEntry &&
          previousEntry.light === activeLight &&
          (reuse || retainedLightSet.has(activeLight)) &&
          atlasTarget
        ) {
          // 复用旧瓦片：图集尺寸/排布可能变了，逐个矩形 blit 过去。
          textureCopy.copy(
            atlasTarget.texture,
            nextAtlasTarget.texture,
            new three.Box2(
              new three.Vector2(previousEntry.tile.x, previousEntry.tile.y),
              new three.Vector2(
                previousEntry.tile.x + previousEntry.tile.size,
                previousEntry.tile.y + previousEntry.tile.size,
              ),
            ),
            new three.Vector2(targetTile.x, targetTile.y),
          ),
            nextEntryByLightKey.set(lightKey, {
              ...previousEntry,
              tile: {
                ...targetTile,
              },
              rect: new three.Vector4(
                (targetTile.x + 0.5) / layout.size,
                (targetTile.y + 0.5) / layout.size,
                Math.max(0, targetTile.size - 1) / layout.size,
                Math.max(0, targetTile.size - 1) / layout.size,
              ),
            }),
            yield
          continue
        }
        const lightState = {
          visible: activeLight.visible,
          intensity: activeLight.intensity,
          castShadow: activeLight.castShadow,
          target: renderer.getRenderTarget(),
        }
        try {
          ;(activeLight.visible = true),
            (activeLight.intensity = Math.max(
              Number(activeLight.userData?.lightOnIntensity || activeLight.intensity || 1),
              0.001,
            )),
            (activeLight.castShadow = true),
            (activeLight.shadow.autoUpdate = false),
            (activeLight.shadow.needsUpdate = true),
            renderer.setRenderTarget(scratchTarget),
            // 只渲这一盏灯的阴影 pass：整帧渲染会把可见色也画一遍，大户型上贵得多。
            renderFloorDepth(activeLight)
          const shadowTexture = activeLight.shadow?.map?.texture
          if (!shadowTexture) throw new Error('灯光 ' + lightKey + ' 未生成阴影贴图。')
          textureCopy.copy(
            shadowTexture,
            nextAtlasTarget.texture,
            new three.Box2(new three.Vector2(0, 0), new three.Vector2(targetTile.size, targetTile.size)),
            new three.Vector2(targetTile.x, targetTile.y),
          )
          const halfPixelInset = 0.5
          nextEntryByLightKey.set(lightKey, {
            light: activeLight as FloorLightNode,
            tile: {
              ...targetTile,
            },
            matrix: activeLight.shadow.matrix.clone(),
            lightWorld: activeLight.matrixWorld.clone(),
            rect: new three.Vector4(
              (targetTile.x + halfPixelInset) / layout.size,
              (targetTile.y + halfPixelInset) / layout.size,
              Math.max(0, targetTile.size - halfPixelInset * 2) / layout.size,
              Math.max(0, targetTile.size - halfPixelInset * 2) / layout.size,
            ),
            bias: Number(activeLight.shadow.bias || 0),
            normalBias: Number(activeLight.shadow.normalBias || 0),
            intensity: Number(activeLight.shadow.intensity ?? 1),
          })
        } finally {
          ;(activeLight.visible = lightState.visible),
            (activeLight.intensity = lightState.intensity),
            (activeLight.castShadow = isBudgetAvailable && !isFallback ? false : lightState.castShadow),
            disposeShadowTargets(activeLight),
            renderer.setRenderTarget(lightState.target)
        }
        yield
      }
      if (buildRevision !== revision) return
      // 分层方向光要等聚光灯图集定下来再建：它的着色器复用同一组 `vUserShadowWorldPosition`。
      yield* directionalShadow.buildSteps(buildRoot, () => buildRevision === revision && !isDisposed && !isWebglLost, {
        reuse: reuse,
      })
      if (buildRevision !== revision) return
      atlasTarget?.dispose?.(), (atlasTarget = nextAtlasTarget), entryByLightKey.clear()
      for (const [lightKey, atlasEntry] of nextEntryByLightKey) entryByLightKey.set(lightKey, atlasEntry)
      uniforms.userSpotShadowAtlas.value = atlasTarget.texture
      const domElement = renderer.domElement
      ;(domElement.dataset.spotShadowMode = 'atlas'),
        (domElement.dataset.spotShadowAtlasSize = String(layout.size)),
        (domElement.dataset.spotShadowAtlasLights = String(entryByLightKey.size))
    } finally {
      renderer.setRenderTarget(previousRenderTarget),
        atlasTarget !== nextAtlasTarget && nextAtlasTarget?.dispose(),
        (isBuilding = false),
        isDisposed || isWebglLost
          ? disposeAtlases()
          : (syncUniforms(pendingRoot), isDirty && !buildTimer && scheduleBuild(0), requestFrame())
    }
  }
  async function runAtlasBuild(buildRoot: unknown, buildRevision: number) {
    if (isBuilding) return
    const buildSteps = rebuildAtlasSteps(buildRoot, buildRevision)
    try {
      for (const _step of buildSteps) await yieldToScheduler()
    } finally {
      buildSteps.return?.(undefined)
    }
  }
  function scheduleBuild(delay: any) {
    isDisposed ||
      isWebglLost ||
      !isBudgetAvailable ||
      !isDirty ||
      (clearTimeout(buildTimer),
      (buildTimer = setTimeout(
        () => {
          if (((buildTimer = 0), isDisposed || isBuilding || !isDirty)) return
          const scheduledRoot = pendingRoot,
            scheduledRevision = revision
          runAtlasBuild(scheduledRoot, scheduledRevision).catch((error) => reportBuildFailure(error, scheduledRoot))
        },
        Math.max(0, Number(delay) || 0),
      )))
  }
  /**
   * 图集失败：停掉分层灯光、退回逐灯原生阴影，并让调用方重排阴影。
   *
   * 只在「还是同一个 root / revision」时生效，避免过期的失败把新一轮建图也标成失败。
   */
  function reportBuildFailure(error: unknown, failedRoot: unknown) {
    if (isDisposed || isWebglLost || failedRoot !== pendingRoot) return
    const failedRevision = revision
    ;(isFallback = true),
      (isDirty = false),
      clearTimeout(buildTimer),
      (buildTimer = 0),
      floorLights.setEnabled(false),
      disposeAtlases(),
      prepareRoot(failedRoot),
      syncUniforms(failedRoot)
    try {
      !isWebglLost &&
        failedRoot === pendingRoot &&
        failedRevision === revision &&
        (globalThis.window?.HomeOSLog?.report as any)?.(
          'warning',
          '3D 阴影',
          '聚光灯阴影图集生成失败，本次缓存未完成',
          {
            phase: 'studio-shadow-atlas',
            code: 'STUDIO_SHADOW_ATLAS_FAILED',
          },
          (error as { stack?: string })?.stack || String(error),
        )
    } catch {
      /* 诊断上报 best-effort：上报失败不应掩盖后面的渲染回退（真正的 console.error 在 catch 之外） */
    }
    console.error(error),
      (renderer.domElement.dataset.spotShadowMode = 'fallback'),
      onFallback(failedRoot),
      requestFrame()
  }
  /** 上一次回退后，新的 schedule 到了就再给分层路径一次机会。 */
  function retryFloorLightsIfFallback() {
    // 补丁不兼容是结构性的：重试只会把已经退好的原生路径再打断一次，所以永不重试。
    isFallback &&
      !isPatchIncompatible &&
      ((isFallback = false),
      floorLights.setEnabled(isEnabled && isBudgetAvailable),
      directionalShadow.sync(floorLights.enabled))
  }
  function schedule(scheduledRoot: any, { delay: scheduleDelay = buildDelay } = {}) {
    // 补丁不匹配时不再建图：图集建出来也没人采样，反而会先把 `castShadow` 清成 false。
    if (isDisposed || !isBudgetAvailable || isPatchIncompatible) return 0
    if (((pendingRoot = scheduledRoot), isWebglLost)) return ((isDirty = !!scheduledRoot), 0)
    retryFloorLightsIfFallback()
    // 场景重建 = 材质世代变化：下一次 prepareRoot 必须重新遍历。
    preparedTreeRevision += 1
    prepareRoot(scheduledRoot)
    for (const scheduledLight of collectShadowLights(scheduledRoot)) scheduledLight.castShadow = false
    return (
      syncUniforms(scheduledRoot),
      (revision += 1),
      (isDirty = true),
      scheduleBuild(scheduleDelay),
      collectShadowLights(scheduledRoot).length
    )
  }
  /**
   * 同步重建（截图 / 单层导出用）。
   *
   * 空闲帧那套异步流程会把开销摊到多帧，但截图必须一帧内拿到正确的阴影，所以这里
   * 直接把生成器跑干。`reuse` 默认开：多数导出只是换机位，阴影没变。
   */
  function prepareLayout(prepareRootNode: unknown, { reuse: prepareReuse = true } = {}) {
    if (isDisposed || isWebglLost || !isEnabled || !isBudgetAvailable || !floorLights.available) return false
    ;(revision += 1), (isDirty = false)
    const prepareRevision = revision
    ;(pendingRoot = prepareRootNode), retryFloorLightsIfFallback()
    try {
      for (const _step of rebuildAtlasSteps(prepareRootNode, prepareRevision, {
        reuse: prepareReuse,
        immediate: true,
      }))
        continue
      return true
    } catch (error) {
      return (reportBuildFailure(error, prepareRootNode), false)
    }
  }
  /** 楼层被删掉时同步清掉它的阴影层与图集条目。 */
  function forgetFloor(floorId: string) {
    directionalShadow.forgetFloor(floorId),
      [...entryByLightKey].forEach(([lightKey, atlasEntry]) => {
        atlasEntry.light && objectFloorId(atlasEntry.light) === floorId && entryByLightKey.delete(lightKey)
      })
  }
  let lastRoot: any = null,
    lastRevision = -1,
    lastLightIndexBuilds = -1,
    trackedLights: any[] = []
  function refreshGeometry(refreshRoot = pendingRoot, viewBoxes: any = null) {
    if (isDisposed || !isBudgetAvailable || isFallback) return true
    if (isBuilding || buildTimer || isDirty) return false
    // 分层方向光每帧都可能被家具/墙体的移动影响；它自己判断有没有变化，变了就重排一次。
    if (floorLights.enabled && !directionalShadow.refresh(viewBoxes)) {
      schedule(refreshRoot, {
        delay: 0,
      }),
        floorLights.invalidateFrame()
      return false
    }
    floorLights.invalidateFrame()
    if (!atlasTarget || !entryByLightKey.size) return true
    const lightIndexBuilds = lightIndex?.stats.builds || 0
    ;(lastRoot !== refreshRoot || lastRevision !== revision || lastLightIndexBuilds !== lightIndexBuilds) &&
      ((lastRoot = refreshRoot),
      (lastRevision = revision),
      (lastLightIndexBuilds = lightIndexBuilds),
      (trackedLights = []),
      refreshRoot?.traverse((trackedLight: any) => {
        trackedLight.isSpotLight &&
          trackedLight.shadow &&
          entryByLightKey.has(spotLightKey(trackedLight)) &&
          trackedLights.push(trackedLight)
      }))
    const frustumBoxes = viewBoxes === null ? null : viewBoxes.filter((box: any) => box?.isBox3 && !box.isEmpty()),
      updates: any[] = []
    refreshRoot?.updateWorldMatrix(true, true)
    for (const updateLight of trackedLights) {
      const geometryEntry = entryByLightKey.get(spotLightKey(updateLight))
      geometryEntry?.tile &&
        (updateLight.target?.updateWorldMatrix(true, false),
        updateLight.shadow.updateMatrices(updateLight),
        !(
          frustumBoxes && !frustumBoxes.some((viewBox: any) => updateLight.shadow.getFrustum().intersectsBox(viewBox))
        ) &&
          updates.push({
            light: updateLight,
            entry: geometryEntry,
            matrix: updateLight.shadow.matrix.clone(),
            lightWorld: updateLight.matrixWorld.clone(),
            cast: updateLight.castShadow,
            visible: updateLight.visible,
            autoUpdate: updateLight.shadow.autoUpdate,
            needsUpdate: updateLight.shadow.needsUpdate,
            map: updateLight.shadow.map,
            mapPass: updateLight.shadow.mapPass,
          }))
    }
    if (!updates.length) return true
    const rendererState = {
      targetState: captureRendererTargetState(renderer, three.Vector4),
      clear: renderer.getClearColor(new three.Color()),
      alpha: renderer.getClearAlpha(),
      enabled: renderer.shadowMap.enabled,
      autoUpdate: renderer.shadowMap.autoUpdate,
      needsUpdate: renderer.shadowMap.needsUpdate,
    }
    try {
      renderer.shadowMap.enabled = true
      for (const update of updates) {
        const { light: refreshLight } = update
        try {
          if (
            ((refreshLight.castShadow = true),
            (refreshLight.visible = true),
            (refreshLight.shadow.autoUpdate = false),
            (refreshLight.shadow.needsUpdate = true),
            (renderer.shadowMap.needsUpdate = true),
            // 单盏灯重渲时其它楼层也要隐藏，否则这张局部阴影图里会混进隔壁楼层的遮挡。
            !floorLights.enabled
              ? renderer.shadowMap.render([refreshLight], scene, camera)
              : floorLights.withFloor(refreshLight, scene, () =>
                  renderer.shadowMap.render([refreshLight], scene, camera),
                ),
            !refreshLight.shadow.map?.texture)
          )
            return false
          ;(update.texture = refreshLight.shadow.map.texture), update.matrix.copy(refreshLight.shadow.matrix)
        } finally {
          ;(refreshLight.castShadow = update.cast), (refreshLight.visible = update.visible)
        }
      }
      for (const { texture: texture, entry: updatedEntry, matrix: lightMatrix, lightWorld } of updates) {
        const tileDefinition = updatedEntry.tile
        textureCopy.copy(
          texture,
          atlasTarget.texture,
          new three.Box2(new three.Vector2(0, 0), new three.Vector2(tileDefinition.size, tileDefinition.size)),
          new three.Vector2(tileDefinition.x, tileDefinition.y),
        ),
          updatedEntry.matrix.copy(lightMatrix),
          updatedEntry.lightWorld?.copy(lightWorld)
      }
      updateShadowParameters()
    } finally {
      for (const previousUpdate of updates) {
        const { light: restoreLight } = previousUpdate
        ;(restoreLight.castShadow = previousUpdate.cast),
          (restoreLight.visible = previousUpdate.visible),
          (restoreLight.shadow.autoUpdate = previousUpdate.autoUpdate),
          (restoreLight.shadow.needsUpdate = previousUpdate.needsUpdate),
          restoreLight.shadow.map !== previousUpdate.map && restoreLight.shadow.map?.dispose(),
          restoreLight.shadow.mapPass !== previousUpdate.mapPass && restoreLight.shadow.mapPass?.dispose(),
          (restoreLight.shadow.map = previousUpdate.map),
          (restoreLight.shadow.mapPass = previousUpdate.mapPass)
      }
      ;(renderer.shadowMap.enabled = rendererState.enabled),
        (renderer.shadowMap.autoUpdate = rendererState.autoUpdate),
        (renderer.shadowMap.needsUpdate = rendererState.needsUpdate),
        restoreRendererTargetState(renderer, rendererState.targetState),
        renderer.setClearColor(rendererState.clear, rendererState.alpha)
    }
    return (
      (renderer.domElement.dataset.curtainShadowUpdates = String(
        Number(renderer.domElement.dataset.curtainShadowUpdates || 0) + 1,
      )),
      true
    )
  }
  function setEnabled(nextEnabled: any) {
    if (isDisposed) return
    ;(isEnabled = nextEnabled !== false),
      floorLights.setEnabled(isEnabled && isBudgetAvailable && !isFallback && !isPatchIncompatible),
      directionalShadow.sync(floorLights.enabled),
      // 开关会整体重写材质的 HB_FLOOR_* 补丁集合：必须重新遍历。
      (preparedTreeRevision += 1),
      prepareRoot(pendingRoot || lastPreparedRoot),
      setAtlasEnabled(true),
      requestFrame()
  }
  /**
   * 性能预算开关。关掉时立即作废本轮建图（revision 自增让编译中的任务自行退出），
   * 并清掉待执行定时器；重新打开则只是恢复 uniform 开关，等下一次 schedule 再建。
   *
   * 分层灯光同样吃这个预算：纹理单元不够时它必须关掉，否则 4 盏面光的 8 个单元会
   * 把材质自己的贴图挤出去。
   */
  function setBudgetAvailable(budgetAvailable: any) {
    const nextBudgetAvailable = budgetAvailable !== false
    return isDisposed || nextBudgetAvailable === isBudgetAvailable
      ? false
      : ((isBudgetAvailable = nextBudgetAvailable),
        floorLights.setEnabled(isEnabled && isBudgetAvailable && !isFallback && !isPatchIncompatible),
        directionalShadow.sync(floorLights.enabled),
        (preparedTreeRevision += 1),
        prepareRoot(pendingRoot || lastPreparedRoot),
        nextBudgetAvailable || ((revision += 1), (isDirty = false), clearTimeout(buildTimer), (buildTimer = 0)),
        setAtlasEnabled(true),
        true)
  }
  function disposeAtlases() {
    textureCopy.release(),
      atlasTarget?.dispose(),
      scratchTarget?.dispose(),
      shadowDataTexture?.dispose(),
      depthMesh?.geometry.dispose(),
      depthMesh?.material.dispose(),
      (depthScene = null),
      (depthMesh = null),
      (shadowDataTexture = null),
      (uniforms.userSpotShadowData.value = null),
      shadowParameters.release(),
      floorLights.release(),
      directionalShadow.release(),
      (uniforms.userFloorDirectionalMap.value = null),
      (renderer.domElement.dataset.spotShadowAtlasSize = '0'),
      (renderer.domElement.dataset.spotShadowAtlasLights = '0'),
      (renderer.domElement.dataset.floorDirectionalShadow = JSON.stringify(directionalShadow.stats)),
      (syncedLights = null),
      (atlasTarget = null),
      (scratchTarget = null),
      entryByLightKey.clear(),
      (uniforms.userSpotShadowAtlas.value = null),
      setAtlasEnabled(false)
  }
  function setWebglLost(webglLost: any) {
    isDisposed ||
      isWebglLost === !!webglLost ||
      ((isWebglLost = !!webglLost),
      isWebglLost
        ? ((revision += 1),
          (isDirty = isBudgetAvailable && !!pendingRoot),
          clearTimeout(buildTimer),
          (buildTimer = 0),
          disposeAtlases())
        : pendingRoot &&
          schedule(pendingRoot, {
            delay: 0,
          }))
  }
  function dispose() {
    if (!isDisposed) {
      ;(isDisposed = true), (revision += 1), (isDirty = false)
      for (const clonedMaterial of materialCloneSet) clonedMaterial.dispose()
      materialCloneSet.clear(),
        clearTimeout(buildTimer),
        (buildTimer = 0),
        (pendingRoot = null),
        lightIndex?.dispose(),
        (lastRoot = null),
        (trackedLights = []),
        (syncedLights = null),
        (syncedEntries = []),
        (previousLights = []),
        (previousEntries = []),
        floorLights.dispose(),
        directionalShadow.dispose(),
        isBuilding || disposeAtlases()
    }
  }

  // 分层路径要每帧按当前相机把楼层 UBO 重新绑定一遍；`syncBeforeRender` 的逐灯路径同理。
  if (syncBeforeRender || floorLights.capacity) {
    const previousOnBeforeRender = scene.onBeforeRender
    scene.onBeforeRender = function (...args: any[]) {
      previousOnBeforeRender?.apply(this, args), syncRenderLights(args[1] || scene, args[2] || camera)
    }
  }
  return {
    prepareRoot: prepareRoot,
    prepareLayout: prepareLayout,
    forgetFloor: forgetFloor,
    floorLightsEnabled: () => floorLights.enabled,
    floorLightsAvailable: () => isBudgetAvailable && !isFallback && !isPatchIncompatible && floorLights.available,
    isFallback: () => isFallback,
    /** 分层面光占的纹理单元数（LTC 两张 + 灯带墙体可见性图集一张）。 */
    areaTextureUnits: () => (floorLights.capacity ? 3 : 0),
    /** 分层方向光阴影数组纹理占的纹理单元数。 */
    directionalTextureUnits: () => (floorLights.capacity ? 1 : 0),
    refreshGeometry: refreshGeometry,
    schedule: schedule,
    sync: syncUniforms,
    syncRenderUniforms: (renderedScene = scene, renderedCamera = camera) =>
      syncRenderLights(renderedScene, renderedCamera),
    setEnabled: setEnabled,
    setBudgetAvailable: setBudgetAvailable,
    setContextLost: setWebglLost,
    dispose: dispose,
    activeCount: () => entryByLightKey.size,
    isBuilding: () => isBuilding,
    isPending: () => !!buildTimer || isDirty,
    releaseRenderIndex: () => lightIndex?.dispose(),
    /** 单盏灯需要占用的纹理单元数：超过 varying 上限时矩阵/参数走 UBO 或数据纹理，多占一个。 */
    textureUnitsFor: (lightCount: any) =>
      lightCount > Math.max(maxVertexVaryingLights, shadowParameters.capacity) ? 2 : 1,
  }
}

/**
 * 射灯阴影参数 UBO（上游 `studio-shadow-parameters.js`，）。
 *
 * ## 为什么需要它
 *
 * 射灯阴影的矩阵/矩形/参数（每个灯 6 个 `vec4`）若走数据纹理
 * （`userSpotShadowData`，一次 `texelFetch` 一次采样），灯一多就会：
 *
 * - 数据纹理要按灯数向上取整到 2 的幂分配，且每帧重传；
 * - 顶点着色器里 `NUM_SPOT_LIGHTS` 大时 varying 会爆，只能退化到世界坐标 + 逐灯算。
 *
 * UBO 把这些参数放进 `std140` 块，`bindBufferBase` 一次绑定，所有材质共享同一份上传，
 * 且不占 varying。容量由 `MAX_UNIFORM_BLOCK_SIZE` 反推（每灯 96 字节 = 6 × vec4）。
 *
 * 容量为 0（WebGL1 / 驱动不给大块）时 `update` 恒返回 false，调用方据此退回数据纹理。
 */

/** 每个灯在 UBO 里占的字节数：4 个 `mat4` 列 + `rect` + `params` = 6 × 16。 */
const BYTES_PER_LIGHT = 96
/** 每灯对应的 `Float32` 个数。 */
const FLOATS_PER_LIGHT = BYTES_PER_LIGHT / 4

/** 只暴露本模块真正用到的 WebGL2 能力，便于测试注入假的上下文。 */
interface ShadowParameterGL {
  /** WebGL1 没有；缺失即视为不支持 UBO 路径。 */
  bindBufferBase?: (target: number, index: number, buffer: WebGLBuffer | null) => void
  bufferSubData: (target: number, offset: number, data: Float32Array) => void
  isContextLost?: () => boolean
  getParameter(parameter: number): number
  createBuffer(): WebGLBuffer | null
  deleteBuffer(buffer: WebGLBuffer): void
  bindBuffer(target: number, buffer: WebGLBuffer | null): void
  bufferData(target: number, size: number, usage: number): void
  MAX_UNIFORM_BLOCK_SIZE: number
  UNIFORM_BUFFER: number
  DYNAMIC_DRAW: number
}

/** `THREE.Matrix4` / `THREE.Vector4` 的共同写入接口（`toArray` 即可）。 */
interface ShadowParameterSink {
  toArray(array: number[] | Float32Array, offset?: number): number[] | Float32Array
}

export interface ShadowParameterBuffer {
  /** 能容纳多少盏灯；0 表示该设备不支持 UBO 路径。 */
  readonly capacity: number
  /** 写入并上传；参数越界、上下文丢失时返回 false（不抛）。 */
  update(
    matrices: ReadonlyArray<ShadowParameterSink>,
    rects: ReadonlyArray<ShadowParameterSink>,
    params: ReadonlyArray<ShadowParameterSink>,
  ): boolean
  /** 重新绑定已上传的缓冲（材质切换时用）。 */
  bind(): void
  release(): void
}

export function createShadowParameterBuffer(gl: ShadowParameterGL | null | undefined): ShadowParameterBuffer {
  // 只有同时具备 `bindBufferBase`（WebGL2）与 `bufferSubData` 才走 UBO；
  // WebGL1 的 `getParameter` 也没有 `MAX_UNIFORM_BLOCK_SIZE`，容量必然是 0。
  const bindBufferBase = gl?.bindBufferBase
  const capacity =
    gl && typeof bindBufferBase === 'function'
      ? Math.min(128, Math.floor((gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) || 0) / BYTES_PER_LIGHT))
      : 0
  let buffer: WebGLBuffer | null = null,
    staging: Float32Array | null = null

  function release() {
    buffer && gl?.deleteBuffer(buffer), (buffer = null), (staging = null)
  }

  return {
    capacity,
    update(matrices, rects, params) {
      if (!gl || !capacity || matrices.length > capacity || gl.isContextLost?.()) return false
      if (!buffer) {
        if (((buffer = gl.createBuffer()), !buffer)) return false
        staging = new Float32Array(capacity * FLOATS_PER_LIGHT)
        gl.bindBuffer(gl.UNIFORM_BUFFER, buffer), gl.bufferData(gl.UNIFORM_BUFFER, staging.byteLength, gl.DYNAMIC_DRAW)
      }
      if (!staging) return false
      for (let lightIndex = 0; lightIndex < matrices.length; lightIndex++) {
        matrices[lightIndex].toArray(staging, lightIndex * FLOATS_PER_LIGHT)
        rects[lightIndex].toArray(staging, lightIndex * FLOATS_PER_LIGHT + 16)
        params[lightIndex].toArray(staging, lightIndex * FLOATS_PER_LIGHT + 20)
      }
      return (
        gl.bindBuffer(gl.UNIFORM_BUFFER, buffer),
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, staging.subarray(0, matrices.length * FLOATS_PER_LIGHT)),
        // 绑定点是 0：与上游 `UserSpotShadowParameters` 块一致。three 自己的 UBO 用的是
        // 更高编号的绑定点，这里不会互相踩。
        bindBufferBase!.call(gl, gl.UNIFORM_BUFFER, 0, buffer),
        gl.bindBuffer(gl.UNIFORM_BUFFER, null),
        true
      )
    },
    bind() {
      gl && buffer && bindBufferBase?.call(gl, gl.UNIFORM_BUFFER, 0, buffer)
    },
    release,
  }
}
