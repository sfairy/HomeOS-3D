import * as three from '/static/vendor/three/0.187.0/three.module.min.js'
import { lampItemTypeSet } from '../items/item-catalog'

// ===== asset-preview.ts =====
/**
 * 素材悬停预览的离屏缩略图（`studio-asset-preview.js` 的渲染部分）。
 *
 * 做法是「一个常驻的 224×168 离屏 WebGL 渲染器 + LRU 图片缓存」：
 * 鼠标停在卡片上一会儿才渲染一次，之后命中缓存直接换 `img.src`。
 * 这样既有真实模型缩略图，又不会把 hover 变成连续渲染事故。
 *
 * 三条硬约束：
 * 1. **不能 dispose 共享几何 / 材质**：模型克隆体引用的是外部模型管理器的共享资源，
 * 在这里 dispose 会让编辑区里的同一件家具一起消失。只做 `remove`。
 * 2. **渲染器单例**：每次 hover 建一个 WebGLRenderer 会很快耗尽上下文（浏览器上限约 16 个）。
 * 3. **取景按包围盒**：模型原点各不相同，必须先居中再套正交相机，否则缩略图偏到画外。
 */

/** 缩略图尺寸（与 CSS 一致，`img` 固定 224×168）。 */
const THUMBNAIL_WIDTH = 224
const THUMBNAIL_HEIGHT = 168
/** LRU 上限：覆盖素材库一屏的量即可，再多就是白占内存。 */
const CACHE_LIMIT = 64
/** 发光材质的默认颜色（同值）。 */
const LIGHT_EMISSIVE_COLOR = 0xffdcaa

interface ThumbnailItem {
  type: string
  width?: number
  depth?: number
  height?: number
  color?: string
  [key: string]: unknown
}

export interface AssetThumbnailRenderer {
  /** 命中缓存立即返回；未命中时渲染并写入缓存。 */
  render: (key: string, item: ThumbnailItem) => Promise<string>
  dispose: () => void
}

/** 极简 LRU：Map 的插入顺序即使用顺序，命中时重新 set 一次提到队尾。 */
function remember(cache: Map<string, string>, key: string, value: string): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** 灯带 / 筒灯的「发光区域示意」：一个薄盒或圆柱 + 自发光面。 */
function buildLightAreaPreview(item: ThumbnailItem): three.Group {
  const group = new three.Group()
  const width = Number(item.width || 0.3)
  const depth = Number(item.depth || 0.3)
  const bodyColor = item.color ? new three.Color(item.color).getHex() : 0x9aa5b7
  const body = new three.MeshStandardMaterial({ color: bodyColor, roughness: 0.65 })
  const glow = new three.MeshStandardMaterial({
    color: LIGHT_EMISSIVE_COLOR,
    emissive: LIGHT_EMISSIVE_COLOR,
    emissiveIntensity: 0.6,
    roughness: 0.8,
  })
  if (item.type === 'downlight') {
    group.add(new three.Mesh(new three.CylinderGeometry(width / 2, width / 2, 0.035, 40), body))
    const disc = new three.Mesh(new three.CylinderGeometry(width * 0.42, width * 0.42, 0.005, 40), glow)
    disc.position.y = 0.02
    group.add(disc)
    return group
  }
  group.add(new three.Mesh(new three.BoxGeometry(width, 0.035, depth), body))
  const panel = new three.Mesh(new three.BoxGeometry(width * 0.92, 0.005, depth * 0.92), glow)
  panel.position.y = 0.02
  group.add(panel)
  return group
}

/** 无外部模型时的兜底：用目录尺寸画一个盒子，至少形状比例是对的。 */
function buildFallbackBox(item: ThumbnailItem): three.Group {
  const group = new three.Group()
  const material = new three.MeshStandardMaterial({
    color: item.color ? new three.Color(item.color).getHex() : 0x9aa5b7,
    roughness: 0.72,
  })
  const mesh = new three.Mesh(
    new three.BoxGeometry(Number(item.width || 0.4), Number(item.height || 0.4), Number(item.depth || 0.4)),
    material,
  )
  group.add(mesh)
  return group
}

