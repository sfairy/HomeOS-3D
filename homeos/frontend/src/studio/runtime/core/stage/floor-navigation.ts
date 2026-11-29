export type RuntimeFloorEntry = { id: string }

export function resolveRuntimeFloor(
  floors: readonly RuntimeFloorEntry[] | null | undefined,
  floorSelection: string | null | undefined,
): string | undefined {
  const list = floors || []
  if (floorSelection === 'all' && list.length > 1) return 'all'
  if (floorSelection && list.some((floor) => floor.id === floorSelection)) return floorSelection
  return list[0]?.id
}
