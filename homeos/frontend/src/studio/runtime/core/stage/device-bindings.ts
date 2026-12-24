/** 环境 / 通用设备绑定收集器：窗帘、晾衣架、开门器、窗帘分组、通用设备、NAS、音箱、媒体设备与预览封面。从 `mountStage()` 闭包切出，依赖袋 `StageDeviceBindingsDeps` 每次现取；`curtainGroupsCache` 可变缓存经 `getCurtainGroupsCache/setCurtainGroupsCache` 走宿主，不提升模块作用域。 */

import { MEDIA_DEVICE_KINDS, mediaDeviceProfile } from '@/studio/bridge/presets'
import { carClickAction } from '../../devices/vehicle/vehicle'
import { SPEAKER_MODEL_TYPES, speakerModelProfile } from '../../devices/speaker/speaker'
import { validCurtainGroups, curtainGroupEntryId } from '../../devices/cover/cover'
import type { CurtainGroupLike } from '../../devices/cover/cover'
import { modelBindingPosition } from './preview-markers'
import { coverGeometryOverrides } from './stage-shared'
import { genericDeviceProfile } from '../../devices/device/device'

/** 依赖袋（宿主 `mountStage` 作用域）：`three` / `mountOptions` / `stageModelIndex` 是挂载期不变量，直接持有引用；`options` 每轮现取。 */
export interface StageDeviceBindingsDeps {
  three: any
  mountOptions: any
  stageModelIndex: any
  getOptions: () => any
  getCurtainGroupsCache: () => any
  setCurtainGroupsCache: (nextCache: any) => void
}

/** 窗帘 / 晾衣架绑定视图：几何缺省回落模型位姿。 */
export function collectCoverBindingsCore(deps: StageDeviceBindingsDeps) {
  const hostOptions = deps.getOptions()
  return [...(hostOptions.environment?.curtains || []), ...(hostOptions.environment?.airers || [])].map(
    (coverSourceEntry) => {
      const isAirer = (hostOptions.environment?.airers || []).includes(coverSourceEntry),
        coverModel = deps.stageModelIndex.item(
          coverSourceEntry.floorId,
          coverSourceEntry.modelId,
          isAirer ? 'airer' : 'curtain',
        )
      return {
        ...coverSourceEntry,
        airer: isAirer,
        deviceKind: 'cover',
        x: Number.isFinite(coverSourceEntry.x) ? coverSourceEntry.x : (coverModel?.x ?? 0),
        y: Number.isFinite(coverSourceEntry.y) ? coverSourceEntry.y : (coverModel?.y ?? 0),
        height: Number.isFinite(coverSourceEntry.height)
          ? coverSourceEntry.height
          : coverModel
            ? (Number(coverModel.elevation) || 0) + (Number(coverModel.height) || 2.4) / 2
            : 0,
        ...coverGeometryOverrides(coverModel, coverSourceEntry),
        ...(isAirer
          ? {
              coverKind: 'airer',
              unboundPosition: coverModel?.airerPreview ?? 55,
              height:
                coverSourceEntry.height ??
                (Number(coverModel?.elevation) || 2.7) - (Number(coverModel?.airerExtension) || 1.2) / 2,
            }
          : {}),
        modelAvailable: !!coverModel,
        icon: coverSourceEntry.icon || (isAirer ? 'mdi:hanger' : 'mdi:curtains'),
      }
    },
  )
}

