/** 窗帘控制弹窗组合式函数：壳层状态 + 调用 `domain/entity/control/cover`。 */
import { computed, ref } from 'vue'
import {
  useEntityPopupBase,
  useEntityPopupHeader,
  type EntityPopupBaseProps,
} from '@/modules/entities/composables/use-entity-popup'
import { notifyError } from '@/core/ui/toast'
import { useSliderCommit } from '@/modules/entities/composables/use-slider-commit'
import {
  coverHasPositionControl,
  coverIsMoving,
  coverPositionFromAttributes,
  coverActionErrorMessage,
} from '@/modules/entities/model/control/cover'

export function useCoverControlPopup(props: EntityPopupBaseProps) {
  const { liveEntity, entityRef, entityName, callService } = useEntityPopupBase(props)
  const isBusy = ref(false)
  let commandToken = 0
  async function runCommand(label: string, action: () => Promise<void>): Promise<boolean> {
    if (isBusy.value) return false
    const token = ++commandToken
    isBusy.value = true
    try {
      await action()
      return true
    } catch (error) {
      notifyError(error, label)
      return false
    } finally {
      if (token === commandToken) isBusy.value = false
    }
  }
  const { stateLabel } = useEntityPopupHeader(entityRef, {
    stateLabelDomain: 'cover',
  })

  const isMoving = computed(() => coverIsMoving(liveEntity.value?.state))

  const knownPosition = computed(() =>
    coverPositionFromAttributes(liveEntity.value?.attributes as Record<string, unknown>),
  )
  const positionSource = computed(() => knownPosition.value ?? 0)

  const {
    localValue: positionLocal,
    rangeValue: positionRange,
    trackStyle: positionTrackStyle,
    onInput: onPositionInput,
    onChange: onPositionChange,
    commit: commitPosition,
    cancelDrag: cancelPositionDrag,
  } = useSliderCommit(positionSource, {
    parse: (v: unknown) => parseInt(String(v), 10),
    onCommit: (pos: number) => {
      if (knownPosition.value == null) return false
      return setPosition(pos)
    },
    track: () => ({
      min: 0,
      max: 100,
      step: 1,
      color: 'var(--wk-accent, #ff9d2e)',
      colorEnd: 'var(--wk-accent-bright, #ffb358)',
      trackColor: 'var(--wk-line-soft, rgba(255, 255, 255, 0.07))',
    }),
  })

  const hasPositionControl = computed(() => coverHasPositionControl(liveEntity.value?.attributes?.supported_features))

  async function setPosition(pos: number) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId || knownPosition.value == null) return false
    return runCommand('设置窗帘位置失败', () =>
      callService('cover', 'set_cover_position', entityId, { position: pos }, '设置窗帘位置失败'),
    )
  }

  async function handleAction(action: string) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    return runCommand(coverActionErrorMessage(action), () =>
      callService('cover', action, entityId, undefined, coverActionErrorMessage(action)),
    )
  }

  const positionKnown = computed(() => knownPosition.value != null)
  const positionLabel = computed(() => (positionKnown.value ? String(positionLocal.value) : '未知'))

  return {
    liveEntity,
    entityName,
    stateLabel,
    isMoving,
    isBusy,
    positionLocal,
    positionRange,
    positionTrackStyle,
    onPositionInput,
    onPositionChange,
    commitPosition,
    cancelPositionDrag,
    hasPositionControl,
    handleAction,
    positionKnown,
    positionLabel,
  }
}
