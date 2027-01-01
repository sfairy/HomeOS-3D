/** 注册 /sw.js 并监听 updatefound / controllerchange，在 SW 更新就绪时回调提示用户刷新。 */
import { readLocalStorageJson, writeLocalStorageJson } from '@/core/base/local-storage'

/** sessionStorage key：标记本会话已确认 SW 无法注册，避免反复重试刷屏 */
const SW_SKIP_KEY = 'homeos:sw-skip'

/** localStorage key：记录用户对「发现新版本」选择「稍后」的版本与截止时间 */
const UPDATE_SNOOZE_KEY = 'homeos:pwa-update-snooze'
/** 用户选择「稍后」后，同一版本再次提示的冷却时间（24 小时） */
const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000

type SnoozeRecord = { version: string; until: number }
/** localStorage 不可用时的进程内兜底：至少保证当前页面生命周期内不重复提示 */
let memorySnooze: SnoozeRecord | null = null

/**
 * 是否处于嵌入上下文（iframe / `?embed=1`）：只抑制「发现新版本」确认框。
 * SW 仍然照常注册 —— 嵌入在 HA 仪表盘里的实例同样需要模型缓存与离线壳；
 * 但 iframe / 同源舞台预览里各自弹确认框会覆盖宿主页面或互相叠出多个弹窗。
 */
function isEmbeddedContext(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (window.top !== window.self) return true
  } catch {
    // 跨域访问 window.top 会抛 SecurityError：同样视为被嵌入
    return true
  }
  try {
    return new URLSearchParams(window.location.search).get('embed') === '1'
  } catch {
    return false
  }
}

/** 主机名是否为 IP 字面量（含 IPv6 方括号形式）。 */
function isIpLiteralHost(hostname: string): boolean {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
}

/** 是否应跳过 Service Worker 注册（不支持 / 非安全上下文 / 之前已失败） */
function shouldSkipServiceWorker(): boolean {
  if (!('serviceWorker' in navigator)) return true
  // 非安全上下文（http + 非 localhost）下浏览器本就不允许注册 SW
  if (typeof window !== 'undefined' && window.isSecureContext === false) return true
  // HTTPS + IP 字面量：内置 8803 反代使用自签证书，浏览器不信任时 register() 会直接抛出
  // 无法被 JS 捕获的 "An SSL certificate error occurred when fetching the script."
  // 并刷满控制台；这类来源本就不满足 SW 的证书前提，直接跳过，避免每次加载报错。
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    isIpLiteralHost(window.location.hostname)
  ) {
    return true
  }
  try {
    return sessionStorage.getItem(SW_SKIP_KEY) === '1'
  } catch {
    return false
  }
}

/** 标记本会话跳过 SW 注册（写入 sessionStorage） */
function markServiceWorkerSkipped() {
  try {
    sessionStorage.setItem(SW_SKIP_KEY, '1')
  } catch {
    /* ignore storage 不可用 */
  }
}

/** 读取「稍后」冷却记录（存储不可用时退回内存兜底） */
function readSnooze(): SnoozeRecord | null {
  const parsed = readLocalStorageJson<Partial<SnoozeRecord> | null>(UPDATE_SNOOZE_KEY, null)
  if (typeof parsed?.version === 'string' && typeof parsed.until === 'number') {
    return { version: parsed.version, until: parsed.until }
  }
  return memorySnooze
}

/** 记录「稍后」冷却（按当前版本指纹，24 小时内不再打扰） */
function writeSnooze(version: string): void {
  const record: SnoozeRecord = { version, until: Date.now() + UPDATE_SNOOZE_MS }
  memorySnooze = record
  writeLocalStorageJson(UPDATE_SNOOZE_KEY, record)
}

/**
 * 读取当前线上 sw.js 的指纹，用于区分「同一个等待激活的版本」与「又部署了更新的版本」。
 * 版本不变时，用户点过「稍后」后刷新 / 重开首页不会再弹；部署新版本后仍会正常提示。
 * 获取失败（离线 / 非 2xx）返回空串，调用方退化为只按冷却时间判断。
 */
async function fetchSwFingerprint(): Promise<string> {
  try {
    const res = await fetch('/sw.js', { cache: 'no-store' })
    if (!res.ok) return ''
    const text = await res.text()
    let hash = 0x811c9dc5
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(36)
  } catch {
    return ''
  }
}

/**
 * 当通过自签 / 不受信任证书的 HTTPS 访问时，浏览器会抛出
 * "An SSL certificate error occurred when fetching the script."
 * 这类错误属于 SecurityError，无法被 JS 完全屏蔽，但我们可以：
 * 1) 仅在安全上下文尝试注册；
 * 2) 失败后给出明确指引，并在本会话内不再重试，避免反复刷屏。
 */
function isSslOrSecurityError(err: unknown): boolean {
  if (!err) return false
  const name = (err as { name?: string }).name ?? ''
  const message = (err as { message?: string }).message ?? ''
  return name === 'SecurityError' || /SSL|certificate|insecure/i.test(message)
}

