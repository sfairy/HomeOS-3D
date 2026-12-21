/**
 * @file api-error-codes.ts
 * @module @/shared/constants/api-error-codes
 * @description 后端稳定 `apiErrorCode` 的前端常量表（studio3d / interaction3d / 显示图片 / HA）。
 *
 * 为什么要有这张表：后端把「中文文案」本地化后，`apiErrorCode` 是唯一稳定的判定依据
 * （见 `homeos/backend/api/platform/http/errors.py` 的 `API_ERROR` 码表）。前端若用
 * `message.includes('…')` 判定，改一句文案就换一次接口语义。这里集中列出本仓库会消费的码，
 * 供 `switch` / 映射使用。
 *
 * 收录范围：只收「前端需要按码分支」的码。仅用于展示的文案仍走后端 `message`。
 */

/** studio3d 装饰模型库 / 柔光范围 / 绑定冲突。 */

/** interaction3d 配置诊断。 */

/** 显示图片按需缩放。 */

/** HA 连接身份切换（换 HA 后旧画面/旧操作必须失效）。 */
export const HA_ERROR_CODES = {
  /** 请求携带的 `expectedHaSource` 与当前连接不一致。 */
  sourceChanged: 'HA_SOURCE_CHANGED',
} as const

/** 全部错误码的联合类型（便于穷举式映射）。 */

/** 从任意错误对象里安全读取 `apiErrorCode`（Axios / fetch 两种形状都覆盖）。 */
export function readApiErrorCode(error: unknown): string | null {
  const code = (error as { response?: { data?: { apiErrorCode?: unknown } } })?.response?.data?.apiErrorCode
  return typeof code === 'string' && code ? code : null
}
