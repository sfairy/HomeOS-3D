/** 浴霸与空调/出风口按模型类型分桶，空态文案不能串到空调。 */
import assert from 'node:assert/strict'

import {
  bindingBelongsToClimateKind,
  filterClimateBindings,
  filterClimateModels,
} from '../../../../homeos/frontend/src/studio/runtime/config/climate-kind'
import { modelListHint } from '../../../../homeos/frontend/src/studio/runtime/config/rendering/config-list-hint'

const floors = [
  {
    id: 'f1',
    airConditioners: [
      { id: 'ac-1', type: 'wallac' },
      { id: 'ac-2', type: 'floorac' },
      { id: 'ac-3', type: 'airoutlet' },
      { id: 'bath-1', type: 'bath-heater' },
    ],
  },
]

assert.deepEqual(
  filterClimateModels(floors[0].airConditioners, 'bath-heater').map((model) => model.id),
  ['bath-1'],
)
assert.deepEqual(
  filterClimateModels(floors[0].airConditioners, 'climate').map((model) => model.id),
  ['ac-1', 'ac-2', 'ac-3'],
)

const bindings = [
  { id: 'b1', floorId: 'f1', modelId: 'ac-1', climateType: 'bath-heater' },
  { id: 'b2', floorId: 'f1', modelId: 'bath-1', climateType: 'air-conditioner' },
  { id: 'b3', floorId: 'f1', modelId: 'missing', climateType: 'bath-heater' },
]
assert.equal(bindingBelongsToClimateKind(bindings[0], 'climate', floors), true)
assert.equal(bindingBelongsToClimateKind(bindings[1], 'bath-heater', floors), true)
assert.equal(bindingBelongsToClimateKind(bindings[2], 'climate', floors), true)
assert.deepEqual(
  filterClimateBindings(bindings, 'bath-heater', floors).map((binding) => binding.id),
  ['b2'],
)

const bathHost = {
  deviceKind: 'bath-heater',
  kindLabel: '浴霸',
  isClimateMode: true,
  isGenericDeviceMode: false,
  isMediaDeviceMode: false,
}
assert.equal(
  modelListHint(bathHost as never, false),
  '当前楼层暂无浴霸模型，请先在 3D 户型图绘制中添加浴霸后更新户型。',
)
assert.equal(modelListHint(bathHost as never, true), '点击“添加浴霸”，选择需要控制的浴霸模型。')
assert.equal(
  modelListHint({ ...bathHost, deviceKind: 'climate', kindLabel: '空调/出风口' } as never, false),
  '当前楼层暂无可关联模型，请先在 3D 户型图绘制中添加壁挂空调、柜机或空调出风口后更新户型。',
)

console.log('bath-heater-kind: ok')
