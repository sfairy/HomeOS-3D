/** `createBootController` 契约自检：epoch / 并发挂载 / 失败回收 / 串行 teardown 链。 */
import { createBootController } from '../../../../homeos/frontend/src/studio/platform/boot-controller'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

// 1. boot 抛错：先 onError、再回收已登记 teardown、返回 false；重试可成功。
{
  const order: string[] = []
  let attempt = 0
  const controller = createBootController({
    name: 'selftest-boot-error',
    boot: async (ctx) => {
      attempt += 1
      ctx.registerTeardown(() => {
        order.push(`teardown-${attempt}`)
      })
      if (attempt === 1) throw new Error('boot boom')
    },
    onError: () => {
      order.push('onError')
    },
  })
  const first = await controller.mount()
  check('boot 抛错返回 false', first === false)
  check('失败时先 onError 再执行 teardown', order.join(',') === 'onError,teardown-1', order.join(','))
  const second = await controller.mount()
  check('失败后重试成功', second === true)
  await controller.unmount()
  check('重试后的 teardown 执行', order.includes('teardown-2'), order.join(','))
}

// 2. teardown 抛错不阻断同链后续 teardown 与下一次挂载。
{
  const order: string[] = []
  let mounts = 0
  const controllerA = createBootController({
    name: 'selftest-teardown-error',
    boot: (ctx) => {
      mounts += 1
      ctx.registerTeardown(() => {
        throw new Error('teardown boom')
      })
      ctx.registerTeardown(() => {
        order.push('second')
      })
    },
  })
  await controllerA.mount()
  await controllerA.unmount()
  check('teardown 抛错后同实例其余 teardown 仍执行', order.includes('second'), order.join(','))
  const controllerB = createBootController({
    name: 'selftest-teardown-error',
    boot: () => {
      mounts += 1
      order.push('next-boot')
    },
  })
  await controllerB.mount()
  check('teardown 抛错后下一实例仍可挂载', mounts === 2 && order.includes('next-boot'))
}

// 3. 快速进出：boot 等待期间 unmount，旧引导不得继续注册或执行后半段；新 mount 能完整跑完。
{
  let releaseFirst: (() => void) | null = null
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const events: string[] = []
  const controller = createBootController({
    name: 'selftest-rapid-unmount',
    boot: async (ctx) => {
      events.push(`boot-${ctx.epoch}`)
      if (ctx.epoch === 1) {
        await firstGate
        if (ctx.isCurrent()) events.push('stale-continued')
        ctx.registerTeardown(() => events.push('stale-teardown'))
        return
      }
      events.push(`done-${ctx.epoch}`)
      ctx.registerTeardown(() => events.push(`teardown-${ctx.epoch}`))
    },
  })
  const first = controller.mount()
  await flush()
  while (!releaseFirst) await Promise.resolve()
  const unmount = controller.unmount()
  const second = controller.mount()
  const secondEpoch = controller.getEpoch()
  releaseFirst()
  const [firstResult, secondResult] = await Promise.all([first, second, unmount])
  check('过期的旧引导返回 false', firstResult === false, JSON.stringify({ firstResult, secondResult }))
  check('新引导完整跑完', secondResult === true)
  check('旧引导未执行后半段', !events.includes('stale-continued'), events.join(','))
  check('旧引导过期登记仍被回收', events.includes('stale-teardown'), events.join(','))
  check('新引导执行并登记回收', events.includes(`done-${secondEpoch}`), events.join(','))
  await controller.unmount()
  check('新引导 teardown 执行', events.includes(`teardown-${secondEpoch}`), events.join(','))
}

// 4. 不同实例共享同名串行链：旧实例 teardown 未结束时新实例 boot 必须等待。
{
  let releaseTeardown: (() => void) | null = null
  const teardownGate = new Promise<void>((resolve) => {
    releaseTeardown = resolve
  })
  const events: string[] = []
  const oldController = createBootController({
    name: 'selftest-shared-chain',
    boot: (ctx) => {
      ctx.registerTeardown(async () => {
        events.push('teardown-start')
        await teardownGate
        events.push('teardown-end')
      })
    },
  })
  await oldController.mount()
  const oldUnmount = oldController.unmount()
  const newController = createBootController({
    name: 'selftest-shared-chain',
    boot: () => {
      events.push('new-boot')
    },
  })
  const newMount = newController.mount()
  await flush()
  check('新实例等待旧实例 teardown', events.join(',') === 'teardown-start', events.join(','))
  releaseTeardown?.()
  await Promise.all([oldUnmount, newMount])
  check('旧 teardown 结束后新实例才引导', events.join(',') === 'teardown-start,teardown-end,new-boot', events.join(','))
}

// 5. 同代次并发 mount 复用同一个 Promise；onError 抛错不阻断 teardown。
{
  let bootCount = 0
  const controller = createBootController({
    name: 'selftest-concurrent',
    boot: async (ctx) => {
      bootCount += 1
      await Promise.resolve()
      ctx.registerTeardown(() => {})
      throw new Error('boom')
    },
    onError: () => {
      throw new Error('handler boom')
    },
  })
  const a = controller.mount()
  const b = controller.mount()
  check('并发 mount 返回同一个 Promise', a === b)
  const [ra, rb] = await Promise.all([a, b])
  check('并发 mount 只引导一次', bootCount === 1 && ra === false && rb === false, String(bootCount))
}

// 6. canRun 为 false 时不引导。
{
  let ran = false
  const controller = createBootController({
    name: 'selftest-can-run',
    canRun: () => false,
    boot: () => {
      ran = true
    },
  })
  const result = await controller.mount()
  check('canRun=false 不引导且返回 false', result === false && !ran)
}

if (failures.length) {
  console.error(`BootController 自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('BootController 自检通过：epoch / 并发挂载 / 失败回收 / 串行链 / canRun 契约成立。')
