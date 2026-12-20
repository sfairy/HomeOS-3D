/** 认证状态管理 Store（homeos-3d 会话模型） */
import {
  readLocalStorage,
  readLocalStorageJson,
  removeLocalStorage,
  writeLocalStorage,
  writeLocalStorageJson,
} from '@/kernel/core/local-storage'

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { disposeDerivedWorker } from '@/workers/entity-derived-bridge'
import { disposeIngestWorker } from '@/workers/entity-ws-ingest-bridge'
import {
  changePassword as apiChangePassword,
  getMe,
  getSetupStatus as apiGetSetupStatus,
  login as apiLogin,
  logout as apiLogout,
  register as apiRegister,
  resetPassword as apiResetPassword,
  sendVerificationCode as apiSendVerificationCode,
} from '@/domain/api/auth'
import type {
  PasswordChangePayload,
  PasswordResetPayload,
  RegisterPayload,
  VerificationPurpose,
} from '@/domain/api/auth'
import { getConfigSection, onConfigChange } from '@/kernel/config/frontend-config.store'
import { isEntityAllowed as checkEntityAllowed } from '@homeos/shared/entity'
import { notifyAuthChanged, notifyAuthReset } from '@/kernel/bridge/store-bridge'
import { bumpAuthGeneration, getAuthGeneration } from '@/kernel/http/index'
import { readServerAuthHint, shouldProbeSession } from '@/kernel/auth'
import { setLicenseFeatureAccess } from '@/domain/license/license'
import { logger } from '@/kernel/core/logger'
import { schedulePoll } from '@/kernel/core/poll-scheduler'
import type { AuthUserPayload } from '@/kernel/auth-payload'

/**
 * 从 localStorage 读取当前用户的实体访问限制列表
 * @returns 限制实体 ID 数组；读取失败时返回空数组，避免阻塞登录流程
 */
function loadRestrictions(): string[] {
  return readLocalStorageJson<string[]>('auth_restrictions', [])
}

/**
 * 认证 Store：管理登录用户、会话与实体访问权限
 *
 * 状态域：user / restrictions / isAuthenticated
 * 通过 setup 语法保持响应式 ref，所有动作均同步 localStorage 以支持刷新恢复。
 */
