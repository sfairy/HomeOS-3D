/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */

/* ===== 以下来自 index.ts ===== */
/** `earthquake` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `earthquake` 域的实现：地理计算、EEW 倒计时换算、以及事件/订阅的类型形状。
 *
 * 三个模块只被同目录 `index.ts` 一起转出，且符号无冲突、无自引用。
 */

/* ==================================================================
 * eew-countdown-lead-util
 * ================================================================== */

/** - 维护模拟演练可选的倒计时阈值（60s / 30s / 0=横波已到达）； */

/** 模拟演练全屏预警倒计时形态：60s / 30s 倒计时，或横波已到达（真实预警不受此限制） */
export const EEW_COUNTDOWN_LEAD_OPTIONS = [60, 30, 0] as const

/** 模拟演练 lead 秒数（与 EEW_COUNTDOWN_LEAD_OPTIONS 对齐） */
export type EewCountdownLeadSec = (typeof EEW_COUNTDOWN_LEAD_OPTIONS)[number]

/**
 * 规范化演练 lead 秒数。
 *
 * @param raw 原始值（任意类型）
 * @returns 合法的 EewCountdownLeadSec；非法值回退为 60
 */
export function normalizeEewCountdownLead(raw: unknown): EewCountdownLeadSec {
  // Logic fix: null/undefined/false/空串不应被 Number() 归一为 0（0 表示"横波已到达"），
  // 缺失值统一回退为默认 60，避免误把"未配置"当成"横波已到达"。
  if (raw == null || raw === false) return 60
  if (typeof raw === 'string' && raw.trim() === '') return 60
  const n = Number(raw)
  if (n === 0 || n === 30 || n === 60) return n
  return 60
}

/**
 * 判断 eventId 是否为模拟演练事件（前缀 test_，由后端 /earthquake/test 生成）。
 *
 * @param eventId 事件 ID
 * @returns true 表示该事件为演练，前端可标注"演练"角标
 */
export function isEewSimulationEventId(eventId: string | null | undefined): boolean {
  return Boolean(
    String(eventId || '')
      .trim()
      .startsWith('test_'),
  )
}

/**
 * 判定当前倒计时是否应进入全屏预警展示。
 *
 * @param countdown 横波到达倒计时（秒，可为负）
 * @param leadSec   阈值秒数
 * @returns true 表示应展示全屏预警
 *
 * 规则：
 *  - leadSec === 0：仅在横波已到达（countdown ≤ 0）时展示；
 *  - 其余：countdown ≤ leadSec 时展示。
 */
export function shouldShowEewCountdown(countdown: number, leadSec: EewCountdownLeadSec): boolean {
  if (leadSec === 0) return countdown <= 0
  return countdown <= leadSec
}

/**
 * 把演练 lead 秒数转为中文展示标签。
 *
 * @param leadSec 阈值秒数
 * @returns 形如"60s倒计时"或"横波已到达"
 */
export function eewCountdownLeadLabel(leadSec: EewCountdownLeadSec): string {
  if (leadSec === 0) return '横波已到达'
  return `${leadSec}s倒计时`
}

/* ==================================================================
 * geo-util
 * ================================================================== */

/** - 计算震中到家庭坐标的距离（km）； */

/** 地球平均半径（km，Haversine 公式用） */
const EARTH_RADIUS_KM = 6371
/** S 波平均速度（km/s，用于横波到达倒计时） */
const S_WAVE_SPEED_KM_S = 3.4

/** 四川盆地近似 bbox（软土放大有感烈度） */
const SICHUAN_BASIN = { latMin: 28, latMax: 33, lonMin: 102, lonMax: 108 }

/**
 * 烈度估算的可选坐标输入。
 * 传入家庭与震中坐标时启用四川盆地缓衰修正。
 */
export type IntensityEstimateOpts = {
  /** 家庭纬度（启用盆地修正时必填） */
  homeLat?: number | null
  /** 家庭经度（启用盆地修正时必填） */
  homeLon?: number | null
  /** 震中纬度（判断"震中亦在盆地"时使用） */
  epicenterLat?: number | null
  /** 震中经度（判断"震中亦在盆地"时使用） */
  epicenterLon?: number | null
}

/**
 * 计算两个经纬度坐标之间的 Haversine 大圆距离（km）。
 *
 * @param lat1 起点纬度
 * @param lon1 起点经度
 * @param lat2 终点纬度
 * @param lon2 终点经度
 * @returns 距离（km）
 */
