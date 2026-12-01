import {
  entries,
  find,
  isHung,
  windowSplitSegment,
  type WindowLeaf,
  type WindowRecord,
  type WindowSplit,
} from '@/studio/shared/scene/window/layout'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { OrbitControls } from '/static/vendor/three/0.187.0/OrbitControls.js'
import { installWebglContextLossGuard } from '@/kernel/perf/webgl-context-loss-guard'
import { addCustomWindow } from './model'
import { domElement } from '@/studio/shared/util/dom'

// ===== designer-canvas.ts =====
/**
 * 窗型绘制器的正立面渲染（从 `designer.ts` 拆出）。
 *
 * 这一块是**纯渲染**：只读传入的窗型快照，往给定的 `<svg>` 里铺元素，返回这次用的
 * 缩放/偏移（拖动分隔线时要把指针坐标换算回米）。它不碰撤销栈、不改闭包里的选中态，
 * 所以拆出去没有任何时序风险 —— 拆之前它是 `openWindowDesigner` 这个 900 行闭包里
 * 最大的一段（约 200 行），也是唯一不需要共享可变状态的一段。
 *
 * 绘制顺序（与拆出前一致，改顺序会改变命中优先级）：窗格 → 开合示意 → 外框 →
 * 分隔线（分隔线最后画，压在窗格上方便点选）→ 绘制预览线。
 */

/** 画布留白：四周各留一圈给尺寸标注。 */
const CANVAS_PADDING_X = 88
const CANVAS_PADDING_Y = 90

/** 正立面坐标换算：`screen = (local * scale) + offset`。 */
interface WindowCanvasScale {
  scale: number
  ox: number
  oy: number
  /** `<svg>` 视口尺寸（画尺寸标注要用）。 */
  w: number
  h: number
}

interface WindowCanvasDrawOptions {
  /** 目标 `<svg>`（调用方负责传入 `#wd-drawing`）。 */
  drawing: SVGSVGElement
  /** 当前窗型快照（已通过 `validateWindowRecord`）。 */
  record: WindowRecord
  /** 当前选中的分格 / 分隔线 id，用于高亮。 */
  selectedSashId: string
  /** 分隔线拖动的相对位置（0–1），只用于高亮「要落在这里」的那一段。 */
  segmentRatio: number
  /** 拖动新分隔线时的落点预览。 */
  drawPreview: { id: string; axis: 'x' | 'y'; position: number } | null
}

/**
 * 重画正立面；`<svg>` 还没有尺寸（弹窗未布局完）时返回 `null`，调用方应保留旧的缩放。
 */
