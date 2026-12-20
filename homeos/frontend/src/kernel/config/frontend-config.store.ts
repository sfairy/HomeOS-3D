/** 前端公共配置（AppPublicConfig）状态管理 */
import { ref } from 'vue'
import { logger } from '@/kernel/core/logger'
import { readLocalStorage, writeLocalStorage } from '@/kernel/core/local-storage'
import type { ClientPowerWakePublic } from '@homeos/shared/config'
// 语音告警默认矩阵单点在 ``@homeos/shared``：这里只是「公开配置还没拉到时」的一份兜底，再抄一遍 14 个布尔键就等于让「后端默认值」和「前端兜底值」各走各的（见 voice-alert.ts）。
import type {
  AppPublicConfig,
  ConfigChangeListener,
  ConfigSectionKey,
  EventLogRuntimeConfig,
  FrontendSection,
  WsPushPublicSection,
} from '@/kernel/config/frontend-config.types'
import { FRONTEND_CONFIG_DEFAULTS as defaults } from '@/kernel/config/frontend-config.defaults'
import { getFrontendConfig, setFrontendConfigRuntime } from '@/kernel/config/frontend-config.runtime'

export { getFrontendConfig } from '@/kernel/config/frontend-config.runtime'

let _app: AppPublicConfig = structuredClone(defaults)
let _wsPush: WsPushPublicSection = { coldEntityOnDemand: true }
let _loaded = false
const _listeners = new Set<ConfigChangeListener>()

/** 配置版本号：applyConfig / reload 后递增，供 computed 建立响应式依赖 */
export const configEpoch = ref(0)

