/**
 * 「已放置」面板：当前楼层已摆放物品的清单，可搜索、定位、临时隐藏与锁定。
 *
 * 三条设计约束（都来自现场反馈，改动前请先确认）：
 *
 * 1. **隐藏 / 锁定只作用于本次编辑**：它们是编辑期的可视状态，不进户型文档 ——
 * 否则「临时藏起来看看效果」会被当成内容变化写进存档，别人打开就少了几件家具。
 * 2. **清单是纯派生的**：全部内容从 `getState` 现算，面板自己不留副本，
 * 撤销 / 重载 / 换楼层后不会出现「面板里还有、画布上已经没了」的影子行。
 * 3. **重排要保留焦点与滚动**：搜索时逐键重排是必然的，但重排后必须把焦点还给输入框、
 * 把滚动位置还原 —— 否则每敲一个字光标就跳走。
 *
 * 清单按**素材大类**折叠（家居 / 电器 / 庭院 / 灯光 / 自定义，与模型库页签同词表），
 * 且**默认全部收起** —— 一层几十件时先看分类再展开，比一屏滚到底更快。分组由调用方的
 * `groupOf` 现算，面板自己不认识任何分类 id。展开状态同样是会话级的（与隐藏 / 锁定一致，
 * 不进文档）；搜索与「定位到选中项」会自动展开对应分组，否则用户会看到「搜到了却看不见」。
 *
 * 行结构与 CSS 类名是 `studio.css` 的契约（`.placed-item-row` / `.placed-group` 等），
 * 不要就地改名。
 */

/** 单件物品的编辑期状态。 */
export type PlacedItemFlags = { hidden: boolean; locked: boolean }

export type PlacedItemsSession = {
  get(floorId: string, itemId: string): PlacedItemFlags
  toggle(floorId: string, itemId: string, flag: 'hidden' | 'locked'): void
  /** 隐藏集合的指纹：渲染时用它判断「可见性变了没」。 */
  visibilityKey(floorId: string): string
  clear(): void
}

/** 面板需要的外部状态；由调用方每次渲染时现取，面板不缓存。 */
export type PlacedItemsState = {
  floorId: string
  items: Array<Record<string, unknown>>
  /** 物品类型 → 中文名（模型库词表）。 */
  names: Record<string, string>
  groups: Array<{ id?: unknown; name?: unknown }>
  selectedIds: Set<string>
  visible: boolean
  /** 物件高度包围盒（排序与行文案共用）；缺省时按 0 排序。 */
  heightBounds?: (item: Record<string, unknown>) => { min: number; max: number; exact: boolean } | null
  /**
   * 物品 → 折叠分组（键 / 标题 / 排序位），通常是素材大类。
   * 缺省时清单退回「不分组」，保持旧调用点的行为；返回 `null` 的个别物品归入「其他」。
   */
  groupOf?: (item: Record<string, unknown>) => PlacedItemGroup | null
}

/** 一个折叠分组：`key` 只用于状态与 DOM 标识，`label` 是给用户看的分类名。 */
export type PlacedItemGroup = { key: string; label: string; rank?: number }

/**
 * 分组开合的整体状态，供表头的「全部展开 / 全部收起」按钮同步文案与可用性。
 *
 * `searching` 时分组被强制铺开（否则搜到的东西还藏在收起的分类里），
 * 此时按钮必须禁用 —— 点了也看不到变化，只能算误导。
 */
export type PlacedGroupsState = { total: number; expanded: number; searching: boolean }

export type PlacedItemsPanelOptions = {
  host: HTMLElement
  search: HTMLInputElement
  /** 滚动容器（默认就是 host）：定位时滚这里，不是滚整页。 */
  scrollHost?: HTMLElement
  session: PlacedItemsSession
  getState: () => PlacedItemsState
  onSelect: (item: Record<string, unknown>) => void
  onLocate: (item: Record<string, unknown>) => void
  onState: (item: Record<string, unknown>, flag: 'hidden' | 'locked') => void
  /** 行详情文案；`bounds` 由调用方在同一次 `getState()` 里给出，避免重复算包围盒。 */
  describe: (item: Record<string, unknown>, bounds: { min: number; max: number; exact: boolean } | null) => string
  /** 每次渲染后回报分组开合状态（表头按钮据此更新，面板不直接摸那个按钮）。 */
  onGroupsState?: (state: PlacedGroupsState) => void
}

