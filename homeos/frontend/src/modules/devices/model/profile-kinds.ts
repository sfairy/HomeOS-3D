/** 把后端设备画像（`/api/v1/device-profiles`）的分类结论投影到 3D 面板的同步缓存。 */

import { listDeviceProfiles } from '@/modules/devices/api/device'
import { replaceDeviceProfileKinds, resetDeviceProfileKinds } from '@/modules/devices/model/profile-kind-cache'

let loaded = false
let inFlight: Promise<number> | null = null

/** 拉取画像并整体替换投影。失败时静默返回 0：面板会退回空调面板兜底，设置页仍可手动确认。 */
export function hydrateDeviceProfileKinds(force = false): Promise<number> {
  if (!force && loaded) return Promise.resolve(0)
  if (inFlight) return inFlight
  // 未登录时（例如首装注册页、登录页）这个后台预热请求必然 401：必须显式跳过全局401 跳登录，否则会把正在填写的注册页直接弹回 /login。
  inFlight = listDeviceProfiles({}, { skipAuthRedirect: true })
    .then(({ data }) => {
      const items = Array.isArray(data?.items) ? data.items : []
      replaceDeviceProfileKinds(items)
      loaded = true
      return items.length
    })
    .catch(() => 0)
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/** 登出 / 换账号：清空投影，避免上个会话的分类结论泄漏给下一个用户。 */
export function forgetDeviceProfileKinds(): void {
  loaded = false
  inFlight = null
  resetDeviceProfileKinds()
}
