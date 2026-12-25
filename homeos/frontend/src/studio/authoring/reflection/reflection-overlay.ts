import type {
  ReflectionTargetSize,
  SizedTarget,
  Vector2Like,
  OverlayUniforms,
  TargetRenderer,
} from './reflection-types'

const HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE = 256

export function isHighDefinitionTarget(size: ReflectionTargetSize): boolean {
  return Math.min(size.width, size.height) > HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE
}

/** 反射记录目标的 MSAA 采样数：共享捕获无深度目标不用 MSAA，其余保留 2×MSAA 抗锯齿。 */
export function resolveRecordTargetSamples(sharedCapture: boolean, maxSamples: number): number {
  return sharedCapture ? 0 : Math.min(2, Math.max(0, maxSamples || 0))
}

/** 短边 = 清晰度档，长边跟随画布宽高比，且不超过绘制缓冲 / 最大纹理尺寸。 */
export function resolveReflectionTargetSize(
  renderer: TargetRenderer,
  resolutionPx: number,
  scratch: Vector2Like,
): ReflectionTargetSize {
  const maxTextureSize = renderer.capabilities?.maxTextureSize || 4096,
    bufferSize = renderer.getDrawingBufferSize?.(scratch),
    bufferWidth = bufferSize?.x || 0,
    bufferHeight = bufferSize?.y || 0
  if (!(bufferWidth > 0 && bufferHeight > 0)) return { width: resolutionPx, height: resolutionPx }
  const shortSide = Math.max(1, Math.min(resolutionPx, bufferWidth, bufferHeight)),
    aspect = bufferWidth / bufferHeight,
    longSide = (limit: number, ratio: number) =>
      Math.max(1, Math.min(limit, maxTextureSize, Math.round(shortSide * ratio)))
  return aspect >= 1
    ? { width: longSide(bufferWidth, aspect), height: shortSide }
    : { width: shortSide, height: longSide(bufferHeight, 1 / aspect) }
}

export function isReflectionTargetStale(target: SizedTarget, size: ReflectionTargetSize): boolean {
  return target.width !== size.width || target.height !== size.height
}

/** 只看屏幕内的记录：屏幕外记录尺寸过期不触发刷新（它们回到视野时会随位姿变化重捕）。 */
export function hasStaleOnScreenTarget(
  records: readonly { onScreen?: boolean; map: SizedTarget }[],
  size: ReflectionTargetSize,
): boolean {
  return records.some((record) => record.onScreen && isReflectionTargetStale(record.map, size))
}

export function snapshotMatchesTarget(
  snapshot: { width?: number; height?: number } | null | undefined,
  size: ReflectionTargetSize,
): boolean {
  return snapshot?.width === size.width && snapshot.height === size.height
}

/** 256 档单次采样；高画质档开启 5 点轻度锐化（中心 + 四邻域），配合 mipmap 保持倒影边缘清晰。 */
function resolveSmoothTaps(shortSidePx: number): number {
  return shortSidePx > HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE ? 1 : 0
}

/** 采样参数跟随当前实际绑定的贴图（可能是尚未重捕的旧尺寸，或持久缓存还原的快照）。 */
function syncReflectionOverlaySampling(
  uniforms: OverlayUniforms,
  fallback: ReflectionTargetSize,
  allowSmoothTaps = true,
): void {
  const boundImage = uniforms.reflection.value?.image,
    boundWidth = boundImage?.width || fallback.width,
    boundHeight = boundImage?.height || fallback.height
  uniforms.texelSize.value.set(1 / boundWidth, 1 / boundHeight)
  uniforms.smoothTaps.value = allowSmoothTaps ? resolveSmoothTaps(Math.min(boundWidth, boundHeight)) : 0
}

const OVERLAY_VERTEX_SHADER = `uniform mat4 reflectionMatrix; varying vec4 reflected; varying float up;
void main(){vec4 world=modelMatrix*vec4(position,1.);reflected=reflectionMatrix*world;
up=normalize(mat3(modelMatrix)*normal).y;vec4 mvPosition=modelViewMatrix*vec4(position,1.);
gl_Position=projectionMatrix*mvPosition;}`

const OVERLAY_FRAGMENT_SHADER = `uniform sampler2D reflection; uniform float strength; uniform vec2 texelSize; uniform float smoothTaps;
varying vec4 reflected; varying float up;
void main(){if(up<.9||reflected.w<=0.)discard;vec2 uv=reflected.xy/reflected.w;
if(uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.)discard;
vec4 value=texture2D(reflection,uv);
if(smoothTaps>.5){
  // 5 点轻度锐化（中心 + 四邻域），修正高画质档被 mipmap 略微柔化的掠射角倒影；
  // alpha 保持中心采样，避免边缘出现锐化振铃。保持预乘色与后续 tonemapping/colorspace 链不变。
  vec4 north=texture2D(reflection,uv+vec2(0.,texelSize.y));
  vec4 south=texture2D(reflection,uv-vec2(0.,texelSize.y));
  vec4 east=texture2D(reflection,uv+vec2(texelSize.x,0.));
  vec4 west=texture2D(reflection,uv-vec2(texelSize.x,0.));
  value.rgb=max(value.rgb+(value.rgb*4.-north.rgb-south.rgb-east.rgb-west.rgb)*.04,vec3(0.));
}
float alphaOut=clamp(value.a*strength,0.,.7);
gl_FragColor=vec4(value.rgb/max(value.a,.02),alphaOut);
#include <tonemapping_fragment>
#include <colorspace_fragment>
gl_FragColor.rgb*=gl_FragColor.a;
}`