type ActionKind = 'locate' | 'hidden' | 'locked'

type RowRefs = {
  row: HTMLElement
  pick: HTMLButtonElement
  title: HTMLElement
  note: HTMLElement
  details: HTMLElement
  actions: Map<ActionKind, HTMLButtonElement>
}

type RowEntry = {
  item: Record<string, unknown>
  name: string
  flags: PlacedItemFlags
  /** 行详情文案（`实际高度 0.00–1.80 m` / `底部离地 0.00 m`）。 */
  height: string
  /** 高度包围盒：排序用它（上游 `n0()` 按 max → min → 原序）。 */
  bounds: { min: number; max: number; exact: boolean } | null
  /** 所属素材分类（折叠分组的键与标题）。 */
  groupKey: string
  groupLabel: string
  groupRank: number
}

/** 一个折叠分组的 DOM 引用；标题 / 计数与行容器都按 key 复用。 */
type GroupRefs = {
  section: HTMLElement
  toggle: HTMLButtonElement
  title: HTMLElement
  count: HTMLElement
  rows: HTMLElement
}

/** 面板的可变状态：模块级函数都作用在它上面，避免巨型闭包。 */
type PanelContext = {
  // `onGroupsState` 是可选回调：`Required<...>` 会把可选项也变成必填，所以单独列出来。
  options: Required<Omit<PlacedItemsPanelOptions, 'scrollHost' | 'onGroupsState'>> & {
    scrollHost: HTMLElement
    onGroupsState?: (state: PlacedGroupsState) => void
  }
  documentNode: Document
  rows: Map<string, RowRefs>
  groups: Map<string, GroupRefs>
  /**
   * 本次编辑里被**展开**的分类（会话级，不进户型文档）。
   * 默认是收起的：记「展开」而不是记「收起」，这样分组天然是折叠态，
   * 且新出现的分类（换层、刚放了几件）也不会因为集合里没有它而被撑开。
   */
  expanded: Set<string>
  /** 本次渲染里存在的分组键（按展示顺序）：表头的「全部展开 / 收起」按它算。 */
  groupKeys: string[]
  empty: HTMLElement
  note: HTMLElement
  lastFloorId: string | null
  /** 上一次渲染的选中集合指纹（`selectionKey`）。 */
  lastSelectionKey: string | null
  wasVisible: boolean
  pendingReveal: boolean
  disposed: boolean
}

const EMPTY_FLAGS: PlacedItemFlags = { hidden: false, locked: false }
const ACTION_ORDER = ['locate', 'hidden', 'locked'] as const
const FLAG_ACTIONS: readonly string[] = ['hidden', 'locked']

export function itemIdOf(item: Record<string, unknown>): string {
  return String(item.id ?? '')
}

/** 每层一份 `itemId → flags`；同一层内的物品 id 唯一（场景载荷保证）。 */
export function createItemSession(): PlacedItemsSession {
  const byFloor = new Map<string, Map<string, PlacedItemFlags>>()
  const floorMap = (floorId: string) => {
    const existing = byFloor.get(floorId)
    if (existing) return existing
    const created = new Map<string, PlacedItemFlags>()
    byFloor.set(floorId, created)
    return created
  }
  return {
    get(floorId, id) {
      return byFloor.get(floorId)?.get(id) ?? EMPTY_FLAGS
    },
    toggle(floorId, id, flag) {
      if (!FLAG_ACTIONS.includes(flag)) return
      const map = floorMap(floorId)
      const current = map.get(id) ?? { ...EMPTY_FLAGS }
      map.set(id, { ...current, [flag]: !current[flag] })
    },
    visibilityKey(floorId) {
      const map = byFloor.get(floorId)
      if (!map) return ''
      const hidden: string[] = []
      for (const [id, flags] of map) if (flags.hidden) hidden.push(id)
      return hidden.sort().join('|')
    },
    clear() {
      byFloor.clear()
    },
  }
}

/**
 * 面板上显示的名字：模型库中文名 → 物品自带 name → 类型 id。
 * 灯组里的灯额外带组名（「台灯 · 床头灯组」），否则同款灯具无法区分。
 */