/** 环境「开门器」的绑定视图。 */
export function collectDoorOpenerBindingsCore(deps: StageDeviceBindingsDeps) {
  const hostOptions = deps.getOptions()
  return (hostOptions.environment?.doorOpeners || []).map((doorOpenerSourceEntry: any) => {
    const doorModel = deps.stageModelIndex.item(doorOpenerSourceEntry.floorId, doorOpenerSourceEntry.modelId, 'door')
    /** 同一扇门上的门磁（安防 `security.locks`）。面板需要门磁读数才能说出「已发送 · 等待门磁回报」，也才能发现「开门器说自己关了、门磁说还开着」这种不一致（`开门器与门磁状态不一致，请核对门或设备回报。`）。 */
    const doorContact = (hostOptions.security?.locks || []).find(
      (lockCandidate: any) =>
        lockCandidate.floorId === doorOpenerSourceEntry.floorId &&
        lockCandidate.modelId === doorOpenerSourceEntry.modelId,
    )
    return {
      ...doorOpenerSourceEntry,
      doorOpener: true,
      coverKind: 'door-opener',
      deviceKind: 'cover',
      modelAvailable: !!doorModel,
      icon: doorOpenerSourceEntry.icon || 'mdi:door-open',
      // 三选一：门磁的开关实体、门磁整体实体、事件实体。面板按顺序取第一个有读数的。
      contactEntityIds: doorContact
        ? [doorContact.doorOpenEntityId, doorContact.doorEntityId, doorContact.doorEventEntityId].filter(
            (contactEntityId: unknown) => typeof contactEntityId === 'string' && contactEntityId,
          )
        : [],
      x: Number.isFinite(doorOpenerSourceEntry.x) ? doorOpenerSourceEntry.x : (doorModel?.x ?? 0),
      y: Number.isFinite(doorOpenerSourceEntry.y) ? doorOpenerSourceEntry.y : (doorModel?.y ?? 0),
      height: Number.isFinite(doorOpenerSourceEntry.height) ? doorOpenerSourceEntry.height : (doorModel?.height ?? 2.1),
    }
  })
}

/** 窗帘分组构建：结果只随配置 / 场景模型变化；缓存经访问器走宿主，`syncCoverIconStates` 与 `collectGroupedCovers` 不再反复建数组/对象。 */
export function buildCurtainGroupsCore(deps: StageDeviceBindingsDeps) {
  const hostOptions = deps.getOptions(),
    modelRoot = deps.mountOptions.modelRoot,
    sceneRevision = deps.mountOptions.sceneRevision,
    curtainGroupsCache = deps.getCurtainGroupsCache()
  if (
    curtainGroupsCache &&
    curtainGroupsCache.options === hostOptions &&
    curtainGroupsCache.modelRoot === modelRoot &&
    curtainGroupsCache.sceneRevision === sceneRevision
  )
    return curtainGroupsCache.groups
  const sourceCoverBindings = collectCoverBindingsCore(deps)
  const groups = validCurtainGroups(hostOptions.environment)
    .map(
      (
        curtainGroupSource: CurtainGroupLike & {
          x?: number
          y?: number
          height?: number
          clickAction?: string
        },
      ) => {
        const filter = (curtainGroupSource.memberIds || [])
            .map((curtainGroupMemberId) =>
              sourceCoverBindings.find((curtainGroupMember) => curtainGroupMember.id === curtainGroupMemberId),
            )
            .filter(Boolean),
          representativeMember = filter.find((groupMember) => groupMember.modelAvailable) || filter[0]
        return representativeMember
          ? {
              ...curtainGroupSource,
              id: curtainGroupEntryId(curtainGroupSource),
              deviceKind: 'cover',
              entityId: '',
              modelId: representativeMember.modelId,
              memberItems: filter,
              groupId: curtainGroupSource.id,
              x: Number.isFinite(curtainGroupSource.x) ? curtainGroupSource.x : representativeMember.x,
              y: Number.isFinite(curtainGroupSource.y) ? curtainGroupSource.y : representativeMember.y,
              height: Number.isFinite(curtainGroupSource.height)
                ? curtainGroupSource.height
                : representativeMember.height,
              modelAvailable: true,
              isCurtainGroup: true,
              icon: '',
              clickAction: curtainGroupSource.clickAction || 'focus',
            }
          : null
      },
    )
    .filter(Boolean)
  deps.setCurtainGroupsCache({ options: hostOptions, modelRoot, sceneRevision, groups })
  return groups
}

