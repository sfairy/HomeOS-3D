#!/usr/bin/env node
/**
 * 相机契约往返检查（正交取景 / 投影 / 焦段）。
 *
 * 为什么需要它：这些数值曾经在四处各写一套区间（落盘 1..100、导出预设 0.1..1000、
 * 后端 `validate_camera` 0.001..20000、面板输入 18..120），于是
 * - 大户型总览（>100m）与近景（<1m）重载后被静默改取景；
 * - 正交构图「保存 → 重开 / 撤销」丢掉缩放（`frameSize` 被 normalize 扔掉）；
 * - 前端与后端的合法区间不一致，边界数据一边能存、一边 422。
 *
 * 现在前端只引 `studio-camera-constraints.ts` 一份常量，本脚本做三件事：
 * 1. 断言「写 → normalize → 读回」不丢值（含历史脏数据的兜底）；
 * 2. 断言正交视锥几何自洽（短边 = frameSize，横竖屏都成立）；
 * 3. 断言后端 `validate_camera` 的区间与前端常量一致（跨语言漂移）。
 *
 * 用法：
 *   bun ops/checks/frontend/camera-frame-roundtrip.mjs
 *   bun ops/checks/frontend/camera-frame-roundtrip.mjs --json
 *
 * 退出码：0 通过，1 有不一致（门禁按失败处理）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../')
const SRC = path.join(REPO_ROOT, 'homeos/frontend/src/studio')

const {
  CAMERA_FOCAL_LENGTH_MAX,
  CAMERA_FOCAL_LENGTH_MIN,
  CAMERA_FRAME_SIZE_DEFAULT,
  CAMERA_FRAME_SIZE_MAX,
  CAMERA_FRAME_SIZE_MIN,
  CAMERA_ZOOM_MAX,
  CAMERA_ZOOM_MIN,
  clampCameraFocalLength,
  clampCameraZoom,
  clampFrameSize,
  orthoFrustumBounds,
} = await import(path.join(SRC, 'authoring/scene/studio-camera-constraints.ts'))
const { normalizeCameraSettings, normalizeFixedCameraView } = await import(
  path.join(SRC, 'authoring/loaders/studio-normalization.ts')
)
const { normalizeExportPreset } = await import(path.join(SRC, 'authoring/export/export-presets.ts'))
const { normalizeAutoDiagramCamera } = await import(
  path.join(SRC, 'dashboard-editor/home/lifecycle/auto-diagram-camera.ts')
)

const failures = []
let checks = 0

function check(label, actual, expected, tolerance = 1e-9) {
  checks += 1
  const isNumber = typeof actual === 'number' && typeof expected === 'number'
  const passed = isNumber
    ? Math.abs(actual - expected) <= tolerance
    : JSON.stringify(actual) === JSON.stringify(expected)
  if (!passed) failures.push(`${label}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}

/** 生成一份「已保存的正交楼层视角」，形状与 `saveCameraView` 落盘的一致。 */
function fixedViewSnapshot({ aspect = 1.6, frameSize = 7, zoom = 2 } = {}) {
  return {
    mode: 'orthographic',
    view: 'free',
    topRotation: 90,
    position: { x: 4, y: 9, z: 4 },
    target: { x: 0, y: 0.6, z: 0 },
    // 可见高 = 视锥高 / zoom；竖屏时视锥高被短边撑开（frameSize / aspect）。
    visibleHeight: (aspect >= 1 ? frameSize : frameSize / aspect) / zoom,
    frameSize,
    zoom,
    fov: 36,
    focalLength: null,
    viewportAspect: aspect,
  }
}

/* ---------------------------------------------------------------- *
 * 1. 楼层视角（fixedCameraView）往返
 * ---------------------------------------------------------------- */