/** 名字来源：既接受「类型 → 名字」的扁平表，也接受目录条目（`{ name }`）。 */
type NameLookup = Record<string, string | { name?: string } | undefined>

/** 从两种形状里取出中文名；取不到返回空串。 */
function nameOf(entry: string | { name?: string } | undefined): string {
  if (typeof entry === 'string') return entry
  return entry?.name ? String(entry.name) : ''
}

/**
 * 清单里那一行的基础名（未加灯组后缀）。
 *
 * 用户装饰用**模型名**且**优先于目录名**：目录里这类统一叫「自定义」，
 * 目录名优先会让清单里每一件装饰都同名，用户分不出哪个是哪个。
 *
 * 抽成函数是为了不给 `placedItemName` 再加分支。
 */
function baseNameOf(item: Record<string, unknown>, type: string, catalog: NameLookup): string {
  const modelName = String(item.name ?? item.modelName ?? '').trim()
  if (type === 'user-decoration' && modelName) return modelName
  return nameOf(catalog[type]) || modelName || type
}

export function placedItemName(
  item: Record<string, unknown>,
  catalog: NameLookup,
  groups: Array<{ id?: unknown; name?: unknown }> = [],
): string {
  const type = String(item.type ?? '')
  const base = baseNameOf(item, type, catalog)
  const groupId = item.lightGroupId
  if (groupId === undefined || groupId === null) return base
  const group = groups.find((candidate) => candidate.id === groupId)
  return group?.name ? `${base} · ${String(group.name)}` : base
}

function createRow(documentNode: Document, id: string): RowRefs {
  const row = documentNode.createElement('div')
  row.className = 'placed-item-row'
  row.dataset.placedId = id
  const pick = documentNode.createElement('button')
  pick.type = 'button'
  pick.className = 'placed-item-pick'
  pick.dataset.placedAction = 'select'
  pick.dataset.previewItemId = id
  const title = documentNode.createElement('strong')
  const note = documentNode.createElement('small')
  const details = documentNode.createElement('span')
  pick.append(title, note, details)
  row.append(pick)
  const actions = new Map<ActionKind, HTMLButtonElement>()
  for (const action of ACTION_ORDER) {
    const button = documentNode.createElement('button')
    button.type = 'button'
    button.dataset.placedAction = action
    row.append(button)
    actions.set(action, button)
  }
  return { row, pick, title, note, details, actions }
}

function actionLabel(action: ActionKind, flags: PlacedItemFlags): string {
  if (action === 'locate') return '定位'
  if (action === 'hidden') return flags.hidden ? '显示' : '隐藏'
  return flags.locked ? '解锁' : '锁定'
}

function actionPressed(action: ActionKind, flags: PlacedItemFlags): boolean | null {
  if (action === 'hidden') return flags.hidden
  if (action === 'locked') return flags.locked
  return null
}

function detailsText(entry: RowEntry): string {
  const suffix = (entry.flags.hidden ? ' · 已隐藏' : '') + (entry.flags.locked ? ' · 已锁定' : '')
  return entry.height + suffix
}

function syncRow(refs: RowRefs, entry: RowEntry, selected: boolean): void {
  refs.row.classList.toggle('selected', selected)
  refs.row.classList.toggle('muted', entry.flags.hidden)
  refs.pick.setAttribute('aria-pressed', String(selected))
  if (refs.title.textContent !== entry.name) refs.title.textContent = entry.name
  // 备注为空时整行不占位：侧栏只有 190px，「无备注」重复 N 遍只会把行高撑出一半。
  const note = String(entry.item.remark ?? '')
  refs.note.hidden = !note
  if (refs.note.textContent !== note) refs.note.textContent = note
  const details = detailsText(entry)
  if (refs.details.textContent !== details) refs.details.textContent = details
  for (const action of ACTION_ORDER) {
    const button = refs.actions.get(action)
    if (!button) continue
    const label = actionLabel(action, entry.flags)
    if (button.textContent !== label) button.textContent = label
    const pressed = actionPressed(action, entry.flags)
    if (pressed !== null) button.setAttribute('aria-pressed', String(pressed))
    button.setAttribute('aria-label', `${label} ${entry.name}`)
  }
}

