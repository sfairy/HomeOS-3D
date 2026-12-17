/** 全量恢复成功后的导航锁。恢复成功的那一刻，当前页面的会话与授权都已失效：设置页上仍在跑的后台请求会陆续撞上401 / 授权失效，各自触发「去登录页（带 redirect 回设置页）」或「去激活页」。 */
let locked = false

/** 恢复成功后立即上锁；页面随后整页跳走，锁随文档一起销毁，无需解锁。 */
export function lockNavigationAfterRestore(): void {
  locked = true
}

/** 是否处于恢复后的跳转窗口（为 true 时自动跳转应直接放弃）。 */
export function isNavigationLockedAfterRestore(): boolean {
  return locked
}
