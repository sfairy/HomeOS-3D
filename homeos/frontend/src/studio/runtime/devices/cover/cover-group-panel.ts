import { DEFAULT_BUTTON_SIZE, buttonIconSize } from '@/studio/bridge/presets'
import { createCoverPanel } from './cover-panel'
/** 分组面板的宿主元素与回调。 */
type CoverGroupPanelOptions = {
  element?: any
  onControl?: (...args: any[]) => any
  onPreview?: (...args: any[]) => any
}

/** 分组面板一次 update 的输入：分组条目 + 各成员的实时状态。 */
type CoverGroupUpdateState = {
  /** 分组条目：memberItems / panelLayout / label。 */
  item?: any
  /** 成员 id → cover 状态。 */
  states?: Record<string, any>
  /** 成员 id → 展示状态（位置 / 角度等）。 */
  presentations?: Record<string, any>
  /** 是否处于编辑态。 */
  editing?: boolean
  /** 成员 id → 错误文案。 */
  errors?: Record<string, any>
}

export function createCoverGroupPanel({
  element: panelElement,
  onControl: onControl = async () => {},
  onPreview: onPreview = () => {},
}: CoverGroupPanelOptions = {}) {
  const documentNode = panelElement?.ownerDocument || globalThis.document,
    rootElement = panelElement || documentNode.createElement('section')
  rootElement.classList.add('i3d-cover-group-panel')
  const titleElement = documentNode.createElement('h3')
  titleElement.className = 'i3d-cover-group-title'
  rootElement.append(titleElement)
  const panels = [0, 1].map(() =>
    createCoverPanel({
      element: documentNode.createElement('section'),
      onControl: onControl,
      onPreview: onPreview,
    }),
  )
  return (
    panels.forEach((mountedPanel) => rootElement.append(mountedPanel.root)),
    {
      root: rootElement,
      update(state: CoverGroupUpdateState = {}) {
        const memberItems = state.item?.memberItems || [],
          isVerticalLayout = state.item?.panelLayout === 'vertical',
          isDreamPair = !isVerticalLayout && memberItems.some((member: any) => member?.coverKind === 'dream')
        rootElement.classList.toggle('is-vertical', isVerticalLayout)
        rootElement.classList.toggle('is-dream-pair', isDreamPair)
        titleElement.textContent = state.item?.label || '双层窗帘'
        rootElement.setAttribute('aria-label', titleElement.textContent)
        panels.forEach((layerPanel, index) => {
          const member = memberItems[index]
          ;(layerPanel.root.hidden = !member),
            layerPanel.root.setAttribute('aria-label', member?.label || '窗帘 ' + (index + 1)),
            member
              ? layerPanel.update({
                  item: member,
                  showPositionHint: isDreamPair && member.coverKind !== 'dream',
                  state: state.states?.[member.id],
                  presentation: state.presentations?.[member.id],
                  editing: state.editing,
                  error: state.errors?.[member.id] || '',
                })
              : layerPanel.deactivate()
        })
      },
      deactivate() {
        panels.forEach((deactivatedPanel) => deactivatedPanel.deactivate())
      },
      dispose() {
        panels.forEach((disposedPanel) => disposedPanel.dispose())
        rootElement.replaceChildren()
      },
    }
  )
}

/** 窗帘实例（后端 entity + 前端 kind 的混合形态，只用到这几个字段）。 */
type CurtainLike = {
  id?: string
  /** 窗帘形态：dream 表示梦幻帘。 */
  coverKind?: string
  /** 所属楼层。 */
  floorId?: string
  /** 对应的 HA 实体 id。 */
  entityId?: string
}

/** 窗帘分组（一组两台，成对控制）。 */
export type CurtainGroupLike = {
  id?: string
  /** 成对的两台窗帘 id。 */
  memberIds?: string[]
  /** 分组所属楼层。 */
  floorId?: string
}

/** 分组逻辑读到的环境快照。 */
type CurtainEnvironmentLike = {
  curtains?: CurtainLike[]
  curtainGroups?: CurtainGroupLike[]
}