for (const aspect of [1.6, 1, 0.55]) {
  const raw = fixedViewSnapshot({ aspect })
  const normalized = normalizeFixedCameraView(raw)
  check(`fixed frameSize 保留 (aspect=${aspect})`, normalized.frameSize, raw.frameSize)
  check(`fixed zoom 保留 (aspect=${aspect})`, normalized.zoom, raw.zoom)
  check(`fixed visibleHeight 保留 (aspect=${aspect})`, normalized.visibleHeight, raw.visibleHeight)
  // 恢复端：applyOrthoFrame(frameSize, aspect) + 相机 zoom，短边必须回到原值。
  const bounds = orthoFrustumBounds(normalized.frameSize, aspect)
  const shortSide = Math.min(bounds.right - bounds.left, bounds.top - bounds.bottom)
  check(`正交短边 = frameSize (aspect=${aspect})`, shortSide, raw.frameSize, 1e-9)
  // 「屏幕上看见多高」= 视锥高 / zoom：写进去的 visibleHeight 也要和它对得上。
  check(
    `可见高 = 视锥高 / zoom (aspect=${aspect})`,
    (bounds.top - bounds.bottom) / normalized.zoom,
    raw.visibleHeight,
    1e-9,
  )
}

/* ---------------------------------------------------------------- *
 * 2. 区间：合法值不许被改，越界值收敛到统一边界
 * ---------------------------------------------------------------- */

for (const frameSize of [0.5, 1, 7, 100, 1500]) {
  const normalized = normalizeFixedCameraView(fixedViewSnapshot({ frameSize }))
  check(`frameSize=${frameSize} 不被改写`, normalized.frameSize, frameSize)
}
check('frameSize 过小收敛到下限', clampFrameSize(0.0000001), CAMERA_FRAME_SIZE_MIN)
check('frameSize 过大收敛到上限', clampFrameSize(1e9), CAMERA_FRAME_SIZE_MAX)
check('frameSize 非数回落默认', clampFrameSize('abc'), CAMERA_FRAME_SIZE_DEFAULT)
check('frameSize 0 回落默认', clampFrameSize(0), CAMERA_FRAME_SIZE_DEFAULT)
check('zoom 0 回落 1', clampCameraZoom(0), 1)
check('zoom 过大收敛到上限', clampCameraZoom(9999), CAMERA_ZOOM_MAX)
check('zoom 过小收敛到下限', clampCameraZoom(0.0001), CAMERA_ZOOM_MIN)
check('焦段过小收敛到下限', clampCameraFocalLength(4), CAMERA_FOCAL_LENGTH_MIN)
check('焦段过大收敛到上限', clampCameraFocalLength(400), CAMERA_FOCAL_LENGTH_MAX)
check('正交视锥最小短边 1mm', Math.min(...Object.values(orthoFrustumBounds(0.7, 1)).map(Math.abs)) * 2, 0.7, 1e-9)

/* ---------------------------------------------------------------- *
 * 3. 老文档兜底（没有 frameSize / zoom 的 fixedCameraView）
 * ---------------------------------------------------------------- */

const legacyFixedView = normalizeFixedCameraView({
  mode: 'orthographic',
  view: 'top',
  position: { x: 0, y: 6, z: 0 },
  target: { x: 0, y: 0, z: 0 },
  visibleHeight: 4,
})
check('老视角没有 frameSize 时留空（交给 visibleHeight 兜底）', legacyFixedView.frameSize, undefined)
check('老视角 zoom 落回 1', legacyFixedView.zoom, 1)
check('老视角 visibleHeight 不被 1..100 截断', legacyFixedView.visibleHeight, 4)

/* ---------------------------------------------------------------- *
 * 4. 相机设置默认值（与 getCameraMode 的兜底同向）
 * ---------------------------------------------------------------- */

const defaultSettings = normalizeCameraSettings({})
check('文档默认投影 = 透视', defaultSettings.cameraMode, 'perspective')
check('文档默认焦段', defaultSettings.cameraFocalLength, 50)
check('缺字段的投影设置也回透视', normalizeCameraSettings({ cameraMode: 'weird' }).cameraMode, 'perspective')

/* ---------------------------------------------------------------- *
 * 5. 导出预设相机：zone 与 frameSize 一起往返
 * ---------------------------------------------------------------- */