export const useAuthStore = defineStore('auth', () => {
  const user = ref<string | null>(readLocalStorage('auth_user') || null)
  const restrictions = ref<string[]>(loadRestrictions())
  const isAuthenticated = ref(false)
  /**
   * 账号角色：单账号部署下恒为 ADMIN。只暴露给需要「仅管理员」判定的入口
   * （如设置页的系统级面板），**本轮不据此隐藏任何现有面板** —— 没有成员时隐藏
   * 只会让唯一的管理员把自己锁在外面。
   */
  const role = ref<string>('ADMIN')
  /** 是否管理员；角色缺省（老接口 / 老缓存）按 ADMIN 处理，避免误把管理员降权。 */
  const isOwner = computed(() => String(role.value || 'ADMIN').toUpperCase() === 'ADMIN')

  /**
   * 设置当前登录用户并同步到 localStorage
   * @param username - 用户名；传 null 表示登出，会清空所有认证相关 localStorage
   */
  function setUser(username: string | null): void {
    user.value = username
    if (username) {
      writeLocalStorage('auth_user', username)
    } else {
      removeLocalStorage('auth_user')
      removeLocalStorage('auth_restrictions')
      restrictions.value = []
      role.value = 'ADMIN'
    }
  }

  /**
   * 设置实体访问限制列表
   * @param list - 实体 ID 数组；非数组时回退为空数组
   */
  function setRestrictions(list: string[]): void {
    restrictions.value = Array.isArray(list) ? list : []
    writeLocalStorageJson('auth_restrictions', restrictions.value)
  }

  /**
   * 返回当前访问上下文（限制列表），供 shared 鉴权工具使用
   * @returns 包含 restrictions 的对象
   */
  function accessUser() {
    return { restrictions: restrictions.value }
  }

  /**
   * 判断当前用户是否被允许查看指定实体
   * @param entityId - 实体完整 ID
   * @returns 是否允许查看
   */
  function isEntityAllowed(entityId: string): boolean {
    return checkEntityAllowed(entityId, accessUser())
  }

  /**
   * 从登录 / 身份接口响应同步用户信息到本 store
   * @param data - 后端返回的用户信息；为空时直接返回
   */
  function syncAuthFromResponse(data: AuthUserPayload | null | undefined): void {
    if (!data) return
    if (data.username) setUser(data.username)
    // 角色缺省按 ADMIN：老接口没有该字段，老缓存里也没有 —— 猜成 MEMBER 会把唯一管理员降权。
    role.value = String(data.role || 'ADMIN').toUpperCase()
    if (Array.isArray(data.restrictions)) setRestrictions(data.restrictions)
    // 未携带 restrictions 时重置为默认权限集（空数组）：空集放行全部。
    // 避免上一会话的 restrictions 残留导致 isEntityAllowed 按旧权限放行。
    else setRestrictions([])
  }

  /**
   * 通知实体 store 认证状态已变化，需要重建 WS 订阅
   * 副作用：触发 entities store 的 reconnectForAuthChange
   */
  function reconnectEntitiesAfterAuthChange(): void {
    notifyAuthChanged()
  }

  /**
   * 账号（用户名或注册邮箱）+ 密码登录
   * @param account - 用户名或注册邮箱，二者任填其一
   * @param password - 密码
   * @returns 后端返回的用户信息
   * @throws 当后端接口异常时抛出
   */
  async function login(account: string, password: string): Promise<AuthUserPayload> {
    const res = await apiLogin(account.trim(), password)
    bumpAuthGeneration()
    notifyAuthReset()
    syncAuthFromResponse(res.data)
    isAuthenticated.value = true
    startSessionRefresh()
    reconnectEntitiesAfterAuthChange()
    return res.data
  }

  /**
   * 登出当前用户并清理本地状态
   * 副作用：调用后端 logout 接口、停止会话刷新、清除用户信息。
   * 返回 `false` 表示后端未确认退出，调用方应保留当前会话并提示重试。
   */
  async function logout(): Promise<boolean> {
    try {
      await apiLogout()
    } catch {
      return false
    }
    bumpAuthGeneration()
    setUser(null)
    isAuthenticated.value = false
    stopSessionRefresh()
    // 功能码明细随会话失效：留着会让下一个登录者的导航按上一个账号的授权渲染。
    setLicenseFeatureAccess(null)
    // 派生索引 worker 持有上一账号的实体快照：**必须**在这里终止，
    // 否则登出后它仍在内存里留着旧账号的数据，且下次登录的首次 patch 会带着旧基线。
    disposeDerivedWorker()
    disposeIngestWorker()
    notifyAuthReset()
    // 断开旧用户的实体 WS 订阅并清空实体缓存：
    // reconnectForAuthChange 内部 connect() 在未认证时直接跳过，此处仅执行断开 + 清空
    reconnectEntitiesAfterAuthChange()
    return true
  }

  /**
   * 处理 401 未授权场景：标记未认证并清理用户信息
   * 调用场景：HTTP 拦截器检测到 401 时
   */
  function handleUnauthorized(): void {
    bumpAuthGeneration()
    isAuthenticated.value = false
    setUser(null)
    stopSessionRefresh()
    // 会话失效即清空功能码明细，避免 401 后导航仍按旧授权显隐
    setLicenseFeatureAccess(null)
    // 401 后同样断开实体 WS 并清空实体，避免残留旧用户的连接与订阅；派生 worker 一并终止。
    disposeDerivedWorker()
    disposeIngestWorker()
    notifyAuthReset()
    reconnectEntitiesAfterAuthChange()
  }

  /**
   * 进行中的登录态探测。
   *
   * ``GET /auth/me`` 同时是会话续期端点，并发触发会重复续期、并把 401 重复打进控制台，
   * 因此并发调用共用同一个 Promise（与 api-client 的 CSRF bootstrap 同一思路）。
   */
  let probePromise: Promise<void> | null = null

  /**
   * 探测当前登录态
   *
   * 未登录时的 401 属正常分支：只落 ``isAuthenticated=false``，不触发全局登出流程。
   *
   * **世代校验**：探针与登录 / 登出可能在同一瞬间交错。请求发出时记下 ``authGeneration``，
   * 回来时若世代已变（期间登录成功 / 登出 / 会话被清），这次结论就是过期的，一律丢弃 ——
   * 否则迟到的 401 会把刚建立的会话按回未登录（用户刚输完密码又被踢回登录页），
   * 迟到的 200 又会把刚登出的用户复活。拦截器对 401 有同样的判断，
   * 但它只负责「别跳转」，管不到本 store 的 ``isAuthenticated``。
   */
  async function probeSession(): Promise<void> {
    if (!probePromise) {
      const generation = getAuthGeneration()
      probePromise = getMe({ skipAuthRedirect: true })
        .then((me) => {
          if (generation !== getAuthGeneration()) return
          isAuthenticated.value = true
          syncAuthFromResponse(me.data)
        })
        .catch((e: unknown) => {
          if (generation !== getAuthGeneration()) return
          const status =
            e && typeof e === 'object' && 'response' in e
              ? (e as { response?: { status?: number } }).response?.status
              : undefined
          // 与 refreshSession 对齐：仅认证失败才清会话；网络抖动不能踢回登录页。
          if (status === 401 || status === 403) {
            isAuthenticated.value = false
            setUser(null)
            return
          }
          logger.debug('会话探针失败（非认证错误），沿用当前登录态', e)
        })
        .finally(() => {
          probePromise = null
        })
    }
    return probePromise
  }

  /**
   * 获取系统初始化状态与当前登录态（homeos-3d 语义）
   *
   * ``GET /setup/status`` 只回 ``initialized``；是否已登录用 ``GET /auth/me`` 探测。
   *
   * 未初始化时**不探测**：这台机器上还没有任何账号，任何会话都不可能成立，
   * ``GET /auth/me`` 必然 401，只会凭空在控制台留一条误导性的 Unauthorized。
   *
   * 已初始化但外壳上写着 ``data-auth="guest"``（服务端渲染这一页时请求里根本没有会话
   * Cookie）时同样不探测 —— 同上，那一发 401 没有任何信息量，见
   * `session-probe.util` 的注释。开发态（Vite 索引没有该属性）照旧探测。
   *
   * @returns 系统是否已初始化
   */
  async function getSetupStatus(): Promise<boolean | undefined> {
    const authHint = readServerAuthHint()
    // 外壳确认带着会话 Cookie（`user`）时系统必然已建号：探针与 /setup/status 并行发出，
    // 省掉一轮串行往返。结论仍按原顺序落地 —— 未初始化时探针结果被下面的分支覆盖。
    const earlyProbe = authHint === 'user' ? probeSession() : null
    const res = await apiGetSetupStatus()
    if (res.data.initialized) {
      if (earlyProbe) {
        await earlyProbe
      } else if (shouldProbeSession(authHint)) {
        await probeSession()
      } else {
        isAuthenticated.value = false
        setUser(null)
      }
    } else {
      await earlyProbe
      isAuthenticated.value = false
      setUser(null)
    }
    return res.data.initialized
  }

  async function refreshSession(): Promise<boolean> {
    if (!isAuthenticated.value) return false
    try {
      const res = await getMe({ skipAuthRedirect: true })
      syncAuthFromResponse(res.data)
      return true
    } catch (e: unknown) {
      const status =
        e && typeof e === 'object' && 'response' in e
          ? (e as { response?: { status?: number } }).response?.status
          : undefined
      if (status === 401) {
        // 会话确实失效：走统一登出（清用户态 + 断开 WS + 停保活），由 401 流程负责跳转。
        handleUnauthorized()
        return false
      }
      logger.debug('会话刷新失败（非 401），沿用当前登录态', e)
      return false
    }
  }

  // 会话刷新轮询任务的取消函数（经全局调度器驱动，后台常驻）
  let _refreshCancel: (() => void) | null = null

  /**
   * 计算会话刷新周期（毫秒）
   * @returns sessionRefreshHours * 3600 * 1000；配置无效时回退为 6 小时
   */
  function sessionRefreshMs(): number {
    const h = getConfigSection('frontend')?.sessionRefreshHours
    return (typeof h === 'number' && h > 0 ? h : 6) * 60 * 60 * 1000
  }

  /**
   * 启动会话刷新轮询（若已存在则先取消）
   * @param opts.runImmediately 为 false 时跳过 schedulePoll 的错峰首跑
   *   （调用方已显式 refreshSession 时避免双发竞态）
   */
  function startSessionRefresh(opts?: { runImmediately?: boolean }): void {
    if (_refreshCancel) _refreshCancel()
    const runImmediately = opts?.runImmediately !== false
    // 会话保活属后台常驻服务，页面隐藏时仍需保持（visibilityAware:false）
    _refreshCancel = schedulePoll(
      'auth:session-refresh',
      () => {
        void refreshSession()
      },
      sessionRefreshMs(),
      { visibilityAware: false, runImmediately },
    )
  }

  // 监听 frontend 配置变化：sessionRefreshHours 改动后重启轮询任务。
  // 未登录时不能启动：logout / handleUnauthorized 已停掉轮询，若配置重载（切回标签页）又把它拉起，
  // 会留下一个无意义的 6 小时后台常驻任务持续唤醒调度器。
  onConfigChange((sections?: string[] | null) => {
    if (!isAuthenticated.value) return
    if (!sections || sections.includes('frontend')) {
      startSessionRefresh()
    }
  })

  /** 停止会话刷新轮询任务 */
  function stopSessionRefresh(): void {
    if (_refreshCancel) {
      _refreshCancel()
      _refreshCancel = null
    }
  }

  /**
   * 请求邮箱验证码（商店服务器代发）
   * @param email - 接收验证码的邮箱
   * @param purpose - 用途：首装注册 / 找回本机密码
   * @returns 发码结果（含重发冷却秒数）
   */
  async function sendVerificationCode(email: string, purpose: VerificationPurpose = 'register') {
    const res = await apiSendVerificationCode(email, purpose)
    return res.data
  }

  /**
   * 用注册邮箱验证码重置本机密码
   *
   * 成功后**不**建立会话：服务端会吊销该账号全部会话，用户必须重新登录，
   * 所以这里也不改 ``isAuthenticated``（保持调用前的状态即可）。
   */
  async function resetPassword(payload: PasswordResetPayload) {
    const res = await apiResetPassword(payload)
    return res.data
  }

  /**
   * 已登录状态修改本机密码
   *
   * 服务端在成功响应里轮换了会话 Cookie；这里递增认证世代并重建实体订阅，
   * 让随后发出的请求与新会话对齐（旧令牌已在服务端被清掉）。
   */
  async function changePassword(payload: PasswordChangePayload) {
    const res = await apiChangePassword(payload)
    bumpAuthGeneration()
    syncAuthFromResponse(res.data)
    isAuthenticated.value = true
    reconnectEntitiesAfterAuthChange()
    return res.data
  }

  /**
   * 系统首次初始化向导：注册本机唯一账号
   *
   * 登录字段：账号（用户名或邮箱）+ 密码；首次注册成功后注册入口即关闭。
   *
   * @param payload - 注册请求体（账号 / 邮箱 / 验证码 / 密码 / 确认密码）
   * @returns 后端响应数据
   */
  async function register(payload: RegisterPayload) {
    const res = await apiRegister(payload)
    bumpAuthGeneration()
    notifyAuthReset()
    syncAuthFromResponse(res.data)
    isAuthenticated.value = true
    startSessionRefresh()
    reconnectEntitiesAfterAuthChange()
    return res.data
  }

  return {
    user,
    restrictions,
    isAuthenticated,
    role,
    isOwner,
    login,
    logout,
    getSetupStatus,
    register,
    sendVerificationCode,
    resetPassword,
    changePassword,
    refreshSession,
    startSessionRefresh,
    stopSessionRefresh,
    handleUnauthorized,
    setUser,
    setRestrictions,
    isEntityAllowed,
    accessUser,
  }
})