export function drawWindowCanvas(options: WindowCanvasDrawOptions): WindowCanvasScale | null {
  const { drawing, record: current, selectedSashId, segmentRatio, drawPreview } = options
  const bounds = drawing.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return null
  const scale = Math.max(
    0.1,
    Math.min((bounds.width - CANVAS_PADDING_X) / current.width, (bounds.height - CANVAS_PADDING_Y) / current.height),
  )
  const offsetX = (bounds.width - current.width * scale) / 2
  const offsetY = (bounds.height - current.height * scale) / 2
  const canvasScale: WindowCanvasScale = { scale, ox: offsetX, oy: offsetY, w: bounds.width, h: bounds.height }
  drawing.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`)
  drawing.replaceChildren()

  const svgElement = (tag: string, attributes: Record<string, string | number> = {}, text?: string) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, attributeValue] of Object.entries(attributes)) element.setAttribute(name, String(attributeValue))
    if (text !== undefined) element.textContent = text
    drawing.append(element)
    return element
  }

  const svgText = (x: number, y: number, text: string, attributes: Record<string, string | number> = {}) =>
    svgElement('text', { x, y, fill: '#a7b7c4', 'font-size': 11, 'text-anchor': 'middle', ...attributes }, text)

  svgElement('title', {}, '窗户正立面。分格可通过下方按钮选择。')

  const allEntries = entries(current)
  const leaves = allEntries.filter((entry) => !entry.node.children)
  for (const [index, entry] of leaves.entries()) {
    const leafNode = entry.node as WindowLeaf
    const x = offsetX + entry.x * scale
    const y = offsetY + entry.y * scale
    const width = entry.width * scale
    const height = entry.height * scale
    const selected = entry.node.id === selectedSashId
    svgElement('rect', {
      x: x + 2,
      y: y + 2,
      width: Math.max(1, width - 4),
      height: Math.max(1, height - 4),
      fill: selected ? '#48321f' : '#18303b',
      stroke: selected ? '#ff9d2e' : '#385966',
      'stroke-width': selected ? 2 : 1,
      'data-cell': entry.node.id,
      class: 'cell-shape',
    })
    if (leafNode.kind === 'casement') {
      // 窗扇开启示意：铰链在左就从左边画 V 形，在右就镜像。
      const hingeLeft = leafNode.hinge === 'left'
      const hingeX = hingeLeft ? x + 7 : x + width - 7
      const farX = hingeLeft ? x + width - 7 : x + 7
      svgElement('path', {
        d: `M ${hingeX} ${y + 7} L ${farX} ${y + height / 2} L ${hingeX} ${y + height - 7}`,
        fill: 'none',
        stroke: selected ? '#cf8d4c' : '#6592a5',
        'stroke-width': 1,
        'stroke-dasharray': leafNode.swing === 'out' ? '4 3' : 'none',
        'pointer-events': 'none',
      })
    }
    if (isHung(leafNode.kind)) {
      const topHung = leafNode.kind === 'top-hung'
      const hingeY = topHung ? y + 7 : y + height - 7
      const farY = topHung ? y + height - 7 : y + 7
      svgElement('path', {
        d: `M ${x + 7} ${hingeY} L ${x + width / 2} ${farY} L ${x + width - 7} ${hingeY}`,
        fill: 'none',
        stroke: selected ? '#cf8d4c' : '#6592a5',
        'stroke-width': 1,
        'stroke-dasharray': leafNode.swing === 'out' ? '4 3' : 'none',
        'pointer-events': 'none',
      })
      if (width > 75 && height > 85)
        svgText(x + width / 2, topHung ? y + 22 : y + height - 14, topHung ? '顶铰链' : '底铰链', {
          'font-size': 10,
          'pointer-events': 'none',
        })
    }
    if (leafNode.kind === 'sliding') {
      for (let panelIndex = 1; panelIndex < leafNode.count; panelIndex += 1)
        svgElement('line', {
          x1: x + (width * panelIndex) / leafNode.count,
          y1: y + 5,
          x2: x + (width * panelIndex) / leafNode.count,
          y2: y + height - 5,
          stroke: '#6a8a97',
          'pointer-events': 'none',
        })
      svgText(x + width / 2, y + height * 0.7, leafNode.slide === 'right' ? '→' : '←', {
        'font-size': 19,
        'pointer-events': 'none',
      })
    }
    svgText(x + width / 2, y + height / 2 - 5, '窗格 ' + (index + 1), {
      fill: selected ? '#ffd4a7' : '#d0e5ed',
      'pointer-events': 'none',
    })
    if (width > 65 && height > 55)
      svgText(
        x + width / 2,
        y + height / 2 + 14,
        `${Math.round(entry.width * 1000)} × ${Math.round(entry.height * 1000)}`,
        { 'font-size': 10, 'pointer-events': 'none' },
      )
  }

  svgElement('rect', {
    x: offsetX,
    y: offsetY,
    width: current.width * scale,
    height: current.height * scale,
    fill: 'none',
    stroke: '#94a9b6',
    'stroke-width': 4,
    'pointer-events': 'none',
  })

  for (const entry of allEntries.filter((candidate) => candidate.node.children)) {
    const splitNode = entry.node as WindowSplit
    const x = offsetX + entry.x * scale
    const y = offsetY + entry.y * scale
    const geometry =
      splitNode.axis === 'x'
        ? {
            x1: x + entry.width * splitNode.ratio * scale,
            x2: x + entry.width * splitNode.ratio * scale,
            y1: y,
            y2: y + entry.height * scale,
          }
        : {
            x1: x,
            x2: x + entry.width * scale,
            y1: y + entry.height * splitNode.ratio * scale,
            y2: y + entry.height * splitNode.ratio * scale,
          }
    svgElement('line', { ...geometry, stroke: '#94a9b6', 'stroke-width': 4, 'pointer-events': 'none' })
    if (selectedSashId === splitNode.id) {
      const segment = windowSplitSegment(current, splitNode.id, segmentRatio)
      if (segment)
        svgElement('line', {
          ...(segment.vertical
            ? {
                x1: offsetX + segment.coordinate * scale,
                x2: offsetX + segment.coordinate * scale,
                y1: offsetY + segment.start * scale,
                y2: offsetY + segment.end * scale,
              }
            : {
                x1: offsetX + segment.start * scale,
                x2: offsetX + segment.end * scale,
                y1: offsetY + segment.coordinate * scale,
                y2: offsetY + segment.coordinate * scale,
              }),
          stroke: '#ff9d2e',
          'stroke-width': 5,
          'pointer-events': 'none',
        })
    }
    svgElement('line', {
      ...geometry,
      'data-split': splitNode.id,
      class: 'split-hit ' + (splitNode.axis === 'y' ? 'horizontal' : ''),
    })
  }

  svgText(bounds.width / 2, offsetY - 18, Math.round(current.width * 1000) + ' mm')
  svgText(bounds.width / 2, offsetY + current.height * scale + 24, '窗户正立面')
  svgText(offsetX + current.width * scale + 18, bounds.height / 2, String(Math.round(current.height * 1000)), {
    transform: `rotate(90 ${offsetX + current.width * scale + 18} ${bounds.height / 2})`,
  })

  if (drawPreview) {
    const target = find(current, drawPreview.id)
    if (target) {
      const position = drawPreview.position
      const geometry =
        drawPreview.axis === 'x'
          ? {
              x1: offsetX + (target.x + position) * scale,
              x2: offsetX + (target.x + position) * scale,
              y1: offsetY + target.y * scale,
              y2: offsetY + (target.y + target.height) * scale,
            }
          : {
              x1: offsetX + target.x * scale,
              x2: offsetX + (target.x + target.width) * scale,
              y1: offsetY + (target.y + position) * scale,
              y2: offsetY + (target.y + position) * scale,
            }
      svgElement('line', {
        ...geometry,
        stroke: '#ff9d2e',
        'stroke-width': 2,
        'stroke-dasharray': '5 4',
        'pointer-events': 'none',
      })
    }
  }
  return canvasScale
}

// ===== designer-template.ts =====
/**
 * 窗型绘制弹窗的 DOM 骨架。
 *
 * 单独一个文件：它是从 `studio-window-designer.js` 里原样抽出来的模板，
 * 保留 `#wd-*` 这组 id 与 class —— 样式表（`designer.css`）按这些选择器写，
 * 控制器（`designer.ts`）也按它们取节点，改一个名字要同时改三处。
 */
export const WINDOW_DESIGNER_TEMPLATE = `<dialog class="window-designer" id="wd-designer" aria-labelledby="wd-dialog-title">
    <header class="dialog-header"><div><h2 id="wd-dialog-title">自定义窗型</h2><p>窗户正立面 · 在区域中画分隔线，点击窗格设置开启方式</p></div><div class="dialog-actions"><button id="wd-tutorial" class="tutorial-entry">操作教程</button><button id="wd-close-dialog" aria-label="关闭绘制弹窗">×</button></div></header>
    <nav class="drawing-toolbar" aria-label="绘制工具">
      <div class="tool-group"><button data-tool="select" aria-pressed="true">选择 / 移动</button><button data-tool="x" aria-pressed="false">│ 竖向分隔</button><button data-tool="y" aria-pressed="false">─ 横向分隔</button></div>
      <div class="tool-group"><button id="wd-undo" disabled>撤销</button><button id="wd-redo" disabled>重做</button><button id="wd-delete-split" disabled>删除选中线段</button></div>
      <button id="wd-blank">清空分格</button>
    </nav>
    <div id="wd-wall-fit" class="wall-fit" hidden><p id="wd-wall-warning" role="status"></p><button id="wd-fit-wall" type="button">适配当前墙体</button></div>
    <div class="editor-grid">
      <section class="drawing-section"><div class="panel-heading"><strong>正立面绘制</strong><span id="wd-cell-count">2 个分格</span></div><div class="drawing-host"><svg id="wd-drawing" role="img" aria-label="窗户正立面绘制画布"></svg></div><p id="wd-tool-hint" class="tool-hint">点击窗格设置类型；拖动分隔线调整尺寸。</p><div class="cell-list" id="wd-cell-list" aria-label="选择窗格"></div></section>
      <section class="preview-section"><div class="panel-heading"><strong>3D 预览</strong><div><button id="wd-front-view">室内正面</button><button id="wd-exterior-view">室外正面</button><button id="wd-reset-view">透视</button></div></div><div id="wd-preview" class="view"></div><div class="motion-controls"><label for="wd-opening">临时开合预览 <output id="wd-opening-value" aria-live="off">0%</output></label><input id="wd-opening" type="range" min="0" max="100" step="any" value="0"><div class="motion-buttons"><button id="wd-preview-play">播放动画</button><button id="wd-preview-open">打开</button><button id="wd-preview-close">关闭</button><button id="wd-preview-stop" disabled>停止</button><button id="wd-preview-default">恢复默认开度</button></div><span id="wd-motion-status" class="muted" role="status">预览就绪 · 不控制设备</span></div></section>
      <aside class="inspector"><div class="section-label">整窗尺寸</div><div class="field-pair"><label>宽度 / mm<input id="wd-draft-width" type="number" min="300" max="20000" step="10" aria-describedby="wd-wall-limits"></label><label>高度 / mm<input id="wd-draft-height" type="number" min="300" max="20000" step="10" aria-describedby="wd-wall-limits"></label></div><p id="wd-wall-limits" class="field-note"></p><hr>
        <h3 id="wd-selection-name">窗格 1</h3>
        <div id="wd-leaf-fields"><label>区域类型<select id="wd-leaf-kind"><option value="fixed">固定玻璃</option><option value="casement">平开窗</option><option value="top-hung">上悬窗 · 顶部铰链</option><option value="bottom-hung">下悬窗 · 底部铰链</option><option value="sliding">推拉窗组</option></select></label>
          <div class="field-pair"><label>分格宽 / mm<input id="wd-leaf-width" type="number" step="10"></label><label>分格高 / mm<input id="wd-leaf-height" type="number" step="10"></label></div>
          <div id="wd-casement-fields" hidden><div class="field-pair"><label id="wd-side-hinge-field">铰链位置<select id="wd-hinge"><option value="left">左侧</option><option value="right">右侧</option></select></label><label id="wd-hung-hinge-field" hidden>铰链位置<input id="wd-hung-hinge" value="顶部" disabled></label><label>开启方向<select id="wd-swing"><option value="in">向内开</option><option value="out">向外开</option></select></label></div></div>
          <div id="wd-sliding-fields" hidden><label>窗扇与轨道<select id="wd-slide-count"><option value="2">两扇 / 双轨</option><option value="3">三扇 / 三轨</option></select></label><label>开启后停靠<select id="wd-slide-direction"><option value="right">右侧</option><option value="left">左侧</option></select></label><p class="muted">各扇沿独立轨道叠合，保留搭接。</p></div>
          <div id="wd-default-opening-field"><div id="wd-opening-fields" class="field-pair"><label id="wd-angle-field">最大开角 / °<input id="wd-angle" type="number" min="10" max="170" step="5" value="75"></label><label>默认开度 / %<input id="wd-default-opening" type="number" min="0" max="100" step="5" value="0"></label></div><p class="field-note">默认开度值即户型图未绑定设备时默认的开合大小，数值为最大开角的百分比。</p></div>
          <div id="wd-sash-remarks"></div>
        </div>
        <div id="wd-split-fields" hidden><label id="wd-split-label">距左边 / mm<input id="wd-split-position" type="number" step="10"></label><button id="wd-equalize" class="full">两侧平均分配</button><p id="wd-split-delete-note" class="field-note"></p></div>
      </aside>
    </div>
    <p id="wd-notice" class="designer-notice" role="alert" hidden></p><footer class="dialog-footer"><span id="wd-draft-status" role="status">修改尚未应用</span><div><button id="wd-cancel">取消</button><button id="wd-apply" class="primary">应用窗型</button></div></footer>
  </dialog>`

// ===== preview.ts =====
/**
 * 窗型编辑器的 3D 预览。
 *
 * 只服务「画窗格时看一眼」：独立的小 WebGLRenderer + 单向 OrbitControls，
 * 与主舞台完全隔离（否则预览里的选中态、相机、资源都不好收）。
 *
 * {@link createPreviewMotion} 是预览动画的状态机：移动到目标开度 → 停 holdTime →
 * 自动关闭（`play` 模式下循环）。它和运行期的 `window-motion` 是两套代码：
 * 预览用固定行程时间，运行期按设备行程时长换算。
 */

// three 在本工程一律以根绝对 URL 外置加载（见 vite-studio.ts 的构建契约）：
// 写成裸 `three` 会在产物里留下裸标识符，浏览器没有 import map，整条模块图会报
// `Failed to resolve module specifier "three"`，舞台/编辑器一起白屏。


const VERTICAL_FOV_DEGREES = 38
const PREVIEW_BACKGROUND = 0x111820

export class WindowPreview {
  host: HTMLElement
  style: any
  closed = false
  renderer: any
  scene: any
  camera: any
  controls: any
  onChange: () => void
  observer: ResizeObserver
  root: any = null
  model: any = null
  dimensions: { w: number; h: number } | null = null
  interiorSide: 1 | -1 = 1
  fitted = false
  contextLost = false
  contextLostOverlay: HTMLElement | null = null
  disposeContextGuard: () => void = () => {}

  constructor(host: HTMLElement, style: any) {
    this.host = host
    this.style = style
    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.renderer.setClearColor(style.background ?? PREVIEW_BACKGROUND)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.setAttribute('aria-label', '窗户三维预览，可拖动旋转、滚轮缩放')
    host.replaceChildren(this.renderer.domElement)
    // B22：上下文丢失时暂停渲染并展示可恢复提示；restored 后自动重绘。
    this.disposeContextGuard = installWebglContextLossGuard(this.renderer, {
      label: 'window-preview',
      onLost: () => this.handleContextLost(),
      onRestored: () => this.handleContextRestored(),
    })

    this.scene = new THREE.Scene()
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 2.3))
    const keyLight = new THREE.DirectionalLight(0xffffff, 3.2)
    keyLight.position.set(-3, 5, 5)
    this.scene.add(keyLight)

    this.camera = new THREE.PerspectiveCamera(VERTICAL_FOV_DEGREES, 1, 0.01, 200)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = false
    this.controls.minDistance = 0.3
    this.controls.maxDistance = 100
    // 留一点仰角余量，但不允许转到窗户背后（否则正面立面会「消失」）。
    this.controls.maxPolarAngle = Math.PI * 0.86
    this.onChange = () => this.render()
    this.controls.addEventListener('change', this.onChange)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
  }

  render(): void {
    if (this.closed || this.contextLost || document.hidden || !this.host.clientWidth || !this.host.clientHeight) return
    this.renderer.render(this.scene, this.camera)
  }

  resize(): void {
    if (this.closed || !this.host.clientWidth || !this.host.clientHeight) return
    this.renderer.setSize(this.host.clientWidth, this.host.clientHeight, false)
    this.camera.aspect = this.host.clientWidth / this.host.clientHeight
    this.camera.updateProjectionMatrix()
    this.render()
  }

  /** 清掉上一份预览的全部几何 / 材质：编辑器里会反复重画，不释放必漏显存。 */
  clear(): void {
    if (!this.root) return
    const geometries = new Set<any>()
    const materials = new Set<any>()
    this.root.traverse((object: any) => {
      if (object.geometry) geometries.add(object.geometry)
      if (object.material) materials.add(object.material)
    })
    geometries.forEach((geometry) => geometry.dispose())
    materials.forEach((material) => material.dispose())
    this.scene.remove(this.root)
    this.root = null
    this.model = null
  }

  setRecord(record: any, selectedSashId: string, refit = false): void {
    this.clear()
    this.root = new THREE.Group()
    this.scene.add(this.root)
    this.dimensions = { w: record.width, h: record.height }
    this.interiorSide = record.windowDesign.interiorSide
    const addBoxes = (parent: any, parts: any[], color: unknown, options: any = {}) => {
      const material: any = new THREE.MeshStandardMaterial({
        color: color as any,
        roughness: options.roughness ?? 0.52,
        metalness: options.metalness ?? 0.15,
        transparent: options.transparent ?? false,
        opacity: options.opacity ?? 1,
        depthWrite: options.depthWrite ?? true,
        side: THREE.DoubleSide,
      })
      for (const [partWidth, partHeight, partDepth, x, y, z] of parts) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(partWidth, partHeight, partDepth), material)
        mesh.position.set(x, y, z)
        mesh.renderOrder = options.renderOrder ?? 0
        parent.add(mesh)
      }
    }
    this.model = addCustomWindow({
      group: this.root,
      window: record,
      sill: 0,
      style: this.style,
      addBoxes,
      selected: selectedSashId,
    })
    if (refit || !this.fitted) this.reset()
    this.setPosition(null)
    this.resize()
  }

  getPositions(): number[] {
    return this.model?.getPositions() ?? []
  }

  setPositions(percentages: number[]): void {
    this.model?.setPositions(percentages)
    this.render()
  }

  setPosition(percentage: number | null): void {
    this.model?.setPosition(percentage)
    this.render()
  }

  /**
   * 重置相机：`perspective` 斜看，`interior` / `exterior` 正对立面。
   * 距离按「整窗高宽都能放下」反推，再留 32% 余量。
   */
  reset(view: 'perspective' | 'interior' | 'exterior' = 'perspective'): void {
    if (!this.dimensions) return
    const { w: width, h: height } = this.dimensions
    const aspect = Math.max(0.3, this.host.clientWidth / Math.max(1, this.host.clientHeight))
    const halfFov = Math.tan(((VERTICAL_FOV_DEGREES / 2) * Math.PI) / 180)
    const distance = Math.max(width / (2 * halfFov * aspect), height / (2 * halfFov)) * 1.32
    const frontal = view === 'interior' || view === 'exterior'
    const depthSign = frontal ? this.interiorSide * (view === 'exterior' ? -1 : 1) : 1
    this.controls.target.set(0, height / 2, 0)
    this.camera.position.set(
      frontal ? 0 : distance * 0.38,
      height / 2 + (frontal ? 0 : distance * 0.18),
      distance * depthSign,
    )
    this.controls.update()
    this.fitted = true
    this.render()
  }

  /** 上下文丢失：停掉本预览的渲染，并在宿主上盖一层「可恢复」提示（不阻塞页面其它部分）。 */
  handleContextLost(): void {
    this.contextLost = true
    if (this.contextLostOverlay) return
    if (getComputedStyle(this.host).position === 'static') this.host.style.position = 'relative'
    this.contextLostOverlay = document.createElement('div')
    this.contextLostOverlay.textContent = '3D 预览已暂停（显卡上下文丢失），正在尝试恢复…'
    this.contextLostOverlay.style.cssText =
      'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:12px;font-size:12px;line-height:1.5;color:var(--hos-fg-body);background:rgba(17,24,32,.88);text-align:center;'
    this.host.appendChild(this.contextLostOverlay)
  }

  /** 上下文恢复：移除提示并重绘当前预览（three 会在首次渲染时重新上传资源）。 */
  handleContextRestored(): void {
    this.contextLost = false
    this.contextLostOverlay?.remove()
    this.contextLostOverlay = null
    this.render()
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.disposeContextGuard()
    this.contextLostOverlay?.remove()
    this.contextLostOverlay = null
    this.observer.disconnect()
    this.controls.removeEventListener('change', this.onChange)
    this.controls.dispose()
    this.clear()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
}

