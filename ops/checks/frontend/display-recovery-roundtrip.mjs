#!/usr/bin/env node
/**
 * 展示页「原页恢复」与 3D 授权监视器的状态机检查（上游 0.9.5）。
 *
 * ## 为什么需要
 *
 * 0.9.5 的两条修复都是**行为契约**，类型检查与 lint 完全看不见：
 *
 * 1. 展示页：一次网络抖动不能判成「连接已中断」（横幅 + 暂停设备控制），
 *    连续两次才算；恢复成功后计数必须归零。
 * 2. 3D 授权：授权仍在有效期内时，一次校验失败不能把状态打成 `unavailable`
 *    （会遮挡已加载的户型），而且重试间隔要按 3s / 5s / 10s / 15s 递进。
 *
 * 这两处只要退回旧写法（`refreshNow` 直接刷新并在失败时 `lost()`；固定 30s 重试），
 * 单测之外没有任何信号 —— 所以钉在这里。
 *
 * 用法：
 *   bun ops/checks/frontend/display-recovery-roundtrip.mjs
 * 退出码：0 通过，1 有不一致。
 */
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../')
const SRC = path.join(REPO_ROOT, 'homeos/frontend/src/studio')

const { createDisplayRecovery } = await import(path.join(SRC, 'display/recovery.ts'))
const { createAccessMonitor } = await import(path.join(SRC, 'bridge/access-monitor.ts'))

const failures = []
const checks = []

function check(name, condition, detail = '') {
  if (condition) checks.push(name)
  else failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

/** 假时钟：只记录「还有多久触发」，让退避间隔可断言。 */
function makeClock() {
  let now = 0
  let sequence = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout: (fn, delay) => {
      const id = ++sequence
      timers.set(id, { at: now + Math.max(0, Number(delay) || 0), fn })
      return id
    },
    clearTimeout: (id) => timers.delete(id),
    /** 尚未触发的定时器剩余毫秒（升序）。 */
    pending: () =>
      [...timers.values()]
        .map((timer) => timer.at - now)
        .filter((remaining) => remaining >= 0)
        .sort((left, right) => left - right),
    async advance(ms) {
      now += ms
      for (let round = 0; round < 20; round += 1) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= now)
          .sort((left, right) => left[1].at - right[1].at)
        if (!due.length) return
        for (const [id, timer] of due) {
          if (!timers.has(id)) continue
          timers.delete(id)
          timer.fn()
        }
        await flush()
      }
    },
  }
}

async function flush() {
  for (let index = 0; index < 20; index += 1) await Promise.resolve()
}

const temporaryError = () => Object.assign(new Error('boom'), { status: 502 })
const httpError = (status) => Object.assign(new Error('denied'), { status })

// --- 1. 展示页：一次抖动不中断，连续两次才中断 -------------------------------
{
  const clock = makeClock()
  const notifications = []
  let failing = true
  let blocked = null
  let starting = false
  const recovery = createDisplayRecovery({
    refresh: async () => {
      if (failing) throw temporaryError()
    },
    notify: (interrupted, haOffline) => notifications.push({ interrupted, haOffline }),
    block: (error) => {
      blocked = error
    },
    isStarting: () => starting,
    clock: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  })

  await recovery.check()
  check('首次临时失败：不判中断', recovery.interrupted === false, String(recovery.interrupted))
  check('首次临时失败：控制保持可用', recovery.controlsAvailable === true)
  check('首次临时失败：已排重试', recovery.retryPending === true)
  check(
    '首次临时失败：不发中断通知',
    notifications.every((item) => item.interrupted === false),
  )

  await recovery.check()
  check('连续两次失败：判中断', recovery.interrupted === true)
  check('连续两次失败：控制暂停', recovery.controlsAvailable === false)
  check(
    '连续两次失败：发了中断通知',
    notifications.some((item) => item.interrupted === true),
  )
  // epoch 是「中断代数」：首次静默失败不递增，进入中断时 +1（用于丢弃迟到的刷新结果）。
  check('连续两次失败：epoch 递增一次', recovery.epoch === 1, String(recovery.epoch))

  failing = false
  await recovery.check()
  check('恢复成功：清除中断', recovery.interrupted === false)
  check('恢复成功：控制恢复', recovery.controlsAvailable === true)

  // 计数必须归零：恢复之后的一次失败仍然是「第一次」，不能被上一轮计数带成中断。
  failing = true
  await recovery.check()
  check('恢复后计数归零：再次抖动不中断', recovery.interrupted === false)
  check('恢复后计数归零：控制仍可用', recovery.controlsAvailable === true)

  // 确定性失败（授权 / 许可）直接交回上层，不再重试。
  check('未阻塞确定性错误', blocked === null)
}

// --- 2. 展示页：首屏加载阶段的失败仍然要中断 --------------------------------
{
  const clock = makeClock()
  const recovery = createDisplayRecovery({
    refresh: async () => {
      throw temporaryError()
    },
    notify: () => {},
    block: () => {},
    isStarting: () => true,
    clock: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  })
  await recovery.check()
  check('首屏加载失败：立即中断（给重试入口）', recovery.interrupted === true)
  check('首屏加载失败：控制不可用', recovery.controlsAvailable === false)
}

