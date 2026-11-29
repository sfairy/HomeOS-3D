/**
 * 舞台条目 id ↔ 文档 id：**全仓唯一的换算定义处**。
 *
 * ## 两个 id 空间
 *
 * | 空间 | 字段 | 形态 | 谁用 |
 * | --- | --- | --- | --- |
 * | 舞台定位键 | `id` | 可能带 `<deviceKind>:` / `curtain-group:` / `vacuum-room:` 前缀 | 舞台内部：标记 DOM、`findBindingById`、聚焦 / 拖动 / 选中态 |
 * | 文档 id | `documentId` | 裸 id（draft 里那一条的 `id`） | 跨边界：后端控制接口的 `bindingId`、配置编辑器的选中项、布局 / 坐标回写 |
 *
 * 前缀**只在舞台内部成立**。把它发出去不会报错，只会静默落空 —— 历史故障：电视开关机
 * 恒定 403「此电源实体未配置到当前电视。」、设备大类里点 3D 标签选不中、拖动位置不保存。
 *
 * ## 为什么不是「把 id 改成裸 id」
 *
 * `id` 同时是标记 DOM key、`focusedItemId`、拖动 / 选中态的比较基准，跨 stage /
 * runtime / 编辑器三个文件族有上百处用法（`'camera:' + x.id`、`'vacuum:' + x.id`、
 * `lock:member:` 这类复合键）。整体倒向裸 id 收益是「少一次剥前缀」，代价是把一个
 * 已稳定运行的交互层整体重排 —— 不划算。所以方向反过来：**给条目补一个权威的
 * `documentId`，内部继续用 `id`，边界一律只读 `documentId`**。
 *
 * 新增一个出口时不要再自己拼 / 切字符串：调用 `documentIdOf` 即可。`postHostMessage`
 * 还会在漏用时告警（见 `warnIfStageLocatorLeaks`）。
 */

/**
 * 取文档 id（裸 id）。
 *
 * 解析顺序：
 * 1. 条目自带的 `documentId`（收集器统一写入，最权威，不需要猜）；
 * 2. 入参是条目且带 `deviceKind` 时，剥掉 `<deviceKind>:` 前缀 —— 仅当剩余部分还是一个
 *    **单段** id。`cover:curtain-group:<id>`、`vacuum-room:<vacuumId>:<shortcutId>`、
 *    `curtain-group:<id>:member:<id>` 这类复合键自带语义，剥了反而认不出来，原样返回；
 * 3. 其余（含字符串入参）原样返回 —— 字符串无法判断属于哪个分类，盲切会切坏裸 id。
 */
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

/**
 * 收集器给条目加舞台前缀时的配套写法：`id` 变成定位键，`documentId` 记下原始裸 id。
 *
 * 手写 `{ ...entry, id: kind + ':' + entry.id }` 会让下游无从得知原始 id，只能靠切字符串
 * 反推（`documentIdOf` 的兜底路径）—— 新增收集器请一律走这里。
 */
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

/**
 * 按 id 找条目时的统一比对：三种写法都认。
 *
 * - `id === lookup`：舞台内部的定位键（标记 DOM / 聚焦 / 拖动都用它）；
 * - `documentId === lookup`：配置编辑器传下来的一律是文档裸 id；
 * - `id === deviceKind + ':' + lookup`：宿主 / 预览只拿到裸 id，而条目已带前缀。
 *
 * 以前这段逻辑在 `stage.ts`（`matchesBindingId`）与 `controls.ts`（选中态同步）各写一份，
 * 两份一字之差就会让「点标签选不中设备」只在某一个分类下复现，所以收成一处。
 */
export function entryMatchesId(entry: any, lookupId: any): boolean {
  if (!entry || typeof lookupId !== 'string' || !lookupId) return false
  if (entry.id === lookupId) return true
  if (entry.documentId === lookupId) return true
  // `entryId`：组合成员的宿主条目 id（`expandGroupMembers` 写入），旧逻辑比对过，保留。
  if (entry.entryId === lookupId) return true
  const deviceKind = typeof entry.deviceKind === 'string' ? entry.deviceKind : ''
  return !!deviceKind && typeof entry.id === 'string' && entry.id === deviceKind + ':' + lookupId
}

/**
 * 已经报过警的越界字段（`type.field`）。去重后只留一次，避免 60fps 帧里刷屏。
 *
 * 用 `warn` 而不是 `throw`：线上也会走到这条路径，旧缓存里的运行时不该因为一条诊断而
 * 白屏；但开发时它必须足够吵，让「新加了一个出口忘了换算」当场暴露，而不是变成又一个
 * 静默 403。
 */
const reportedLeaks = new Set<string>()

/**
 * 文档 id 里**合法**带冒号的前缀。
 *
 * 这两类是复合键，本身就属于 draft 的 id 形态（编辑器也按整串匹配）：
 * - `curtain-group:<id>`：窗帘组（`curtainGroupEntryId`）；
 * - `vacuum-room:<vacuumId>:<shortcutId>`：扫地机快捷按钮。
 *
 * 不在表里的冒号一律视为舞台定位键泄漏。
 */
const COMPOSITE_DOCUMENT_ID_PREFIXES = ['curtain-group:', 'vacuum-room:']

const isCompositeDocumentId = (candidate: string) =>
  COMPOSITE_DOCUMENT_ID_PREFIXES.some((prefix) => candidate.startsWith(prefix))

/**
 * 跨边界消息的诊断：把舞台定位键当文档 id 发出去时告警。
 *
 * 只查两个字段：
 * - `control.command.bindingId`：后端按 `binding.id` 逐字比对，真实值永远是 uuid；
 * - `edit.id`（`action` 为 `select` / `position`）：编辑器按 draft 里的 id 查条目。
 *
 * 判据是「含冒号且不是复合文档 id」。刻意不递归扫整条消息：`camera-popup` /
 * `vacuum-room` / `focus-state` 等消息的 `id` 本来就是舞台定位键（宿主按前缀识别），
 * 全量扫描只会制造误报。
 */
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
export function resetLeakReports(): void {
  reportedLeaks.clear()
}
