import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForDeferredStyles } from "../../homeos-store/frontend/src/shared/styles-ready";

function installDom(attribute: string | null) {
  const listeners = new Map<string, Set<() => void>>();
  const document = {
    documentElement: { getAttribute: (name: string) => (name === "data-styles-timeout-ms" ? attribute : null) },
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    },
  };
  const window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("requestAnimationFrame", undefined);
  return { listeners };
}

describe("store styles ready timeout", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses server-injected data-styles-timeout-ms instead of hardcoded timeout", async () => {
    vi.useFakeTimers();
    const { listeners } = installDom("12000");
    let settled = false;
    const pending = waitForDeferredStyles().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(settled).toBe(true);
    expect(listeners.get("hos:styles-ready")?.size ?? 0).toBe(0);
  });

  it("falls back to default timeout when attribute is absent", async () => {
    vi.useFakeTimers();
    installDom(null);
    let settled = false;
    const pending = waitForDeferredStyles().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await pending;
    expect(settled).toBe(true);
  });
});
