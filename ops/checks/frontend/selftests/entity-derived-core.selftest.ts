/** 派生 Worker 增量协议自检（bun 直接执行 TS）：覆盖实体新增 / 删除 / 状态修改、投影裁剪与增量回写。 */
import type {
  DerivedSnapshotTargets,
  HaEntityState,
} from '../../../../homeos/frontend/src/modules/entities/model/entity'
import {
  createEntityDerivedRebuilder,
  projectDerivedEntity,
} from '../../../../homeos/frontend/src/modules/entities/model/derived'
import { createDerivedIndexEngine } from '../../../../homeos/frontend/src/modules/entities/workers/entity-derived-core'
import {
  applyDerivedSnapshot,
  applyDerivedSnapshotPatch,
  projectDerivedEntities,
  projectDerivedPatches,
} from '../../../../homeos/frontend/src/modules/entities/workers/entity-derived-bridge'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

function entity(state: string, lastChanged: string, attributes: Record<string, unknown> = {}): HaEntityState {
  return { entity_id: '', state, last_changed: lastChanged, attributes: attributes as HaEntityState['attributes'] }
}

function emptyTargets(): DerivedSnapshotTargets {
  const countRef = () => ({ value: 0 }) as unknown as DerivedSnapshotTargets['onlineCount']
  const onlineCount = countRef()
  const lightCount = countRef()
  const climateCount = countRef()
  return {
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex: new Map(),
    domainCounts: new Map(),
    domainEntityIndex: new Map(),
    batteryDevices: [],
    offlineDevices: [],
  }
}

// ── 1. 投影裁剪：完整 attributes 不进入 Worker，只保留派生消费字段
{
  const full = entity('on', '2026-01-01T00:00:00Z', {
    friendly_name: '客厅灯',
    brightness: 200,
    color_temp_kelvin: 3000,
    extra: { huge: 'x'.repeat(256) },
  })
  const projected = projectDerivedEntity(full)
  check('投影保留 friendly_name', projected?.attributes?.friendly_name === '客厅灯')
  check(
    '投影丢弃无关大属性',
    projected?.attributes?.brightness === undefined && projected?.attributes?.extra === undefined,
  )
  const batteryProjected = projectDerivedEntity(
    entity('on', '2026-01-01T00:00:01Z', { battery_level: 20, friendly_name: '门磁', icon: 'mdi:door' }),
  )
  check('投影仅保留 battery_level 与 friendly_name', batteryProjected?.attributes?.battery_level === 20)
  check('投影丢弃 icon', batteryProjected?.attributes?.icon === undefined)
  check('无属性实体不生成空 attributes', projectDerivedEntity(entity('on', 't'))?.attributes === undefined)
}

