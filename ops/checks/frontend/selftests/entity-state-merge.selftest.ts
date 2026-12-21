/** WS delta 属性合并自检（bun 直接执行 TS）：纯状态更新复用 attributes 引用、属性变更单遍拷贝、时间戳语义。 */
import type { HaEntityState } from '../../../../homeos/frontend/src/modules/entities/model/entity'
import { mergeWsStateChange } from '../../../../homeos/frontend/src/modules/entities/model/state'
import {
  clearEntitySocketSyncTimers,
  createEntitySocketSyncState,
} from '../../../../homeos/frontend/src/modules/entities/model/ws-subscription'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

function makeExisting(): HaEntityState {
  return {
    entity_id: 'light.living',
    state: 'on',
    last_changed: '2026-01-01T00:00:00.000Z',
    last_updated: '2026-01-01T00:00:00.000Z',
    attributes: { friendly_name: '客厅灯', brightness: 200, color: { hex: '#fff' } },
  }
}

// ── 1. 纯 state 更新：复用 attributes 引用，不克隆
{
  const existing = makeExisting()
  const merged = mergeWsStateChange(existing, {
    _delta: true,
    entity_id: 'light.living',
    state: 'off',
    changed_at: '2026-01-01T00:01:00.000Z',
  })
  check('纯状态更新有结果', merged !== null)
  if (merged) {
    check('纯状态更新复用 attributes 引用', merged.attributes === existing.attributes)
    check('纯状态更新状态正确', merged.state === 'off')
    check(
      '状态变化推进 last_changed/last_updated',
      merged.last_changed === '2026-01-01T00:01:00.000Z' && merged.last_updated === '2026-01-01T00:01:00.000Z',
    )
    check('原实体未被修改', existing.state === 'on' && existing.attributes?.brightness === 200)
  }
}

// ── 2. 空 changed/removed 也复用引用；仅 last_updated 变化
{
  const existing = makeExisting()
  const merged = mergeWsStateChange(existing, {
    _delta: true,
    entity_id: 'light.living',
    state: 'on',
    changed_attributes: {},
    removed_attributes: [],
    changed_at: '2026-01-01T00:02:00.000Z',
  })
  check('空属性变更复用引用', merged?.attributes === existing.attributes)
  check(
    '状态未变只推进 last_updated',
    merged?.last_updated === '2026-01-01T00:02:00.000Z' && merged?.last_changed === existing.last_changed,
  )
}

// ── 3. 属性变更：单遍拷贝得到新对象，原 attributes 不变
{
  const existing = makeExisting()
  const originalAttrs = existing.attributes
  const merged = mergeWsStateChange(existing, {
    _delta: true,
    entity_id: 'light.living',
    state: 'on',
    changed_attributes: { brightness: 120, color: { hex: '#000' } },
  })
  check('属性变更生成新 attributes', merged !== null && merged.attributes !== originalAttrs)
  check('属性变更保留未变键', merged?.attributes?.friendly_name === '客厅灯')
  check(
    '属性变更覆盖新值',
    merged?.attributes?.brightness === 120 && (merged?.attributes?.color as { hex: string })?.hex === '#000',
  )
  check(
    '原 attributes 未被污染',
    originalAttrs?.brightness === 200 && (originalAttrs?.color as { hex: string })?.hex === '#fff',
  )
  check(
    '无 changed_at 时不改时间戳',
    merged?.last_updated === existing.last_updated && merged?.last_changed === existing.last_changed,
  )
}

// ── 4. removed + changed 同时存在：先删除再覆盖（changed 优先）
{
  const existing = makeExisting()
  const merged = mergeWsStateChange(existing, {
    _delta: true,
    entity_id: 'light.living',
    removed_attributes: ['brightness', 'color', 'missing_key'],
    changed_attributes: { brightness: 77, extra: true },
  })
  check('removed 删除旧键', merged !== null && !('color' in (merged.attributes || {})))
  check('removed 后 changed 覆盖同键', merged?.attributes?.brightness === 77)
  check('removed 后新增 changed 键', merged?.attributes?.extra === true)
  check('removed 未污染原对象', existing.attributes?.brightness === 200)
}

// ── 5. removed 仅含不存在的键：无实质变更仍复用引用
{
  const existing = makeExisting()
  const merged = mergeWsStateChange(existing, {
    _delta: true,
    entity_id: 'light.living',
    removed_attributes: ['not_there'],
  })
  check('无效 removed 复用原 attributes', merged?.attributes === existing.attributes)
}

// ── 6. 无 existing：按 delta 初始化实体
{
  const merged = mergeWsStateChange(null, {
    _delta: true,
    entity_id: 'sensor.new',
    changed_attributes: { friendly_name: '新传感器' },
  })
  check('无 existing 默认 unknown 状态', merged?.state === 'unknown')
  check('无 existing 保留属性', merged?.attributes?.friendly_name === '新传感器')
  const defaultState = mergeWsStateChange(null, { _delta: true, entity_id: 'sensor.new2', state: 'on' })
  check('无 existing 使用传入状态', defaultState?.state === 'on')
}

// ── 7. 非 delta 原样透传
{
  const next = { entity_id: 'light.living', state: 'off', attributes: {} } as HaEntityState
  check('非 delta 返回 new_state', mergeWsStateChange(null, { entity_id: 'light.living', new_state: next }) === next)
}

// ── 8. 统一清理同步定时器：包含 replayResyncFallbackTimer 与所有重连/REST 兜底定时器
{
  const sync = createEntitySocketSyncState()
  let fired = 0
  const timerHandle = (label: string) =>
    setTimeout(() => {
      fired += 1
      void label
    }, 25)
  sync.restFallbackTimer = timerHandle('rest') as never
  sync.loadingFallbackTimer = timerHandle('loading') as never
  sync.reconnectTimer = timerHandle('reconnect') as never
  sync.serverReconnectTimer = timerHandle('server-reconnect') as never
  sync.replayResyncFallbackTimer = timerHandle('replay') as never
  clearEntitySocketSyncTimers(sync)
  check(
    'clearEntitySocketSyncTimers 清空全部定时器字段',
    sync.restFallbackTimer == null &&
      sync.loadingFallbackTimer == null &&
      sync.reconnectTimer == null &&
      sync.serverReconnectTimer == null &&
      sync.replayResyncFallbackTimer == null,
  )
  await new Promise((resolve) => setTimeout(resolve, 60))
  check('clearEntitySocketSyncTimers 后旧回放兜底定时器不再触发', fired === 0, String(fired))
}

if (failures.length) {
  console.error(`entity-state-merge 自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('entity-state-merge 自检通过：纯状态引用复用 / 属性单遍拷贝 / removed+changed 合并 / 时间戳语义均通过。')
