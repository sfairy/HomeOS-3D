/** v-scroll-region 指令：给 `overflow: auto` 的容器补上**只在溢出时**生效的`tabindex="0"` + `role="region"` + `aria-label`。不要再加第二份「测溢出」的实现（例如 composable 版 `useScrollableRegion`）：两份实现必然漂移。 */
import type { ObjectDirective } from 'vue'

/** 亚像素取整会让 scrollHeight 比 clientHeight 大 1px，留出容差。 */
const OVERFLOW_TOLERANCE_PX = 2

interface ScrollRegionBinding {
  /** 读屏念出的区域名，如「模式变更日志」。 */
  label: string
  /** 只判纵向（默认）还是纵横都判。横向溢出的表格需要 `'both'`。 */
  axis?: 'vertical' | 'both'
}

type ScrollRegionEl = HTMLElement & {
  /** ResizeObserver：容器自身尺寸变化（窗口缩放、侧栏折叠）。 */
  __scrollRegionResize?: ResizeObserver
  /** MutationObserver：容器尺寸不变但内容变多，ResizeObserver 对此无感。 */
  __scrollRegionMutation?: MutationObserver
  /** 当前是否已挂上可聚焦语义，避免每帧重复写 DOM。 */
  __scrollRegionActive?: boolean
  /** 当前绑定的参数（label / axis）。必须存在元素上而不是闭包里：两个观察器在 `mounted` 时创建、之后不再重建，闭包捕获的是**首次**绑定值。 */
  __scrollRegionOptions?: ScrollRegionBinding
}

function normalize(bindingValue: unknown): ScrollRegionBinding {
  if (typeof bindingValue === 'string') return { label: bindingValue }
  const value = bindingValue as ScrollRegionBinding | undefined
  return { label: value?.label || '可滚动区域', axis: value?.axis ?? 'vertical' }
}

/** 测一次并同步属性。只在**真的溢出**时挂 `tabindex`：给一个只溢出 2px、键盘用户根本不需要滚的容器常驻`tabindex="0"`，只是往 Tab 序列里塞一个毫无作用的停靠点，反而拉长到主内容的路径。 */
function sync(el: ScrollRegionEl, options: ScrollRegionBinding): void {
  const vertical = el.scrollHeight - el.clientHeight > OVERFLOW_TOLERANCE_PX
  const horizontal = options.axis === 'both' && el.scrollWidth - el.clientWidth > OVERFLOW_TOLERANCE_PX
  const overflow = vertical || horizontal
  if (overflow === Boolean(el.__scrollRegionActive)) {
    // 状态没变：只在首次或 label 变更时补写一次属性，其余情况直接返回。
    if (overflow && el.getAttribute('aria-label') !== options.label) {
      el.setAttribute('aria-label', options.label)
    }
    return
  }

  el.__scrollRegionActive = overflow
  if (overflow) {
    el.setAttribute('tabindex', '0')
    el.setAttribute('role', 'region')
    el.setAttribute('aria-label', options.label)
  } else {
    // 不溢出时必须全部撤掉：留着 `role="region"` 会凭空多出一个地标。
    el.removeAttribute('tabindex')
    el.removeAttribute('role')
    el.removeAttribute('aria-label')
  }
}

function attach(el: ScrollRegionEl, options: ScrollRegionBinding): void {
  detach(el)
  el.__scrollRegionOptions = options

  /** 观察器一律读元素上的最新参数，避免闭包捕获首次绑定的 label / axis。 */
  const readOptions = () => el.__scrollRegionOptions ?? options

  if (typeof ResizeObserver !== 'undefined') {
    el.__scrollRegionResize = new ResizeObserver(() => sync(el, readOptions()))
    el.__scrollRegionResize.observe(el)
  }
  if (typeof MutationObserver !== 'undefined') {
    // `characterData` 覆盖「同一行文本变长撑高」；子节点增删覆盖异步列表追加。回调必须经 rAF 合并：`sync()` 读 `scrollHeight/clientHeight`，而虚拟列表在滚动时每帧都会改子节点 —— 直接同步读会把「滚动帧」变成「强制布局帧」。
    let mutationFrameHandle: number | null = null
    el.__scrollRegionMutation = new MutationObserver(() => {
      if (mutationFrameHandle !== null) return
      mutationFrameHandle = requestAnimationFrame(() => {
        mutationFrameHandle = null
        sync(el, readOptions())
      })
    })
    el.__scrollRegionMutation.observe(el, { childList: true, subtree: true, characterData: true })
  }
  // 首帧内容可能还没排版完（字体、图片），下一帧再补测一次。
  requestAnimationFrame(() => sync(el, readOptions()))
}

function detach(el: ScrollRegionEl): void {
  el.__scrollRegionResize?.disconnect()
  el.__scrollRegionMutation?.disconnect()
  delete el.__scrollRegionResize
  delete el.__scrollRegionMutation
}

/** 指令定义。 */
export const scrollRegion: ObjectDirective<HTMLElement, string | ScrollRegionBinding> = {
  mounted(el, binding) {
    attach(el as ScrollRegionEl, normalize(binding.value))
  },
  updated(el, binding) {
    const target = el as ScrollRegionEl
    const options = normalize(binding.value)
    // 先更新元素上的参数，再立刻测一次：观察器随后触发时读到的也是新值。
    target.__scrollRegionOptions = options
    sync(target, options)
  },
  beforeUnmount(el) {
    detach(el as ScrollRegionEl)
  },
}

// 模板里的 `v-scroll-region` 需要向 Vue 注册全局指令类型：Content Mapper（TS 7）会逐个检查模板指令是否已声明，未注册的指令会直接报错。
declare module 'vue' {
  interface GlobalDirectives {
    /** 见本文件顶部说明。 */
    vScrollRegion: typeof scrollRegion
  }
}