/** 预览动画的状态机（乐观：先动起来，不控制设备）。 */
export function createPreviewMotion({
  onPosition,
  readPositions,
  onState = () => {},
  now = () => performance.now(),
  request = requestAnimationFrame,
  cancel = cancelAnimationFrame,
  travelTime = 2400,
  holdTime = 400,
}: {
  onPosition: (position: number, percentages: number[]) => void
  readPositions?: () => number[]
  onState?: (state: 'idle' | 'opening' | 'closing' | 'holding' | 'stopped') => void
  now?: () => number
  request?: (callback: FrameRequestCallback) => number
  cancel?: (handle: number) => void
  travelTime?: number
  holdTime?: number
}) {
  let current = 0
  let state: { from: number[]; to: number; start: number; duration: number; play: boolean; phase: 'move' } | null = null
  let hold: { phase: 'hold'; start: number } | null = null
  let frameHandle: number | null = null
  let frameToken = 0
  let disposed = false

  const clampPercent = (value: unknown) => Math.max(0, Math.min(100, Number(value) || 0))
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

  function positions(): number[] {
    const read = readPositions?.()
    return read?.length ? read.map(clampPercent) : [current]
  }

  function emit(percentages: number[]): void {
    current = mean(percentages)
    onPosition(current, percentages)
  }

  function cancelFrame(): void {
    frameToken += 1
    if (frameHandle !== null) cancel(frameHandle)
    frameHandle = null
    state = null
    hold = null
  }

  function stop(): void {
    const wasRunning = state !== null || hold !== null
    cancelFrame()
    if (wasRunning && !disposed) onState('stopped')
  }

  function seek(value: number): void {
    if (disposed) return
    stop()
    emit(positions().map(() => clampPercent(value)))
    onState('idle')
  }

  /** 移动到一个目标开度；`play` 时先开到底、停 holdTime、再自动关回。 */
  function animateTo(targetPercent: number, play = false): void {
    if (disposed) return
    cancelFrame()
    const from = positions()
    const target = clampPercent(targetPercent)
    const maxDelta = Math.max(...from.map((value) => Math.abs(target - value)))
    current = mean(from)
    if (maxDelta < 0.001 && !play) {
      emit(from.map(() => target))
      onState('idle')
      return
    }
    state = {
      from,
      to: target,
      start: now(),
      duration: maxDelta < 0.001 ? 0 : Math.max(180, (travelTime * maxDelta) / 100),
      play,
      phase: 'move',
    }
    onState(target >= current ? 'opening' : 'closing')
    schedule()
  }

  function schedule(): void {
    const token = frameToken
    frameHandle = request(() => {
      if (disposed || token !== frameToken) return
      frameHandle = null
      step()
    })
  }

  function step(): void {
    if (!state && !hold) return
    const time = now()
    if (hold) {
      if (time - hold.start >= holdTime) {
        animateTo(0)
        return
      }
      schedule()
      return
    }
    const motion = state!
    const progress = motion.duration ? Math.min(1, Math.max(0, (time - motion.start) / motion.duration)) : 1
    const eased = progress * progress * (3 - 2 * progress)
    emit(motion.from.map((value) => value + (motion.to - value) * eased))
    if (progress < 1) {
      schedule()
      return
    }
    if (motion.play) {
      state = null
      hold = { phase: 'hold', start: time }
      onState('holding')
      schedule()
    } else {
      state = null
      onState('idle')
    }
  }

  return {
    get position() {
      return mean(positions())
    },
    get running() {
      return state !== null || hold !== null
    },
    open: () => animateTo(100),
    close: () => animateTo(0),
    play: () => animateTo(100, true),
    seek,
    stop,
    dispose() {
      if (disposed) return
      cancelFrame()
      disposed = true
    },
  }
}

