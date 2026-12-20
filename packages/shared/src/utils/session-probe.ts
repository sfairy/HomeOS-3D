/** 首屏「要不要打一发 `/auth/me`」的判定。 */

/**
 * 判定是否要发会话探针。`unknown` 必须探：Vite 开发索引不经过 page_shell 渲染，没有 data-auth 属性，
 * 若按「不认识就不探」处理，硬刷新 `/user/referrals` 会在 StoreLayout 里读到 `session.account === null`，
 * 被误判为未登录并踢回登录页 —— 而会话 cookie 其实是好的。
 */
export function shouldProbeSession(serverAuth: string): boolean {
  return serverAuth !== 'guest'
}