/** 分组封面视图：分组条目 + 未分组的独立封面。 */
export function collectGroupedCoversCore(deps: StageDeviceBindingsDeps) {
  const groupMemberIdSet = new Set(
    validCurtainGroups(deps.getOptions().environment).flatMap((groupMemberIdList) => groupMemberIdList.memberIds),
  )
  return [
    ...buildCurtainGroupsCore(deps),
    ...collectCoverBindingsCore(deps).filter((groupedCoverEntry) => !groupMemberIdSet.has(groupedCoverEntry.id)),
  ]
}

/** 分组绑定包围盒（成员位姿并集），供聚焦 / 编辑取景复用。 */
export function computeGroupBoundsCore(deps: StageDeviceBindingsDeps, boundsGroup: any) {
  const memberPoseList = boundsGroup.memberItems
    .filter((poseMember: any) => poseMember.modelAvailable)
    .map((poseMemberModel: any) =>
      deps.mountOptions.environmentModelPose?.(poseMemberModel.floorId, poseMemberModel.modelId),
    )
    .filter(Boolean)
  if (!memberPoseList.length) return null
  const boundingBox = new deps.three.Box3()
  for (const memberPose of memberPoseList) {
    const array = new deps.three.Vector3().fromArray(memberPose.center),
      memberSizeVector = new deps.three.Vector3().fromArray(memberPose.size || [1, 1, 1])
    boundingBox.union(new deps.three.Box3().setFromCenterAndSize(array, memberSizeVector))
  }
  return {
    center: boundingBox.getCenter(new deps.three.Vector3()).toArray(),
    size: boundingBox.getSize(new deps.three.Vector3()).toArray(),
    forward: memberPoseList[0].forward,
  }
}

/** 通用设备绑定（按 profile 展开；车辆标签与车模共用 `interactionEnabled` + `clickAction`）。 */
export function collectGenericDeviceBindingsCore(deps: StageDeviceBindingsDeps, collectDeviceKind: any) {
  const deviceProfile = genericDeviceProfile(collectDeviceKind)
  return deviceProfile
    ? (deps.getOptions().devices?.[deviceProfile.collection] || []).map((profileDeviceEntry: any) => {
        const deviceModel = deps.stageModelIndex.item(
          profileDeviceEntry.floorId,
          profileDeviceEntry.modelId,
          deviceProfile.modelTypes || [deviceProfile.modelType],
        )
        return {
          ...profileDeviceEntry,
          clickAction:
            collectDeviceKind === 'smallcar'
              ? carClickAction(profileDeviceEntry)
              : profileDeviceEntry.clickAction || 'focus-panel',
          deviceKind: collectDeviceKind,
          deviceLabel: deviceProfile.label,
          x:
            collectDeviceKind === 'smallcar'
              ? (deviceModel?.x ?? 0) + (profileDeviceEntry.x ?? 0)
              : Number.isFinite(profileDeviceEntry.x)
                ? profileDeviceEntry.x
                : (deviceModel?.x ?? 0),
          y:
            collectDeviceKind === 'smallcar'
              ? (deviceModel?.y ?? 0) + (profileDeviceEntry.y ?? 0)
              : Number.isFinite(profileDeviceEntry.y)
                ? profileDeviceEntry.y
                : (deviceModel?.y ?? 0),
          height: Number.isFinite(profileDeviceEntry.height)
            ? profileDeviceEntry.height
            : (Number(deviceModel?.elevation) || 0) +
              (Number(deviceModel?.height) || deviceProfile.height) * (collectDeviceKind === 'smallcar' ? 1 : 0.5) +
              (collectDeviceKind === 'smallcar' ? 0.25 : 0),
          modelAvailable: !!deviceModel,
          // 胎压叠加层按车型判断支持（smallcar/suv），绑定必须带车型
          modelType: deviceModel?.type,
          icon: profileDeviceEntry.icon || deviceProfile.icon,
        }
      })
    : []
}