interface ModelManagerLike {
  modelTypeForItem: (item: unknown) => string
  hasExternalModelForItem: (item: unknown) => boolean
  loadExternalItemModel: (modelType: string) => Promise<unknown>
  addExternalItemModel: (parent: unknown, item: unknown, options?: unknown) => boolean
}

/**
 * 缩略图只需要两样东西：外部模型管理器 + 材质取参。
 *
 * **管理器挂在 runtime 上**（`boot` 对象字面量里的 getter），不在 `appCtx` 里。
 * 早先这里按 `appCtx.externalModelRegistry` 取，永远拿不到管理器，
 * 于是每张卡片都走进 `buildFallbackBox` —— 悬停看到的是一块与实物无关的灰盒子。
 */
type RuntimeLike = {
  externalModelRegistry?: ModelManagerLike
  /** 与场景里同一套材质取参（场景风格 / 材质风格 / 逐槽覆盖）。 */
  materialLoadOptionsForItem?: (item: unknown) => unknown
  /**
   * 程序化件（无 GLB）的真实几何：与场景同一套 `buildItemModel` 分派。
   *
   * 没有它时这些卡片只能画一块按尺寸缩放的灰盒子 —— 壁挂炉 / 浴霸 / 吊扇 / 摄像头
   * 这类「外形全靠几何细节说话」的件，盒子预览等于没有预览。
   */
  buildItemModel?: (item: unknown) => unknown
}

function createRendererContext(): { renderer: three.WebGLRenderer; scene: three.Scene } {
  const renderer = new three.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false })
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2))
  renderer.setSize(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT)
  renderer.outputColorSpace = three.SRGBColorSpace
  renderer.toneMapping = three.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.15
  const scene = new three.Scene()
  scene.add(new three.HemisphereLight(0xffffff, 0x82796d, 2.4))
  const keyLight = new three.DirectionalLight(0xffffff, 3)
  keyLight.position.set(4, 7, 5)
  scene.add(keyLight)
  return { renderer, scene }
}

/** 按包围盒居中 + 正交取景，返回相机（同一套公式）。 */
function frameObject(object: three.Object3D, modelType = ''): three.OrthographicCamera | null {
  const box = new three.Box3().setFromObject(object)
  if (box.isEmpty()) return null
  const center = box.getCenter(new three.Vector3())
  const size = box.getSize(new three.Vector3())
  object.position.sub(center)
  const extent = Math.max(size.x, size.y, size.z, 0.05) * 1.1
  // 细高件（旋转楼梯 / 浴霸）按正方形包围盒取景会留大片空白：把视口收进去，
  // 让缩略图里主体占满画面（上游同一组 zoom 值）。
  const zoom = modelType === 'spiral-stairs' || modelType === 'bath-heater' ? 1.65 : 1
  const aspect = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT
  const halfHeight = extent / zoom
  const camera = new three.OrthographicCamera(
    -halfHeight * aspect,
    halfHeight * aspect,
    halfHeight,
    -halfHeight,
    0.001,
    extent * 30,
  )
  camera.position.set(extent * 4, extent * 3, extent * 4)
  camera.lookAt(0, 0, 0)
  camera.updateProjectionMatrix()
  return camera
}

