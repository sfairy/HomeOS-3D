/** 首帧后的空闲调度：画像补全、控制弹窗预取（从 main.ts 移出，语义不变）。 */

import { useAuthStore } from '@/modules/auth/model/store'

/** 入户认证路由：已认证前不调度画像补全与设备控制弹窗预取。 */
const AUTH_ENTRY_ROUTE_NAMES = new Set(['login', 'register', 'reset-password', 'activation', 'license-recovery'])

interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

export function scheduleIdleTask(task: () => void, timeout: number): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(
      () => {
        if (typeof document === 'undefined' || document.hidden) return
        task()
      },
      { timeout },
    )
  } else {
    setTimeout(
      () => {
        if (typeof document === 'undefined' || document.hidden) return
        task()
      },
      Math.min(timeout, 1500),
    )
  }
}

/** 按网络/设备/生效性能档位决定空闲预取范围；墙屏（整屏展示）仍保留首点控制弹窗的预热收益。 */
export function resolveIdlePrefetchBudget(): { controls: boolean; secondary: boolean } {
  if (typeof navigator === 'undefined') return { controls: false, secondary: false }
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike
    deviceMemory?: number
  }
  const connection = nav.connection
  if (connection?.saveData === true) return { controls: false, secondary: false }
  const effectiveType = String(connection?.effectiveType || '')
  if (effectiveType === 'slow-2g' || effectiveType === '2g') {
    return { controls: false, secondary: false }
  }
  const deviceMemory = Number(nav.deviceMemory)
  const lowMemory = Number.isFinite(deviceMemory) && deviceMemory > 0 && deviceMemory < 4
  const cores = Number(nav.hardwareConcurrency)
  const lowCores = Number.isFinite(cores) && cores > 0 && cores < 4
  if (effectiveType === '3g' || lowMemory || lowCores) {
    return { controls: true, secondary: false }
  }
  return { controls: true, secondary: true }
}

let profileKindsHydrationScheduled = false
let postBootPrefetchScheduled = false

/** 画像补全移到首帧后的空闲任务执行一次，避免与首屏资源争抢请求和主线程。 */
function scheduleDeviceProfileHydrationOnce(): void {
  if (profileKindsHydrationScheduled) return
  profileKindsHydrationScheduled = true
  scheduleIdleTask(() => {
    void import('@/modules/devices/model/profile-kinds').then(({ hydrateDeviceProfileKinds }) =>
      hydrateDeviceProfileKinds(),
    )
  }, 4000)
}

/** 首个已认证非入户页面渲染完成后的空闲预取：控制弹窗优先，媒体/门铃弹窗按资源预算延后。 */
function schedulePostBootPrefetch(): void {
  const budget = resolveIdlePrefetchBudget()
  if (!budget.controls && !budget.secondary) return
  scheduleIdleTask(() => {
    if (budget.controls) {
      // 首点设备控制是墙屏核心交互，预取 popups 组 chunk，避免首点 150–600ms 现场加载
      void import('@/modules/entities/components/popups/LightControlPopup.vue')
      void import('@/modules/entities/components/popups/ClimateControlPopup.vue')
      void import('@/modules/entities/components/popups/CoverControlPopup.vue')
    }
    if (budget.secondary) {
      scheduleIdleTask(() => {
        void import('@/modules/media/components/PlayerModal.vue')
        void import('@/modules/devices/components/DoorbellAlertModal.vue')
        // 路由 chunk 不做空闲无条件预下载：页面 chunk 会连带加载各自 CSS 并常驻内存，
        // 且设置 / 通知等页受管理员与功能码门禁限制、整屏展示路由也用不到，按需加载更省内存。
      }, 5000)
    }
  }, 3000)
}

export function schedulePostBootIdleTasks(toName: string | undefined): void {
  if (postBootPrefetchScheduled) return
  if (typeof document === 'undefined' || document.hidden) return
  if (!useAuthStore().isAuthenticated) return
  const routeName = String(toName ?? '')
  if (AUTH_ENTRY_ROUTE_NAMES.has(routeName)) return
  postBootPrefetchScheduled = true
  scheduleDeviceProfileHydrationOnce()
  schedulePostBootPrefetch()
}