const presetCamera = normalizeExportPreset({
  camera: {
    mode: 'orthographic',
    view: 'top',
    topRotation: 180,
    position: { x: 1, y: 12, z: 2 },
    target: { x: 0, y: 0, z: 0 },
    visibleHeight: 12,
    frameSize: 1500,
    zoom: 3,
    fov: 36,
  },
})?.camera
check('预设 frameSize 不被 1000 截断', presetCamera.frameSize, 1500)
check('预设 zoom 保留', presetCamera.zoom, 3)
check('预设 topRotation 归一', presetCamera.topRotation, 180)

/* ---------------------------------------------------------------- *
 * 6. 自动导图构图快照：captureOverviewCamera 的形状要能原样恢复
 * ---------------------------------------------------------------- */

const overviewCamera = {
  mode: 'orthographic',
  cameraView: 'top',
  topRotation: 270,
  position: { x: 0, y: 12, z: 0 },
  target: { x: 1, y: 0, z: 1 },
  up: { x: 0, y: 0, z: -1 },
  zoom: 2.5,
  near: 0.02,
  far: 200,
  viewportAspect: 1.5,
  fov: 36,
  focalLength: 35,
  visibleHeight: 4,
  frameSize: 10,
}
const snapshot = normalizeAutoDiagramCamera(overviewCamera)
check('导图快照 frameSize 保留', snapshot.frameSize, 10)
check('导图快照 zoom 保留', snapshot.zoom, 2.5)
check('导图快照 focalLength 保留', snapshot.focalLength, 35)
check('导图快照 topRotation 保留', snapshot.topRotation, 270)
check('导图快照 mode 保留', snapshot.mode, 'orthographic')

const legacySnapshot = normalizeAutoDiagramCamera({
  position: overviewCamera.position,
  target: overviewCamera.target,
})
check('导图老快照 frameSize 回退 10', legacySnapshot.frameSize, 10)
check('导图缺机位返回 null', normalizeAutoDiagramCamera({ target: overviewCamera.target }), null)
check(
  '导图只有 visibleHeight 时按 zoom 反推',
  normalizeAutoDiagramCamera({
    position: overviewCamera.position,
    target: overviewCamera.target,
    visibleHeight: 3,
    zoom: 2,
  }).frameSize,
  6,
)

/* ---------------------------------------------------------------- *
 * 7. 跨语言：后端 validate_camera 的区间必须与前端常量一致
 * ---------------------------------------------------------------- */

const backendSource = readFileSync(
  path.join(REPO_ROOT, 'homeos/backend/src/modules/interaction3d/config_ctx.py'),
  'utf8',
)
const zoomMatch = backendSource.match(/self\.number\(camera\['zoom'\],\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 zoom 下限 = 前端', Number(zoomMatch?.[1]), CAMERA_ZOOM_MIN)
check('后端 zoom 上限 = 前端', Number(zoomMatch?.[2]), CAMERA_ZOOM_MAX)
const rangeMatch = backendSource.match(/\('frameSize',\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 frameSize 下限 = 前端', Number(rangeMatch?.[1]), CAMERA_FRAME_SIZE_MIN)
check('后端 frameSize 上限 = 前端', Number(rangeMatch?.[2]), CAMERA_FRAME_SIZE_MAX)
const focalMatch = backendSource.match(/\('focalLength',\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 focalLength 下限 = 前端', Number(focalMatch?.[1]), CAMERA_FOCAL_LENGTH_MIN)
check('后端 focalLength 上限 = 前端', Number(focalMatch?.[2]), CAMERA_FOCAL_LENGTH_MAX)

/* ---------------------------------------------------------------- *
 * 输出
 * ---------------------------------------------------------------- */

const isJson = process.argv.includes('--json')
if (isJson) {
  console.log(JSON.stringify({ checks, failures }, null, 2))
} else if (failures.length) {
  console.error(`相机契约：${failures.length}/${checks} 项不一致`)
  for (const failure of failures) console.error('  ✗ ' + failure)
} else {
  console.log(`相机契约：${checks} 项全部通过`)
}
if (failures.length) process.exitCode = 1
