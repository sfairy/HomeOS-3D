/** 空调/出风口与浴霸共用 `airConditioners`，列表归属看模型 `type`，不看条目上的 `climateType`。 */

export type ClimateCollectionKind = 'climate' | 'bath-heater'

export function isClimateCollectionKind(kind: string): kind is ClimateCollectionKind {
  return kind === 'climate' || kind === 'bath-heater'
}

export function climateKindForModel(model: { type?: unknown } | null | undefined): ClimateCollectionKind {
  return model?.type === 'bath-heater' ? 'bath-heater' : 'climate'
}

export function modelBelongsToClimateKind(model: { type?: unknown } | null | undefined, kind: string): boolean {
  return !isClimateCollectionKind(kind) || climateKindForModel(model) === kind
}

export function filterClimateModels<T>(models: readonly T[] | null | undefined, kind: string): T[] {
  const list = Array.isArray(models) ? [...models] : []
  return isClimateCollectionKind(kind)
    ? list.filter((model) => modelBelongsToClimateKind(model as { type?: unknown }, kind))
    : list
}

interface ClimateFloorRecord {
  id?: unknown
  airConditioners?: ReadonlyArray<{ id?: unknown; type?: unknown }> | null
}

interface ClimateBindingRecord {
  floorId?: unknown
  modelId?: unknown
}

export function climateKindForBinding(
  binding: ClimateBindingRecord | null | undefined,
  floors: ReadonlyArray<ClimateFloorRecord> | null | undefined,
): ClimateCollectionKind {
  const floor = (floors || []).find((floorRecord) => floorRecord.id === binding?.floorId)
  const model = (floor?.airConditioners || []).find((modelRecord) => modelRecord.id === binding?.modelId)
  return climateKindForModel(model)
}

export function bindingBelongsToClimateKind(
  binding: ClimateBindingRecord | null | undefined,
  kind: string,
  floors: ReadonlyArray<ClimateFloorRecord> | null | undefined,
): boolean {
  return !isClimateCollectionKind(kind) || climateKindForBinding(binding, floors) === kind
}

export function filterClimateBindings<T>(
  bindings: readonly T[] | null | undefined,
  kind: string,
  floors: ReadonlyArray<ClimateFloorRecord> | null | undefined,
): T[] {
  const list = Array.isArray(bindings) ? [...bindings] : []
  return isClimateCollectionKind(kind)
    ? list.filter((binding) => bindingBelongsToClimateKind(binding as ClimateBindingRecord, kind, floors))
    : list
}
