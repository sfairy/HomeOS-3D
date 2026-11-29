const PREFIX = "[store]";

/**
 * 记一条可降级的失败。
 *
 * 用 `console.warn` 而不是 `console.error`：这些失败都有明确兜底，打进 error 级别只会把
 * 真错误淹掉；但**必须**带上作用域，否则线上只说「Something went wrong」等于没说。
 */
export function reportBestEffort(scope: string, error: unknown): void {
  console.warn(`${PREFIX} ${scope}：失败但可降级，已使用兜底值`, error);
}

/**
 * `.catch()` 适配器：`void catalog.load().catch(logAndIgnore("后台商品目录"))`。
 *
 * 返回 `null`，与「调用方本来就没拿到数据」的取值一致，避免调用方再判一次 undefined。
 */
export function logAndIgnore(scope: string): (error: unknown) => null {
  return (error) => {
    reportBestEffort(scope, error);
    return null;
  };
}

/** 同步代码块的等价物（`localStorage` / `popover` / `history.replaceState` 这类）。 */
export function runBestEffort(scope: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    reportBestEffort(scope, error);
  }
}
