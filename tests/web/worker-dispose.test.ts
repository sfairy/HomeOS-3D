import { afterEach, describe, expect, it, vi } from "vitest";
import { disposeIngestWorker, normalizeWsBatchChanges } from "../../homeos/frontend/src/workers/entity-ws-ingest-bridge";

class FakeWorker {
  static instances: FakeWorker[] = [];
  terminated = false;
  listeners = new Map<string, Set<(event: unknown) => void>>();
  constructor(..._args: unknown[]) {
    FakeWorker.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.get(type)?.delete(listener);
  }
  postMessage() {
    /* never resolve: exercises dispose rejecting in-flight work */
  }
  terminate() {
    this.terminated = true;
  }
}

describe("ingest worker dispose", () => {
  afterEach(() => {
    disposeIngestWorker();
    vi.unstubAllGlobals();
    FakeWorker.instances = [];
  });

  it("rejects in-flight work, terminates worker and falls back to sync", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const entities = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [
        `light.${index}`,
        { entity_id: `light.${index}`, state: "off", last_changed: "2026-01-01T00:00:00Z", attributes: {} },
      ]),
    ) as Record<string, never>;
    const changes = Array.from({ length: 30 }, (_, index) => ({
      _delta: true,
      entity_id: `light.${index}`,
      old_state: "off",
      new_state: "on",
      attributes: {},
    })) as never[];
    const pending = normalizeWsBatchChanges(changes, entities);
    await Promise.resolve();
    expect(FakeWorker.instances.length).toBe(1);
    disposeIngestWorker();
    const result = await pending;
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(result.length).toBe(30);
  });
});
