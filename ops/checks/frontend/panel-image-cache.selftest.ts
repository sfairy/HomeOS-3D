/** 面板图片缓存自检（bun 直接执行 TS）：静态图淘汰/移除释放 src，特效图 loadedSources 有界且停止时释放。 */
import {
  RuntimeEffectImageLoader,
  RuntimeStaticImageCache,
} from '../../../homeos/frontend/src/studio/panel-renderer/caches'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

type FakeImage = {
  src: string
  decoding: string
  fetchPriority: string
  complete: boolean
  naturalWidth: number
  dataset: Record<string, string>
  isConnected: boolean
  removedCount: number
  removeAttribute: (name: string) => void
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  emit: (type: string) => void
}

function makeFakeImage(): FakeImage {
  const listeners = new Map<string, Set<() => void>>()
  const image: FakeImage = {
    src: '',
    decoding: '',
    fetchPriority: '',
    complete: false,
    naturalWidth: 1,
    dataset: {},
    isConnected: true,
    removedCount: 0,
    removeAttribute(name: string) {
      if (name !== 'src') return
      if (image.src) image.removedCount += 1
      image.src = ''
    },
    addEventListener(type: string, listener: () => void) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener)
    },
    emit(type: string) {
      for (const listener of [...(listeners.get(type) || [])]) listener()
    },
  }
  return image
}

type TimerHandle = ReturnType<typeof setTimeout>
const noopTimer = (): TimerHandle => 1 as unknown as TimerHandle
const noopClear = (_timerHandle: TimerHandle): void => undefined

// ── 1. setSources 移除不在期望集合内的已解码图片时释放 src
{
  const cache = new RuntimeStaticImageCache({ setTimer: noopTimer, clearTimer: noopClear })
  const keep = makeFakeImage()
  const drop = makeFakeImage()
  keep.src = '/keep.webp'
  drop.src = '/drop.webp'
  cache.decodedImages.set('/keep.webp', keep as unknown as HTMLImageElement)
  cache.decodedImages.set('/drop.webp', drop as unknown as HTMLImageElement)
  cache.setSources(['/keep.webp'])
  check('setSources 保留期望图片', cache.decodedImages.has('/keep.webp') && keep.removedCount === 0)
  check(
    'setSources 移除图片并释放 src',
    !cache.decodedImages.has('/drop.webp') && drop.removedCount === 1 && drop.src === '',
  )
}

// ── 2. trimDecodedImages 超上限时淘汰并释放 src（优先保留 prioritySources）
{
  const cache = new RuntimeStaticImageCache({ maxDecoded: 2, setTimer: noopTimer, clearTimer: noopClear })
  const a = makeFakeImage()
  const b = makeFakeImage()
  const c = makeFakeImage()
  a.src = '/a.webp'
  b.src = '/b.webp'
  c.src = '/c.webp'
  cache.decodedImages.set('/a.webp', a as unknown as HTMLImageElement)
  cache.decodedImages.set('/b.webp', b as unknown as HTMLImageElement)
  cache.decodedImages.set('/c.webp', c as unknown as HTMLImageElement)
  cache.prioritySources.add('/c.webp')
  cache.trimDecodedImages()
  check('trim 控制解码图片上限', cache.decodedImages.size === 2)
  check('trim 优先淘汰非优先最旧图片并释放 src', !cache.decodedImages.has('/a.webp') && a.removedCount === 1)
  check('trim 保留优先图片', cache.decodedImages.has('/c.webp') && cache.decodedImages.has('/b.webp'))
}

// ── 3. stop 清理已解码图片时释放 src
{
  const cache = new RuntimeStaticImageCache({ setTimer: noopTimer, clearTimer: noopClear })
  const x = makeFakeImage()
  const y = makeFakeImage()
  x.src = '/x.webp'
  y.src = '/y.webp'
  cache.decodedImages.set('/x.webp', x as unknown as HTMLImageElement)
  cache.decodedImages.set('/y.webp', y as unknown as HTMLImageElement)
  cache.loadedSources.add('/x.webp')
  cache.stop()
  check(
    'stop 释放全部已解码图片 src',
    x.removedCount === 1 && y.removedCount === 1 && cache.decodedImages.size === 0 && cache.loadedSources.size === 0,
  )
}

// ── 4. 加载失败时释放临时图片 src；加载成功进入缓存
{
  const created: FakeImage[] = []
  const cache = new RuntimeStaticImageCache({
    createImage: () => {
      const image = makeFakeImage()
      created.push(image)
      return image as unknown as HTMLImageElement
    },
    setTimer: noopTimer,
    clearTimer: noopClear,
  })
  cache.desiredSources.add('/ok.webp')
  cache.start({ source: '/ok.webp', active: true })
  const okImage = created[0]
  okImage.src = '/ok.webp'
  okImage.emit('load')
  check('加载成功写入 decodedImages', cache.decodedImages.get('/ok.webp') === (okImage as unknown as HTMLImageElement))
  check('加载成功保留 src', okImage.src === '/ok.webp' && okImage.removedCount === 0)

  cache.desiredSources.add('/bad.webp')
  cache.start({ source: '/bad.webp', active: true })
  const badImage = created[1]
  badImage.src = '/bad.webp'
  badImage.emit('error')
  check('加载失败释放 src', badImage.src === '' && badImage.removedCount === 1)
  check('加载失败不进入缓存', !cache.decodedImages.has('/bad.webp'))
}

// ── 5. RuntimeEffectImageLoader loadedSources 有界且维持最近使用顺序
{
  const loader = new RuntimeEffectImageLoader({ maxLoadedSources: 16, setTimer: noopTimer, clearTimer: noopClear })
  for (let index = 0; index < 20; index++) loader.trackLoadedSource(`/effect-${index}.webp`)
  check('effect loadedSources 不超过上限', loader.loadedSources.size === 16)
  check(
    'effect loadedSources 淘汰最旧条目',
    !loader.loadedSources.has('/effect-0.webp') && loader.loadedSources.has('/effect-19.webp'),
  )
  loader.trackLoadedSource('/effect-5.webp')
  check(
    'effect loadedSources 命中刷新最近顺序',
    loader.loadedSources.size === 16 && loader.loadedSources.has('/effect-5.webp'),
  )
}

// ── 6. RuntimeEffectImageLoader stop 取消在途加载时释放 src
{
  const loader = new RuntimeEffectImageLoader({ setTimer: noopTimer, clearTimer: noopClear })
  const image = makeFakeImage()
  image.dataset.effectPendingSource = '/effect-active.webp'
  loader.start({ image, source: '/effect-active.webp' })
  image.src = '/effect-active.webp'
  loader.stop()
  check('effect stop 释放在途图片 src', image.src === '' && image.removedCount === 1)
  check(
    'effect stop 清空状态',
    loader.activeLoads.size === 0 && loader.inFlight === 0 && loader.loadedSources.size === 0,
  )
}

if (failures.length) {
  console.error(`panel-image-cache 自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(
  'panel-image-cache 自检通过：静态图移除/淘汰/停止释放 src、加载失败释放、特效图 loadedSources 有界与停止释放均通过。',
)