export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  // Logic fix: 浮点误差可能让 a 略微超出 [0,1]，导致 sqrt(1 - a) 得到 NaN。
  // 夹紧到 [0,1] 保证对跖点等极值场景仍返回有限距离。
  const clamped = Math.min(1, Math.max(0, a))
  const c = 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped))
  return EARTH_RADIUS_KM * c
}

/**
 * 计算横波到达倒计时（秒）。
 *
 * @param distanceKm  距震中距离（km）
 * @param originTimeMs 发震时间（epoch 毫秒）
 * @param nowMs       当前时间（默认 Date.now()，测试可注入）
 * @returns 倒计时秒数；负值表示横波已到达
 */
export function computeSWaveCountdown(distanceKm: number, originTimeMs: number, nowMs = Date.now()): number {
  const travelTime = distanceKm / S_WAVE_SPEED_KM_S
  const elapsed = (nowMs - originTimeMs) / 1000
  return travelTime - elapsed
}

/**
 * 判断坐标是否落在四川盆地近似范围内。
 *
 * @param lat 纬度
 * @param lon 经度
 * @returns true 表示坐标在盆地 bbox 内（非数返回 false）
 */
export function isInSichuanBasin(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false
  return (
    lat >= SICHUAN_BASIN.latMin &&
    lat <= SICHUAN_BASIN.latMax &&
    lon >= SICHUAN_BASIN.lonMin &&
    lon <= SICHUAN_BASIN.lonMax
  )
}

/**
 * 估算本地烈度。家庭位于四川盆地时使用更缓的距离衰减，
 * 震中亦在盆地内时再略增幅，降低有感地震漏报。
 *
 * @param magnitude  震级
 * @param distanceKm 距震中距离（km）
 * @param opts       家庭 / 震中坐标（启用盆地修正）
 * @returns 烈度数值（保留 1 位小数，范围 [1.0, 12.0]）
 */
export function estimateLocalIntensity(magnitude: number, distanceKm: number, opts?: IntensityEstimateOpts): number {
  const homeInBasin = opts?.homeLat != null && opts?.homeLon != null && isInSichuanBasin(opts.homeLat, opts.homeLon)
  const logCoef = homeInBasin ? 3.15 : 3.49
  let raw = 0.92 + 1.63 * magnitude - logCoef * Math.log10(Math.max(0, distanceKm) + 6)
  if (homeInBasin) {
    const epiInBasin =
      opts?.epicenterLat != null && opts?.epicenterLon != null && isInSichuanBasin(opts.epicenterLat, opts.epicenterLon)
    raw += epiInBasin ? 0.5 : 0.3
  }
  return Math.max(1.0, Math.min(12.0, Math.round(raw * 10) / 10))
}

/**
 * 基于 EEW payload 与家庭坐标计算预警所需的距离 / 倒计时 / 本地烈度。
 *
 * @param payload 预警 payload（需含震中坐标 / 发震时间 / 震级）
 * @param homeLat 家庭纬度
 * @param homeLon 家庭经度
 * @returns 距离 / 倒计时 / 本地烈度（均保留 1 位小数）
 *
 * 调用场景：后端收到 EEW 推送后立即调用本函数，把结果合并到 EarthquakeAlertPayload 后下发前端。
 */
export function refineAlertCountdown(
  payload: { latitude: number; longitude: number; originTime: number; magnitude: number },
  homeLat: number,
  homeLon: number,
): { distance: number; countdown: number; localIntensity: number } {
  const distance = haversineDistanceKm(homeLat, homeLon, payload.latitude, payload.longitude)
  const countdown = computeSWaveCountdown(distance, payload.originTime)
  const localIntensity = estimateLocalIntensity(payload.magnitude, distance, {
    homeLat,
    homeLon,
    epicenterLat: payload.latitude,
    epicenterLon: payload.longitude,
  })
  return {
    distance: Math.round(distance * 10) / 10,
    countdown: Math.round(countdown * 10) / 10,
    localIntensity,
  }
}

/* ==================================================================
 * types
 * ================================================================== */

/** - 定义本地预警推送 payload 与全球目录查询 / 返回结构； */

/**
 * 预警形态。
 *  - early：横波到达前的全屏预警（抢占屏保，倒计时大字）；
 *  - confirmation：迟到确认通报（横波已到达或已过，不全屏，仅通知）。
 */