export const curtainGroupEntryId = (curtainGroup: CurtainGroupLike) => 'curtain-group:' + curtainGroup.id
export function validCurtainGroups(environment: CurtainEnvironmentLike = {}) {
  const curtainsById = new Map((environment.curtains || []).map((curtain) => [curtain.id, curtain])),
    usedMemberIdSet = new Set<string>()
  return (environment.curtainGroups || []).filter((candidateGroup) => {
    const groupMemberIds = candidateGroup.memberIds
    if (
      !candidateGroup.id ||
      !Array.isArray(groupMemberIds) ||
      groupMemberIds.length !== 2 ||
      groupMemberIds[0] === groupMemberIds[1]
    )
      return false
    const memberCurtains = groupMemberIds.map((candidateMemberId) => curtainsById.get(candidateMemberId))
    return memberCurtains.some(
      (memberCurtain) =>
        !memberCurtain || memberCurtain.floorId !== candidateGroup.floorId || usedMemberIdSet.has(memberCurtain.id!),
    ) ||
      (memberCurtains[0]!.entityId && memberCurtains[0]!.entityId === memberCurtains[1]!.entityId!)
      ? false
      : (groupMemberIds.forEach((acceptedMemberId) => usedMemberIdSet.add(acceptedMemberId)), true)
  })
}
export function curtainGroupCandidates(curtainEnvironment: CurtainEnvironmentLike, curtainId: string) {
  const anchorCurtain = curtainEnvironment?.curtains?.find((matchingCurtain) => matchingCurtain.id === curtainId),
    groupedCurtainIdSet = new Set<string>(
      validCurtainGroups(curtainEnvironment).flatMap((existingGroup) => existingGroup.memberIds) as string[],
    )
  return !anchorCurtain?.floorId || groupedCurtainIdSet.has(anchorCurtain.id!)
    ? []
    : curtainEnvironment.curtains!.filter(
        (candidateCurtain) =>
          candidateCurtain.id !== anchorCurtain.id &&
          candidateCurtain.floorId === anchorCurtain.floorId &&
          !groupedCurtainIdSet.has(candidateCurtain.id!) &&
          (!anchorCurtain.entityId || candidateCurtain.entityId !== anchorCurtain.entityId),
      )
}
export function createCurtainGroup(groupEnvironment: any, firstMemberId: any, secondMemberId: any, groupId: any) {
  const primaryCurtain = groupEnvironment.curtains.find((selectedCurtain: any) => selectedCurtain.id === firstMemberId)
  if (
    !curtainGroupCandidates(groupEnvironment, firstMemberId).some(
      (eligibleCurtain) => eligibleCurtain.id === secondMemberId,
    )
  )
    throw new Error('请选择同楼层未组合、实体不同的窗帘。')
  const createdGroup = {
    id: groupId,
    label: '双层窗帘',
    floorId: primaryCurtain.floorId,
    memberIds: [firstMemberId, secondMemberId],
    size: primaryCurtain.size ?? DEFAULT_BUTTON_SIZE,
    iconSize: buttonIconSize(primaryCurtain.size ?? DEFAULT_BUTTON_SIZE),
    hitSize: primaryCurtain.hitSize ?? Math.max(DEFAULT_BUTTON_SIZE, primaryCurtain.size ?? DEFAULT_BUTTON_SIZE),
    clickAction: ['panel', 'turn-on-focus', 'turn-on', 'turn-on-panel'].includes(primaryCurtain.clickAction)
      ? primaryCurtain.clickAction
      : 'focus',
    visible: primaryCurtain.visible !== false,
    hiddenClickable: primaryCurtain.hiddenClickable === true,
    buttonHidden: primaryCurtain.buttonHidden === true,
  }
  for (const propertyName of ['x', 'y', 'height', 'focusCamera'])
    primaryCurtain[propertyName] !== undefined &&
      ((createdGroup as any)[propertyName] = structuredClone(primaryCurtain[propertyName]))
  return createdGroup
}
