/*
 ------------------------------------------------------------------------- *
 开门器（`cover-state.js` 的 `doorOpener` 分支）

 门机和窗帘共用一套「开/关/停」心智，但有两个硬差异：

 1. **点动型（momentary）**：发一次脉冲，开关随即自动复位。因此只能开门，
 且在「等待复位」期间禁止再发（否则会在门还动着时反向触发）。
 2. **开关极性**：`switchOpenState` 决定「开」对应 `turn_on` 还是 `turn_off`，
 因为有些门机接线是低电平有效。

 门磁（contact）与开门器是**两套来源**：开门器负责控制，门磁负责确认。
 所以 `doorSwitchState` 的 `contactOpen` 只做展示，不参与「能不能发指令」。
 -------------------------------------------------------------------------
 */

/** 开门器的两种实体形态。

- `switch`：门机只提供「开关」两态（多数车库门 / 卷帘门厂家的做法），多一个
  `switchMode`（保持型 / 点动型）与 `switchOpenState` 极性；
- `cover`：门机本身就是 `cover.*`（能报位置/行程），此时不需要开关方式，
  直接按 `open_cover` / `close_cover` / `set_cover_position` 控制。

上游文案是「选择可动门模型，再绑定 cover 或 switch 实体」—— 两种都要认。
 */
type DoorOpenerDomain = 'switch' | 'cover'

/** 该绑定是哪种实体形态；返回 `null` 表示既不是 switch 也不是 cover。 */
export function doorOpenerDomain(binding: any): DoorOpenerDomain | null {
  const entityId = typeof binding?.entityId === 'string' ? binding.entityId : ''
  return entityId.startsWith('switch.') ? 'switch' : entityId.startsWith('cover.') ? 'cover' : null
}

/** 开门器可用：`switch` 或 `cover` 域，且不属于其它控件。 */

type DoorSwitchState = {
  /** 实体在线且状态可用。 */
  available: boolean
  /** 实体形态：`switch`（两态 + 开关方式）或 `cover`（有位置/行程）。 */
  domain: DoorOpenerDomain
  /** 点动型：脉冲触发、开关自动复位。`cover` 恒为 `false`。 */
  momentary: boolean
  /** 后端下发的脉冲状态（`momentarySwitch`），仅点动型存在。 */
  pulse: any
  /** 可以发指令：在线，且点动型不在「等待复位」。 */
  ready: boolean
  /** 门磁确认的「已打开」。 */
  on: boolean
  /** 门磁原始态；`null` 表示没有门磁或未匹配。 */
  contactOpen: boolean | null
  name: string
}

/**
 * 开门器 + 门磁的合并读数。
 *
 * `switch` 与 `cover` 的可用判定不同：
 * - `switch`：状态必须是 `on` / `off`；
 * - `cover`：`open` / `closed` / `opening` / `closing` / `stopped` 都算可用
 *   （门机正在动时也要能停下）。
 *
 * @param contactOpen 门磁读数（三态），没有门磁时传 `null`
 */
export function doorSwitchState(binding: any, stateChange: any, contactOpen: boolean | null = null): DoorSwitchState {
  const domain = doorOpenerDomain(binding) ?? 'switch',
    entityState = stateChange?.newState || stateChange || {},
    normalizedState = String(entityState.state ?? '')
      .trim()
      .toLowerCase(),
    // cover 域的合法状态比 switch 宽一档：正在开合时也要允许「停止」。
    available =
      doorOpenerDomain(binding) !== null &&
      entityState.available !== false &&
      (domain === 'cover'
        ? ['open', 'closed', 'opening', 'closing', 'stopped'].includes(normalizedState)
        : ['on', 'off'].includes(normalizedState)),
    momentary = domain === 'switch' && binding?.switchMode === 'momentary',
    pulse = momentary ? entityState.momentarySwitch : null
  return {
    available,
    domain,
    momentary,
    pulse,
    // 点动型要等开关实际回到 off 且不在等待复位，才允许再发一次。
    ready: available && (!momentary || (normalizedState === 'off' && !pulse?.waitingForReset)),
    on: contactOpen === true,
    contactOpen: contactOpen ?? null,
    name: String(entityState.attributes?.friendly_name || '开门器'),
  }
}

/** 开门器「开 / 关」的服务调用。 */
export function doorSwitchControl(
  binding: any,
  switchStatus: Pick<DoorSwitchState, 'ready' | 'momentary' | 'domain'>,
  serviceName: string,
): { entityId: any; domain: DoorOpenerDomain; service: string; data: Record<string, unknown>; deviceKind: string } {
  if (!switchStatus?.ready) throw new Error('开门器开关暂不可用。')
  // cover 域直接复用窗帘那套服务名：open/close 的语义是固定的，不做极性换算。
  if (switchStatus.domain === 'cover') {
    if (!['open_cover', 'close_cover', 'stop_cover', 'set_cover_position'].includes(serviceName))
      throw new Error('开门器不支持此操作。')
    return {
      entityId: binding?.entityId,
      domain: 'cover',
      service: serviceName,
      data: {},
      deviceKind: 'door-opener',
    }
  }
  // 点动型只能开门：关门需要「再脉冲一次」的语义，而点动开关复位前的第二次触发会被后端拒绝。
  if (serviceName !== 'open_cover' && (switchStatus.momentary || serviceName !== 'close_cover'))
    throw new Error('开门器不支持此操作。')
  const isOpenCommand = serviceName === 'open_cover',
    // `switchOpenState === 'off'` 表示低电平有效：开门对应 turn_off，关门对应 turn_on。
    service = switchStatus.momentary || isOpenCommand === (binding?.switchOpenState !== 'off') ? 'turn_on' : 'turn_off'
  return {
    entityId: binding?.entityId,
    domain: 'switch',
    service,
    data: {},
    deviceKind: 'door-opener',
  }
}
