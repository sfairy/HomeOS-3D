/** 异步竞态守卫：把「在途响应回来时，这次请求还算不算数」变成可测的纯判定。商店前端有两处典型竞态，各写一份守卫只能靠手点浏览器才会发现回归。 */

interface RequestGuard {
  /** 开始一次请求并拿到它的令牌；响应回来时用 :meth:`isCurrent` 判断是否仍有效。 */
  begin(): number;
  /** 作废当前所有在途请求（弹窗关闭 / 换单 / 输入变了）。 */
  invalidate(): void;
  /** 这份响应是否仍属于当前这次请求。 */
  isCurrent(token: number): boolean;
}

/** 「显式作废」型守卫：令牌在开始请求时取得，只有调用 :meth:`invalidate` 才会换代。适合「同一代里可能有多次请求并发」的场景（轮询：定时器与倒计时都会发查询，它们同属一次支付会话，弹窗一关就整代作废）。 */
export function createEpochGuard(): RequestGuard {
  let epoch = 0;
  return {
    begin: () => epoch,
    invalidate: () => {
      epoch += 1;
    },
    isCurrent: (token) => token === epoch,
  };
}

export function createLatestGuard(): RequestGuard {
  const epochs = createEpochGuard();
  return {
    begin: () => {
      epochs.invalidate();
      return epochs.begin();
    },
    invalidate: () => epochs.invalidate(),
    isCurrent: (token) => epochs.isCurrent(token),
  };
}