// ===== tutorial.ts =====
/**
 * 自定义窗型的图文教程：五步，每步一张示意图。
 *
 * 为什么要教程：「画分隔线 / 点选窗格 / 预览开合」这套交互在户型图里没有先例，
 * 纯文字说明用户会直接跳过。图是内联 SVG（不依赖静态图片），跟着弹窗一起走。
 */
interface TutorialStep {
  title: string
  tab: string
  text: string
  tip: string
  figure: 'size' | 'split' | 'kind' | 'preview' | 'apply'
}

const STEPS: TutorialStep[] = [
  {
    title: '先填整扇窗的大小',
    tab: '填尺寸',
    text: '在右侧「整窗尺寸」里填写宽度和高度。比如宽 2400、高 1500，单位都是毫米。',
    tip: '先确定外框大小，再把里面分成小格。',
    figure: 'size',
  },
  {
    title: '画一条线，把窗户分成小格',
    tab: '画分格',
    text: '点「竖向分隔」或「横向分隔」，再到想分开的区域里点一下。想多分几格，就继续画。',
    tip: '拖动调整整条分隔；点击线段后可只删除该段，合并两侧窗格。不对齐时先补线或调整，画错可撤销。',
    figure: 'split',
  },
  {
    title: '点选小格，决定怎么开',
    tab: '选窗型',
    text: '先点「选择 / 移动」，再点一个窗格，在右侧「区域类型」里选择固定、平开、上悬、下悬或推拉。',
    tip: '每格可以不同。想固定打开，在右侧填「默认开度」：0 是关闭，100 是完全打开，应用后会保留。',
    figure: 'kind',
  },
  {
    title: '播放一下，看看开合效果',
    tab: '看预览',
    text: '设置好可开启的窗格后，点 3D 预览下方的「播放动画」。也可以拖动「临时开合预览」滑条。',
    tip: '动画和滑条不会保存开度。点「恢复默认开度」看应用后的样子；这里不会控制真实窗户。',
    figure: 'preview',
  },
  {
    title: '满意了，点「应用窗型」',
    tab: '应用',
    text: '先关闭教程，再点右下角「应用窗型」，把设计放回户型图。之后选中这扇窗，还能继续修改。',
    tip: '点「取消」会放弃这次绘制。教程中的图只是示意，不会修改你的窗户。',
    figure: 'apply',
  },
]

