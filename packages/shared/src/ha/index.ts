/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */

/* ===== 以下来自 index.ts ===== */
/** `ha` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `ha` 域的实现：HA 相关：实体类型、URL 处理、高危控制判定。
 *
 * 这些模块只被同目录 `index.ts` 一起转出（唯一消费者），合成一处后 `index.ts`
 * 仍是唯一公开面，调用方写法不变。
 */

/* ------------------------------------------------------------------
 * dangerous-control-util
 * ------------------------------------------------------------------ */

/**
 * HA 高风险控制判定模块。
 *
 * ⚠ **与后端 `domains/proxy/command_proxy_auth.py::is_dangerous_ha_control` 逐条对齐。**
 *
 * 这条规则决定「HA 离线时哪些动作必须直接拒绝、不进离线队列」。两端各写一份是刻意的
 * （前端要即时给用户提示，后端要 fail-closed 兜底），但规则表**必须一致** ——
 * 不一致就会「前端放行并排队、后端在补发时拒绝」或反之。
 *
 * 注意别与 `high_risk_denylist.py` 混淆：那是**智能管家**的工具准入策略（额外拦
 * scene/script/automation 全域），比这里更严，不适用于本函数。
 *
 * 改这里必须同步改后端，并跑 `check:selftests -- --module dangerous_control_selftest`。
 */

/** HA 离线时仍应拦截的高风险控制（阀/锁/报警/警笛） */
export function isDangerousHaControl(domain: string, service: string, entityId: string): boolean {
  // 统一小写，避免大小写差异导致漏判
  const d = String(domain || '').toLowerCase()
  const s = String(service || '').toLowerCase()
  const eid = String(entityId || '').toLowerCase()
  // 阀门域：任何操作都高风险
  if (d === 'valve') return true
  // 门锁域：仅状态变更操作高风险（查询类不算）
  if (d === 'lock') return ['lock', 'unlock', 'open'].includes(s)
  // 安防面板：布防 / 撤防 / 紧急触发均以 alarm_ 前缀
  if (d === 'alarm_control_panel') return s.startsWith('alarm_')
  // 警笛：启停均高风险（离线队列误触发会造成惊吓/误报）
  if (d === 'siren') return ['turn_on', 'turn_off', 'toggle'].includes(s)
  // 开关域：通过 entity_id 关键词识别伪装成 switch 的水/气总阀
  if (d === 'switch' && /valve|gas|water_main|water_shut|gas_shut/.test(eid)) return true
  // 风扇域：排气扇开启可能影响燃气安全（如联动关阀后误开排风）
  if (d === 'fan' && /exhaust|vent|排风/.test(eid)) return s === 'turn_on'
  return false
}

/* ------------------------------------------------------------------
 * entity-types
 * ------------------------------------------------------------------ */

/** Home Assistant 实体与状态变更核心形状（前后端线协议共用） */

/**
 * HA 实体状态最小形状。
 * 与 HA /api/states 返回的结构子集对齐，仅保留 HomeOS 所需字段。
 */
export interface HaEntity {
  /** 实体 ID，格式 "<domain>.<object_id>" */
  entity_id: string
  /** 实体状态（HA 约定始终为字符串，如 "on" / "off" / "23.5"） */
  state: string
  /** 实体属性（HA attributes 对象，结构因 domain 而异） */
  attributes?: Record<string, unknown>
  /** 状态最近一次变更时间（ISO 8601 字符串） */
  last_changed?: string
  /** 状态最近一次更新时间（ISO 8601 字符串，含属性变更） */
  last_updated?: string
}

/**
 * 单条状态变更事件（对应 HA WS event "state_changed"）。
 */
export interface HaStateChangeEvent {
  entity_id: string
  /** 变更前状态（实体刚创建时为 null） */
  old_state: HaEntity | null
  /** 变更后状态（实体被删除时为 null） */
  new_state: HaEntity | null
  /** 变更发生时间（ISO 8601 字符串，由网关补充） */
  changed_at: string
  /** HomeOS 入站时刻（epoch ms），用于管线 E2E 延迟；可选 */
  pipeline_ts?: number
}

/**
 * 批量状态变更事件（网关聚合多条变更后一次性推送，减少 WS 消息数）。
 */
export interface HaStateChangeBatchEvent {
  /** 本批次包含的状态变更列表 */
  changes: HaStateChangeEvent[]
}

/* ------------------------------------------------------------------
 * url
 * ------------------------------------------------------------------ */

/** HA URL 工具模块 */

/**
 * 去除 HA URL 尾部斜杠。
 *
 * @param haUrl 原始 URL（可能为 null / undefined / 空串）
 * @returns 去除尾部 "/" 后的 URL；空输入返回空字符串
 *
 * 调用场景：拼接 HA REST API 路径前统一格式，避免出现 "//api" 双斜杠。
 */
export function normalizeHaUrl(haUrl: string | null | undefined): string {
  return haUrl ? haUrl.replace(/\/$/, '') : ''
}

/**
 * 判断 HA URL 是否指向本机回环地址（容器内不可达宿主机 HA）
 *
 * @param url 待检测的 URL 字符串
 * @returns true 表示 hostname 为 localhost / 127.0.0.1 / ::1
 *
 * 调用场景：Docker 部署时若用户填 localhost，容器内无法访问宿主机 HA，
 *  需提示改用宿主机 LAN IP 或 host.docker.internal。
 */
export function isLocalhostHaUrl(url: string): boolean {
  try {
    // Logic fix: URL.hostname 对 IPv6 返回带方括号的 "[::1]"（以及 IPv4 映射写法），
    // 需要剥离括号后比较，否则容器内回环地址漏检会误报"可访问"。
    const host = new URL(url.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '::ffff:127.0.0.1'
  } catch {
    // URL 解析失败视为非 localhost（后续校验会报格式错误）
    return false
  }
}

/**
 * 校验 HA URL 是否可用于部署环境
 *
 * @param url     待校验的 URL
 * @param options  allowLocalhost 为 true 时允许回环地址（本地开发场景）
 * @returns 错误信息字符串；校验通过返回 null
 *
 * 校验项：
 *  1. 非空；
 *  2. 协议为 http / https；
 *  3. 非 localhost（除非显式 allowLocalhost）。
 */
export function validateHaUrlForDeploy(url: string, options?: { allowLocalhost?: boolean }): string | null {
  const trimmed = url?.trim()
  if (!trimmed) return 'HA 地址不能为空'
  try {
    const parsed = new URL(trimmed)
    // 仅允许 http / https，防止 file:// / ws:// 等异常协议
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return 'HA 地址须以 http:// 或 https:// 开头'
    }
  } catch {
    return 'HA 地址格式无效'
  }
  // 容器 / 远程部署场景下 localhost 不可达，需提示用户
  if (!options?.allowLocalhost && isLocalhostHaUrl(trimmed)) {
    return 'HA 地址不能使用 localhost 或 127.0.0.1（Docker/远程部署请使用宿主机 LAN IP 或 host.docker.internal）'
  }
  return null
}