/**
 * 监听 Service Worker 更新并提示用户确认刷新。
 *
 * 更新模型（用户确认式）：
 *  - sw.js 不再自动 skipWaiting；新版本 SW 安装后进入 waiting 态；
 *  - 检测到 waiting 即回调 onUpdate(applyUpdate)，由用户确认后调用 applyUpdate()
 *    向 waiting worker 发送 SKIP_WAITING；
 *  - 新 SW 接管（controllerchange）后刷新页面加载新版本；
 *  - 首次安装（无 controller）直接激活，不打扰用户也不触发刷新。
 *
 * 防重复提示：
 *  - 同一等待 worker 只提示一次（register 的 waiting 分支与 updatefound 分支不重复弹）；
 *  - 提示流程进行中忽略新的触发，避免把正在显示的确认框顶掉；
 *  - 用户选择「稍后」（onUpdate 返回 false）后按版本指纹记录 24 小时冷却，
 *    刷新 / 重开首页不再反复弹出；部署新版本后冷却自动失效。
 *  - 嵌入态（iframe / `?embed=1`）不弹确认框，避免宿主页上多个实例各弹一次；
 *    但 SW 注册不跳过，模型缓存与离线壳照常工作。
 *
 * @param onUpdate 检测到新版本就绪时的回调，参数为激活更新的函数；
 *   返回 `false` 表示用户选择稍后 / 关闭（记为冷却），返回 true 或不返回值视为已确认。
 * @returns 卸载函数：移除监听并触发一次 update 检查
 */
export function setupPwaUpdatePrompt(
  onUpdate?: ((applyUpdate: () => void) => boolean | void | Promise<boolean | void>) | null,
) {
  if (shouldSkipServiceWorker()) return () => {}

  let refreshing = false
  /** 仅在用户确认更新后才于 controllerchange 时刷新；首次安装激活不刷新 */
  let reloadOnControllerChange = false
  const onControllerChange = () => {
    if (refreshing || !reloadOnControllerChange) return
    refreshing = true
    window.location.reload()
  }
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

  let registration: ServiceWorkerRegistration | undefined
  /** 已经提示过（或正在提示）的等待 worker，避免重复触发确认框 */
  let promptedWorker: ServiceWorker | null = null
  /** 提示流程进行中（含读取版本指纹与等待用户选择） */
  let prompting = false

  const postSkipWaiting = (worker?: ServiceWorker | null) => {
    worker?.postMessage({ type: 'SKIP_WAITING' })
  }

  /** 同一版本是否仍在「稍后」冷却期内 */
  const isSnoozed = async (): Promise<{ snoozed: boolean; version: string }> => {
    const version = await fetchSwFingerprint()
    const record = readSnooze()
    if (!record || record.until <= Date.now()) return { snoozed: false, version }
    // 拿不到指纹时保守按冷却时间处理；指纹变化说明部署了新版本，正常提示
    const sameVersion = !version || !record.version || record.version === version
    return { snoozed: sameVersion, version }
  }

  const promptUpdate = (worker: ServiceWorker | null | undefined) => {
    if (!onUpdate || !worker || prompting || promptedWorker === worker) return
    // 嵌入态（iframe 舞台 / 预览 / HA 仪表盘）：不打扰宿主页面
    if (isEmbeddedContext()) return
    prompting = true
    promptedWorker = worker
    void (async () => {
      try {
        const { snoozed, version } = await isSnoozed()
        if (snoozed) return
        let applied = false
        const applyUpdate = () => {
          applied = true
          reloadOnControllerChange = true
          // 优先用当前 registration 最新的 waiting worker：
          // 提示期间若又部署了更新版本，旧 worker 已 redundant，向它发消息不会生效
          postSkipWaiting(registration?.waiting || worker)
        }
        const result = await onUpdate(applyUpdate)
        // 未应用且明确返回 false：用户点了「稍后」或关闭，记录冷却避免反复弹窗
        if (!applied && result === false) writeSnooze(version)
      } catch {
        // 提示流程失败不影响应用主流程
      } finally {
        prompting = false
      }
    })()
  }

  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      registration = reg
      if (reg.waiting) {
        if (!navigator.serviceWorker.controller) postSkipWaiting(reg.waiting)
        else promptUpdate(reg.waiting)
      }
      // 每次 register() 都拿到**新的** registration / worker 对象，监听随对象成为垃圾，
      // 不会跨版本累积；控制器换代的监听（controllerchange）已在上面的清理函数里摘除。
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing
        if (!worker) return
        worker.addEventListener('statechange', () => {
          if (worker.state !== 'installed') return
          if (!navigator.serviceWorker.controller) postSkipWaiting(worker)
          else promptUpdate(worker)
        })
      })
    })
    .catch((err: unknown) => {
      if (isSslOrSecurityError(err)) {
        markServiceWorkerSkipped()
        if (import.meta.env.DEV) {
          console.warn(
            '[HomeOS] Service Worker 注册失败:当前 HTTPS 证书不受信任,离线/更新功能已禁用.' +
              '请在本设备信任 Caddy 内置根 CA(/data/caddy/pki/authorities/local/root.crt),' +
              '或改用 localhost / 受信任证书访问.',
          )
        }
      }
      // 其它错误静默忽略，PWA 功能缺失不影响应用主流程
    })

  return () => {
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    registration?.update?.()
  }
}