/**
 * 一个素材大类的折叠容器：标题按钮 + 行容器。
 *
 * 用 `div[role=group]` 而不是 `<section>`：`.library-panel section` 是**面板级**样式
 * （12px 内边距 + 分隔线），分组套上会被撑成一张张小卡片。语义仍由 `role` / `aria-*` 给出。
 *
 * 标题按钮用 `aria-expanded` 表达展开态、用 `.placed-group-rows[hidden]` 收起内容；
 * 面板只保留会话内的展开集合，换层、撤销都不会把「展开」写进文档。
 */
function createGroup(documentNode: Document, key: string): GroupRefs {
  const section = documentNode.createElement('div')
  section.className = 'placed-group'
  section.dataset.placedGroup = key
  section.setAttribute('role', 'group')
  const toggle = documentNode.createElement('button')
  toggle.type = 'button'
  toggle.className = 'placed-group-toggle'
  toggle.dataset.placedGroupToggle = key
  const title = documentNode.createElement('span')
  title.className = 'placed-group-title'
  const count = documentNode.createElement('small')
  count.className = 'placed-group-count'
  const chevron = documentNode.createElement('span')
  chevron.className = 'placed-group-chevron'
  chevron.setAttribute('aria-hidden', 'true')
  toggle.append(title, count, chevron)
  const rows = documentNode.createElement('div')
  rows.className = 'placed-group-rows'
  section.append(toggle, rows)
  return { section, toggle, title, count, rows }
}

function syncGroup(refs: GroupRefs, label: string, itemCount: number, expanded: boolean): void {
  // `label` 为空说明调用方没给 `groupOf`：不显示分组头，退回旧的平铺清单。
  refs.toggle.hidden = !label
  if (refs.title.textContent !== label) refs.title.textContent = label
  const countText = `${itemCount} 项`
  if (refs.count.textContent !== countText) refs.count.textContent = countText
  refs.toggle.setAttribute('aria-expanded', String(expanded))
  refs.toggle.setAttribute('aria-label', label ? `${label}，${itemCount} 项，${expanded ? '收起' : '展开'}` : '')
  if (label) refs.section.setAttribute('aria-label', label)
  else refs.section.removeAttribute('aria-label')
  refs.section.classList.toggle('collapsed', !expanded)
  refs.rows.hidden = !expanded
}

function buildEntry(ctx: PanelContext, item: Record<string, unknown>): RowEntry {
  const state = ctx.options.getState()
  const bounds = state.heightBounds?.(item) ?? null
  const group = state.groupOf?.(item) ?? null
  return {
    item,
    name: placedItemName(item, state.names as Record<string, { name?: string }>, state.groups),
    flags: ctx.options.session.get(state.floorId, itemIdOf(item)),
    height: ctx.options.describe(item, bounds),
    bounds,
    groupKey: group?.key ?? '',
    groupLabel: group?.label ?? '',
    groupRank: group?.rank ?? Number.MAX_SAFE_INTEGER,
  }
}

function matchesKeyword(entry: RowEntry, keyword: string): boolean {
  if (!keyword) return true
  return (entry.name + ' ' + String(entry.item.remark ?? '')).toLocaleLowerCase().includes(keyword)
}

/** 定位（滚动到可见）：只滚容器，且只在真的越界时才动。 */
function revealRow(scrollHost: HTMLElement, row: HTMLElement): void {
  if (scrollHost.clientHeight <= 0) return
  const hostBox = scrollHost.getBoundingClientRect()
  const rowBox = row.getBoundingClientRect()
  const topLimit = hostBox.top + scrollHost.clientTop + 4
  const bottomLimit = hostBox.top + scrollHost.clientTop + scrollHost.clientHeight - 4
  if (rowBox.top < topLimit) {
    scrollHost.scrollTop += rowBox.top - topLimit
    return
  }
  if (rowBox.bottom > bottomLimit) scrollHost.scrollTop += rowBox.bottom - bottomLimit
}

/** 按目标顺序就地移动节点：只搬必要的那几个，避免整列重建导致焦点与过渡丢失。 */
function spliceInto(host: HTMLElement, nodes: HTMLElement[]): void {
  let cursor: ChildNode | null = host.firstChild
  for (const node of nodes) {
    if (node !== cursor) host.insertBefore(node, cursor)
    cursor = node.nextSibling
  }
  while (cursor) {
    const next = cursor.nextSibling
    ;(cursor as HTMLElement).remove?.()
    cursor = next
  }
}

