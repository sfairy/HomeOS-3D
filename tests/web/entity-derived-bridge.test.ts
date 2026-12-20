import { describe, expect, it } from "vitest";
import { applyDerivedSnapshot, projectDerivedEntities } from "../../homeos/frontend/src/workers/entity-derived-bridge";
import { projectDerivedEntity } from "../../homeos/frontend/src/domain/entity/derived";
import { createDerivedIndexEngine } from "../../homeos/frontend/src/workers/entity-derived-core";
import type { DerivedSnapshotTargets, HaEntityState } from "../../homeos/frontend/src/kernel/entity";

function entity(state: string, attributes: Record<string, unknown> = {}): HaEntityState {
  return { entity_id: "light.a", state, last_changed: "2026-01-01T00:00:00Z", attributes: attributes as HaEntityState["attributes"] };
}

function targets(): DerivedSnapshotTargets {
  const ref = () => ({ value: 0 }) as unknown as DerivedSnapshotTargets["onlineCount"];
  return {
    onlineCount: ref(),
    lightCount: ref(),
    climateCount: ref(),
    sensorIndex: new Map(),
    domainCounts: new Map(),
    domainEntityIndex: new Map(),
    batteryDevices: [],
    offlineDevices: [],
  };
}

describe("entity-derived bridge projection", () => {
  it("drops unrelated attributes before crossing to the worker", () => {
    const projected = projectDerivedEntity(entity("on", { friendly_name: "灯", huge: "x".repeat(64) }));
    expect(projected?.attributes?.friendly_name).toBe("灯");
    expect(projected?.attributes?.huge).toBeUndefined();
  });

  it("applies snapshots into shared targets", () => {
    const rebuilt = createDerivedIndexEngine().rebuildDerivedSnapshot(projectDerivedEntities({ "light.a": entity("on") }));
    const into = targets();
    applyDerivedSnapshot(rebuilt.snapshot, into);
    expect(into.domainEntityIndex.get("light")?.has("light.a")).toBe(true);
  });
});
