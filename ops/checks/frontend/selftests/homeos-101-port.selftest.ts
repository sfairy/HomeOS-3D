// biome-ignore-all lint/suspicious/noExplicitAny: 自检夹具使用松散对象以覆盖运行时输入。
/** HomeOS 1.0.1 移植回归：多页弹窗、独立动作、灯光组合、分段窗帘、数量统计带入与行程记忆。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  gestureTarget,
  setGestureTarget,
  validateTarget,
} from '../../../../homeos/frontend/src/studio/shared/independent-actions'
import {
  MAX_COMBINATION_LIGHTS,
  createLightCombination,
  incompatibleLight,
  lightEntries,
  ungroupLight,
} from '../../../../homeos/frontend/src/studio/shared/light-combinations'
import {
  appendLightStatistics3dEntities,
  lightStatistics3dSources,
} from '../../../../homeos/frontend/src/studio/shared/light-statistics-import'
import {
  NEW_POPUP_PAGE,
  addOrEditPopupModule,
  changePopupPage,
  overflowingPopupPage,
} from '../../../../homeos/frontend/src/studio/shared/popup-layout'
import {
  SCRIPT_GESTURES,
  scriptTarget,
  supportsScriptActions,
} from '../../../../homeos/frontend/src/studio/shared/script-actions'
import {
  curtainEdges,
  normalizedCurtainBends,
  segmentedPath,
} from '../../../../homeos/frontend/src/studio/shared/scene/curtain-track'
import {
  mergeTravelState,
  nextTravelState,
  readTravelPayload,
} from '../../../../homeos/frontend/src/studio/runtime/devices/cover/cover-travel'

const root = path.resolve(import.meta.dirname, '../../../..')
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

// 组合弹窗分页
const basePopup = {
  id: 'popup_living',
  name: '客厅',
  layout: { rows: 3, columns: 3, width: 840, height: 520 },
  pages: [{ id: 'page-1', name: '主控' }],
  modules: [],
}
const addedPage = changePopupPage(basePopup, { action: 'add' })
assert.equal(addedPage.popup.pages.length, 2)
assert.notEqual(addedPage.selected, 'page-1')
assert.equal(addedPage.popup.pages[1].name, '第 2 页')
const removedPage = changePopupPage(addedPage.popup, { action: 'remove', id: addedPage.selected })
assert.equal(removedPage.popup.pages.length, 1)
assert.throws(() => changePopupPage(basePopup, { action: 'remove', id: 'page-1' }), /至少一页/)

const withModule = addOrEditPopupModule(
  basePopup,
  null,
  { id: 'module_light', type: 'light', entityId: 'light.living' },
  'page-1',
)
assert.equal(withModule?.popup.modules?.[0]?.pageId, 'page-1')
const movedToNewPage = addOrEditPopupModule(
  withModule!.popup,
  null,
  { id: 'module_climate', type: 'climate', entityId: 'climate.living' },
  NEW_POPUP_PAGE,
)
assert.equal(movedToNewPage?.popup.pages?.length, 2)
assert.equal(movedToNewPage?.selected, movedToNewPage?.popup.modules?.find((m) => m.id === 'module_climate')?.pageId)
const copiedPage = changePopupPage(movedToNewPage!.popup, { action: 'copy', id: 'page-1' })
assert.equal(copiedPage.popup.pages.length, 3)
assert.equal(copiedPage.popup.modules.filter((m) => m.pageId === copiedPage.selected).length, 1)
const copiedModule = copiedPage.popup.modules.find((m) => m.pageId === copiedPage.selected)
assert.notEqual(copiedModule?.id, withModule?.popup.modules?.[0]?.id)
const fullPopup = {
  ...basePopup,
  modules: Array.from({ length: 10 }, (_, index) => ({
    id: `module_${index}`,
    type: 'switch',
    entityId: `switch.s${index}`,
    pageId: 'page-1',
  })),
}
assert.ok(overflowingPopupPage(fullPopup))

// 独立动作与脚本动作
const inputTarget = { entityId: 'input_number.hall', operation: 'set_value', data: { value: 42 } }
assert.equal(validateTarget(inputTarget, { min: 0, max: 100 }), 'input_number')
assert.throws(() => validateTarget(inputTarget, { min: 0, max: 10 }), /超出/)
assert.throws(
  () =>
    validateTarget(
      { entityId: 'input_text.secret', operation: 'set_value', data: { value: 'x' } },
      { mode: 'password' },
    ),
  /密码/,
)
assert.throws(() => validateTarget({ entityId: 'script.welcome', operation: 'press', data: {} }), /不支持/)
assert.equal(validateTarget({ entityId: 'timer.kettle', operation: 'start', data: { duration: 30 } }), 'timer')
const scriptOwner: Record<string, any> = { type: 'light', entityId: 'light.living' }
assert.equal(supportsScriptActions(scriptOwner), true)
assert.deepEqual(Object.keys(SCRIPT_GESTURES), ['tap', 'doubleTap', 'hold'])
setGestureTarget(scriptOwner, 'tap', {
  entityId: 'input_select.mode',
  operation: 'select_option',
  data: { option: 'home' },
})
assert.deepEqual(gestureTarget(scriptOwner, 'tap')?.data, { option: 'home' })
setGestureTarget(scriptOwner, 'doubleTap', {
  entityId: 'script.other',
  operation: 'turn_on',
  data: {},
})
assert.equal(scriptTarget(scriptOwner, 'doubleTap'), 'script.other')
assert.equal(gestureTarget(scriptOwner, 'hold'), null)
assert.equal(gestureTarget({ entityId: 'light.a' }, 'tap'), null)

// 3D 数量统计一键带入与去重
const projectDocument = {
  pages: [
    {
      path: '/',
      name: '客厅',
      sharedComponentIds: ['shared-3d'],
      components: [
        {
          id: '3d-main',
          type: 'interaction3d',
          properties: { label: '主 3D', lights: [{ entityId: 'light.a' }] },
        },
      ],
    },
    {
      path: '/bed',
      name: '卧室',
      components: [{ id: '3d-bed', type: 'interaction3d', properties: { label: '卧室 3D' } }],
    },
  ],
  sharedComponents: [{ id: 'shared-3d', type: 'interaction3d', properties: { label: '侧边 3D' } }],
}
const sources = lightStatistics3dSources(projectDocument, '/')
assert.equal(sources.sources.length, 3)
assert.equal(sources.defaultId, '')
const singleCurrent = lightStatistics3dSources(
  { ...projectDocument, pages: [{ ...projectDocument.pages[0], sharedComponentIds: [] }, projectDocument.pages[1]] },
  '/',
)
assert.equal(singleCurrent.defaultId, '3d-main')

const stats: Record<string, any> = { type: 'light-statistics', properties: { entityIds: ['light.a'] } }
const interaction = {
  type: 'interaction3d',
  properties: {
    lights: [
      { entityId: 'light.a' },
      { entityId: 'light.b', label: '氛围灯' },
      { entityId: '' },
      { entityId: 'Bad Entity!' },
    ],
    environment: {
      curtains: [{ entityId: 'cover.living' }, { entityId: 'light.not_cover' }, { entityId: 'cover.living' }],
      airConditioners: [{ entityId: 'climate.ac' }, { entityId: 'climate.bath', climateType: 'bath-heater' }],
    },
  },
}
const formatLabel = (entityId: string, fallback?: any) => fallback || entityId
const lightResult = appendLightStatistics3dEntities(stats, interaction, 'lights', formatLabel)
assert.deepEqual(lightResult, { added: 1, duplicate: 1, unbound: 1, unsupported: 1, overflow: false })
assert.deepEqual(stats.properties.entityIds, ['light.a', 'light.b'])
const curtainResult = appendLightStatistics3dEntities(stats, interaction, 'curtains', formatLabel)
assert.deepEqual(curtainResult, { added: 1, duplicate: 1, unbound: 0, unsupported: 1, overflow: false })
const acResult = appendLightStatistics3dEntities(stats, interaction, 'airConditioners', formatLabel)
assert.deepEqual(acResult, { added: 1, duplicate: 0, unbound: 0, unsupported: 0, overflow: false })
assert.deepEqual(stats.properties.entityIds, ['light.a', 'light.b', 'cover.living', 'climate.ac'])
assert.equal(appendLightStatistics3dEntities({ type: 'light' }, interaction, 'lights', formatLabel), null)

// 灯光组合 v2
assert.equal(MAX_COMBINATION_LIGHTS, 6)
assert.equal(
  incompatibleLight({ available: true, colorModes: ['hs'], colorSupported: true, temperatureSupported: false }),
  true,
)
assert.equal(
  incompatibleLight({ available: true, colorModes: ['hs'], colorSupported: true, temperatureSupported: true }),
  false,
)
const lights = Array.from({ length: 7 }, (_, index) => ({
  id: `light_${index}`,
  floorId: 'floor-1',
  x: index,
  y: 0,
  height: 1,
}))
const combo = createLightCombination(
  lights[0],
  lights.slice(1, 6).map((l) => l.id),
  'living',
)
assert.equal(combo.memberIds.length, 6)
assert.equal(combo.id, 'light-combo:living')
assert.equal(combo.adjustTurnsOn, false)
assert.equal(combo.hitSize, 44)
const packed = lightEntries({ lights, lightCombinations: [combo] })
const combined = packed.find((entry: any) => 'isLightCombination' in entry) as any
assert.equal(combined.memberItems.length, 6)
assert.equal(packed.length, 2)
const tooMany = { ...combo, memberIds: lights.map((l) => l.id) }
const ignored = lightEntries({ lights, lightCombinations: [tooMany] })
assert.equal(ignored.length, 7)
assert.equal(
  ignored.some((entry: any) => 'isLightCombination' in entry),
  false,
)
const combosAfterRemove: any[] = [combo]
const keptComboId = ungroupLight({ lightCombinations: combosAfterRemove }, combo, 'light_0')
assert.equal(keptComboId, combo.id)
assert.equal(combosAfterRemove[0].memberIds.length, 5)
const twoMember = { ...combo, memberIds: ['light_0', 'light_1'] }
const singleCombos: { lightCombinations?: any[] } = { lightCombinations: [twoMember] }
assert.equal(ungroupLight(singleCombos, twoMember, 'light_0'), 'light_1')
assert.equal(singleCombos.lightCombinations, undefined)

// L / U 型窗帘分段弯曲
const uOptions = {
  curtainTrack: 'u',
  width: 2.4,
  curtainLeftLength: 1.2,
  curtainRightLength: 1.2,
  curtainBends: { left: 0.15, main: 0.5, right: 0.1 },
}
const edges = curtainEdges(uOptions)
assert.deepEqual(
  edges.map((edge: any) => edge.key),
  ['left', 'main', 'right'],
)
assert.equal(edges.find((edge: any) => edge.key === 'main').b, 0.4)
const bends = normalizedCurtainBends(uOptions)
assert.deepEqual(Object.keys(bends || {}).sort(), ['left', 'main', 'right'])
assert.equal(normalizedCurtainBends({ curtainTrack: 'l', curtainBends: { main: 1e-9 } }), undefined)
assert.deepEqual(curtainEdges({ curtainForm: 'roller', curtainTrack: 'l' }), [])
const curtainPath = segmentedPath(uOptions)
assert.ok(curtainPath.length > 2.4, '分段轨道总长应大于主边长度')
assert.ok(curtainPath.vertices.length >= 4)
const sampled = curtainPath.sample(curtainPath.length / 2, {})
assert.ok(Number.isFinite(sampled.x) && Number.isFinite(sampled.z))

// 窗帘行程记忆与反轴字段
const entry: Record<string, any> = { position: { position: 12 } }
const start = nextTravelState(entry, 'opening', 10, 1000)
assert.deepEqual(start.travel, { from: 10, at: 1000, direction: 'opening' })
const unchanged = nextTravelState({ ...entry, lastState: 'opening', travel: start.travel }, 'opening', 40, 2000)
assert.equal(unchanged.travel?.from, 10)
const closing = nextTravelState({ ...entry, lastState: 'opening', travel: start.travel }, 'closing', 80, 3000)
assert.deepEqual(closing.travel, { from: 80, at: 3000, direction: 'closing' })
const merged: Record<string, any> = { travel: start.travel as any }
mergeTravelState(merged, { travel: { from: 80, at: 2000, direction: 'closing' }, lastState: 'closing' })
assert.equal(merged.travel.from, 80)
assert.equal(merged.lastState, 'closing')
assert.deepEqual(readTravelPayload({ known_start: 5, from: 15, at: 1000, direction: 'closing' }), {
  from: 15,
  at: 1000,
  direction: 'closing',
})
assert.equal(readTravelPayload({ from: -1, at: 1000, direction: 'opening' }), null)

// 关键接线回归
for (const file of [
  'homeos/frontend/src/studio/authoring/app/store.ts',
  'homeos/frontend/src/studio/authoring/app/persistence.ts',
  'homeos/frontend/src/studio/authoring/lights/lighting.ts',
])
  assert.match(read(file), /X-Studio-Curtain-Bends/)
for (const file of [
  'homeos/frontend/src/studio/layout-editor/workspace/history.ts',
  'homeos/frontend/src/studio/layout-editor/boot/editor-dialogs.ts',
])
  assert.match(read(file), /popupPagesSupported:\s*true/)
assert.match(read('homeos/frontend/src/studio/authoring/scene/scene-floor-preview.ts'), /prepareFloorRoots/)
assert.match(read('homeos/frontend/src/studio/authoring/scene/scene-floor-preview.ts'), /floorRootPreparations/)
assert.match(read('homeos/frontend/src/studio/bridge/presets.ts'), /data-i3d-sidebar/)
assert.match(read('homeos/frontend/src/studio/shared/independent-actions.ts'), /ACTION_KINDS/)
assert.match(read('homeos/frontend/src/studio/layout-editor/independent-action-editor.ts'), /action-options/)
assert.match(read('homeos/frontend/src/studio/authoring/materials/material-theme-slots.ts'), /buildingGlass/)
assert.match(read('homeos/frontend/src/studio/authoring/scene/scene-floor-preview.ts'), /prepareFloorRoots/)

console.log('homeos-101-port selftest passed')
