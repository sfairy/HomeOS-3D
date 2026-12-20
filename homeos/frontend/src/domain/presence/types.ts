/** 在家状态领域类型（叶子类型模块，避免 composable 与数据加载互引）。 */

/**
 * 在家状态成员信息
 */
export interface PresenceHomeMember {
  /** 成员唯一标识 */
  id: string
  /** 成员显示名称 */
  name: string
  /** 数据来源（如 device_tracker / bluetooth 等） */
  source: string
  /** 是否在家 */
  atHome: boolean
  /** 最后一次检测到的时间戳（ISO 字符串） */
  lastSeen: string
}
