/** HomeOS 认证载荷类型。 */

/** 账号角色：与后端 `users.role` 同名同值。 */
type AuthRole = 'ADMIN' | 'MEMBER'

/** 认证用户载荷（``id`` / ``username`` / ``role``）。 */
export interface AuthUserPayload {
  id?: string // 用户标识
  username?: string // 登录用户名
  role?: AuthRole | string // 账号角色；缺省按 ADMIN 处理（老接口 / 老缓存）
  displayName?: string | null // 显示名；空时前端回退 username
  /** 头像预设（sun / moon / leaf / mountain / house / cat / custom） */
  avatarPreset?: string | null
  /** 自定义头像（JPEG data URI）；只有 avatarPreset === 'custom' 时下发 */
  avatarImage?: string | null
  restrictions?: string[] // 实体访问白名单（当前恒为空，仍参与快照权限指纹）
}
