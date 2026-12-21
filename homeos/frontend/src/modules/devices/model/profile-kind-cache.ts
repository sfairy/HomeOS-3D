/** 设备画像 kind 的只读投影缓存（`entityId → kind`）。读不到时返回空串，由调用方决定兜底；这里不做任何默认值推断。 */

const kindByEntityId = new Map<string, string>()

/** 整体替换投影（后端返回一页画像时调用，不要逐条 merge 造成残留）。 */
export function replaceDeviceProfileKinds(entries: ReadonlyArray<{ entityId?: unknown; kind?: unknown }>): void {
  kindByEntityId.clear()
  for (const entry of entries) {
    const entityId = typeof entry?.entityId === 'string' ? entry.entityId.trim() : ''
    const kind = typeof entry?.kind === 'string' ? entry.kind.trim() : ''
    if (entityId && kind) kindByEntityId.set(entityId, kind)
  }
}

/** 读取某实体的 kind；未投影 / 空实体 id 返回空串。 */
export function deviceProfileKind(entityId: unknown): string {
  return typeof entityId === 'string' && entityId ? (kindByEntityId.get(entityId) ?? '') : ''
}

/** 登出 / 换账号时清空，避免把上一个会话的分类结论带给下一个用户。 */
export function resetDeviceProfileKinds(): void {
  kindByEntityId.clear()
}