/** NAS 绑定视图。 */
export function collectNasBindingsCore(deps: StageDeviceBindingsDeps) {
  return (deps.getOptions().devices?.nas || []).map((nasSourceEntry: any) => {
    const nasModel = deps.stageModelIndex.item(nasSourceEntry.floorId, nasSourceEntry.modelId, 'nas')
    return {
      ...nasSourceEntry,
      clickAction: nasSourceEntry.clickAction || 'focus',
      deviceKind: 'nas',
      x: Number.isFinite(nasSourceEntry.x) ? nasSourceEntry.x : (nasModel?.x ?? 0),
      y: Number.isFinite(nasSourceEntry.y) ? nasSourceEntry.y : (nasModel?.y ?? 0),
      height: Number.isFinite(nasSourceEntry.height)
        ? nasSourceEntry.height
        : (Number(nasModel?.elevation) || 0) + (Number(nasModel?.height) || 0.34) / 2,
      modelAvailable: !!nasModel,
      icon: nasSourceEntry.icon || 'mdi:nas',
    }
  })
}

/** 音箱绑定视图。 */
export function collectSpeakerBindingsCore(deps: StageDeviceBindingsDeps) {
  return (deps.getOptions().devices?.speakers || []).map((speakerSourceEntry: any) => {
    const speakerModel = deps.stageModelIndex.item(
      speakerSourceEntry.floorId,
      speakerSourceEntry.modelId,
      SPEAKER_MODEL_TYPES,
    )
    return {
      ...speakerSourceEntry,
      clickAction: speakerSourceEntry.clickAction || 'focus-panel',
      deviceKind: 'speaker',
      ...modelBindingPosition(speakerSourceEntry, speakerModel),
      height: Number.isFinite(speakerSourceEntry.height)
        ? speakerSourceEntry.height
        : (Number(speakerModel?.elevation) || 0) +
          (Number(speakerModel?.height) || speakerModelProfile(speakerModel?.type)?.height || 0.2336) / 2,
      modelAvailable: !!speakerModel,
      icon: speakerSourceEntry.icon || 'mdi:speaker',
    }
  })
}

/** 电视 / 投影等媒体设备绑定视图。 */
export function collectTelevisionBindingsCore(deps: StageDeviceBindingsDeps) {
  return MEDIA_DEVICE_KINDS.flatMap((mediaKind) => {
    const mediaProfile = mediaDeviceProfile(mediaKind)!
    return (deps.getOptions().devices?.[mediaProfile.collection] || []).map((mediaSourceEntry: any) => {
      const mediaModel = deps.stageModelIndex.item(
        mediaSourceEntry.floorId,
        mediaSourceEntry.modelId,
        mediaProfile.modelType,
      )
      return {
        ...mediaSourceEntry,
        clickAction: mediaSourceEntry.clickAction || 'focus-panel',
        deviceKind: mediaKind,
        ...modelBindingPosition(mediaSourceEntry, mediaModel),
        height: Number.isFinite(mediaSourceEntry.height)
          ? mediaSourceEntry.height
          : (Number(mediaModel?.elevation) || 0) +
            (Number(mediaModel?.height) || mediaProfile.height) * mediaProfile.markerHeight,
        modelAvailable: !!mediaModel,
        icon: mediaSourceEntry.icon || mediaProfile.icon,
      }
    })
  })
}

/** 场景里未绑定的窗帘模型 → 预览条目（编辑态占位）。 */
export function collectPreviewCoversCore(deps: StageDeviceBindingsDeps) {
  const boundCoverKeySet = new Set(
    collectCoverBindingsCore(deps).map((boundCoverBinding) =>
      JSON.stringify([boundCoverBinding.floorId, boundCoverBinding.modelId]),
    ),
  )
  return deps.mountOptions.document.floors.flatMap((previewFloor: any) =>
    (previewFloor.scene?.items || [])
      .filter(
        (previewSceneItem: any) =>
          previewSceneItem.type === 'curtain' &&
          !boundCoverKeySet.has(JSON.stringify([previewFloor.id, previewSceneItem.id])),
      )
      .map((previewCurtainItem: any) => ({
        id: 'preview-cover:' + JSON.stringify([previewFloor.id, previewCurtainItem.id]),
        floorId: previewFloor.id,
        modelId: previewCurtainItem.id,
        entityId: '',
        deviceKind: 'cover',
        ...coverGeometryOverrides(previewCurtainItem),
        modelAvailable: true,
        previewOnly: true,
      })),
  )
}