type OverlayNamespace = {
  ShaderMaterial: new (parameters: Record<string, unknown>) => unknown
  Vector2: new (x: number, y: number) => Vector2Like
}

/** 地面上那层把反射贴图按屏幕空间投影贴回去的透明网格材质。 */
export function createReflectionOverlayMaterial(
  three: OverlayNamespace,
  {
    texture,
    matrix,
    strength,
    size,
  }: { texture: unknown; matrix: unknown; strength: number; size: ReflectionTargetSize },
) {
  return new three.ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: {
      reflection: { value: texture },
      reflectionMatrix: { value: matrix },
      strength: { value: strength },
      texelSize: { value: new three.Vector2(1 / size.width, 1 / size.height) },
      smoothTaps: { value: resolveSmoothTaps(Math.min(size.width, size.height)) },
    },
    vertexShader: OVERLAY_VERTEX_SHADER,
    fragmentShader: OVERLAY_FRAGMENT_SHADER,
  })
}

/** 反射记录里与「贴回地面」相关的那部分字段。 */
type OverlayRecord = {
  map: SizedTarget & { texture: unknown }
  overlay: { material: { uniforms: OverlayUniforms } }
  restoredTexture?: { dispose: () => void } | null
  pendingSnapshot?: unknown
}

export function syncRecordOverlaySampling(record: OverlayRecord, allowSmoothTaps = true): void {
  syncReflectionOverlaySampling(record.overlay.material.uniforms, record.map, allowSmoothTaps)
}

/** 记录刚完成一次真实捕获：丢掉持久缓存还原的旧快照，改显示实时贴图（否则倒影停在冷启动位姿）。 */
export function adoptLiveCapture(record: OverlayRecord): void {
  if (!record.restoredTexture || record.pendingSnapshot) return
  record.restoredTexture.dispose()
  record.restoredTexture = null
  record.overlay.material.uniforms.reflection.value = record.map.texture as OverlayUniforms['reflection']['value']
}

type SphereLike = {
  center: { x: number; y: number; z: number }
  radius: number
  applyMatrix4: (matrix: unknown) => SphereLike
  copy: (sphere: unknown) => SphereLike
}

type ProjectedPointLike = {
  x: number
  y: number
  w: number
  set: (x: number, y: number, z: number, w: number) => ProjectedPointLike
  applyMatrix4: (matrix: unknown) => ProjectedPointLike
}

type FrustumNamespace = {
  Frustum: new () => {
    setFromProjectionMatrix: (matrix: unknown, coordinateSystem?: unknown) => unknown
    intersectsSphere: (sphere: SphereLike) => boolean
  }
  Matrix4: new () => { elements: number[]; multiplyMatrices: (a: unknown, b: unknown) => unknown }
  Sphere: new () => SphereLike
  Vector4: new () => ProjectedPointLike
}

type ReceiverMesh = {
  matrixWorld: unknown
  geometry: { boundingSphere: unknown | null; computeBoundingSphere: () => void }
}

/** 受体地面是否落在主相机视锥内：屏幕外的倒影画了也看不到，不必整场景重捕。 */
export function createReceiverViewTest(three: FrustumNamespace) {
  const frustum = new three.Frustum(),
    viewProjection = new three.Matrix4(),
    sphere = new three.Sphere(),
    projectedCenter = new three.Vector4()
  return {
    update(camera: { projectionMatrix: unknown; matrixWorldInverse: unknown; coordinateSystem?: unknown }) {
      frustum.setFromProjectionMatrix(
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        camera.coordinateSystem,
      )
    },
    /** 记录可显示且受体在视锥内。 */
    includes(record: { eligible?: boolean; source: ReceiverMesh }) {
      return !!record.eligible && this.contains(record.source)
    },
    contains(receiver: ReceiverMesh) {
      const receiverGeometry = receiver.geometry
      receiverGeometry.boundingSphere || receiverGeometry.computeBoundingSphere()
      return (
        !receiverGeometry.boundingSphere ||
        frustum.intersectsSphere(sphere.copy(receiverGeometry.boundingSphere).applyMatrix4(receiver.matrixWorld))
      )
    },
    /** 受体包围球投影到 NDC 后的近似屏幕覆盖比例（0~1），用于捕获预算排序与极小占比降频。 */
    coverage(record: { eligible?: boolean; source: ReceiverMesh }) {
      if (!record.eligible) return 0
      const receiverGeometry = record.source.geometry
      receiverGeometry.boundingSphere || receiverGeometry.computeBoundingSphere()
      if (!receiverGeometry.boundingSphere) return 1
      sphere.copy(receiverGeometry.boundingSphere).applyMatrix4(record.source.matrixWorld)
      projectedCenter.set(sphere.center.x, sphere.center.y, sphere.center.z, 1).applyMatrix4(viewProjection)
      const w = projectedCenter.w
      if (!(w > 1e-6)) return 0
      const ndcX = projectedCenter.x / w,
        ndcY = projectedCenter.y / w,
        projectionScale = Math.abs(viewProjection.elements[0] || 1),
        radiusNdc = Math.min(2, (sphere.radius * projectionScale) / w),
        left = Math.max(-1, ndcX - radiusNdc),
        right = Math.min(1, ndcX + radiusNdc),
        bottom = Math.max(-1, ndcY - radiusNdc),
        top = Math.min(1, ndcY + radiusNdc),
        width = Math.max(0, right - left),
        height = Math.max(0, top - bottom)
      return (width * height) / 4
    },
  }
}
