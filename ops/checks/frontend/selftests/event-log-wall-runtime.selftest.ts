/** 即时消息墙：自动域 / 基础设施噪声 / 噪声过滤 / 手动放行 / 去重键自检。 */
import assert from 'node:assert/strict'

import {
  EVENT_LOG_WALL_AUTO_DOMAINS,
  EventLogWallBuffer,
  buildEventLogFingerprint,
  createEventLogEntry,
  eventLogWallDedupKeys,
  isEventLogWallAutoDomain,
  isEventLogWallAutoEntity,
  isEventLogWallDomain,
  isEventLogWallNetworkDataMetric,
  isEventLogWallPowerMetric,
  resolveEntityStateChangeMessage,
} from '../../../../homeos/frontend/src/studio/renderer/controls/event-log-runtime'

// 自动域只含控制类设备，不含 sensor；展示域仍允许手动指定 sensor。
assert.equal(EVENT_LOG_WALL_AUTO_DOMAINS.includes('sensor' as never), false)
assert.equal(isEventLogWallAutoDomain('light.kitchen'), true)
assert.equal(isEventLogWallAutoDomain('sensor.ke_ting_yin_xing_gui_dao_cha_zuo_gong_lu'), false)
assert.equal(isEventLogWallDomain('sensor.ke_ting_yin_xing_gui_dao_cha_zuo_gong_lu'), true)

// 自动模式排除 NAS / 插件运行态 / 日出 / 天气预警等基础设施 binary_sensor。
assert.equal(isEventLogWallAutoEntity('binary_sensor.fnnas_security_status', { platform: 'fnos' }), false)
assert.equal(isEventLogWallAutoEntity('binary_sensor.hassio_running', { platform: 'hassio' }), false)
assert.equal(isEventLogWallAutoEntity('binary_sensor.sun_solar_rising', { platform: 'sun' }), false)
assert.equal(isEventLogWallAutoEntity('binary_sensor.5c241fd4c92e_freezerdoorstatus', { platform: 'haier' }), true)
assert.equal(isEventLogWallAutoEntity('light.living_room', { platform: 'xiaomi_home' }), true)

// 网络数据量 / 速率识别。
assert.equal(
  isEventLogWallNetworkDataMetric('sensor.x', { state: '10', attributes: { unit_of_measurement: 'B/s' } }),
  true,
)
assert.equal(
  isEventLogWallNetworkDataMetric('sensor.x', { state: '10', attributes: { unit_of_measurement: 'MB' } }),
  true,
)
assert.equal(
  isEventLogWallNetworkDataMetric(
    'sensor.ke_ting_xiaomi_be7000_macbook_pro',
    { state: '0', attributes: {} },
    { name: 'XiaoMi BE7000 MacBook Pro 下载速率' },
  ),
  true,
)
assert.equal(
  isEventLogWallNetworkDataMetric('sensor.room_temp', { state: '23', attributes: { unit_of_measurement: '°C' } }),
  false,
)

// 功率 / 电量识别。
assert.equal(isEventLogWallPowerMetric('sensor.x', { state: '12', attributes: { unit_of_measurement: 'W' } }), true)
assert.equal(isEventLogWallPowerMetric('sensor.x', { state: '1.2', attributes: { unit_of_measurement: 'kWh' } }), true)
assert.equal(
  isEventLogWallPowerMetric(
    'sensor.ke_ting_yin_xing_gui_dao_cha_zuo_gong_lu',
    { state: '12', attributes: {} },
    { name: '轨道插座功率' },
  ),
  true,
)
assert.equal(
  isEventLogWallPowerMetric('sensor.room_temp', { state: '23', attributes: { unit_of_measurement: '°C' } }),
  false,
)

// 自动模式过滤功率 / 网络噪声；手动指定时放行。
const powerOld = { state: '10', attributes: { unit_of_measurement: 'W' } }
const powerNew = { state: '12', attributes: { unit_of_measurement: 'W' } }
assert.equal(resolveEntityStateChangeMessage('sensor.plug_power', powerOld, powerNew, { name: '插座功率' }), null)
const manualPower = resolveEntityStateChangeMessage(
  'sensor.plug_power',
  powerOld,
  powerNew,
  { name: '插座功率' },
  { manual: true },
)
assert.ok(manualPower, '手动模式应展示功率传感器')
assert.match(manualPower!.label, /W/)

const networkOld = { state: '0', attributes: { unit_of_measurement: 'B/s' } }
const networkNew = { state: '512', attributes: { unit_of_measurement: 'B/s' } }
assert.equal(resolveEntityStateChangeMessage('sensor.nas_upload', networkOld, networkNew), null)
assert.ok(resolveEntityStateChangeMessage('sensor.nas_upload', networkOld, networkNew, null, { manual: true }))

// 手动模式可展示任意域实体（如 input_boolean）。
const manualArbitrary = resolveEntityStateChangeMessage(
  'input_boolean.guest',
  { state: 'off', attributes: {} },
  { state: 'on', attributes: {} },
  null,
  { manual: true },
)
assert.ok(manualArbitrary)
assert.equal(manualArbitrary!.label, '开启')

// 去重键不再按展示名合并不同设备；同设备同标签仍合并。
const keys = eventLogWallDedupKeys({
  entityId: 'binary_sensor.haier_freezer_door',
  label: '关闭',
  fingerprint: 'binary_sensor.haier_freezer_door|state|open|closed',
  deviceId: 'device-a',
})
assert.equal(
  keys.some((key) => key.startsWith('name:')),
  false,
)
assert.ok(keys.includes('entity:binary_sensor.haier_freezer_door|关闭'))
assert.ok(keys.includes('device:device-a|关闭'))

// 缓冲：不同实体同名状态（不同设备）不会被误去重。
const buffer = new EventLogWallBuffer(20)
const resolved = { state: 'on', attrText: null, label: '运行中' }
const entryA = createEventLogEntry('binary_sensor.service_a', resolved, '运行')
const entryB = createEventLogEntry('binary_sensor.service_b', resolved, '运行')
assert.equal(
  buffer.push(
    entryA,
    eventLogWallDedupKeys({
      entityId: 'binary_sensor.service_a',
      label: '运行中',
      fingerprint: buildEventLogFingerprint('binary_sensor.service_a', null, { state: 'on' }, resolved),
      deviceId: 'device-a',
    }),
  ),
  true,
)
assert.equal(
  buffer.push(
    entryB,
    eventLogWallDedupKeys({
      entityId: 'binary_sensor.service_b',
      label: '运行中',
      fingerprint: buildEventLogFingerprint('binary_sensor.service_b', null, { state: 'on' }, resolved),
      deviceId: 'device-b',
    }),
  ),
  true,
)

console.log('event-log-wall-runtime: 自动域/噪声过滤/手动放行/去重键')
