/** 锚点滚动：把 sticky 顶栏占的高度让出来。 */

/** 目标元素自己声明的 `scroll-margin-top`。 */
export function hashScrollOffset(target: Element): number {
  return Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
}

/** 滚动到当前 hash 对应的区块。供「异步内容撑开布局之后需要重新对齐」的场景调用（例如首页服务状态条晚于路由渲染）。 */
export function scrollToHash(hash: string, behavior: ScrollBehavior = "smooth"): boolean {
  if (!hash) return false;
  const target = document.querySelector(hash);
  if (!target) return false;
  const top = target.getBoundingClientRect().top + window.scrollY - hashScrollOffset(target);
  window.scrollTo({ top, behavior });
  return true;
}