/**
 * 清单顺序 = **楼层内的原始顺序**（直接把 `items` 交给面板，不做排序）。
 *
 * 高度排序只用于重叠浮层的候选（上游 `n0`）：那里是「同一位置压着的几件」，
 * 按高度从低到高才符合叠放直觉；清单是「整层有哪些东西」，保持放置顺序更容易定位。
 */
function entriesOf(ctx: PanelContext, state: PlacedItemsState): RowEntry[] {
  const keyword = ctx.options.search.value.trim().toLocaleLowerCase()
  return state.items.map((item) => buildEntry(ctx, item)).filter((entry) => matchesKeyword(entry, keyword))
}

function entryFor(ctx: PanelContext, trigger: HTMLElement): RowEntry | null {
  const row = trigger.closest('[data-placed-id]') as HTMLElement | null
  if (!row) return null
  const state = ctx.options.getState()
  const item = state.items.find((candidate) => itemIdOf(candidate) === row.dataset.placedId)
  return item ? buildEntry(ctx, item) : null
}

/** 单行的 DOM 复用点：按物品 id 缓存，只同步内容不重建节点。 */
function rowNode(ctx: PanelContext, state: PlacedItemsState, entry: RowEntry): HTMLElement {
  const id = itemIdOf(entry.item)
  ctx.rows.set(id, ctx.rows.get(id) ?? createRow(ctx.documentNode, id))
  const refs = ctx.rows.get(id) as RowRefs
  syncRow(refs, entry, state.selectedIds.has(id))
  return refs.row
}

/**
 * 按素材大类挂载清单：每个大类一个可折叠的容器，行仍按 id 复用。
 *
 * **默认全部收起**，只有三类情况会铺开：
 * - **搜索中**：命中项还藏在一个收起的分类里等于搜不到，所以搜索期间一律铺开；
 *   搜索清空后回到用户自己的展开集合（`expanded` 没被改写）。
 * - **待定位的选中项**：`render` 已经在挂载前把它的分类放进 `expanded`，
 *   这里读到的就是展开态，`revealSelection` 量到的行框才是有效尺寸。
 * - **用户点过标题**：`toggleGroup` 把 key 加进 `expanded`；表头的「全部展开」同理。
 */
function mountGroups(ctx: PanelContext, state: PlacedItemsState, entries: RowEntry[]): HTMLElement[] {
  if (ctx.lastFloorId !== state.floorId) {
    ctx.rows.clear()
    ctx.groups.clear()
    ctx.lastFloorId = state.floorId
  }
  const alive = new Set(state.items.map(itemIdOf))
  for (const cached of ctx.rows.keys()) if (!alive.has(cached)) ctx.rows.delete(cached)
  const searching = ctx.options.search.value.trim().length > 0
  const buckets = new Map<string, { label: string; rank: number; entries: RowEntry[] }>()
  for (const entry of entries) {
    const bucket = buckets.get(entry.groupKey)
    if (bucket) bucket.entries.push(entry)
    else buckets.set(entry.groupKey, { label: entry.groupLabel, rank: entry.groupRank, entries: [entry] })
  }
  for (const cached of ctx.groups.keys()) if (!buckets.has(cached)) ctx.groups.delete(cached)
  const ordered = [...buckets.entries()].sort((a, b) => a[1].rank - b[1].rank)
  ctx.groupKeys = ordered.map(([key]) => key)
  const nodes: HTMLElement[] = []
  for (const [key, bucket] of ordered) {
    ctx.groups.set(key, ctx.groups.get(key) ?? createGroup(ctx.documentNode, key))
    const refs = ctx.groups.get(key) as GroupRefs
    spliceInto(
      refs.rows,
      bucket.entries.map((entry) => rowNode(ctx, state, entry)),
    )
    syncGroup(refs, bucket.label, bucket.entries.length, searching || ctx.expanded.has(key))
    nodes.push(refs.section)
  }
  return nodes
}