export function createAssetThumbnailRenderer(runtime: RuntimeLike): AssetThumbnailRenderer {
  const cache = new Map<string, string>()
  let context: { renderer: three.WebGLRenderer; scene: three.Scene } | null = null
  let disposed = false
  /** 串行化：同一时刻只允许一次渲染，避免多张卡片同时抢一个 WebGL 上下文。 */
  let queue: Promise<unknown> = Promise.resolve()

  const ensureContext = () => {
    context ||= createRendererContext()
    return context
  }

  /**
   * 程序化件：直接借用场景的 `buildItemModel`。
   *
   * 只有「没有外部模型」的类型会走到这里；返回空组（比如分派族全未命中）时
   * 退回按尺寸画的盒子，保证任何一张卡都有预览。
   */
  const buildProceduralObject = (item: ThumbnailItem): three.Object3D | null => {
    if (typeof runtime.buildItemModel !== 'function') return null
    try {
      const object = runtime.buildItemModel(item) as three.Object3D | null
      return object && object.children.length ? object : null
    } catch {
      // 程序化构建依赖运行期状态（楼层 / 墙体），异常时宁可退回盒子也不要空着。
      return null
    }
  }

  /** 取模型：外部 GLB 优先，程序化件用真实几何，灯光走发光示意图。 */
  const buildObject = async (item: ThumbnailItem): Promise<three.Object3D | null> => {
    if (lampItemTypeSet.has(item.type)) return buildLightAreaPreview(item)
    const manager = runtime.externalModelRegistry
    if (!manager || !manager.hasExternalModelForItem(item)) {
      return buildProceduralObject(item) ?? buildFallbackBox(item)
    }
    try {
      await manager.loadExternalItemModel(manager.modelTypeForItem(item))
    } catch {
      return null
    }
    const group = new three.Group()
    // 材质取参与场景同源：漏了这一层，缩略图就是默认冷色，和实际摆放的暖木色对不上。
    const loadOptions = runtime.materialLoadOptionsForItem?.(item) ?? {}
    // 少数类型（电视走程序化机身）即使登记了 GLB 也拒绝挂载：此时退回按尺寸画的盒子，
    // 至少比例正确，也比「预览暂不可用」更接近实物。
    return manager.addExternalItemModel(group, item, loadOptions) ? group : buildFallbackBox(item)
  }

  const renderOnce = async (item: ThumbnailItem): Promise<string> => {
    const object = await buildObject(item)
    if (!object) throw new Error('模型尚未就绪')
    const { renderer, scene } = ensureContext()
    try {
      const camera = frameObject(object, item.type)
      if (!camera) throw new Error('模型未就绪')
      scene.add(object)
      renderer.render(scene, camera)
      return renderer.domElement.toDataURL('image/png')
    } finally {
      scene.remove(object)
      // 只摘除父子关系：几何 / 材质属于外部模型管理器的共享缓存，dispose 会误伤编辑区。
      renderer.renderLists.dispose()
    }
  }

  return {
    render(key, item) {
      const cached = cache.get(key)
      if (cached) {
        remember(cache, key, cached)
        return Promise.resolve(cached)
      }
      const task = queue
        .then(() => {
          if (disposed) throw new Error('预览已释放')
          return renderOnce(item)
        })
        .then((dataUrl) => {
          remember(cache, key, dataUrl)
          return dataUrl
        })
      queue = task.catch(() => undefined)
      return task
    },
    dispose() {
      disposed = true
      cache.clear()
      context?.renderer.dispose()
      context?.renderer.forceContextLoss()
      context = null
    },
  }
}

/**
 * 素材库悬停预览（`createAssetPreview` 的对应实现）。
 *
 * 结构与上游一致，五段式：
 * resolve（卡片 → 物件记录） → 延迟 220ms → 渲染缩略图（带缓存） → 填 DOM → 视口内定位
 *
 * 三条与对齐的行为细节：
 * - **220ms** 延迟出现（不是 400ms）：扫过一排卡片不会闪出一串浮层；
 * - **贴卡片右侧**（`rect.right + 10`），左边夹在 `innerWidth - 248`，避免右侧被裁；
 * - **键盘 focus 立即出现**：Tab 到卡片也要能看预览。
 */

const HOVER_DELAY_MS = 220
const VIEWPORT_MARGIN_PX = 8
/** 浮层宽度 240 + 贴边 8：右侧夹取用的常量（与 CSS 同值）。 */
const PANEL_RESERVE_PX = 248

export interface AssetPreviewRecord {
  type: string
  width: number
  depth: number
  height: number
  /** 名称（素材卡中文名 / 灯光名）。 */
  previewName: string
  previewSchematic?: boolean
  /** 组合品（茶桌 / 茶几 / 双屏 / 摆件组）：尺寸后缀「整组尺寸」。 */
  previewGroup?: boolean
  [key: string]: unknown
}