/** 读取某个小组件的独立轮询间隔覆写（frontend.widgetPollIntervals[key]）。用于让「高级参数 → frontend.widgetPollIntervals」真正生效：以小组件 key（如 weather / homeClimateChart）为键配置毫秒间隔，命中且为合法正数时覆盖代码内置默认值。 */
export function getWidgetPollInterval(key: string, fallback: number): number {
  const table = getFrontendConfig().widgetPollIntervals
  if (!table || typeof table !== 'object') return fallback
  const raw = (table as Record<string, unknown>)[key]
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 读取 frontend 分区数值参数（归一化类型与 fallback） */
function getFrontendInt(key: keyof FrontendSection, fallback: number): number {
  const raw = getFrontendConfig()[key]
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function getLargeEntityThreshold(): number {
  return getFrontendInt('largeEntityThreshold', defaults.frontend.largeEntityThreshold)
}

export function getWorkerDerivedThreshold(): number {
  return getFrontendInt('workerDerivedThreshold', defaults.frontend.workerDerivedThreshold)
}

export function getMaxStateListeners(): number {
  const raw = getFrontendConfig().maxListeners
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : defaults.frontend.maxListeners
}

export function getWsPushPublicConfig(): WsPushPublicSection {
  return _wsPush
}

export function getConfigSection<K extends ConfigSectionKey>(section: K): AppPublicConfig[K] {
  return (_app[section] ?? {}) as AppPublicConfig[K]
}

export function getEventLogConfig(): EventLogRuntimeConfig {
  const cfg = _app.eventLog || defaults.eventLog
  const retentionDays = Number(cfg.retentionDays) > 0 ? Number(cfg.retentionDays) : defaults.eventLog.retentionDays
  const maxQueryHours = Number(cfg.maxQueryHours) > 0 ? Number(cfg.maxQueryHours) : retentionDays * 24
  const hourOptions =
    Array.isArray(cfg.hourOptions) && cfg.hourOptions.length
      ? cfg.hourOptions.map((h) => Number(h)).filter((h) => h > 0 && h <= maxQueryHours)
      : [3, 6, 12, 24].filter((h) => h <= maxQueryHours)
  return {
    retentionDays,
    maxQueryHours,
    hourOptions: hourOptions.length ? hourOptions : [maxQueryHours],
    timelineHours: Number(cfg.timelineHours) > 0 ? Number(cfg.timelineHours) : Math.min(12, maxQueryHours),
    timelineLimit: Number(cfg.timelineLimit) > 0 ? Number(cfg.timelineLimit) : 500,
    overlayHours: Number(cfg.overlayHours) > 0 ? Number(cfg.overlayHours) : Math.min(2, maxQueryHours),
  }
}

export function getMaxRemoteNotifications(): number {
  return getFrontendInt('maxRemoteNotifications', defaults.frontend.maxRemoteNotifications)
}

/** 订阅配置变更，返回取消订阅函数 */
export function onConfigChange(fn: ConfigChangeListener): () => void {
  _listeners.add(fn)
  return () => _listeners.delete(fn)
}

/** 深拷贝配置值：默认值里含嵌套对象 / 数组，直接引用会让调用方就地修改时污染 FRONTEND_CONFIG_DEFAULTS。 */
function cloneConfigValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  return structuredClone(value)
}

function applyConfig(data: Partial<AppPublicConfig> | null | undefined): void {
  const changed = new Set<string>()
  for (const section of Object.keys(defaults) as ConfigSectionKey[]) {
    const incoming = data?.[section]
    if (incoming === undefined || incoming === null) continue
    if (Array.isArray(incoming)) {
      // 数组分区（voiceCommands）不是对象：不能走对象合并分支，否则后端下发的语音命令永远应用不到运行态。
      ;(_app as unknown as Record<string, unknown>)[section] = cloneConfigValue(incoming)
      changed.add(section)
      continue
    }
    if (typeof incoming !== 'object') continue
    const def = defaults[section]
    if (!def || typeof def !== 'object' || Array.isArray(def)) continue
    const target = _app[section] as Record<string, unknown>
    const defaultsRecord = def as Record<string, unknown>
    const incomingRecord = incoming as Record<string, unknown>
    // 缺省键逐键回落默认值并深拷贝，避免 _app 与 FRONTEND_CONFIG_DEFAULTS 共享嵌套对象 / 数组。
    for (const key of Object.keys(defaultsRecord)) {
      if (!(key in incomingRecord)) target[key] = cloneConfigValue(defaultsRecord[key])
    }
    for (const [key, value] of Object.entries(incomingRecord)) {
      target[key] = cloneConfigValue(value)
    }
    changed.add(section)
  }
  if (data?.eventLog && typeof data.eventLog === 'object') {
    _app.eventLog = { ...cloneConfigValue(defaults.eventLog), ...cloneConfigValue(data.eventLog) }
    changed.add('eventLog')
  }
  if (data?.energy && typeof data.energy === 'object') {
    _app.energy = { ...cloneConfigValue(defaults.energy), ...cloneConfigValue(data.energy) }
    changed.add('energy')
  }
  if (data?.security && typeof data.security === 'object') {
    _app.security = { ...cloneConfigValue(defaults.security), ...cloneConfigValue(data.security) }
    changed.add('security')
  }
  if (data?.roomMeta && typeof data.roomMeta === 'object') {
    _app.roomMeta = {
      roomLabels: { ...(defaults.roomMeta?.roomLabels || {}), ...(data.roomMeta.roomLabels || {}) },
      deviceGroupLabels: {
        ...(defaults.roomMeta?.deviceGroupLabels || {}),
        ...(data.roomMeta.deviceGroupLabels || {}),
      },
    }
    changed.add('roomMeta')
  }
  if (Array.isArray(data?.haAreas)) {
    _app.haAreas = data.haAreas
      .map((area) => ({
        id: String(area?.id || '').trim(),
        name: String(area?.name || area?.id || '').trim(),
      }))
      .filter((area) => area.id)
    changed.add('haAreas')
  }
  if (data?.clientPowerWake && typeof data.clientPowerWake === 'object') {
    const incoming = data.clientPowerWake as ClientPowerWakePublic
    _app.clientPowerWake = {
      clients: Array.isArray(incoming.clients)
        ? incoming.clients
            .map((row) => ({
              id: String(row?.id || '').trim(),
              chargerSwitchEntityId: String(row?.chargerSwitchEntityId || '').trim(),
              presenceWakeEnabled: row?.presenceWakeEnabled !== false,
            }))
            .filter((row) => row.id && row.chargerSwitchEntityId && row.presenceWakeEnabled)
        : [],
    }
    changed.add('clientPowerWake')
  }
  setFrontendConfigRuntime(_app.frontend)
  if (data?.wsPush && typeof data.wsPush === 'object') {
    _wsPush = { ..._wsPush, ...data.wsPush }
    _app.wsPush = _wsPush
    changed.add('wsPush')
  }
  configEpoch.value += 1
  // 只把本次真正应用到的分区传给监听器；没有可识别分区时传 null，表示「未知 / 全量刷新」。
  const sections = changed.size ? [...changed] : null
  for (const fn of _listeners) {
    try {
      fn(sections)
    } catch {
      /* 忽略监听器错误 */
    }
  }
}

const CONFIG_CACHE_KEY = 'homeos.publicConfig.v1'
/** 缓存有效期：过期的配置可能缺少新增字段（会退回代码默认值），但比「等待网络」好。 */
const CONFIG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface CachedConfig {
  at: number
  data: Partial<AppPublicConfig>
}

function readCachedConfig(): Partial<AppPublicConfig> | null {
  const raw = readLocalStorage(CONFIG_CACHE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as CachedConfig
    if (!parsed?.data || typeof parsed.at !== 'number') return null
    if (Date.now() - parsed.at > CONFIG_CACHE_TTL_MS) return null
    return parsed.data
  } catch {
    // 隐私模式 / 配额满 / 内容损坏：缓存只是加速手段，读不到就当作没有。
    return null
  }
}

function writeCachedConfig(data: Partial<AppPublicConfig> | null | undefined): void {
  if (!data) return
  const payload: CachedConfig = { at: Date.now(), data }
  try {
    writeLocalStorage(CONFIG_CACHE_KEY, JSON.stringify(payload))
  } catch {
    // 写失败不影响本次运行（配置已在内存里）。
  }
}

export function primeFrontendConfigFromCache(): boolean {
  const cached = readCachedConfig()
  if (!cached) return false
  applyConfig(cached)
  return true
}

async function fetchAndApplyPublicConfig(): Promise<FrontendSection> {
  // API 客户端同步读本模块的重试配置：静态引用 system 会形成 client → config → system → client 的值循环。
  const { fetchPublicSystemConfig } = await import('@/kernel/http/public-config')
  const { data } = await fetchPublicSystemConfig<Partial<AppPublicConfig>>()
  applyConfig(data)
  writeCachedConfig(data)
  _loaded = true
  return getFrontendConfig()
}

export async function loadFrontendConfig(): Promise<FrontendSection> {
  if (_loaded) return getFrontendConfig()
  try {
    return await fetchAndApplyPublicConfig()
  } catch {
    _loaded = true
  }
  return getFrontendConfig()
}

export async function reloadFrontendConfig(): Promise<FrontendSection> {
  try {
    return await fetchAndApplyPublicConfig()
  } catch (err) {
    // 切回标签页时的后台刷新：后端未就绪（502/网络）属预期，降噪为 debug
    const status = (err as { response?: { status?: number } })?.response?.status
    const code = (err as { code?: string })?.code
    const transient =
      status === 502 || status === 503 || status === 504 || code === 'ERR_NETWORK' || code === 'ECONNABORTED'
    if (transient) {
      logger.debug('[前端配置] 重载已跳过(后端不可用),保留缓存配置')
    } else {
      logger.warn('[前端配置] 重载失败,保留缓存配置', err)
    }
    return getFrontendConfig()
  }
}

export function setupFrontendConfigVisibilitySync(): () => void {
  if (typeof document === 'undefined') return () => {}
  let timer: ReturnType<typeof setTimeout> | null = null
  const onVisible = () => {
    if (document.hidden) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      reloadFrontendConfig().catch((err) => {
        logger.warn('[前端配置] 可见性重载失败', err)
      })
    }, 400)
  }
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    if (timer) clearTimeout(timer)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
