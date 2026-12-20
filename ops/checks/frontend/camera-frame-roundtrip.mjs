#!/usr/bin/env node
/** 相机契约往返检查（正交取景 / 投影 / 焦段）。 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { importSourceModule } from '../../lib/import-source.mjs'
import { REPO_ROOT } from '../../lib/repo.mjs'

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
} = await importSourceModule(path.join(SRC, 'authoring/scene/camera-constraints.ts'))
const { normalizeCameraSettings, normalizeFixedCameraView } = await importSourceModule(
  path.join(SRC, 'authoring/loaders/normalization.ts'),
)
const { normalizeExportPreset } = await importSourceModule(path.join(SRC, 'authoring/export/presets.ts'))
const { normalizeAutoDiagramCamera } = await importSourceModule(
  path.join(SRC, 'dashboard-editor/lifecycle/auto-diagram-camera.ts'),
)
const { buildFloorCameraConfig } = await importSourceModule(path.join(SRC, 'runtime/core/stage/floor-camera-config.ts'))
const { isHostPopupPreviewCommand, shouldSkipFocusDevicePopup } = await importSourceModule(
  path.join(SRC, 'runtime/core/focus-popup-policy.ts'),
)
const { GENERIC_DEVICE_KINDS, genericDeviceProfile } = await importSourceModule(
  path.join(SRC, 'runtime/device/device.ts'),
)
const { MEDIA_DEVICE_PROFILES } = await importSourceModule(path.join(SRC, 'bridge/presets.ts'))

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

/* 楼层视角（fixedCameraView）往返 */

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

/* 区间：合法值不许被改，越界值收敛到统一边界 */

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

/* 老文档兜底（没有 frameSize / zoom 的 fixedCameraView） */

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

/* 相机设置默认值（与 getCameraMode 的兜底同向） */

const defaultSettings = normalizeCameraSettings({})
check('文档默认投影 = 透视', defaultSettings.cameraMode, 'perspective')
check('文档默认焦段', defaultSettings.cameraFocalLength, 50)
check('缺字段的投影设置也回透视', normalizeCameraSettings({ cameraMode: 'weird' }).cameraMode, 'perspective')

/* 导出预设相机：zone 与 frameSize 一起往返 */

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

/* 自动导图构图快照：captureOverviewCamera 的形状要能原样恢复 */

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

/* 跨语言：后端 validate_camera 的区间必须与前端常量一致 */

