/** HomeOS 1.0.0 移植回归：弧墙、弧轨、日夜、标签高度与模板分类。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  ARC_STRAIGHTEN_THRESHOLD,
  storedArcBulge,
  wallArcFrame,
  wallArcMetrics,
} from '../../../../homeos/frontend/src/studio/shared/scene/arc'
import { normalizeCurtainTrack } from '../../../../homeos/frontend/src/studio/shared/scene/curtain-track'
import { contrastRatio } from '../../../../homeos/frontend/src/studio/shared/day-night/colors'
import { resolvePhase } from '../../../../homeos/frontend/src/studio/shared/day-night/phase'
import { normalizeDayNight } from '../../../../homeos/frontend/src/studio/shared/day-night/schema'
import { markerHeightControls } from '../../../../homeos/frontend/src/studio/runtime/core/marker-input'
import { markerHeightBatchField } from '../../../../homeos/frontend/src/studio/runtime/config/batch-apply'
import { snapPoint } from '../../../../homeos/frontend/src/studio/authoring/plan/geometry'
import { snapPlacement } from '../../../../homeos/frontend/src/studio/authoring/plan/placement-math'
import { setSlidePosition, slidePosition } from '../../../../homeos/frontend/src/studio/shared/scene/door-arc'
import { arcRayDistance } from '../../../../homeos/frontend/src/studio/runtime/security/camera-view'
import { wallExtentPoints } from '../../../../homeos/frontend/src/studio/shared/scene/arc'

const root = path.resolve(import.meta.dirname, '../../../..')
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

const wall = { start: { x: 0, y: 0 }, end: { x: 200, y: 0 }, arcBulge: 0.4 }
const metrics = wallArcMetrics(wall)
assert.ok(metrics.b > 0 && metrics.radius > 100, '正弓高应得到有限半径')
const reverse = wallArcMetrics({ ...wall, arcBulge: -0.4 })
assert.equal(Math.sign(reverse.b), -1, '负弓高保持符号')
assert.ok(Math.abs(storedArcBulge(0.01)) < 1e-9, '|b|<0.02 应拉直')
assert.equal(storedArcBulge(0.03), 0.03)
assert.equal(ARC_STRAIGHTEN_THRESHOLD, 0.02)
const mid = wallArcFrame(metrics, 0.5)
assert.ok(Math.hypot(mid.point.x - 100, mid.point.y) > 1, '正弓高中点应偏离弦线')

const track = normalizeCurtainTrack({ curtainTrack: 'arc', curtainArcBulge: 0.3 })
assert.equal(track.curtainTrack, 'arc')
assert.equal(track.curtainArcBulge, 0.3)

const dayNight = normalizeDayNight({ enabled: true, mode: 'sun', dayStart: '07:00', nightStart: '19:00' })
assert.equal(dayNight?.enabled, true)
assert.equal(resolvePhase(dayNight, 'above_horizon', new Date('2026-01-01T22:00:00')), 'day')
assert.equal(resolvePhase(dayNight, null, new Date(2026, 0, 1, 8, 0)), 'day')
assert.equal(resolvePhase(dayNight, null, new Date(2026, 0, 1, 21, 0)), 'night')
assert.equal(
  resolvePhase(
    { schemaVersion: 1, enabled: true, mode: 'schedule', dayStart: '07:00', nightStart: '19:00' },
    'above_horizon',
    new Date(2026, 0, 1, 21, 0),
  ),
  'night',
)
assert.equal(resolvePhase({ enabled: true, mode: 'sun' }, 'above_horizon'), null)

assert.ok(contrastRatio('#111111', '#ffffff') >= 4.5, '正文对比度目标')
assert.ok(contrastRatio('#767676', '#ffffff') >= 3, '图形对比度目标')

const binding: Record<string, unknown> = {}
const fields: string[] = []
markerHeightControls(binding, {
  model: true,
  anchor: 1.2,
  choose: (_title, _options, value) => fields.push('choose:' + value),
  number: (title, value) => fields.push(title + ':' + value),
  refresh: () => {},
})
assert.deepEqual(fields[0], 'choose:model')
assert.match(String(fields[1]), /高度偏移/)
assert.equal(markerHeightBatchField(true).key, 'height')
assert.equal('heightOffset' in markerHeightBatchField(true).read({}), true)

const filters = read('homeos/frontend/src/studio/layout-editor/canvas/component-editing.ts')
for (const id of [
  'interaction3d',
  'floorplan-auto-diagram',
  'page-background',
  'device-button',
  'air-conditioner',
  'navigation-button',
  'line-chart',
  'flow-line',
])
  assert.match(filters, new RegExp("'" + id + "'"))
assert.match(filters, /export const TEMPLATE_FILTERS/)

assert.match(
  read('homeos/frontend/src/studio/renderer/styles/bridge.css'),
  /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
)
assert.match(read('homeos/frontend/src/studio/runtime/core/stage/build-metadata.ts'), /height\) \|\| 0\.85\) \+ 0\.25/)
assert.match(read('homeos/frontend/src/studio/bridge/bridge.ts'), /observeInteraction3dFloors/)
assert.match(read('homeos/frontend/src/studio/authoring/items/item-pose.ts'), /curtainRigRoot/)
assert.doesNotMatch(read('homeos/frontend/src/studio/authoring/items/item-pose.ts'), /'curtain'/)
assert.match(read('homeos/frontend/src/studio/runtime/config/config-editor.ts'), /空调\/出风口/)
assert.match(read('homeos/frontend/src/studio/shared/scene/window/models.ts'), /includeFrames/)
assert.match(read('homeos/frontend/src/studio/authoring/lights/lighting.ts'), /finite\(labelSpec\.depth, 1\.35\)/)
assert.match(read('homeos/frontend/src/studio/chrome/creator/PlanPanel.vue'), /data-tool="arc"/)
assert.match(read('homeos/frontend/src/studio/entries/StudioView.vue'), /item-follow-floor/)
assert.match(read('homeos/frontend/src/studio/entries/StudioView.vue'), /curtain-arc-fit/)
assert.match(read('homeos/frontend/src/studio/authoring/app/persistence.ts'), /X-Studio-Wall-Arcs/)
assert.match(read('homeos/frontend/src/studio/display/display.ts'), /dayNightHint/)
assert.match(read('homeos/frontend/src/studio/renderer/renderer.ts'), /updateDashboardColor/)
assert.match(read('homeos/frontend/src/studio/renderer/renderer.ts'), /mountPage/)
assert.match(read('homeos/frontend/src/studio/renderer/renderer.ts'), /effectivePopupTheme/)
assert.match(read('homeos/frontend/src/studio/renderer/day-night-runtime.ts'), /commitImages/)
assert.match(read('homeos/frontend/src/studio/renderer/runtime-panels.ts'), /dayNightRuntime\?\.updateSun/)
assert.match(read('homeos/frontend/src/studio/shared/day-night/appearance.ts'), /baseLightingProfilesForThemeChange/)
assert.match(read('homeos/frontend/src/studio/runtime/config/batch-apply.ts'), /markerHeightBatchField/)
assert.match(read('homeos/frontend/src/studio/runtime/devices/vacuum/vacuum.ts'), /groundDelta/)
assert.doesNotMatch(read('homeos/frontend/src/studio/entries/StudioView.vue'), /theme-quick-toggle|themePreference/)

const snapHit = snapPoint(mid.point, [{ id: 'arc-1', ...wall }], { screenTolerance: 12, zoom: 1 })
assert.equal(snapHit?.kind, 'segment', '弧墙中点应能吸附')
assert.ok(Math.hypot(snapHit.point.x - mid.point.x, snapHit.point.y - mid.point.y) < 1, '吸附点应落在弧线上')
assert.ok(Math.hypot(snapHit.point.x - 100, snapHit.point.y) > 1, '弧墙吸附不能落到弦线上')

const wallSnap = snapPlacement({
  point: { x: mid.point.x, y: mid.point.y + 18 },
  walls: [{ id: 'arc-1', ...wall, thickness: 0.16 }],
  pixelsPerMeter: 100,
  tolerance: 24,
})
assert.ok(Math.abs(wallSnap.y) > 0.2 || Math.abs(wallSnap.x) > 0.2, '贴墙吸附应对弧墙切线偏移')

const slideMesh = {
  position: { x: 0, z: 0 },
  rotation: { y: 0 },
  userData: { doorSlideRadius: 2 },
}
setSlidePosition(slideMesh, 0.4)
assert.equal(slidePosition(slideMesh), 0.4)
assert.ok(Math.abs(slideMesh.position.z) > 0.01, '弧墙推拉门应按半径写出 z 位移')

const extents = wallExtentPoints(wall)
assert.ok(
  extents.some((point) => Math.abs(point.y) > 1),
  '弧墙包围盒应包含弓高',
)

const worldArc = wallArcMetrics({ start: { x: 0, y: 0 }, end: { x: 2, y: 0 }, arcBulge: 0.4 })
const cameraHit = arcRayDistance(
  { ...worldArc, halfWidth: 0.08, height: 2.8 },
  { x: worldArc.mid.x, y: 1.2, z: worldArc.mid.y - 3 },
  { x: 0, y: 0, z: 1 },
  8,
)
assert.ok(cameraHit < 8, '摄像头射线应被弧墙裁剪')

assert.match(read('homeos/frontend/src/studio/authoring/plan/geometry.ts'), /projectWall\(rawPoint, targetWallEntry\)/)
assert.match(read('homeos/frontend/src/studio/authoring/plan/courtyard-geometry.ts'), /wallArcBand/)
assert.match(read('homeos/frontend/src/studio/runtime/devices/vacuum/vacuum.ts'), /A \$\{radius\}/)
assert.match(read('homeos/frontend/src/studio/runtime/presence/presence.ts'), /wallExtentPoints/)
assert.match(read('homeos/frontend/src/studio/runtime/config/light-range-editor.ts'), /wallExtentPoints/)
assert.match(read('homeos/frontend/src/studio/authoring/scene/walls.ts'), /doorSlideRadius/)
assert.match(read('homeos/frontend/src/studio/runtime/security/security.ts'), /setSlidePosition/)
assert.match(read('homeos/frontend/src/studio/renderer/styles/runtime-dialog-theme.css'), /--hb-popup-ink/)
assert.match(read('ops/scripts/css/static-css.manifest.json'), /runtime-dialog-theme.css/)
assert.match(
  read('homeos/frontend/src/studio/layout-editor/component-templates.ts'),
  /为当前页面或侧边栏设置内置背景或自传壁纸/,
)
assert.match(read('homeos/frontend/src/studio/runtime/core/stage/controls.ts'), /'bath-heater': '浴霸'/)
assert.match(read('homeos/frontend/src/studio/authoring/items/models.ts'), /linearizedExhaustWall/)
assert.match(read('homeos/frontend/src/studio/authoring/items/placement/placement.ts'), /arcSlice/)

console.log('homeos-100-port: ok')
