#!/usr/bin/env node
/**
 * 商店前端竞态守卫冒烟：直接驱动 `async-guard.ts` 的纯函数，不启浏览器。
 *
 * 覆盖：
 * - `createEpochGuard`：弹窗关闭 / 换单后在途响应必须丢弃
 * - `createLatestGuard`：新输入作废上一次试算响应
 *
 * 用法：`bun homeos-store/frontend/scripts/_store_frontend_race_smoke.mjs`
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const guardModuleUrl = pathToFileURL(path.join(here, "../src/features/storefront/catalog/async-guard.ts")).href;

const { createEpochGuard, createLatestGuard } = await import(guardModuleUrl);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

{
  const guard = createEpochGuard();
  const first = guard.begin();
  const second = guard.begin();
  assert(first === second, "epoch：同代多次 begin 应共享令牌");
  assert(guard.isCurrent(first), "epoch：当前代响应应有效");
  guard.invalidate();
  assert(!guard.isCurrent(first), "epoch：作废后旧令牌必须失效");
  const next = guard.begin();
  assert(next !== first, "epoch：作废后应进入新代");
  assert(guard.isCurrent(next), "epoch：新代令牌应有效");
}

{
  const guard = createLatestGuard();
  const first = guard.begin();
  assert(guard.isCurrent(first), "latest：首次 begin 应有效");
  const second = guard.begin();
  assert(!guard.isCurrent(first), "latest：新 begin 必须作废上一次");
  assert(guard.isCurrent(second), "latest：最新令牌应有效");
  guard.invalidate();
  assert(!guard.isCurrent(second), "latest：显式 invalidate 后也应失效");
}

console.log("store frontend race smoke: ok");
