/** 支持域过滤、关键字搜索（防抖）、状态过滤、房间过滤、排序； */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { fetchEntities } from '@/modules/entities/api/entities'
import { getApiErrorMessage } from '@/core/base/error-message'
import type { DeviceFilterState } from '@/modules/devices/model/device'

const PAGE_SIZE = 200
const SEARCH_DEBOUNCE_MS = 250

/**
 * 把前端排序枚举映射为后端 sort 参数。
 *
 * `name-asc` 是默认值，**不上送**：后端的房间自定义顺序只在没有显式排序时生效，
 * 每页都带 `sort=name_asc` 会让设置页里保存的房间内顺序形同虚设（见后端
 * `api/entities.py#entity_order_override_applies`）。
 */
function mapSortToApi(sort: DeviceFilterState['sort']): string {
  if (sort === 'name-asc') return ''
  if (sort === 'name-desc') return 'name_desc'
  if (sort === 'last-changed') return 'last_changed'
  return sort
}

/** 把前端状态枚举映射为后端 status 参数（low-battery -> low_battery；all -> 空） */
function mapStatusToApi(status: DeviceFilterState['status']): string {
  if (status === 'low-battery') return 'low_battery'
  return status === 'all' ? '' : status
}

/**
 * 大户型设备列表：走 REST 分页，避免前端遍历全量 entities Map。
 *
 * @param domain 当前 domain 过滤
 * @param search 搜索关键字（自动防抖）
 * @param filter 过滤条件（状态/房间/可控/排序）
 * @param roomAreaId 房间区域 ID（优先于 filter.room）
 * @returns items 当前页条目；total 总数；page 当前页；totalPages 总页数；
 *          loading 加载中标志；error/errorDetail 错误态；refresh 重新加载方法；pageSize 每页大小
 */
export function usePaginatedEntityList({
  domain,
  search,
  filter,
  roomAreaId,
}: {
  domain: Ref<string>
  search: Ref<string>
  filter?: Ref<DeviceFilterState>
  roomAreaId?: Ref<string>
}) {
  const items = ref<Array<{ entity_id: string; [key: string]: unknown }>>([])
  const total = ref(0)
  const page = ref(1)
  const totalPages = ref(1)
  const loading = ref(false)
  const error = ref(false)
  /** 错误摘要：面向用户的可读详情，供页面错误态展示（区别于布尔 error 标记） */
  const errorDetail = ref('')
  // 防抖后的搜索关键字：避免每次按键都触发请求
  const debouncedSearch = ref(search.value ?? '')

  // 序号守卫：每次请求自增，响应回来时若序号已过期则丢弃
  let fetchSeq = 0

  /**
   * 拉取当前页：根据 domain/search/filter/roomAreaId 构造查询参数，
   * 失败时清空列表并填充错误文案。
   */
  async function fetchPage() {
    // 序号守卫：快速切换域/搜索时丢弃过期响应，避免旧响应覆盖新列表
    const seq = ++fetchSeq
    loading.value = true
    error.value = false
    errorDetail.value = ''
    try {
      const params: Record<string, string | number> = { page: page.value, limit: PAGE_SIZE }
      if (domain.value && domain.value !== 'all') params.domain = domain.value
      const q = debouncedSearch.value?.trim()
      if (q) params.search = q
      const f = filter?.value
      if (f) {
        const status = mapStatusToApi(f.status)
        if (status) params.status = status
        // 房间优先取 roomAreaId，否则用 filter.room
        const area = roomAreaId?.value ?? f.room
        if (area) params.area = area
        if (f.controllableOnly) params.controllable = '1'
        const sort = mapSortToApi(f.sort)
        if (sort) params.sort = sort
      }
      const { data } = await fetchEntities(params, { timeout: 60000 })
      // 序号过期：丢弃本次响应
      if (seq !== fetchSeq) return
      items.value = data?.entities || []
      total.value = data?.total ?? items.value.length
      totalPages.value = data?.totalPages ?? Math.max(1, Math.ceil(total.value / PAGE_SIZE))
    } catch (e) {
      if (seq !== fetchSeq) return
      // 失败时清空列表，避免残留过期数据
      items.value = []
      total.value = 0
      totalPages.value = 1
      error.value = true
      errorDetail.value = getApiErrorMessage(e, '加载设备列表失败，请稍后重试')
    } finally {
      // 仅当本次响应仍是最新的才关闭 loading，避免被过期响应错误地关闭
      if (seq === fetchSeq) loading.value = false
    }
  }

  // 搜索防抖：SEARCH_DEBOUNCE_MS 后写入 debouncedSearch，触发后续 watch
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  watch(
    search,
    (val) => {
      if (searchTimer) clearTimeout(searchTimer)
      searchTimer = setTimeout(() => {
        debouncedSearch.value = val ?? ''
      }, SEARCH_DEBOUNCE_MS)
    },
    { immediate: true },
  )

  // 过滤条件变化时重置回第 1 页。
  // 只监听 domain/search 会留下越界页码：第 6 页切到只有 12 个设备的房间时，
  // 请求仍带 page=6，服务端返回空列表，界面显示「没有设备」。
  watch(
    [
      domain,
      debouncedSearch,
      () => filter?.value.status,
      () => filter?.value.room,
      () => filter?.value.sort,
      () => filter?.value.controllableOnly,
      () => roomAreaId?.value,
    ],
    () => {
      page.value = 1
    },
  )
  // 任意过滤条件变化触发拉取。
  // 逐字段订阅而不是 deep 监听 filter 对象：fetchPage 只读取下面四个字段，字段级 getter
  // 同时覆盖「整体替换 filter」和「原地改字段」两种写法，且无需在每次变化时深遍历对象。
  watch(
    [
      domain,
      debouncedSearch,
      page,
      () => filter?.value.status,
      () => filter?.value.room,
      () => filter?.value.sort,
      () => filter?.value.controllableOnly,
      () => roomAreaId?.value,
    ],
    fetchPage,
    { immediate: true },
  )

  // 卸载后清掉搜索防抖定时器：否则离页后定时器仍会触发一次 fetchPage，
  // 留下一个 60s 超时的孤儿请求和闭包引用。
  onScopeDispose(() => {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    fetchSeq++
  })

  return {
    items,
    total,
    page,
    totalPages,
    loading,
    error,
    errorDetail,
    refresh: fetchPage,
    pageSize: PAGE_SIZE,
  }
}