function decorateEmpty(ctx: PanelContext, state: PlacedItemsState, entries: RowEntry[], nodes: HTMLElement[]) {
  if (entries.length === 0) {
    ctx.empty.textContent = state.items.length ? '没有匹配的物品' : '当前楼层还没有放置物品'
    nodes.push(ctx.empty)
  }
  const searching = ctx.options.search.value.trim().length > 0
  const selectedMissing =
    searching && state.selectedIds.size > 0 && !entries.some((entry) => state.selectedIds.has(itemIdOf(entry.item)))
  if (!selectedMissing) return
  ctx.note.textContent = '当前选中的物品不在搜索结果中'
  ctx.note.hidden = false
  nodes.push(ctx.note)
}

function revealSelection(ctx: PanelContext, state: PlacedItemsState, entries: RowEntry[]) {
  if (!ctx.pendingReveal) return
  const selected = entries.find((entry) => state.selectedIds.has(itemIdOf(entry.item)))
  const row = selected ? ctx.rows.get(itemIdOf(selected.item))?.row : undefined
  ctx.pendingReveal = false
  if (row) revealRow(ctx.options.scrollHost, row)
}

/**
 * 选中集合的指纹：选中变了才把清单滚到那一行（render 里的 `selectionKey`）。
 * 只比 id 与楼层：位姿变化不该触发滚动，否则拖动家具时清单会一直抖。
 */
function selectionKeyOf(state: PlacedItemsState): string {
  return `${state.floorId}|${[...state.selectedIds].sort().join(',')}`
}

/**
 * 「要不要把列表滚到选中行」的置位（`revealSelected` 的前置）。
 *
 * 三种时机：面板刚变成可见、选中集合变化、调用方明确要求跟随。抽成函数是为了不让
 * `render` 多出两个分支（那个函数已经很长）。
 */
function updatePendingReveal(ctx: PanelContext, state: PlacedItemsState, followSelection: boolean | undefined): void {
  if (!ctx.wasVisible) ctx.pendingReveal = state.selectedIds.size > 0
  const nextSelectionKey = selectionKeyOf(state)
  if (ctx.lastSelectionKey !== nextSelectionKey) {
    ctx.lastSelectionKey = nextSelectionKey
    ctx.pendingReveal = state.selectedIds.size > 0
  }
  if (followSelection === false) ctx.pendingReveal = false
}

function render(ctx: PanelContext, options: { followSelection?: boolean } = {}) {
  if (ctx.disposed) return
  const state = ctx.options.getState()
  if (!state.visible) {
    ctx.wasVisible = false
    return
  }
  updatePendingReveal(ctx, state, options.followSelection)
  ctx.wasVisible = true
  const active = ctx.documentNode.activeElement as HTMLElement | null
  const keepFocus = active && ctx.options.host.contains(active) ? active : null
  const keepScroll = ctx.options.scrollHost.scrollTop
  ctx.note.hidden = true
  const entries = entriesOf(ctx, state)
  // 要定位的选中项如果躺在收起的分类里，先把它展开，否则下面量到的行框是 0。
  if (ctx.pendingReveal) {
    const selected = entries.find((entry) => state.selectedIds.has(itemIdOf(entry.item)))
    if (selected) ctx.expanded.add(selected.groupKey)
  }
  const nodes = mountGroups(ctx, state, entries)
  decorateEmpty(ctx, state, entries, nodes)
  spliceInto(ctx.options.host, nodes)
  ctx.options.scrollHost.scrollTop = keepScroll
  if (keepFocus?.isConnected && ctx.documentNode.activeElement !== keepFocus) {
    keepFocus.focus({ preventScroll: true })
  }
  ctx.options.host.setAttribute('aria-label', `已放置物品，显示 ${entries.length} / ${state.items.length} 项`)
  if (options.followSelection !== false) revealSelection(ctx, state, entries)
  ctx.options.onGroupsState?.(groupsStateOf(ctx))
}

/** 分组开合状态：搜索中把「渲染上其实都开着」这件事如实报给按钮。 */
function groupsStateOf(ctx: PanelContext): PlacedGroupsState {
  const searching = ctx.options.search.value.trim().length > 0
  const total = ctx.groupKeys.length
  if (searching) return { total, expanded: total, searching }
  let expanded = 0
  for (const key of ctx.groupKeys) if (ctx.expanded.has(key)) expanded += 1
  return { total, expanded, searching }
}