// --- 3. 展示页：确定性错误不重试 -------------------------------------------
{
  const clock = makeClock()
  let blocked = null
  let attempts = 0
  const recovery = createDisplayRecovery({
    refresh: async () => {
      attempts += 1
      throw Object.assign(new Error('restricted'), { code: 'UI_PACK_RESTRICTED' })
    },
    notify: () => {},
    block: (error) => {
      blocked = error
    },
    isStarting: () => false,
    clock: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  })
  await recovery.check()
  check('确定性错误交回上层', blocked?.code === 'UI_PACK_RESTRICTED')
  check('确定性错误不再重试', recovery.stopped === true && attempts === 1, String(attempts))
}

// --- 4. 3D 授权：有效期内的临时失败不改状态，重试按 3/5/10/15s 递进 ---------
{
  const clock = makeClock()
  const states = []
  let mode = 'ok'
  const monitor = createAccessMonitor({
    requestGrant: async () => {
      if (mode === 'fail') throw temporaryError()
      if (mode === 'denied') throw httpError(403)
      if (mode === 'expired') throw httpError(401)
      return { allowed: true, validForSeconds: 60 }
    },
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
  })
  const unsubscribe = monitor.subscribe((state) => states.push(state))
  await flush()

  check('首次授权通过', monitor.isAllowed() === true)
  check('通过状态为 allowed', states.at(-1)?.status === 'allowed', states.at(-1)?.status)

  mode = 'fail'
  monitor.retry()
  await flush()
  check(
    '有效期内临时失败：不发布 unavailable',
    states.every((state) => state.status !== 'unavailable'),
  )
  check('有效期内临时失败：仍判定允许', monitor.isAllowed() === true)
  check('首次重试间隔 3s', clock.pending().includes(3_000), JSON.stringify(clock.pending()))

  monitor.retry()
  await flush()
  check('第二次重试间隔 5s', clock.pending().includes(5_000), JSON.stringify(clock.pending()))
  monitor.retry()
  await flush()
  check('第三次重试间隔 10s', clock.pending().includes(10_000), JSON.stringify(clock.pending()))
  monitor.retry()
  await flush()
  check('第四次重试间隔 15s', clock.pending().includes(15_000), JSON.stringify(clock.pending()))

  unsubscribe()
}

// --- 5. 3D 授权：确定性拒绝立即落 denied / unavailable ---------------------
{
  for (const [mode, expected, code] of [
    ['denied', 'denied', '3D-A02'],
    ['expired', 'unavailable', '3D-A01'],
  ]) {
    const clock = makeClock()
    const states = []
    const monitor = createAccessMonitor({
      requestGrant: async () => {
        if (mode === 'denied') throw httpError(403)
        throw httpError(401)
      },
      now: clock.now,
      setTimer: clock.setTimeout,
      clearTimer: clock.clearTimeout,
    })
    const unsubscribe = monitor.subscribe((state) => states.push(state))
    await flush()
    const last = states.at(-1)
    check(`确定性失败 ${mode}：状态 ${expected}`, last?.status === expected, last?.status)
    check(`确定性失败 ${mode}：短码 ${code}`, last?.code === code, last?.code)
    unsubscribe()
  }
}

// --- 6. 3D 授权：授权过期后的失败必须发布 unavailable ----------------------
{
  const clock = makeClock()
  const states = []
  let mode = 'ok'
  const monitor = createAccessMonitor({
    requestGrant: async () => {
      if (mode === 'fail') throw temporaryError()
      return { allowed: true, validForSeconds: 1 }
    },
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
  })
  const unsubscribe = monitor.subscribe((state) => states.push(state))
  await flush()
  check('短有效期授权已通过', monitor.isAllowed() === true)

  mode = 'fail'
  // 有效期内的一次失败：刷新器在 500ms 后重试。
  await clock.advance(500)
  check(
    '有效期内失败不改状态',
    states.every((state) => state.status !== 'unavailable'),
  )
  // 授权到期：到期定时器把状态切回 checking。
  await clock.advance(600)
  check('到期后进入 checking', states.at(-1)?.status === 'checking', states.at(-1)?.status)
  // 下一次重试失败且授权已过期：此时才允许发布 unavailable。
  await clock.advance(4_000)
  let published = null
  for (let index = states.length - 1; index >= 0; index -= 1) {
    if (states[index].status === 'unavailable') {
      published = states[index]
      break
    }
  }
  check('过期后失败发布 unavailable', published?.code === '3D-A03', published?.code)
  unsubscribe()
}

// --- 汇总 -------------------------------------------------------------------
if (failures.length) {
  console.error(`展示页恢复 / 3D 授权检查失败：${failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`展示页恢复 / 3D 授权检查通过：${checks.length} 项`)
