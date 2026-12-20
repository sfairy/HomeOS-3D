import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearStudioInstance,
  hasActiveStudio,
  peekStudioRenderLoop,
  registerStudioInstance,
  setStudioRenderLoop,
  takeStudioAbort,
  takeStudioDispose,
  takeStudioFlush,
} from '@/studio/authoring/boot/session'

describe('studio boot session singleton', () => {
  beforeEach(() => {
    clearStudioInstance()
  })

  it('rejects a second boot while an instance is registered', () => {
    expect(hasActiveStudio()).toBe(false)
    registerStudioInstance({ dispose: () => undefined })
    expect(hasActiveStudio()).toBe(true)
    clearStudioInstance()
    expect(hasActiveStudio()).toBe(false)
  })

  it('exposes abort, flush and dispose handles independently for teardown ordering', async () => {
    const order: string[] = []
    const flush = vi.fn(async () => {
      order.push('flush')
    })
    const abort = vi.fn(() => order.push('abort'))
    const dispose = vi.fn(() => order.push('dispose'))
    registerStudioInstance({ dispose, flush, abort })

    takeStudioAbort()?.()
    await takeStudioFlush()?.()
    takeStudioDispose()?.()
    expect(order).toEqual(['abort', 'flush', 'dispose'])
  })

  it('tracks a render loop registered after boot so teardown can dispose it', () => {
    registerStudioInstance({ dispose: () => undefined })
    expect(peekStudioRenderLoop()).toBeNull()
    const renderLoop = { dispose: vi.fn() }
    setStudioRenderLoop(renderLoop)
    expect(peekStudioRenderLoop()).toBe(renderLoop)
    clearStudioInstance()
    expect(peekStudioRenderLoop()).toBeNull()
  })
})