interface AssetPreviewOptions {
  /** `#asset-preview`（已挂在 body 上）。 */
  host: HTMLElement
  /** 指针下的元素 → 物件记录；返回 `null` 表示不预览。 */
  resolve: (target: HTMLElement) => AssetPreviewRecord | null
  thumbnail: AssetThumbnailRenderer
  /** 主题键：换场景风格 / 换前端版本会让缓存整体失效。 */
  themeKey: () => string
  /** 渲染失败上报（写全局日志）。 */
  onError?: (error: unknown, record: AssetPreviewRecord) => void
}

export interface AssetPreview {
  hide: () => void
  /** 重渲染当前锚点（主题变化后调用）。 */
  refresh: () => void
  destroy: () => void
}

/** 缓存键：剔除会随手改的字段，否则改个备注就重渲染。 */
function assetPreviewImageKey(themeKey: string, record: AssetPreviewRecord): string {
  const { remark, previewName, previewGroup, lightGroupId, ...rest } = record as Record<string, unknown>
  void remark
  void previewName
  void previewGroup
  void lightGroupId
  return JSON.stringify([themeKey, rest])
}

/** 尺寸统一保留 2 位小数：实例尺寸可能是浮点尾巴（0.4583833），直接展示不可读。 */
function meters(value: number): string {
  return (Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(2)
}

function formatSize(record: AssetPreviewRecord): string {
  if (record.previewSchematic) {
    return `发光区域示意 · 宽 ${meters(record.width)} × 深 ${meters(record.depth)} m`
  }
  const base = `宽 ${meters(record.width)} × 深 ${meters(record.depth)} × 高 ${meters(record.height)} m`
  return record.previewGroup ? `${base} · 整组尺寸` : base
}

interface PanelNodes {
  title: HTMLElement
  size: HTMLElement
  image: HTMLImageElement
  status: HTMLElement
}

/** DOM 顺序与一致：strong → small(尺寸) → img → span(状态)。 */
function createPanelNodes(host: HTMLElement): PanelNodes {
  const documentNode = host.ownerDocument
  host.replaceChildren()
  const title = documentNode.createElement('strong')
  const size = documentNode.createElement('small')
  const image = documentNode.createElement('img')
  image.alt = ''
  image.width = 224
  image.height = 168
  const status = documentNode.createElement('span')
  host.append(title, size, image, status)
  return { title, size, image, status }
}

/** 贴卡片右侧；右侧空间不足时夹回视口内（定位公式）。 */
function placePanel(panel: HTMLElement, anchor: HTMLElement): void {
  const box = anchor.getBoundingClientRect()
  const view = panel.ownerDocument.defaultView
  const viewWidth = view?.innerWidth ?? 0
  const viewHeight = view?.innerHeight ?? 0
  panel.style.left = `${Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(viewWidth - PANEL_RESERVE_PX, box.right + 10)))}px`
  panel.style.top = `${Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(viewHeight - panel.offsetHeight - VIEWPORT_MARGIN_PX, box.top)))}px`
}

/** 目标元素：素材卡（`data-item-type`）或「已放置」行（`data-preview-item-id`）。 */
function previewTarget(eventTarget: EventTarget | null): HTMLElement | null {
  return (eventTarget as Element | null)?.closest?.('[data-item-type],[data-preview-item-id]') ?? null
}

interface TriggerBinding {
  documentNode: Document
  panel: HTMLElement
  anchor: () => HTMLElement | null
  open: (target: HTMLElement) => void
  hide: () => void
  place: (target: HTMLElement) => void
}

/**
 * 触发规则：document 级委托 + 220ms 延迟 + focus 立即 + 滚动重定位。
 * 抽成独立函数是为了让 `createAssetPreview` 只负责状态与渲染。
 */
function bindPreviewTriggers(binding: TriggerBinding): () => void {
  const { documentNode, panel } = binding
  let timer = 0
  const clearTimer = () => {
    if (timer) globalThis.clearTimeout(timer)
    timer = 0
  }
  const onPointerOver = (event: PointerEvent) => {
    const target = previewTarget(event.target)
    if (!target || target.contains(event.relatedTarget as Node | null) || target === binding.anchor()) return
    clearTimer()
    timer = globalThis.setTimeout(() => {
      timer = 0
      if (target.isConnected) binding.open(target)
    }, HOVER_DELAY_MS) as unknown as number
  }
  const onLeave = (event: Event) => {
    const target = previewTarget(event.target)
    if (target && !target.contains((event as PointerEvent).relatedTarget as Node | null)) binding.hide()
  }
  const onFocusIn = (event: FocusEvent) => {
    const target = previewTarget(event.target)
    if (target) binding.open(target)
  }
  const onScroll = () => {
    const anchor = binding.anchor()
    if (anchor && documentNode.activeElement === anchor) binding.place(anchor)
    else binding.hide()
  }
  const listeners: Array<[string, EventListener, boolean]> = [
    ['pointerover', onPointerOver as EventListener, false],
    ['pointerout', onLeave, false],
    ['focusin', onFocusIn as EventListener, false],
    ['focusout', onLeave, false],
    ['pointerdown', () => binding.hide(), false],
  ]
  for (const [type, listener, capture] of listeners) documentNode.addEventListener(type, listener, capture)
  globalThis.addEventListener('scroll', onScroll, true)
  void panel
  return () => {
    clearTimer()
    for (const [type, listener, capture] of listeners) documentNode.removeEventListener(type, listener, capture)
    globalThis.removeEventListener('scroll', onScroll, true)
  }
}

/** 渲染一张预览并填入面板；失败写失败态与日志。 */
function createPreviewPresenter(
  panel: HTMLElement,
  nodes: PanelNodes,
  options: AssetPreviewOptions,
  epochOf: () => number,
): (target: HTMLElement, record: AssetPreviewRecord) => Promise<void> {
  return async (target, record) => {
    const current = epochOf()
    panel.dataset.previewType = record.type
    delete panel.dataset.previewError
    nodes.title.textContent = record.previewName || record.type
    nodes.size.textContent = formatSize(record)
    nodes.image.hidden = true
    nodes.status.textContent = '正在生成预览…'
    panel.hidden = false
    placePanel(panel, target)
    try {
      const dataUrl = await options.thumbnail.render(assetPreviewImageKey(options.themeKey(), record), record)
      if (current !== epochOf()) return
      nodes.image.src = dataUrl
      nodes.image.hidden = false
      nodes.status.textContent = ''
    } catch (error) {
      if (current !== epochOf()) return
      nodes.image.hidden = true
      // 把「模型还没准备好」与「渲染失败」分成两种状态：前者等模型加载完再悬停一次就会好，
      // 后者要看 `previewError`（目前只有「预览已释放」这类）。缩略图渲染器抛出的是
      // `模型尚未就绪` / `模型未就绪`，据此区分。
      const previewFailureReason = (error as Error)?.message || String(error)
      nodes.status.textContent = /^模型/.test(previewFailureReason) ? '模型未就绪' : '预览暂不可用，移开后可重试'
      panel.dataset.previewError = previewFailureReason
      options.onError?.(error, record)
    }
    placePanel(panel, target)
  }
}

export function createAssetPreview(options: AssetPreviewOptions): AssetPreview {
  const documentNode = options.host.ownerDocument
  const panel = options.host
  panel.classList.add('studio-asset-preview')
  panel.setAttribute('role', 'tooltip')
  panel.hidden = true
  const nodes = createPanelNodes(panel)

  let anchor: HTMLElement | null = null
  /** 每次显示 / 隐藏都自增：异步渲染回来时若代际已变，结果直接丢弃。 */
  let epoch = 0

  const hide = (): void => {
    epoch += 1
    anchor = null
    panel.hidden = true
  }

  const show = createPreviewPresenter(panel, nodes, options, () => epoch)

  const open = (target: HTMLElement): void => {
    const record = options.resolve(target)
    if (!record) {
      hide()
      return
    }
    anchor = target
    void show(target, record)
  }

  const unbind = bindPreviewTriggers({
    documentNode,
    panel,
    anchor: () => anchor,
    open,
    hide,
    place: (target) => placePanel(panel, target),
  })

  return {
    hide,
    refresh() {
      const current = anchor
      hide()
      if (current?.isConnected) open(current)
    },
    destroy() {
      hide()
      unbind()
      panel.replaceChildren()
      panel.hidden = true
    },
  }
}

// ===== preview-camera-panel.ts =====
/**
 * 3D 预览的「相机设置」折叠面板（`#preview-camera-panel`）。
 *
 * 上游把投影 / 焦段 / 保存视角 / 旋转 / 重置这一组收进折叠面板，只留一个
 * 「相机设置」按钮在主控件条上 —— 这些是**低频**操作，常驻会把「实时/手动」
 * 这类高频开关挤到看不见。
 *
 * 三条必须保持的行为：
 *
 * 1. `aria-expanded` 与面板 `hidden` **永远同步**：只改其中一个，读屏用户会拿到
 * 「已展开」但屏幕上什么都没有的矛盾状态。
 * 2. 点面板外部**不自动收起**：用户常常要在面板打开时去画布上试角度，
 * 自动收起会让焦段输入框在输入途中消失。
 * 3. `Esc` 收起并把焦点还给按钮（键盘用户不用再 Tab 一整圈找回去）。
 */

const TOGGLE_ID = 'preview-camera-toggle'
const PANEL_ID = 'preview-camera-panel'
const BOUND_FLAG = 'previewCameraPanelBound'

/** 面板当前是否展开（只读，供宿主同步其它 UI）。 */
function isPreviewCameraPanelOpen(): boolean {
  const panel = document.getElementById(PANEL_ID)
  return panel ? !panel.hidden : false
}

/**
 * 设置展开状态（幂等）。
 *
 * 返回最终状态；面板或按钮缺失时返回 `false`（旧 DOM / 嵌入态没有这组控件）。
 */
function setPreviewCameraPanelOpen(open: boolean): boolean {
  const panel = document.getElementById(PANEL_ID)
  const toggle = document.getElementById(TOGGLE_ID)
  if (!panel || !toggle) return false
  panel.hidden = !open
  toggle.setAttribute('aria-expanded', String(open))
  toggle.classList.toggle('active', open)
  return open
}

/** 绑定点击与 Esc（只绑一次）。 */
export function installPreviewCameraPanel(): void {
  const toggle = document.getElementById(TOGGLE_ID)
  if (!toggle || toggle.dataset[BOUND_FLAG] === '1') return
  toggle.dataset[BOUND_FLAG] = '1'
  toggle.addEventListener('click', () => {
    setPreviewCameraPanelOpen(!isPreviewCameraPanelOpen())
  })
  // Esc 只在面板打开时接管：否则会抢掉画布上「取消当前绘制」的 Esc。
  document.addEventListener('keydown', (keyEvent) => {
    if (keyEvent.key !== 'Escape' || !isPreviewCameraPanelOpen()) return
    setPreviewCameraPanelOpen(false)
    document.getElementById(TOGGLE_ID)?.focus()
  })
}

/** 切到「透视」以外的投影时，焦段控件置灰（与上游 `title` 提示一致）。 */
export function syncCameraFocalAvailability(mode: string): void {
  const focal = document.getElementById('preview-camera-focal-length') as HTMLInputElement | null
  if (focal) focal.disabled = mode !== 'perspective'
}

// ===== studio-overlap-picker.ts =====
/**
 * 重叠物件拾取：光标下有多件重叠时，列出候选让人选，而不是「最上面那件永远赢」。
 *
 * 为什么必须做：户型里沙发与地毯、灯具与家具大面积重叠是常态。命中测试只能返回一个 id，
 * 于是被压在下面的那件**永远选不到** —— 用户以为是坏的，实际是拾取策略的问题。
 *
 * 交互契约：
 * - 只在候选 ≥ 2 时出现；只有一件时保持「点哪选哪」的既有手感。
 * - 换楼层 / 选择变化就关掉：候选集合已经失效，留着会让人选到别层的东西。
 * - 键盘可选：`↑`/`↓` 移，`Enter` 选，`Esc` 关。
 *
 * 结构说明：面板的可变状态收在一个 `PickerContext` 里，所有行为都是模块级函数，
 * 而不是挂在 `createOverlapPicker` 闭包里 —— 闭包版会让单个函数超过 80 行
 * 状态与渲染也就分不开了。
 */

export type OverlapCandidate = {
  id: string
  /** 显示名（模型库中文名 / 类型 id）。 */
  label: string
  /** 备注（可选），用来区分同款。 */
  remark?: string
  /** 高度 / 尺寸描述（可选）。 */
  height?: string
}

type OverlapPickerOptions = {
  host: HTMLElement
  onPick: (id: string) => void
  /** 关闭时回调（点到面板外 / Esc / 选完）。 */
  onClose?: () => void
}

export type OverlapPicker = {
  /** 在屏幕坐标处展示候选；空数组等于关闭。 */
  show(candidates: OverlapCandidate[], anchor: { x: number; y: number }): void
  hide(): void
  /** 当前是否展开。 */
  readonly open: boolean
  destroy(): void
}

type PickerContext = {
  documentNode: Document
  panel: HTMLElement
  options: OverlapPickerOptions
  candidates: OverlapCandidate[]
  activeIndex: number
  isOpen: boolean
}

const PANEL_OFFSET_PX = 6
const EDGE_MARGIN_PX = 8

/** 把面板夹在视口内：靠近右/下边缘时翻到光标另一侧。 */
function placeOverlapPanel(panel: HTMLElement, anchor: { x: number; y: number }): void {
  panel.style.left = '0px'
  panel.style.top = '0px'
  const box = panel.getBoundingClientRect()
  const view = panel.ownerDocument.defaultView
  const maxX = (view?.innerWidth ?? 0) - box.width - EDGE_MARGIN_PX
  const maxY = (view?.innerHeight ?? 0) - box.height - EDGE_MARGIN_PX
  const left = Math.min(Math.max(EDGE_MARGIN_PX, anchor.x + PANEL_OFFSET_PX), Math.max(EDGE_MARGIN_PX, maxX))
  const top = Math.min(Math.max(EDGE_MARGIN_PX, anchor.y + PANEL_OFFSET_PX), Math.max(EDGE_MARGIN_PX, maxY))
  panel.style.left = `${Math.round(left)}px`
  panel.style.top = `${Math.round(top)}px`
}

/**
 * 一行的文本（同一句话）：`名称 · 备注 · detail · 已锁定`。
 *
 * 上游把候选拼成**单个文本节点**而不是 `strong + small + span`：浮层只有 2–4 行，
 * 用标题加粗反而让「哪一段是备注」看起来像两种信息层级，且行高被拉高。
 */
function candidateText(candidate: OverlapCandidate): string {
  const parts = [candidate.label]
  if (candidate.remark) parts.push(candidate.remark)
  if (candidate.height) parts.push(candidate.height)
  return parts.join(' · ')
}

/** 构造一行候选（纯文本按钮）。 */
function createCandidateRow(ctx: PickerContext, candidate: OverlapCandidate, index: number): HTMLElement {
  const entry = ctx.documentNode.createElement('button')
  entry.type = 'button'
  entry.dataset.overlapId = candidate.id
  entry.className = index === ctx.activeIndex ? 'is-active' : ''
  entry.setAttribute('aria-selected', String(index === ctx.activeIndex))
  entry.textContent = candidateText(candidate)
  return entry
}

function renderPicker(ctx: PickerContext): void {
  ctx.panel.replaceChildren()
  const heading = ctx.documentNode.createElement('p')
  heading.className = 'overlap-heading'
  heading.textContent = `重叠物件 · ${ctx.candidates.length}`
  ctx.panel.append(heading)
  ctx.candidates.forEach((candidate, index) => ctx.panel.append(createCandidateRow(ctx, candidate, index)))
}

function moveActive(ctx: PickerContext, delta: number): void {
  if (!ctx.candidates.length) return
  ctx.activeIndex = (ctx.activeIndex + delta + ctx.candidates.length) % ctx.candidates.length
  renderPicker(ctx)
  ctx.panel.querySelector<HTMLElement>('.is-active')?.scrollIntoView?.({ block: 'nearest' })
}

function hide(ctx: PickerContext): void {
  if (!ctx.isOpen) return
  ctx.isOpen = false
  ctx.panel.hidden = true
  ctx.candidates = []
  ctx.options.onClose?.()
}

function pick(ctx: PickerContext, id: string): void {
  hide(ctx)
  ctx.options.onPick(id)
}

function handleKeyDown(ctx: PickerContext, event: KeyboardEvent): void {
  if (!ctx.isOpen) return
  if (event.key === 'Escape') {
    event.preventDefault()
    hide(ctx)
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(ctx, event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key !== 'Enter') return
  const picked = ctx.candidates[ctx.activeIndex]
  if (!picked) return
  event.preventDefault()
  pick(ctx, picked.id)
}

function show(ctx: PickerContext, candidates: OverlapCandidate[], anchor: { x: number; y: number }): void {
  if (candidates.length < 2) {
    hide(ctx)
    return
  }
  ctx.candidates = candidates
  ctx.activeIndex = 0
  ctx.isOpen = true
  ctx.panel.hidden = false
  // 先渲染再定位：`getBoundingClientRect` 需要真实尺寸。
  renderPicker(ctx)
  placeOverlapPanel(ctx.panel, anchor)
}

export function createOverlapPicker(options: OverlapPickerOptions): OverlapPicker {
  const documentNode = options.host.ownerDocument
  // 用宿主节点（`#overlap-items`）做面板：另建节点而不 append 会「永远存在内存里」，
  // 表现为「点击有反应、浮层不出现」。模板里已经带了同名 class，这里只补语义属性。
  const panel = options.host
  panel.setAttribute('role', 'group')
  panel.setAttribute('aria-label', '重叠物件')
  panel.hidden = true
  const ctx: PickerContext = { documentNode, panel, options, candidates: [], activeIndex: 0, isOpen: false }

  const onClick = (event: Event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-overlap-id]')
    if (!target?.dataset.overlapId) return
    event.stopPropagation()
    pick(ctx, target.dataset.overlapId)
  }
  const onKeyDown = (event: KeyboardEvent) => handleKeyDown(ctx, event)
  /** 点到面板以外就关：用捕获阶段，避免被画布的 pointerdown 抢先处理。 */
  const onDocumentPointerDown = (event: Event) => {
    if (ctx.isOpen && !panel.contains(event.target as Node)) hide(ctx)
  }

  panel.addEventListener('click', onClick)
  documentNode.addEventListener('keydown', onKeyDown)
  documentNode.addEventListener('pointerdown', onDocumentPointerDown, true)

  return {
    show(candidates, anchor) {
      show(ctx, candidates, anchor)
    },
    hide() {
      hide(ctx)
    },
    get open() {
      return ctx.isOpen
    },
    destroy() {
      hide(ctx)
      panel.removeEventListener('click', onClick)
      documentNode.removeEventListener('keydown', onKeyDown)
      documentNode.removeEventListener('pointerdown', onDocumentPointerDown, true)
      // 宿主节点属于模板，不能删：只清内容并隐藏。
      panel.replaceChildren()
      panel.hidden = true
    },
  }
}

// ===== studio-placed-items.ts =====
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
type PlacedItemFlags = { hidden: boolean; locked: boolean }

type PlacedItemsSession = {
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
type PlacedItemGroup = { key: string; label: string; rank?: number }

/**
 * 分组开合的整体状态，供表头的「全部展开 / 全部收起」按钮同步文案与可用性。
 *
 * `searching` 时分组被强制铺开（否则搜到的东西还藏在收起的分类里），
 * 此时按钮必须禁用 —— 点了也看不到变化，只能算误导。
 */
export type PlacedGroupsState = { total: number; expanded: number; searching: boolean }

type PlacedItemsPanelOptions = {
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

function placedItemName(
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