// ── 2. Worker 核心：全量重建 + 新增 / 状态修改 / 删除
{
  const engine = createDerivedIndexEngine()
  const entities = projectDerivedEntities({
    'light.living': { ...entity('on', '2026-01-01T00:00:00Z', { friendly_name: '客厅灯' }), entity_id: 'light.living' },
    'sensor.door': {
      ...entity('on', '2026-01-01T00:00:00Z', {
        friendly_name: '门磁',
        battery_level: 15,
        unrelated: { big: 'payload' },
      }),
      entity_id: 'sensor.door',
    },
    'climate.living': {
      ...entity('heat', '2026-01-01T00:00:00Z', { friendly_name: '空调' }),
      entity_id: 'climate.living',
    },
  })
  const rebuilt = engine.rebuildDerivedSnapshot(entities)
  const targets = emptyTargets()
  applyDerivedSnapshot(rebuilt.snapshot, targets)
  const initialEpoch = rebuilt.epoch

  check(
    '全量计数正确',
    rebuilt.snapshot.online === 3 && rebuilt.snapshot.lightCount === 1 && rebuilt.snapshot.climateCount === 1,
  )
  check('全量域成员正确', targets.domainEntityIndex.get('light')?.has('light.living') === true)
  check('全量传感器索引正确', targets.sensorIndex.get('sensor')?.join(',') === 'sensor.door')
  check('全量低电量索引正确', targets.batteryDevices.length === 1 && targets.batteryDevices[0].level === 15)

  const sensorArrayBefore = targets.sensorIndex.get('sensor')
  const lightDomainSetBefore = targets.domainEntityIndex.get('light')
  const lightDomainSetRef = lightDomainSetBefore

  // 状态修改：light on -> off，sensor 电量变低 / 更新，climate unavailable -> heat
  const statePatches = projectDerivedPatches([
    {
      entity_id: 'light.living',
      oldEntity: { ...entity('on', '2026-01-01T00:00:00Z', { friendly_name: '客厅灯' }), entity_id: 'light.living' },
      newEntity: { ...entity('off', '2026-01-01T00:01:00Z', { friendly_name: '客厅灯' }), entity_id: 'light.living' },
    },
    {
      entity_id: 'sensor.door',
      oldEntity: {
        ...entity('on', '2026-01-01T00:00:00Z', { friendly_name: '门磁', battery_level: 15 }),
        entity_id: 'sensor.door',
      },
      newEntity: {
        ...entity('off', '2026-01-01T00:01:00Z', { friendly_name: '门磁', battery_level: 8 }),
        entity_id: 'sensor.door',
      },
    },
    {
      entity_id: 'climate.living',
      oldEntity: { ...entity('heat', '2026-01-01T00:00:00Z', { friendly_name: '空调' }), entity_id: 'climate.living' },
      newEntity: { ...entity('heat', '2026-01-01T00:01:00Z', { friendly_name: '空调' }), entity_id: 'climate.living' },
    },
  ])
  const patch = engine.patchDerivedSnapshot(statePatches, {
    deferSecondary: false,
    expectedEpoch: initialEpoch,
  })
  check('状态修改 patch 不为 null', patch !== null)
  if (!patch) throw new Error('状态修改 patch 返回 null')
  check(
    '状态修改不产生域成员增删',
    Object.keys(patch.domainEntityAdded).length === 0 && Object.keys(patch.domainEntityRemoved).length === 0,
  )
  check(
    '状态修改不产生传感器成员增删',
    Object.keys(patch.sensorAdded).length === 0 && Object.keys(patch.sensorRemoved).length === 0,
  )
  check('状态修改 epoch 递增', patch.epoch === initialEpoch + 1)
  applyDerivedSnapshotPatch(patch, targets)
  check(
    '状态修改后计数正确',
    targets.lightCount.value === 0 && targets.onlineCount.value === 3 && targets.climateCount.value === 1,
  )
  check(
    '状态修改保留 Set/Array 容器身份',
    targets.sensorIndex.get('sensor') === sensorArrayBefore &&
      targets.domainEntityIndex.get('light') === lightDomainSetRef,
  )
  check('传感器索引成员未丢失', sensorArrayBefore?.join(',') === 'sensor.door')

  // 新增传感器 + 新增灯
  const addPatches = projectDerivedPatches([
    {
      entity_id: 'sensor.temp',
      oldEntity: null,
      newEntity: {
        ...entity('22', '2026-01-01T00:02:00Z', { friendly_name: '温度', battery: 10 }),
        entity_id: 'sensor.temp',
      },
    },
    {
      entity_id: 'light.kitchen',
      oldEntity: null,
      newEntity: { ...entity('on', '2026-01-01T00:02:00Z', { friendly_name: '厨房灯' }), entity_id: 'light.kitchen' },
    },
  ])
  const addPatch = engine.patchDerivedSnapshot(addPatches, {
    deferSecondary: false,
    expectedEpoch: patch.epoch,
  })
  check('新增 patch 不为 null', addPatch !== null)
  if (!addPatch) throw new Error('新增 patch 返回 null')
  check(
    '新增 patch 携带增量域成员',
    addPatch.domainEntityAdded.sensor?.join(',') === 'sensor.temp' &&
      addPatch.domainEntityAdded.light?.join(',') === 'light.kitchen',
  )
  check('新增 patch 携带传感器增量', addPatch.sensorAdded.sensor?.join(',') === 'sensor.temp')
  check(
    '新增 patch 携带电池增量',
    addPatch.batteryAdded.length === 1 && addPatch.batteryAdded[0].entity_id === 'sensor.temp',
  )
  applyDerivedSnapshotPatch(addPatch, targets)
  check('新增后计数正确', targets.onlineCount.value === 5 && targets.lightCount.value === 1)
  check('新增后传感器成员', targets.sensorIndex.get('sensor')?.slice().sort().join(',') === 'sensor.door,sensor.temp')
  check('新增保留传感器数组身份', targets.sensorIndex.get('sensor') === sensorArrayBefore)
  check('新增灯域保留 Set 身份', targets.domainEntityIndex.get('light') === lightDomainSetRef)

  // 删除实体
  const removePatches = projectDerivedPatches([
    {
      entity_id: 'sensor.temp',
      oldEntity: {
        ...entity('22', '2026-01-01T00:02:00Z', { friendly_name: '温度', battery: 10 }),
        entity_id: 'sensor.temp',
      },
      newEntity: null,
    },
    {
      entity_id: 'light.kitchen',
      oldEntity: { ...entity('on', '2026-01-01T00:02:00Z', { friendly_name: '厨房灯' }), entity_id: 'light.kitchen' },
      newEntity: null,
    },
  ])
  const removePatch = engine.patchDerivedSnapshot(removePatches, {
    deferSecondary: false,
    expectedEpoch: addPatch.epoch,
  })
  check('删除 patch 不为 null', removePatch !== null)
  if (!removePatch) throw new Error('删除 patch 返回 null')
  check(
    '删除 patch 携带增量移除',
    removePatch.domainEntityRemoved.sensor?.join(',') === 'sensor.temp' &&
      removePatch.sensorRemoved.sensor?.join(',') === 'sensor.temp' &&
      removePatch.batteryRemoved.join(',') === 'sensor.temp',
  )
  applyDerivedSnapshotPatch(removePatch, targets)
  check('删除后计数正确', targets.onlineCount.value === 3 && targets.lightCount.value === 0)
  check('删除后传感器成员', targets.sensorIndex.get('sensor')?.join(',') === 'sensor.door')
  check(
    '删除后电池成员清空',
    targets.batteryDevices.length === 1 && targets.batteryDevices[0].entity_id === 'sensor.door',
  )

  // 失步返回 null
  check(
    'epoch 失步返回 null',
    engine.patchDerivedSnapshot(statePatches, { deferSecondary: false, expectedEpoch: removePatch.epoch - 1 }) === null,
  )
  // 同批同一实体多 patch 合并：old 保留最早，new 取最新
  const merged = engine.patchDerivedSnapshot(
    [
      {
        entity_id: 'light.living',
        oldEntity: entity('off', 't1', {}),
        newEntity: entity('on', 't2', {}),
      },
      {
        entity_id: 'light.living',
        oldEntity: entity('on', 't2', {}),
        newEntity: entity('off', 't3', {}),
      },
    ],
    { deferSecondary: false, expectedEpoch: removePatch.epoch },
  )
  check('同批合并最终状态正确', merged !== null && merged.counts.lightCount === 0)
  check('同批合并只计一次实体', merged !== null && merged.counts.online === 3)

  // deferSecondary：不更新二级/传感器索引，也不发出传感器增量
  const deferred = engine.patchDerivedSnapshot(
    [
      {
        entity_id: 'sensor.deferred',
        oldEntity: null,
        newEntity: entity('1', 't4', { battery_level: 5 }),
      },
    ],
    { deferSecondary: true, expectedEpoch: merged ? merged.epoch : removePatch.epoch },
  )
  check(
    'deferSecondary 不发出传感器/电池增量',
    deferred !== null && Object.keys(deferred.sensorAdded).length === 0 && deferred.batteryAdded.length === 0,
  )
  check(
    'deferSecondary 仍发出域成员增量',
    deferred !== null && deferred.domainEntityAdded.sensor?.join(',') === 'sensor.deferred',
  )
}

