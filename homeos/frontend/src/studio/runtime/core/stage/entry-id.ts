/** 舞台条目 id ↔ 文档 id：**全仓唯一的换算定义处**。所以方向反过来：**给条目补一个权威的`documentId`，内部继续用 `id`，边界一律只读 `documentId`**。 */

/** 取文档 id（裸 id）。 */
export function documentIdOf(entryOrId: any): string {
  if (typeof entryOrId === 'string') return entryOrId
  if (!entryOrId || typeof entryOrId !== 'object') return ''
  const declaredDocumentId = typeof entryOrId.documentId === 'string' ? entryOrId.documentId : ''
  if (declaredDocumentId) return declaredDocumentId
  const entryId = typeof entryOrId.id === 'string' ? entryOrId.id : '',
    deviceKind = typeof entryOrId.deviceKind === 'string' ? entryOrId.deviceKind : ''
  if (!entryId || !deviceKind) return entryId
  const prefix = deviceKind + ':'
  if (!entryId.startsWith(prefix)) return entryId
  const bareId = entryId.slice(prefix.length)
  return bareId && !bareId.includes(':') ? bareId : entryId
}

/** 收集器给条目加舞台前缀时的配套写法：`id` 变成定位键，`documentId` 记下原始裸 id。手写 `{ ...entry, id: kind + ':' + entry.id }` 会让下游无从得知原始 id，只能靠切字符串反推（`documentIdOf` 的兜底路径）—— 新增收集器请一律走这里。 */
export function withStagePrefix(entry: any, prefix: string) {
  const rawId = typeof entry?.id === 'string' ? entry.id : ''
  if (!rawId) return entry
  const prefixedId = prefix ? prefix + rawId : rawId
  return {
    ...entry,
    id: prefixedId,
    documentId: typeof entry?.documentId === 'string' && entry.documentId ? entry.documentId : rawId,
  }
}

export function entryMatchesId(entry: any, lookupId: any): boolean {
  if (!entry || typeof lookupId !== 'string' || !lookupId) return false
  if (entry.id === lookupId) return true
  if (entry.documentId === lookupId) return true
  // `entryId`：组合成员的宿主条目 id（`expandGroupMembers` 写入），旧逻辑比对过，保留。
  if (entry.entryId === lookupId) return true
  const deviceKind = typeof entry.deviceKind === 'string' ? entry.deviceKind : ''
  return !!deviceKind && typeof entry.id === 'string' && entry.id === deviceKind + ':' + lookupId
}

/** 已经报过警的越界字段（`type.field`）。用 `warn` 而不是 `throw`：线上也会走到这条路径，旧缓存里的运行时不该因为一条诊断而白屏；但开发时它必须足够吵，让「新加了一个出口忘了换算」当场暴露，而不是变成又一个静默 403。 */
const reportedLeaks = new Set<string>()

/** 文档 id 里**合法**带冒号的前缀。不在表里的冒号一律视为舞台定位键泄漏。 */
const COMPOSITE_DOCUMENT_ID_PREFIXES = ['curtain-group:', 'vacuum-room:']

const isCompositeDocumentId = (candidate: string) =>
  COMPOSITE_DOCUMENT_ID_PREFIXES.some((prefix) => candidate.startsWith(prefix))

/** 跨边界消息的诊断：把舞台定位键当文档 id 发出去时告警。 */
export function warnIfStageLocatorLeaks(hostMessage: any): void {
  const messageType = hostMessage?.type
  const suspects: Array<[string, unknown]> = []
  if (messageType === 'control') suspects.push(['bindingId', hostMessage?.command?.bindingId])
  if (messageType === 'edit' && ['select', 'position'].includes(hostMessage?.action))
    suspects.push(['id', hostMessage?.id])
  for (const [fieldName, fieldValue] of suspects) {
    if (typeof fieldValue !== 'string' || !fieldValue.includes(':') || isCompositeDocumentId(fieldValue)) continue
    const reportKey = messageType + '.' + fieldName
    if (reportedLeaks.has(reportKey)) continue
    reportedLeaks.add(reportKey)
    console.warn(
      `[i3d] ${reportKey} 收到了舞台定位键（含 ":"）：${fieldValue}。` +
        '跨边界必须发文档裸 id，请用 documentIdOf(entry) 换算（见 runtime/core/stage/entry-id.ts）。',
    )
  }
}

/** 仅测试 / 调试用：清空告警去重表。 */
