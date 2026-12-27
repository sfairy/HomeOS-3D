/** 2D 滑块提交：失败回滚、防重复提交、取消拖拽与作用域销毁清理。 */
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'

import { useSliderCommit } from '../../../../homeos/frontend/src/modules/entities/composables/use-slider-commit'

const tick = async () => {
  await nextTick()
  await Promise.resolve()
}

// ── 取消拖拽 / pointercancel / blur 回滚，且拖拽期间忽略外部源更新
{
  const source = ref(50)
  const commits: number[] = []
  const slider = useSliderCommit(source, {
    onCommit: (value) => {
      commits.push(value)
    },
    track: () => ({ min: 0, max: 100, step: 1 }),
  })

  slider.onInput({ target: { value: '80' } })
  assert.equal(slider.localValue.value, 80)
  assert.equal(slider.isDragging.value, true)

  // 外部实体状态更新不应打断拖拽中的本地值
  source.value = 60
  await tick()
  assert.equal(slider.localValue.value, 80)

  slider.onPointerCancel()
  assert.equal(slider.isDragging.value, false)
  assert.equal(slider.localValue.value, 60, '取消拖拽应回滚到实体当前值')
  assert.equal(commits.length, 0)

  slider.onInput({ target: { value: '72' } })
  slider.onBlur()
  assert.equal(slider.isDragging.value, false)
  assert.equal(slider.localValue.value, 60)
}

// ── onCommit 返回 false / 抛错时回滚
{
  const source = ref(40)
  const failing = useSliderCommit(source, {
    onCommit: () => false,
    track: { min: 0, max: 100, step: 1 },
  })
  failing.onInput({ target: { value: '90' } })
  failing.commit()
  assert.equal(failing.isDragging.value, false)
  assert.equal(failing.localValue.value, 40, '同步失败应回滚')

  const throwing = useSliderCommit(source, {
    onCommit: () => {
      throw new Error('boom')
    },
    track: { min: 0, max: 100, step: 1 },
  })
  throwing.onInput({ target: { value: '10' } })
  throwing.commit()
  assert.equal(throwing.localValue.value, 40, '抛出异常应回滚')
}

// ── 异步提交：在途期间锁定防重复，reject / resolve(false) 回滚，成功保持
{
  const source = ref(20)
  let callCount = 0
  let rejectCommit!: (error: Error) => void
  const slider = useSliderCommit(source, {
    onCommit: () => {
      callCount += 1
      return new Promise<void>((_resolve, reject) => {
        rejectCommit = reject
      })
    },
    track: { min: 0, max: 100, step: 1 },
  })

  slider.onInput({ target: { value: '88' } })
  slider.commit()
  assert.equal(callCount, 1)
  assert.equal(slider.isCommitting.value, true)
  assert.equal(slider.localValue.value, 88)

  // 同一轮 mouseup / change 重复触发不应再次下发
  slider.commit()
  slider.onChange({ target: { value: '88' } })
  assert.equal(callCount, 1, '提交在途期间应防重复')

  rejectCommit(new Error('network'))
  await tick()
  assert.equal(slider.isCommitting.value, false)
  assert.equal(slider.localValue.value, 20, '异步失败应回滚到实体值')

  // 失败后可重试
  slider.onInput({ target: { value: '66' } })
  slider.commit()
  assert.equal(callCount, 2)
  rejectCommit(new Error('still failing'))
  await tick()
  assert.equal(slider.localValue.value, 20)
}

// ── resolve(false) 回滚；resolve(true) 成功保持
{
  const source = ref(30)
  let result = false
  const slider = useSliderCommit(source, {
    onCommit: () => Promise.resolve(result),
    track: { min: 0, max: 100, step: 1 },
  })
  slider.onInput({ target: { value: '55' } })
  slider.commit()
  await tick()
  assert.equal(slider.localValue.value, 30, 'resolve(false) 应回滚')

  result = true
  slider.onInput({ target: { value: '55' } })
  slider.commit()
  await tick()
  assert.equal(slider.localValue.value, 55, '成功提交保留本地值')
  assert.equal(slider.isCommitting.value, false)
}

// ── 不经指针释放、直接 change（键盘/点击轨道）也能提交，且失败回滚
{
  const source = ref(10)
  const commits: number[] = []
  const slider = useSliderCommit(source, {
    onCommit: (value) => {
      commits.push(value)
      return false
    },
    track: { min: 0, max: 100, step: 1 },
  })
  slider.onChange({ target: { value: '25' } })
  assert.deepEqual(commits, [25])
  assert.equal(slider.localValue.value, 10)
}

// ── 作用域销毁重置拖拽状态并忽略后续输入
{
  const source = ref(5)
  const scope = effectScope()
  let slider!: ReturnType<typeof useSliderCommit>
  scope.run(() => {
    slider = useSliderCommit(source, {
      onCommit: () => Promise.resolve(true),
      track: { min: 0, max: 100, step: 1 },
    })
  })
  slider.onInput({ target: { value: '45' } })
  assert.equal(slider.isDragging.value, true)
  scope.stop()
  assert.equal(slider.isDragging.value, false)
  assert.equal(slider.isCommitting.value, false)
  slider.onInput({ target: { value: '70' } })
  assert.notEqual(slider.localValue.value, 70, '销毁后不再响应输入')
}

console.log('slider-commit: 回滚 / 防重复 / 取消与卸载重置通过')
