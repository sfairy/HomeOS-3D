/** 顶栏「更多」下拉：Teleport 定位、键盘导航（WAI-ARIA menu）与展开状态联动。 */
import { nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import {
  buildDropdownFixedStyle,
  measureDropdownFitWidth,
  rectToDropdownPosition,
  viewportPointToPopupAnchor,
} from '@/core/ui/popup/position-dropdown'
import { getTeleportContainerSize } from '@/core/ui/popup/bounds'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'

/** “更多”下拉菜单的宽度上下限：项目估算高度 44px/行 + 16px padding */
const NAV_MORE_MIN_WIDTH = 120
const NAV_MORE_MAX_WIDTH = 280

export function useNavMoreDropdown(options: {
  /** 下拉是否展开（由 useMainLayoutNavMenu 持有状态） */
  navMoreOpen: Ref<boolean>
  /** 下拉项（用于估算高度，变化时重算位置/空态收起） */
  dropdownMenuItems: Ref<readonly unknown[]>
}) {
  const { navMoreOpen, dropdownMenuItems } = options

  const navMoreAnchorRef = ref<HTMLElement | null>(null)
  const navMoreMenuRef = ref<HTMLElement | null>(null)
  // “更多”菜单的定位样式：未打开时隐藏（visibility:hidden），避免空白占用导致布局抖动
  const navMoreMenuStyle = ref<Record<string, string>>({ visibility: 'hidden' })
  const { teleportTarget: navMoreTeleportTo, shellTeleportPending, refreshShellTeleport } = useShellTeleportTarget()

  /**
   * 重新计算“更多”下拉菜单的固定定位。流程：读取锚点 rect → 估算高度 → 测量容器宽度 → 测量菜单内容适配宽度 → 转换为 fixed 坐标（兼容 transform/scale 缩放）→ 边界对齐到视口内。
   * @remarks 由于 app-shell 在 ScaledViewport 中可能被 transform 缩放，必须用
   * viewportPointToPopupAnchor 把视口坐标转换为 Teleport 容器坐标，否则会出现偏移。
   */
  function updateNavMorePosition() {
    const anchor = navMoreAnchorRef.value
    if (!navMoreOpen.value || !anchor) {
      navMoreMenuStyle.value = { visibility: 'hidden' }
      return
    }
    const rect = anchor.getBoundingClientRect()
    const estimatedHeight = dropdownMenuItems.value.length * 44 + 16
    const { cw } = getTeleportContainerSize()
    const maxW = Math.min(NAV_MORE_MAX_WIDTH, Math.max(NAV_MORE_MIN_WIDTH, cw - 16))
    const menuWidth = measureDropdownFitWidth(navMoreMenuRef.value, {
      minWidth: NAV_MORE_MIN_WIDTH,
      maxWidth: maxW,
    })
    const pos = rectToDropdownPosition(rect, 8, menuWidth, {
      estimatedHeight,
      margin: 8,
    })
    const { anchorX: anchorRight } = viewportPointToPopupAnchor(rect.right, rect.top)
    let left = Math.max(8, anchorRight - menuWidth)
    if (left + menuWidth > cw - 8) left = Math.max(8, cw - 8 - menuWidth)
    const baseStyle = buildDropdownFixedStyle({ ...pos, left, width: menuWidth })
    navMoreMenuStyle.value = {
      ...baseStyle,
      left: `${left}px`,
      width: `${menuWidth}px`,
    }
  }

  /**
   * 排队重算“更多”菜单位置：Teleport 容器刷新 + 同步/下一帧/RAF 三次重算。
   * @remarks 多次重算是因为 Teleport 目标挂载、菜单 DOM 渲染、字体测量都存在延迟；
   * 下一帧 + RAF 双保险确保菜单最终位置准确，避免首次打开时闪位。
   */
  function scheduleNavMorePosition() {
    refreshShellTeleport()
    updateNavMorePosition()
    nextTick(() => {
      updateNavMorePosition()
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(updateNavMorePosition)
      }
    })
  }

  /** 视口变化（resize/scroll/visualViewport）回调：仅在菜单打开时重算位置 */
  function onNavMoreViewportChange() {
    if (navMoreOpen.value) scheduleNavMorePosition()
  }

  /** 菜单内可聚焦项 */
  function menuItemEls() {
    const menuRoot = navMoreMenuRef.value
    if (!menuRoot) return []
    return Array.from(menuRoot.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  }

  /**
   * 把焦点移到第 index 项，并把其余项设为 tabindex=-1（roving tabindex）。
   * @param index 目标项序号（越界会取模循环）
   */
  function focusMenuItem(index: number) {
    const items = menuItemEls()
    if (!items.length) return
    const next = ((index % items.length) + items.length) % items.length
    items.forEach((el, i) => {
      el.tabIndex = i === next ? 0 : -1
    })
    items[next]?.focus()
  }

  /**
   * 菜单内按键处理。
   * @param event 键盘事件
   */
  function onNavMoreKeydown(event: KeyboardEvent) {
    const items = menuItemEls()
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLElement)
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusMenuItem(current + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusMenuItem(current - 1)
        break
      case 'Home':
        event.preventDefault()
        focusMenuItem(0)
        break
      case 'End':
        event.preventDefault()
        focusMenuItem(items.length - 1)
        break
      case 'Escape':
        event.preventDefault()
        navMoreOpen.value = false
        break
      case 'Tab':
        // 让 Tab 正常离开菜单并关闭，避免焦点停在被遮罩的菜单项上
        navMoreOpen.value = false
        break
      default:
        break
    }
  }

  watch(navMoreOpen, (open) => {
    if (open) {
      scheduleNavMorePosition()
      // 打开后把焦点送进菜单（键盘用户不必再 Tab 逐个跳）；关闭时还给触发按钮
      nextTick(() => focusMenuItem(0))
    } else if (navMoreAnchorRef.value) {
      const active = document.activeElement
      const inMenu = !!active && !!navMoreMenuRef.value?.contains(active)
      if (inMenu) navMoreAnchorRef.value.querySelector('button')?.focus()
    }
  })

  watch(dropdownMenuItems, (items) => {
    // 视口变宽 / Tab 被隐藏后下拉可能为空：收起“更多”，避免隐藏菜单仍占着状态与 Esc 层
    if (!items.length) {
      navMoreOpen.value = false
      return
    }
    if (navMoreOpen.value) scheduleNavMorePosition()
  })

  // 注册视口/滚动变化监听（用于重算“更多”菜单位置）注：resize/scroll 使用 passive:true，因为这里不需要 preventDefault；Esc 不在这里注册：已改走全局 Esc 层级栈（useEscLayer），避免与其它浮层抢同一次按键
  onMounted(() => {
    window.addEventListener('resize', onNavMoreViewportChange, { passive: true })
    window.addEventListener('scroll', onNavMoreViewportChange, { passive: true, capture: true })
    window.visualViewport?.addEventListener('resize', onNavMoreViewportChange)
    window.visualViewport?.addEventListener('scroll', onNavMoreViewportChange)
  })
  // 卸载时同步移除监听，参数需与 add 完全一致（含 capture）
  onUnmounted(() => {
    window.removeEventListener('resize', onNavMoreViewportChange)
    window.removeEventListener('scroll', onNavMoreViewportChange, { capture: true })
    window.visualViewport?.removeEventListener('resize', onNavMoreViewportChange)
    window.visualViewport?.removeEventListener('scroll', onNavMoreViewportChange)
  })

  return {
    navMoreAnchorRef,
    navMoreMenuRef,
    navMoreMenuStyle,
    navMoreTeleportTo,
    shellTeleportPending,
    onNavMoreKeydown,
  }
}
