/**
 * 页面可见时才运行的周期计时器。
 *
 * 标签页隐藏时浏览器仍会按节拍唤醒 `setInterval`，但此刻倒计时/状态文本没人看；
 * 停下计时器、恢复可见时立刻补跑一次，既省电也保证回到页面时显示的是最新状态。
 */
export interface VisibilityInterval {
  start(): void;
  stop(): void;
  readonly running: boolean;
}

export function createVisibilityInterval(
  callback: () => void,
  intervalMs = 1000,
  { runOnResume = true }: { runOnResume?: boolean } = {},
): VisibilityInterval {
  let handle: number | undefined;
  let active = false;

  const clear = () => {
    if (handle === undefined) return;
    window.clearInterval(handle);
    handle = undefined;
  };

  const sync = () => {
    if (!active) return;
    if (document.hidden) {
      clear();
      return;
    }
    if (handle === undefined) handle = window.setInterval(callback, intervalMs);
  };

  const handleVisibilityChange = () => {
    if (!active) return;
    if (!document.hidden) {
      sync();
      if (runOnResume) callback();
    } else {
      clear();
    }
  };

  return {
    start() {
      if (active) return;
      active = true;
      document.addEventListener("visibilitychange", handleVisibilityChange);
      sync();
      if (!document.hidden && runOnResume) callback();
    },
    stop() {
      if (!active) return;
      active = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clear();
    },
    get running() {
      return active;
    },
  };
}
