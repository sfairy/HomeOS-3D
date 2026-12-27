/* 原 useSliderCommit.ts 的实现 */
import { ref, watch, unref, computed, getCurrentScope, onScopeDispose, type MaybeRefOrGetter } from 'vue'
import { snapToSliderStep } from '@/core/ui/progress-bar-gradient'
import { sliderTrackStyle } from '@/core/ui/progress-bar'

type SliderTrackOpts = {
  min?: number
  max?: number
  step?: number
  value?: number
  variant?: string
  color?: string
  colorEnd?: string
  trackColor?: string
  colorValue?: number
  [key: string]: unknown
}

type SliderCommitResult = void | boolean | Promise<void | boolean>

type SliderCommitOptions = {
  /** 返回 `false` 或 reject 的 Promise 时，滑块回滚到实体当前值。 */
  onCommit?: (nextValue: number) => SliderCommitResult
  parse?: (v: unknown) => number
  track?: SliderTrackOpts | (() => SliderTrackOpts) | null
  /** 回调入参使用双变（bivariant），便于调用方解构必填的 min/max/step */
  buildTrackStyle?:
    | {
        bivarianceHack(value: number, trackOpts: SliderTrackOpts): Record<string, string | number | undefined>
      }['bivarianceHack']
    | null
}

/**
 * 拖拽本地滑块值并在释放/变更时提交。
 * 拖拽与提交期间忽略外部源更新；提交失败或取消拖拽时回滚到实体值；
 * 提交期间锁定，避免 mouseup / change / touchend 重复下发同一条命令。
 *
 * @param {import('vue').MaybeRefOrGetter<number>} source
 * @param {{
 *   onCommit?: (val: number) => void | boolean | Promise<void | boolean>
 *   parse?: (v: unknown) => number
 *   track?: Record<string, unknown> | (() => Record<string, unknown>) — 轨道样式选项（不含 value）；传函数以便读取动态 min/max/step
 *   buildTrackStyle?: (value: number, trackOpts: Record<string, unknown>) => Record<string, unknown> — 自定义轨道 CSS 变量
 * }} [options]
 */
export function useSliderCommit(
  source: MaybeRefOrGetter<number>,
  { onCommit, parse = (v: unknown) => Number(v), track = null, buildTrackStyle = null }: SliderCommitOptions = {},
) {
  const isDragging = ref(false)
  const isCommitting = ref(false)
  let disposed = false
  let lastCommittedValue: number | null = null

  function resolveTrackOpts(): SliderTrackOpts {
    return typeof track === 'function' ? track() : track || {}
  }
  function alignToStep(value: unknown) {
    const opts = resolveTrackOpts()
    const { step, min, max } = opts
    if (step != null && step > 0 && min != null && max != null) {
      return snapToSliderStep(Number(value), min, max, step)
    }
    return Number(value)
  }
  function parseAligned(value: unknown): number | null {
    if (value == null || value === '') return null
    const parsed = parse(value)
    if (!Number.isFinite(parsed)) return null
    const aligned = alignToStep(parsed)
    return Number.isFinite(aligned) ? aligned : null
  }
  function readSourceValue(): number | null {
    return parseAligned(unref(source))
  }

  const initialSourceValue = readSourceValue()
  const localValue = ref(initialSourceValue ?? 0)
  let lastSourceValue = initialSourceValue ?? localValue.value

  watch(
    () => unref(source),
    (v) => {
      if (disposed) return
      const nextValue = parseAligned(v)
      if (nextValue == null) return
      lastSourceValue = nextValue
      if (!isDragging.value && !isCommitting.value) localValue.value = nextValue
    },
    { immediate: true },
  )

  const rangeValue = computed(() => alignToStep(localValue.value))
  const trackStyle =
    track || buildTrackStyle
      ? computed(() => {
          const opts = resolveTrackOpts()
          const currentValue = rangeValue.value
          if (buildTrackStyle) return buildTrackStyle(currentValue, opts)
          return sliderTrackStyle({ ...opts, value: currentValue, step: opts.step })
        })
      : undefined

  function rollbackToSource() {
    const sourceValue = readSourceValue()
    localValue.value = sourceValue ?? lastSourceValue
  }
  function onInput(e: Event | { target?: { value?: string } } | number | string) {
    if (disposed || isCommitting.value) return
    const raw = typeof e === 'object' && e != null && 'target' in e ? (e.target as { value?: string })?.value : e
    const nextValue = parseAligned(raw)
    if (nextValue == null) return
    isDragging.value = true
    localValue.value = nextValue
  }
  function runCommit(nextValue: number) {
    if (disposed) return
    lastCommittedValue = nextValue
    let result: SliderCommitResult
    try {
      result = onCommit?.(nextValue)
    } catch {
      lastCommittedValue = null
      rollbackToSource()
      return
    }
    if (result === false) {
      lastCommittedValue = null
      rollbackToSource()
      return
    }
    isCommitting.value = true
    const settle = (ok: boolean) => {
      if (disposed) return
      isCommitting.value = false
      if (!ok) {
        lastCommittedValue = null
        rollbackToSource()
      }
    }
    if (result && typeof (result as Promise<void | boolean>).then === 'function') {
      ;(result as Promise<void | boolean>).then(
        (value) => settle(value !== false),
        () => settle(false),
      )
    } else {
      // 同步回调也锁定到微任务结束，防止 mouseup + change 同一轮重复下发。
      queueMicrotask(() => settle(true))
    }
  }
  function commit() {
    if (disposed || isCommitting.value || !isDragging.value) return
    isDragging.value = false
    runCommit(localValue.value)
  }
  function onChange(e: Event | { target?: { value?: string } } | number | string) {
    if (disposed || isCommitting.value) return
    const raw =
      typeof e === 'object' && e != null && 'target' in e ? (e.target as { value?: string })?.value : localValue.value
    const nextValue = parseAligned(raw)
    if (nextValue == null) return
    const hadDrag = isDragging.value
    localValue.value = nextValue
    isDragging.value = false
    if (!hadDrag && nextValue === lastCommittedValue) return
    runCommit(nextValue)
  }
  function cancelDrag() {
    if (disposed || !isDragging.value) return
    isDragging.value = false
    rollbackToSource()
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      isDragging.value = false
      isCommitting.value = false
    })
  }

  return {
    localValue,
    rangeValue,
    trackStyle,
    isDragging,
    isCommitting,
    onInput,
    onChange,
    commit,
    cancelDrag,
    onPointerCancel: cancelDrag,
    onBlur: cancelDrag,
  }
}
