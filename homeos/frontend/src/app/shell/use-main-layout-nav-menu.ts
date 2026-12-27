/** 主布局导航菜单 composable：功能码门禁 + 基于真实宽度的 Tab 收纳（不再依赖固定视口档位）。 */
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { isNavTabRouteActive, resolveMoviePilotUrl } from '@/modules/layout'
import { hasLicenseFeatureAccess, useLicenseFeatureAccess } from '@/modules/license/model/license'
import { useExclusiveDropdown } from '@/core/ui/popup/use-exclusive-dropdown'
import { buildMainLayoutNavMenu } from './main-layout-nav'

/**
 * 主布局导航菜单 composable。
 *
 * @param options.layoutStore UI 状态 store（读取布局配置）
 * @param options.route 当前路由对象（用于高亮判断与切换收起）
 * @returns 顶栏/下拉菜单、测量 ref 与展开状态
 */
export function useMainLayoutNavMenu(options: {
  layoutStore: ReturnType<typeof useLayoutStore>
  route: RouteLocationNormalizedLoaded
}) {
  const { layoutStore, route } = options

  // 功能码门禁明细（响应式 ref）：导航项按它显隐，拿到新授权后自动重建菜单
  const licenseFeatureAccess = useLicenseFeatureAccess()

  // 导航构建选项：功能码门禁只影响界面显隐（后端仍是权威执行点）。
  // loaded 显式传入，让未加载时 fail-closed，与 isLicenseFeatureGranted 同口径。
  const navOptions = computed(() => ({
    featureAccess: licenseFeatureAccess.value,
    featureAccessLoaded: hasLicenseFeatureAccess(),
  }))

  // 导航菜单整体（shallowRef：整体替换而非深层响应，避免高频 diff）
  const fullNav = shallowRef(buildMainLayoutNavMenu(layoutStore.layoutConfig, navOptions.value))
  /** 全部「希望平铺在顶栏」的项（尚未按实际宽度收纳） */
  const rawBarItems = computed(() => fullNav.value.barItems)
  /** 配置中显式要求放进「更多」下拉的项 */
  const configuredDropdownItems = computed(() => fullNav.value.dropdownItems)

  /** 顶栏可用宽度（由 ResizeObserver 更新，供模板与测量共用） */
  const navWrapRef = ref<HTMLElement | null>(null)
  /** 隐藏的全量测量行：按真实样式量出每个 Tab / 更多按钮宽度 */
  const navMeasureRef = ref<HTMLElement | null>(null)
  /** 实际能平铺的 Tab 数量；null = 首次测量前先全部渲染 */
  const visibleBarCount = ref<number | null>(null)

  // 顶栏直接显示的菜单项
  const menuItems = computed(() => {
    const bars = rawBarItems.value
    const limit = visibleBarCount.value
    if (limit == null) return bars
    return bars.slice(0, Math.max(0, Math.min(limit, bars.length)))
  })
  // 顶栏“更多”下拉中的菜单项 = 宽度溢出项 + 配置显式放置项
  const dropdownMenuItems = computed(() => {
    const bars = rawBarItems.value
    const limit = visibleBarCount.value
    const overflow = limit == null ? [] : bars.slice(Math.max(0, Math.min(limit, bars.length)))
    return [...overflow, ...configuredDropdownItems.value]
  })
  // 桌面端“更多”下拉是否展开
  const navMoreOpen = ref(false)
  useExclusiveDropdown(navMoreOpen)
  // “更多”下拉中是否有当前路由对应的活跃项（用于高亮“更多”按钮）
  const navMoreActive = computed(() =>
    dropdownMenuItems.value.some((item) => isNavTabRouteActive(item.path, route.path)),
  )

  /** 依据真实宽度重新计算能平铺多少个 Tab（保留「更多」按钮所需空间） */
  function measureBarItems() {
    const wrap = navWrapRef.value
    const measure = navMeasureRef.value
    if (!wrap || !measure) return
    const wrapWidth = wrap.clientWidth
    if (wrapWidth <= 0) return
    const wrapStyle = getComputedStyle(wrap)
    const avail = wrapWidth - (parseFloat(wrapStyle.paddingLeft) || 0) - (parseFloat(wrapStyle.paddingRight) || 0)

    const itemEls = Array.from(measure.querySelectorAll<HTMLElement>('[data-nav-measure-item]'))
    if (!itemEls.length) {
      visibleBarCount.value = 0
      return
    }
    const widths = itemEls.map((el) => el.offsetWidth)
    // 字体/布局尚未就绪时量到 0，保留旧结果等待下一次回调
    if (widths.some((w) => w <= 0)) return

    const moreEl = measure.querySelector<HTMLElement>('[data-nav-measure-more]')
    const moreWidth = moreEl?.offsetWidth || 0
    const measureStyle = getComputedStyle(measure)
    const gap = parseFloat(measureStyle.columnGap) || 0
    const chromeWidth =
      (parseFloat(measureStyle.paddingLeft) || 0) +
      (parseFloat(measureStyle.paddingRight) || 0) +
      (parseFloat(measureStyle.borderLeftWidth) || 0) +
      (parseFloat(measureStyle.borderRightWidth) || 0)

    const total = widths.length
    const prefix: number[] = [0]
    for (let i = 0; i < total; i++) prefix.push(prefix[i] + widths[i])

    // 配置里显式放进下拉的项始终需要「更多」按钮，即便所有顶栏 Tab 都能平铺
    const configuredHasMore = configuredDropdownItems.value.length > 0
    /** 平铺 n 个 Tab 时所需宽度（需要「更多」按钮时额外计入） */
    const requiredWidth = (n: number) => {
      const hasMore = n < total || configuredHasMore
      const childCount = n + (hasMore ? 1 : 0)
      const itemsWidth = prefix[n] + (hasMore ? moreWidth : 0)
      return chromeWidth + itemsWidth + Math.max(0, childCount - 1) * gap
    }

    let best = 0
    for (let n = total; n >= 0; n--) {
      if (requiredWidth(n) <= avail + 0.5) {
        best = n
        break
      }
    }
    visibleBarCount.value = best
  }

  let rafId: number | null = null
  function scheduleMeasure() {
    if (rafId != null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      measureBarItems()
    })
  }

  let resizeObserver: ResizeObserver | null = null
  function observeTargets() {
    if (!resizeObserver) return
    resizeObserver.disconnect()
    if (navWrapRef.value) resizeObserver.observe(navWrapRef.value)
    if (navMeasureRef.value) resizeObserver.observe(navMeasureRef.value)
  }

  onMounted(() => {
    resizeObserver = new ResizeObserver(scheduleMeasure)
    observeTargets()
    scheduleMeasure()
    // 字体加载完成后宽度会变化，再测一次
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(scheduleMeasure)
    }
  })

  watch(
    [navWrapRef, navMeasureRef],
    () => {
      observeTargets()
      scheduleMeasure()
    },
    { flush: 'post' },
  )

  watch(
    [rawBarItems, configuredDropdownItems],
    () => {
      void nextTick(scheduleMeasure)
    },
    { flush: 'post' },
  )

  onUnmounted(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
    if (rafId != null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  })

  function rebuildNavMenu() {
    fullNav.value = buildMainLayoutNavMenu(layoutStore.layoutConfig, navOptions.value)
    // 配置变化后保留当前数量渲染一帧，并在下一帧按新宽度重测收纳
    void nextTick(scheduleMeasure)
  }

  // 导航菜单只依赖这几个字段：读取它们建立浅依赖，避免 deep 遍历整份布局配置；
  // 内嵌页名称/图标可被 v-model 原地修改，故展开成字符串签名以捕获嵌套变更。
  const navMenuDeps = computed(() => {
    const layout = layoutStore.layoutConfig
    return {
      order: (layout.navTabOrder || []).join('\u0001'),
      visibility: Object.entries(layout.navTabVisibility || {}),
      placement: Object.entries(layout.navTabPlacement || {}),
      embeds: (layout.customEmbeds || []).map((embed) => [embed.id, embed.name || '', embed.icon || '']),
      moviePilot: resolveMoviePilotUrl(layout),
      featureAccess: licenseFeatureAccess.value,
      featureAccessLoaded: hasLicenseFeatureAccess(),
    }
  })
  watch(navMenuDeps, () => {
    rebuildNavMenu()
  })
  // 路由切换时收起“更多”下拉，避免离开当前页后下拉残留
  watch(
    () => route.path,
    () => {
      navMoreOpen.value = false
    },
  )

  return {
    rawBarItems,
    menuItems,
    dropdownMenuItems,
    navMoreOpen,
    navMoreActive,
    navWrapRef,
    navMeasureRef,
  }
}