const backendConfigPath = path.join(REPO_ROOT, 'homeos/backend/src/domains/interaction3d/config_ctx.py')
if (!existsSync(backendConfigPath)) {
  throw new Error(`找不到后端相机配置真源：${backendConfigPath}`)
}
const backendSource = readFileSync(backendConfigPath, 'utf8')
const zoomMatch = backendSource.match(/self\.number\(camera\['zoom'\],\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 zoom 下限 = 前端', Number(zoomMatch?.[1]), CAMERA_ZOOM_MIN)
check('后端 zoom 上限 = 前端', Number(zoomMatch?.[2]), CAMERA_ZOOM_MAX)
const rangeMatch = backendSource.match(/\('frameSize',\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 frameSize 下限 = 前端', Number(rangeMatch?.[1]), CAMERA_FRAME_SIZE_MIN)
check('后端 frameSize 上限 = 前端', Number(rangeMatch?.[2]), CAMERA_FRAME_SIZE_MAX)
const focalMatch = backendSource.match(/\('focalLength',\s*([\d.]+),\s*([\d.]+)\)/)
check('后端 focalLength 下限 = 前端', Number(focalMatch?.[1]), CAMERA_FOCAL_LENGTH_MIN)
check('后端 focalLength 上限 = 前端', Number(focalMatch?.[2]), CAMERA_FOCAL_LENGTH_MAX)

/* 多楼层聚焦 / 跟随相机转换：灯光组合、全部环境集合、设备集合与扫地机 followCamera */

{
  const floorSelection = 'floor-2'
  let transformCount = 0
  let wrongFloorCalls = 0
  const transformFloorCamera = (pose, selectedFloor) => {
    transformCount += 1
    if (selectedFloor !== floorSelection) wrongFloorCalls += 1
    return { ...pose, transformedForFloor: selectedFloor }
  }
  const pose = (tag) => ({ mode: 'orthographic', zoom: 1, position: [0, 0, 1], target: [0, 0, 0], tag })
  const environmentGroups = [
    'airConditioners',
    'heatingBoilers',
    'airers',
    'windowOpeners',
    'doorOpeners',
    'fans',
    'exhaustFans',
    'airPurifiers',
    'waterHeaters',
    'curtains',
    'curtainGroups',
    'temperatureHumidity',
  ]
  const environment = Object.fromEntries(
    environmentGroups.map((groupName) => [
      groupName,
      [
        { id: groupName + '-with-camera', focusCamera: pose('environment:' + groupName) },
        { id: groupName + '-without-camera', label: 'plain' },
      ],
    ]),
  )
  const deviceGroups = [
    ...new Set([
      'nas',
      'speakers',
      ...Object.values(MEDIA_DEVICE_PROFILES).map((profile) => profile.collection),
      'vacuums',
      ...GENERIC_DEVICE_KINDS.map((deviceKind) => genericDeviceProfile(deviceKind).collection),
    ]),
  ]
  const devices = Object.fromEntries(
    deviceGroups.map((groupName) => [
      groupName,
      [
        { id: groupName + '-with-camera', focusCamera: pose('device:' + groupName) },
        { id: groupName + '-without-camera', label: 'plain' },
      ],
    ]),
  )
  devices.vacuums[0].followCamera = pose('vacuum:follow')
  const rawConfig = {
    floorSelection,
    floorCameras: { [floorSelection]: pose('floor-camera') },
    camera: pose('base-camera'),
    lights: [
      { id: 'light-with-camera', focusCamera: pose('light') },
      { id: 'light-without-camera', label: 'plain' },
    ],
    lightCombinations: [
      { id: 'light-combo-with-camera', focusCamera: pose('light-combination') },
      { id: 'light-combo-without-camera', label: 'plain' },
    ],
    security: {
      cameras: [
        { id: 'camera-with-camera', focusCamera: pose('security-camera') },
        { id: 'camera-without-camera', label: 'plain' },
      ],
      presenceSensors: [
        { id: 'presence-with-camera', focusCamera: pose('presence') },
        { id: 'presence-without-camera', label: 'plain' },
      ],
    },
    environment,
    devices,
  }
  const converted = buildFloorCameraConfig(rawConfig, (config) => config, transformFloorCamera)
  const checkTransformed = (label, camera) => {
    check(`${label} 保留原相机标识`, camera?.tag, label)
    check(`${label} 已按当前楼层转换`, camera?.transformedForFloor, floorSelection)
  }
  const checkUntouched = (label, entry) => {
    check(`${label} 不新增 focusCamera`, 'focusCamera' in entry, false)
    check(`${label} 原字段保持不变`, entry.label, 'plain')
  }

  checkTransformed('floor-camera', converted.camera)
  checkTransformed('light', converted.lights[0].focusCamera)
  checkTransformed('light-combination', converted.lightCombinations[0].focusCamera)
  checkTransformed('security-camera', converted.security.cameras[0].focusCamera)
  checkTransformed('presence', converted.security.presenceSensors[0].focusCamera)
  checkUntouched('light-without-camera', converted.lights[1])
  checkUntouched('light-combo-without-camera', converted.lightCombinations[1])
  checkUntouched('security-camera-without-camera', converted.security.cameras[1])
  checkUntouched('presence-without-camera', converted.security.presenceSensors[1])
  for (const groupName of environmentGroups) {
    checkTransformed('environment:' + groupName, converted.environment[groupName][0].focusCamera)
    checkUntouched('environment:' + groupName + ':plain', converted.environment[groupName][1])
  }
  for (const groupName of deviceGroups) {
    checkTransformed('device:' + groupName, converted.devices[groupName][0].focusCamera)
    checkUntouched('device:' + groupName + ':plain', converted.devices[groupName][1])
  }
  checkTransformed('vacuum:follow', converted.devices.vacuums[0].followCamera)
  check('多楼层相机转换次数完整', transformCount, 18 + deviceGroups.length)
  check('多楼层相机转换均使用当前楼层', wrongFloorCalls, 0)
}

/* 宿主持有聚焦弹窗策略（扫地机仅聚焦保护 + 预览直接走宿主） */

check('扫地机仅聚焦不自动打开宿主弹窗', shouldSkipFocusDevicePopup('vacuum', 'focus', false), true)
check('扫地机聚焦并显示控制允许打开宿主弹窗', shouldSkipFocusDevicePopup('vacuum', 'focus-panel', false), false)
check('扫地机强制预览允许打开宿主弹窗', shouldSkipFocusDevicePopup('vacuum', 'focus', true), false)
check('摄像头不受扫地机仅聚焦保护', shouldSkipFocusDevicePopup('camera', 'focus', false), false)
check(
  'preview-device-panel 摄像头模块直接走宿主',
  isHostPopupPreviewCommand('preview-device-panel', 'security', 'camera'),
  true,
)
check(
  'preview-device-panel 扫地机模块直接走宿主',
  isHostPopupPreviewCommand('preview-device-panel', 'vacuum', ''),
  true,
)
check('preview-device-panel 普通设备仍走舞台', isHostPopupPreviewCommand('preview-device-panel', 'nas', ''), false)
check(
  'preview-device-panel 安防非摄像头模块仍走舞台',
  isHostPopupPreviewCommand('preview-device-panel', 'security', 'lock'),
  false,
)
check('非预览命令不触发宿主短接', isHostPopupPreviewCommand('edit-light-camera', 'security', 'camera'), false)

/* 聚焦视角区块复用与错误路径契约 */

{
  const panelAssemblySource = readFileSync(
    path.join(SRC, 'runtime/config-ui/config-editor/rendering/panel-assembly.ts'),
    'utf8',
  )
  check('聚焦视角区块由共享 helper 复用', (panelAssemblySource.match(/createFocusSection\(\{/g) || []).length, 2)
  const boilerStart = panelAssemblySource.indexOf('function renderHeatingBoilerPanel')
  const boilerEnd = panelAssemblySource.indexOf('/** 读绑定实体', boilerStart)
  const boilerSource =
    boilerStart >= 0 && boilerEnd > boilerStart ? panelAssemblySource.slice(boilerStart, boilerEnd) : ''
  check(
    '壁挂炉面板接入聚焦视角区块',
    boilerSource.includes('createFocusSection({') && boilerSource.includes("cameraPropertyKey: 'focusCamera'"),
    true,
  )
  check('壁挂炉面板相机编辑态锁定非聚焦控件', boilerSource.includes(".closest('.i3d-focus-settings')"), true)
  const boilerSectionSource = readFileSync(
    path.join(SRC, 'runtime/config-ui/config-editor/rendering/boiler-section.ts'),
    'utf8',
  )
  check(
    '壁挂炉重新关联采暖模型清理聚焦视角',
    boilerSectionSource.includes('delete liveBoiler.focusCamera') &&
      boilerSectionSource.includes('delete liveBoiler.followCamera'),
    true,
  )

  const runtimeSource = readFileSync(path.join(SRC, 'runtime/core/runtime.ts'), 'utf8')
  check(
    '舞台聚焦响应只打开相机编辑/预览弹窗',
    runtimeSource.includes("['edit-light-camera', 'preview-light-camera']"),
    true,
  )

  const panelSectionsSource = readFileSync(
    path.join(SRC, 'runtime/config-ui/config-editor/rendering/panel-sections.ts'),
    'utf8',
  )
  check(
    '组合恢复自动聚焦以取消成功为前提',
    /const cameraCancelled = await queueComboCameraCommand\('cancel-light-camera'\)\s*\n\s*if \(!cameraCancelled\) return/.test(
      panelSectionsSource,
    ),
    true,
  )
  check(
    '窗帘组恢复自动聚焦以取消成功为前提',
    /const cameraCancelled = await queueGroupCameraCommand\('cancel-light-camera'\)\s*\n\s*if \(!cameraCancelled\) return/.test(
      panelSectionsSource,
    ),
    true,
  )
}

/* 输出 */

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