function handleAction(ctx: PanelContext, trigger: HTMLElement) {
  const entry = entryFor(ctx, trigger)
  if (!entry) return
  const kind = trigger.dataset.placedAction
  if (kind === 'select') ctx.options.onSelect(entry.item)
  else if (kind === 'locate') ctx.options.onLocate(entry.item)
  else if (kind !== 'hidden' && kind !== 'locked') return
  else {
    const state = ctx.options.getState()
    ctx.options.session.toggle(state.floorId, itemIdOf(entry.item), kind)
    ctx.options.onState(entry.item, kind)
  }
  ctx.pendingReveal = false
  render(ctx, { followSelection: false })
}

/** 展开 / 收起一个素材大类；折叠是纯视觉动作，不跟随选中、不重建场景。 */
function toggleGroup(ctx: PanelContext, key: string): void {
  if (!key) return
  if (ctx.expanded.has(key)) ctx.expanded.delete(key)
  else ctx.expanded.add(key)
  ctx.pendingReveal = false
  render(ctx, { followSelection: false })
}

/**
 * 表头的「全部展开 / 全部收起」：把当前存在的分组一次性开到 / 收到同一个状态。
 *
 * 搜索中不接招 —— 那会儿分组是强制铺开的，写回 `expanded` 只会让搜索清空后的状态
 * 和用户看到的不一致（调用方也会把按钮禁用，这里是第二道保险）。
 */
function toggleAllGroups(ctx: PanelContext): void {
  if (groupsStateOf(ctx).searching) return
  const { total, expanded } = groupsStateOf(ctx)
  if (total === 0) return
  const open = expanded < total
  for (const key of ctx.groupKeys) {
    if (open) ctx.expanded.add(key)
    else ctx.expanded.delete(key)
  }
  ctx.pendingReveal = false
  render(ctx, { followSelection: false })
}

export type PlacedItemsPanel = {
  update(options?: { followSelection?: boolean }): void
  /** 表头的「全部展开 / 全部收起」：在两种状态间整体切换。 */
  toggleAll(): void
  destroy(): void
}

/**
 * 渲染「已放置」清单。
 *
 * 内容每次 `update()` 现算；DOM 行按物品 id 复用（`rows` 缓存），避免搜索时重建整列节点。
 */
export function createPlacedItemsPanel(options: PlacedItemsPanelOptions): PlacedItemsPanel {
  const documentNode = options.host.ownerDocument
  const empty = documentNode.createElement('p')
  empty.className = 'placed-empty'
  const note = documentNode.createElement('p')
  note.className = 'placed-session-note'
  note.setAttribute('role', 'status')
  const ctx: PanelContext = {
    options: { ...options, scrollHost: options.scrollHost ?? options.host },
    documentNode,
    rows: new Map(),
    groups: new Map(),
    expanded: new Set(),
    groupKeys: [],
    empty,
    note,
    lastFloorId: null,
    lastSelectionKey: null,
    wasVisible: false,
    pendingReveal: false,
    disposed: false,
  }
  const onSearch = () => {
    // 搜索输入按 `followSelection:false` 渲染：逐键重排时不该顺手把列表滚走，
    // 否则每敲一个字滚动位置就跳一次。
    render(ctx, { followSelection: false })
  }
  const onPick = (event: Event) => {
    const target = event.target as Element | null
    // 分组头先认：它不在某一行里，不能被下面的行内动作接管。
    const groupToggle = target?.closest('[data-placed-group-toggle]') as HTMLElement | null
    if (groupToggle) {
      toggleGroup(ctx, groupToggle.dataset.placedGroupToggle ?? '')
      return
    }
    const trigger = target?.closest('[data-placed-action]') as HTMLElement | null
    if (trigger) handleAction(ctx, trigger)
  }
  options.search.addEventListener('input', onSearch)
  options.host.addEventListener('click', onPick)
  return {
    update(updateOptions) {
      render(ctx, updateOptions)
    },
    toggleAll() {
      toggleAllGroups(ctx)
    },
    destroy() {
      ctx.disposed = true
      options.search.removeEventListener('input', onSearch)
      options.host.removeEventListener('click', onPick)
      ctx.rows.clear()
      ctx.groups.clear()
      ctx.expanded.clear()
      ctx.groupKeys = []
    },
  }
}