// ── 3. bridge 投影辅助函数
{
  const patches = projectDerivedPatches([
    {
      entity_id: 'sensor.a',
      oldEntity: { ...entity('1', 't', { extra: 'x' }), entity_id: 'sensor.a' },
      newEntity: { ...entity('2', 't2', { friendly_name: 'A', big: 'y' }), entity_id: 'sensor.a' },
    },
  ])
  check('patch 投影裁剪大属性', patches[0].oldEntity?.attributes === undefined)
  check('patch 投影保留 friendly_name', patches[0].newEntity?.attributes?.friendly_name === 'A')
}

// ── 4. 派生重建器 cancelDerivedRebuild：旧定时器 / idle / rAF 回调全部失效
{
  const entities: Record<string, HaEntityState> = {
    'light.a': { ...entity('on', 't1', { friendly_name: 'A' }), entity_id: 'light.a' },
    'light.b': { ...entity('on', 't2', { friendly_name: 'B' }), entity_id: 'light.b' },
  }
  const leftRaf: Array<() => void> = []
  const leftIdle: Array<(deadline: { timeRemaining(): number }) => void> = []
  let completes = 0
  const deps = {
    getEntities: () => entities,
    getChunkSize: () => 1,
    batteryDevices: [],
    offlineDevices: [],
    onlineCount: { value: 0 },
    lightCount: { value: 0 },
    climateCount: { value: 0 },
    sensorIndex: new Map<string, string[]>(),
    onComplete: () => {
      completes += 1
    },
    getRebuildDebounceMs: () => 0,
    getPatchDebounceMs: () => 10,
    requestIdleCallback: (fn: (deadline: { timeRemaining(): number }) => void) => {
      leftIdle.push(fn)
    },
    requestAnimationFrame: (fn: () => void) => {
      leftRaf.push(fn)
      return leftRaf.length
    },
  }
  const rebuilder = createEntityDerivedRebuilder(deps as never)

  // rAF 定时器：取消后旧回调不得触发重建
  rebuilder.scheduleRebuildDerived()
  rebuilder.cancelDerivedRebuild()
  leftRaf.shift()?.()
  check('cancel 后旧 rAF 回调不写派生计数', deps.onlineCount.value === 0 && completes === 0)
  check('cancel 后未调度新的 idle 分片', leftIdle.length === 0)

  // 分片重建：进入 idle 队列后取消，旧分片不得继续
  rebuilder.scheduleRebuildDerived()
  leftRaf.shift()?.()
  check('取消前首次重建已调度 idle 分片', leftIdle.length === 1, String(leftIdle.length))
  rebuilder.cancelDerivedRebuild()
  leftIdle.shift()?.({ timeRemaining: () => 50 })
  check('cancel 后旧 idle 分片不写派生计数', deps.onlineCount.value === 0 && completes === 0)

  // 取消后重新调度必须恢复正常（epoch 递增不能误伤新任务）
  rebuilder.scheduleRebuildDerived()
  leftRaf.shift()?.()
  for (let i = 0; i < 4 && leftIdle.length; i += 1) leftIdle.shift()?.({ timeRemaining: () => 50 })
  check(
    'cancel 后重新重建可完成',
    deps.onlineCount.value === 2 && completes === 1,
    JSON.stringify({ online: deps.onlineCount.value, completes }),
  )

  // pending patch 的 debounce 定时器：取消后不触发 onComplete / 不改计数
  const before = completes
  rebuilder.patchDerivedChanges([
    { entity_id: 'light.a', oldEntity: entities['light.a'], newEntity: entities['light.a'] },
  ])
  rebuilder.cancelDerivedRebuild()
  await new Promise((resolve) => setTimeout(resolve, 40))
  check('cancel 后旧 patch 定时器不触发完成回调', completes === before && deps.onlineCount.value === 2)
}

if (failures.length) {
  console.error(`entity-derived-core 自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(
  'entity-derived-core 自检通过：投影裁剪 / 全量重建 / 增量新增 / 状态修改 / 删除 / 失步 / 合并 / deferSecondary 均通过。',
)
