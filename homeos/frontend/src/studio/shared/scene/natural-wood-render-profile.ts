/** 自然木语的渲染档位（`natural-wood-render-profile.js` 的对应实现）。单独成模块的原因：这三组值必须**成套**生效 —— 只调曝光会过曝阴影，只调阴影半径会让浅色墙面出现一圈灰边，只有一起换才是观感。 */

/** 由「指向光源的向量」换算方位角与高度角（度）。与同一公式。 */
function angleFromVector(x: number, y: number, z: number): { azimuth: number; elevation: number } {
  return {
    azimuth: (Math.atan2(z, x) * 180) / Math.PI,
    elevation: (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI,
  }
}

/** 主光方向（`l`）：左前上方。 */
const MAIN_ANGLE = angleFromVector(-5, 8, 5.5)
/** 补光方向（`h`）：右前上方。 */
const FILL_ANGLE = angleFromVector(5, 5, 3)

/** 阴影参数：VSM + 20m 覆盖盒。 */
const NATURAL_WOOD_SHADOW = Object.freeze({
  type: 'VSMShadowMap',
  mapSize: 2048,
  bias: -0.00012,
  normalBias: 0.006,
  radius: 3.25,
  blurSamples: 12,
  camera: Object.freeze({ left: -20, right: 20, top: 20, bottom: -20, near: 0.5, far: 500 }),
})

/** 光照颜色（白天 / 傍晚切换的是强度，色只换主光一盏）。 */
const NATURAL_WOOD_COLORS = Object.freeze({
  sky: 0xfff9ef,
  ground: 0xa7967e,
  ambient: 0xfff9ef,
  main: 0xfff0d8,
  eveningMain: 0xffcf95,
  fill: 0xe6edf2,
  top: 0xffffff,
})

/** 环境面板：左前大面光、正上顶光、右后补光。 */
const ENVIRONMENT_PANELS = Object.freeze([
  { size: [5, 5], at: [-4, 3, 0], rotation: [0, Math.PI / 2, 0], color: 0xfff3dd, intensity: 2.6 },
  { size: [7, 4], at: [0, 6, 0], rotation: [Math.PI / 2, 0, 0], color: 0xffffff, intensity: 1.3 },
  { size: [3, 5], at: [5, 2, 3], rotation: [0, -Math.PI / 2, 0], color: 0xf8f7f0, intensity: 0.8 },
])

export const NATURAL_WOOD_RENDER_PROFILE = Object.freeze({
  exposure: 0.92,
  /** 像素比上限：浅色大面积 + VSM 阴影，2x 以上收益很低但开销翻倍。 */
  maxPixelRatio: 1.6,
  camera: Object.freeze({
    fov: 34,
    focalLength: 35 / (2 * Math.tan((34 * Math.PI) / 360)),
    nearMin: 0.02,
    fallbackNearMax: 0.6,
    nearDistanceRatio: 0.01,
    farDistanceRatio: 6,
    farMin: 100,
  }),
  floor: Object.freeze({ boardLength: 1.6, boardWidth: 0.18, gap: 0.0014 }),
  environment: Object.freeze({
    background: 0xc9c5bb,
    blur: 0.03,
    near: 0.1,
    far: 50,
    panels: ENVIRONMENT_PANELS,
  }),
  colors: NATURAL_WOOD_COLORS,
  shadow: NATURAL_WOOD_SHADOW,
  base: Object.freeze({
    floorBrightness: 100,
    ambientIntensity: 0,
    mainAzimuth: MAIN_ANGLE.azimuth,
    mainElevation: MAIN_ANGLE.elevation,
    mainShadowIntensity: 0.72,
    fillAzimuth: FILL_ANGLE.azimuth,
    fillElevation: FILL_ANGLE.elevation,
    topAzimuth: 90,
    topElevation: 86,
    topIntensity: 0,
  }),
  day: Object.freeze({
    hemisphereIntensity: 0.9,
    mainIntensity: 2.35,
    fillIntensity: 0.55,
    environmentIntensity: 0.55,
  }),
  evening: Object.freeze({
    hemisphereIntensity: 0.65,
    mainIntensity: 1.25,
    fillIntensity: 0.26,
    environmentIntensity: 0.4,
  }),
})

type NaturalWoodPhase = 'day' | 'evening'

/** 背景主题 → 光照相位：暮色用傍晚档，其余用白天档。 */
export function naturalWoodPhase(backgroundTheme: unknown): NaturalWoodPhase {
  return backgroundTheme === 'warm-dusk' || backgroundTheme === 'evening' ? 'evening' : 'day'
}

/** 相机导航用的近裁剪面：按目标距离自适应，避免拉远时深度精度抖动、推近时切进模型。 */
export function cameraNavigationNear(camera: any, target: any): number {
  const cameraProfile = NATURAL_WOOD_RENDER_PROFILE.camera
  return camera.isPerspectiveCamera
    ? Math.max(
        cameraProfile.nearMin,
        Math.min(cameraProfile.fallbackNearMax, camera.position.distanceTo(target) * cameraProfile.nearDistanceRatio),
      )
    : cameraProfile.nearMin
}

function resolveSceneDepthNear(camera: any, distance: number, near: number, bounds: any, groundHeight: any): number {
  if (!bounds || bounds.isEmpty?.() || distance <= 1) return near
  const { min, max } = bounds
  if (!Number.isFinite(min.x + min.y + min.z + max.x + max.y + max.z)) return near
  camera.updateWorldMatrix(true, false)
  const viewMatrix = camera.matrixWorldInverse.elements
  const depth = -(
    viewMatrix[14] +
    viewMatrix[2] * (viewMatrix[2] > 0 ? max.x : min.x) +
    viewMatrix[6] * (viewMatrix[6] > 0 ? max.y : min.y) +
    viewMatrix[10] * (viewMatrix[10] > 0 ? max.z : min.z)
  )
  if (!Number.isFinite(depth) || depth <= 1) return near
  let boundedNear = Math.min(distance * 0.25, (depth - 1) * 0.5)
  if (Number.isFinite(groundHeight)) {
    const projection = camera.projectionMatrix.elements
    const obliqueScale = Math.hypot(
      1,
      (1 + Math.abs(projection[8])) / projection[0],
      (1 + Math.abs(projection[9])) / projection[5],
    )
    boundedNear = Math.min(boundedNear, ((camera.matrixWorld.elements[13] - groundHeight) * 0.9) / obliqueScale)
  }
  return Math.max(near, boundedNear)
}

/** 将动态近裁剪面与远裁剪面写回相机；返回是否实际修改了投影矩阵。 */
export function applySceneCameraDepth(camera: any, target: any, bounds: any = null, groundHeight: any = null): boolean {
  if (!camera || !target) return false
  const cameraProfile = NATURAL_WOOD_RENDER_PROFILE.camera
  const distance = Math.max(camera.position.distanceTo(target), 1)
  const navNear = cameraNavigationNear(camera, target)
  const near = camera.isPerspectiveCamera
    ? resolveSceneDepthNear(camera, distance, navNear, bounds, groundHeight)
    : navNear
  const far = Math.max(
    distance * (camera.isPerspectiveCamera ? cameraProfile.farDistanceRatio : 5),
    cameraProfile.farMin,
  )
  if (Math.abs(camera.near - near) < 1e-6 && Math.abs(camera.far - far) < 1e-4) return false
  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix()
  return true
}

export { applySceneCameraDepth as applyNaturalWoodCameraDepth }