export type EarthquakeAlertKind = 'early' | 'confirmation'

/**
 * EEW / 本地预警数据源标识。
 *  - wolfx：第三方 WebSocket 推送；
 *  - sc_eew：四川地震局 SC·CENC EEW；
 *  - cenc_eew / cenc：中国地震台网中心 EEW / 目录；
 *  - usgs：USGS 兜底；
 *  - test：模拟演练事件（前缀 test_）。
 */
export type EarthquakeEewSource = 'wolfx' | 'sc_eew' | 'cenc_eew' | 'cenc' | 'usgs' | 'test'

/**
 * 单次地震预警推送 payload（WS event: earthquake_alert）。
 */
export interface EarthquakeAlertPayload {
  /** 事件 ID（同一地震多源可能不同；test_ 前缀表示演练） */
  eventId: string
  /** 震中纬度 */
  latitude: number
  /** 震中经度 */
  longitude: number
  /** 发震时间（epoch 毫秒） */
  originTime: number
  /** 震级 */
  magnitude: number
  /** 震源深度（km） */
  depth: number
  /** 震中地名（中文） */
  epicenter: string
  /** 距家庭坐标距离（km，已由后端计算） */
  distance: number
  /** 横波到达倒计时（秒；可为负表示已到达） */
  countdown: number
  /** 估算本地烈度（已由后端计算） */
  localIntensity: number
  /** 最大烈度（如 "VII"），可选 */
  maxIntensity?: string
  /** 前端展示用；服务端推送时可选附带 */
  timestamp?: string
  /** early | confirmation；缺省按 early 处理 */
  alertKind?: EarthquakeAlertKind
  /** 来源：wolfx WS / SC·CENC 主动查询 / USGS 兜底 */
  source?: EarthquakeEewSource | string
  /** 预警档位：本地烈度 >= 4.0 为 strong，否则 weak；缺省按 weak 处理 */
  alertLevel?: 'strong' | 'weak'
}

/** 全球震情目录查询周期 */
export type GlobalEarthquakePeriod = 'hour' | 'day' | 'week' | 'month'

/** 全球震情目录数据源（CENC 中国地震台网 / USGS） */
export type GlobalEarthquakeSource = 'cenc' | 'usgs'

/**
 * 单条全球震情目录事件。
 */
export interface GlobalEarthquakeEvent {
  /** 事件 ID（数据源 + originTime + 坐标生成） */
  id: string
  /** 震级 */
  magnitude: number
  /** 震级类型（如 "ml" / "mw"） */
  magType: string
  /** 中文地名（已本地化） */
  place: string
  /** USGS 原始英文地名（place 已本地化为中文时保留） */
  placeEn?: string | null
  latitude: number
  longitude: number
  depth: number
  /** 发震时间（epoch 毫秒） */
  originTime: number
  /** 数据源最近更新时间（epoch 毫秒） */
  updatedTime: number
  /** 详情页 URL（数据源页面） */
  url: string
  /** 是否引发海啸预警 */
  tsunami: boolean
  /** 数据源状态（如 "reviewed" / "automatic"） */
  status: string
  /** CENC 最大烈度，USGS 源为 null */
  intensity: number | null
  /** 距家庭坐标（km），未配置坐标时为 null */
  distanceKm: number | null
}

/**
 * 全球震情目录批量返回（含缓存元信息）。
 */
export interface GlobalEarthquakeFeedResult {
  /** 数据源 */
  source: GlobalEarthquakeSource
  /** 查询周期 */
  period: GlobalEarthquakePeriod
  /** 最低震级过滤阈值 */
  minMagnitude: number
  /** 抓取时间（epoch 毫秒） */
  fetchedAt: number
  /** 是否命中缓存 */
  cached: boolean
  /** 外源失败时返回的过期缓存（仍可用浏览） */
  stale?: boolean
  /** 家庭坐标（用于计算 distanceKm；未配置为 null） */
  homeCoordinates: { lat: number; lon: number } | null
  /** 事件列表 */
  items: GlobalEarthquakeEvent[]
}

/**
 * 全球震情目录查询参数（REST 查询串）。
 */
export interface GlobalEarthquakeQuery {
  /** 数据源（缺省由后端选默认） */
  source?: GlobalEarthquakeSource
  /** 查询周期 */
  period?: GlobalEarthquakePeriod
  /** 最低震级过滤 */
  minMagnitude?: number
  /** 返回条数上限 */
  limit?: number
}