/** 通用的窗框轮廓 + 中分隔线，后续每步在这个底图上叠加高亮。 */
const WINDOW_OUTLINE =
  '<rect x="54" y="56" width="278" height="174" rx="3" fill="#18303b" stroke="#b7c9d5" stroke-width="8"/>'
const WINDOW_MIDDLE_LINE = '<path d="M193 60V226" stroke="#b7c9d5" stroke-width="6"/>'

function svgText(x: number, y: number, text: string, fill = '#dbe7ef', fontSize = 16): string {
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${fontSize}" text-anchor="middle">${text}</text>`
}

/** 教程图里的「按钮」示意。 */
function figureButton(x: number, y: number, width: number, label: string, active = false): string {
  return (
    `<rect x="${x}" y="${y}" width="${width}" height="38" rx="7" fill="${active ? '#ff9d2e' : '#243441'}"/>` +
    svgText(x + width / 2, y + 25, label, active ? '#211305' : '#dbe7ef', 15)
  )
}

/** 按步骤生成示意图（宽版 + 窄版共用同一份内容）。 */
function figureMarkup(figure: TutorialStep['figure']): string {
  let content = WINDOW_OUTLINE
  if (figure === 'size') {
    content +=
      '<path d="M54 38H332M35 56V230" stroke="#ff9d2e" stroke-width="2"/>' +
      svgText(193, 28, '宽 2400 mm', '#ffc58d') +
      svgText(193, 148, '高 1500 mm', '#ffc58d') +
      figureButton(380, 85, 176, '宽度 / mm   2400') +
      figureButton(380, 140, 176, '高度 / mm   1500')
  } else if (figure === 'split') {
    content +=
      '<path d="M193 60V226" stroke="#ff9d2e" stroke-width="4" stroke-dasharray="7 5"/>' +
      '<circle cx="193" cy="145" r="18" fill="#ff9d2e"/>' +
      svgText(193, 151, '点', '#211305') +
      figureButton(375, 64, 185, '竖向分隔', true) +
      svgText(468, 136, '再点画布中的位置') +
      svgText(468, 177, '一条线，分成两格') +
      svgText(193, 270, '也可以画横线，分成上、下两格', '#91a1af', 14)
  } else if (figure === 'kind') {
    content +=
      WINDOW_MIDDLE_LINE +
      '<rect x="60" y="62" width="128" height="162" fill="#48321f" stroke="#ff9d2e" stroke-width="3"/>' +
      '<path d="M69 72L177 143L69 214" fill="none" stroke="#ffc58d" stroke-width="2"/>' +
      svgText(124, 258, '点选这一格', '#ffc58d') +
      svgText(263, 148, '固定玻璃') +
      svgText(467, 76, '区域类型') +
      figureButton(375, 92, 185, '平开窗', true) +
      svgText(467, 167, '也可选上悬、下悬') +
      svgText(467, 198, '或两扇 / 三扇推拉')
  } else if (figure === 'preview') {
    content +=
      WINDOW_MIDDLE_LINE +
      '<path d="M60 62L154 87V201L60 224Z" fill="#5a879477" stroke="#ffc58d" stroke-width="3"/>' +
      '<path d="M135 164Q175 181 178 141" fill="none" stroke="#ff9d2e" stroke-width="3"/>' +
      figureButton(375, 65, 185, '播放动画', true) +
      svgText(465, 145, '开合预览') +
      '<path d="M387 174H548" stroke="#637988" stroke-width="5"/>' +
      '<path d="M387 174H475" stroke="#ff9d2e" stroke-width="5"/>' +
      '<circle cx="475" cy="174" r="10" fill="#ffc58d"/>' +
      svgText(465, 226, '拖动滑条，看不同开度', '#91a1af', 14)
  } else {
    content +=
      WINDOW_MIDDLE_LINE +
      '<path d="M69 72L177 143L69 214" fill="none" stroke="#8bb1c1" stroke-width="2"/>' +
      svgText(263, 148, '固定玻璃') +
      figureButton(375, 90, 185, '应用窗型', true) +
      svgText(465, 168, '回到户型图') +
      svgText(465, 205, '保留你的设计', '#ffc58d')
  }
  const label = `${STEPS.find((step) => step.figure === figure)!.title}的操作示意图`
  return (
    `<svg class="wt-wide" viewBox="0 0 610 292" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">${content}</svg>` +
    `<svg class="wt-compact" viewBox="0 0 360 292" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">${content}</svg>`
  )
}

/** 打开教程弹窗。返回 `{ close }`，调用方在编辑器关闭时一并关闭即可。 */
export function openWindowTutorial({ onClose = () => {} }: { onClose?: () => void } = {}): {
  close: () => void
} {
  const dialog = domElement(document, 'dialog', 'window-tutorial')
  dialog.setAttribute('aria-labelledby', 'wt-title')
  dialog.innerHTML =
    '<header><div><p>自定义窗户 · 图文教程</p><h2 id="wt-title">跟着做，五步画好一扇窗</h2></div>' +
    '<button type="button" data-close aria-label="关闭操作教程">×</button></header>' +
    '<nav aria-label="教程步骤">' +
    STEPS.map((step, index) => `<button type="button" data-step="${index}">${index + 1} ${step.tab}</button>`).join(
      '',
    ) +
    '</nav>' +
    '<section aria-live="polite" aria-atomic="true"><h3></h3><p data-text></p><div data-figure></div><p data-tip></p></section>' +
    '<footer><button type="button" data-prev>上一步</button><span data-count></span><button type="button" data-next>下一步</button></footer>'
  let stepIndex = 0
  let closed = false
  const query = (selector: string) => dialog.querySelector<HTMLElement>(selector)!

  function renderStep(): void {
    const step = STEPS[stepIndex]
    query('h3').textContent = `${stepIndex + 1}. ${step.title}`
    query('[data-text]').textContent = step.text
    query('[data-tip]').textContent = step.tip
    query('[data-figure]').innerHTML = figureMarkup(step.figure)
    query('[data-count]').textContent = `${stepIndex + 1} / ${STEPS.length}`
    query('[data-prev]').toggleAttribute('disabled', stepIndex === 0)
    query('[data-next]').textContent = stepIndex === STEPS.length - 1 ? '知道了，继续绘制' : '下一步'
    dialog.querySelectorAll<HTMLElement>('[data-step]').forEach((tab, index) => {
      tab.setAttribute('aria-current', index === stepIndex ? 'step' : 'false')
    })
  }

  function close(): void {
    if (closed) return
    closed = true
    window.removeEventListener('pagehide', close)
    dialog.close()
    dialog.remove()
    onClose()
  }

  query('[data-close]').onclick = close
  query('[data-prev]').onclick = () => {
    stepIndex = Math.max(0, stepIndex - 1)
    renderStep()
  }
  query('[data-next]').onclick = () => {
    if (stepIndex === STEPS.length - 1) close()
    else {
      stepIndex += 1
      renderStep()
    }
  }
  dialog.querySelectorAll<HTMLElement>('[data-step]').forEach((tab) => {
    tab.onclick = () => {
      stepIndex = Number(tab.dataset.step)
      renderStep()
    }
  })
  // Esc 也走 close()：关掉时要保证 onClose 只执行一次。
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    close()
  })
  // 教程是模态的，但键盘事件不能漏给编辑器（否则 Backspace 会删分格）。
  for (const eventName of ['keydown', 'keyup']) dialog.addEventListener(eventName, (event) => event.stopPropagation())
  window.addEventListener('pagehide', close)
  document.body.append(dialog)
  renderStep()
  dialog.showModal()
  return { close }
}
