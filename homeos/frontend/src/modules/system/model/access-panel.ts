/**
 * 设置 → 访问控制面板逻辑：设置锁（PIN）读写、PIN 清洗与强度评估、启用校验。
 *
 * PIN **不落布局**：布局会随接口响应、导出包、备份流转，明文 PIN 等于公开。
 * 现在只把 `enabled` 写进布局（供路由守卫使用），PIN 由后端 `/settings-lock/pin`
 * 存 argon2 哈希，判定也在后端（`/settings-lock/verify`）。前端这里只持有一个
 * 本地输入缓冲，提交后立即清空。
 */
import { computed, onMounted, ref } from 'vue'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useChromeStore } from '../../../core/state/chrome-store'
import { apiGet, apiPut } from '@/core/http/client'
import {
  invalidateSettingsLockStatus,
  readSettingsLockStatus,
  rememberSettingsLockStatus,
} from '@/core/state/settings-lock'

/** PIN 允许的最小长度（与设置锁弹窗 / 后端口径一致） */
const PIN_MIN_LENGTH = 4
/** PIN 允许的最大长度 */
const PIN_MAX_LENGTH = 6

/** 常见弱口令黑名单：命中即判定为弱 PIN */
const COMMON_WEAK_PINS = new Set(['1234', '4321', '0123', '2580', '1230', '12345', '123456', '654321', '0852'])

/** PIN 强度进度条 variant：过短/弱 → danger，可用 → warn，满 6 位 → success */
const PIN_STRENGTH_VARIANT = {
  weak: 'danger',
  ok: 'warn',
  strong: 'success',
} as const

/**
 * 访问控制面板逻辑（设置锁 + 访问 PIN）。
 * @returns 配置读写、PIN 清洗/强度计算与启用校验的状态与动作
 */
export function useAccessPanel() {
  const layoutStore = useLayoutStore()
  const chrome = useChromeStore()
  /** PIN 隐藏输入框引用，用于点圆点区域时聚焦 */
  const pinInputRef = ref<HTMLInputElement | null>(null)

  /** 设置锁是否启用（以服务端 status 为准，布局只作回退） */
  const lockEnabled = ref(!!layoutStore.layoutConfig.settingsLock?.enabled)
  /** 服务端是否已保存 PIN 哈希；已有 PIN 时改写/重开都要先填当前 PIN */
  const hasPin = ref(false)
  /** 当前输入的 PIN（仅本地缓冲，绝不写进布局） */
  const pinValue = ref('')
  /** 已有 PIN 时输入的当前 PIN */
  const oldPinValue = ref('')
  /** 当前 PIN 长度 */
  const pinLength = computed(() => pinValue.value.length)
  /** 实体白名单草稿，一行一个 entity_id；空表示不额外限制 */
  const restrictionsText = ref('')
  const restrictionsSaving = ref(false)

  /** 是否为弱 PIN：全相同数字 / 连续递增递减 / 常见弱口令 */
  const isWeakPin = computed(() => {
    const p = pinValue.value
    if (!p || p.length < PIN_MIN_LENGTH) return false
    // 全相同数字（如 0000、1111）
    if (/^(\d)\1+$/.test(p)) return true
    // 命中常见弱口令黑名单
    if (COMMON_WEAK_PINS.has(p)) return true
    // 连续递增或递减（如 1234、9876）
    let inc = true
    let dec = true
    for (let i = 1; i < p.length; i++) {
      if (p.charCodeAt(i) !== p.charCodeAt(i - 1) + 1) inc = false
      if (p.charCodeAt(i) !== p.charCodeAt(i - 1) - 1) dec = false
    }
    return inc || dec
  })

  /** PIN 强度百分比（长度 / 6，封顶 100） */
  const pinStrengthPercent = computed(() => Math.min(100, (pinLength.value / PIN_MAX_LENGTH) * 100))

  /** PIN 强度文案 */
  const pinStrengthLabel = computed(() => {
    if (pinLength.value === 0) return '未设置'
    if (pinLength.value < PIN_MIN_LENGTH) return '过短'
    if (isWeakPin.value) return '过于简单'
    if (pinLength.value < PIN_MAX_LENGTH) return '可用'
    return '强度良好'
  })

  const pinStrengthVariant = computed(() => {
    if (pinLength.value < PIN_MIN_LENGTH || isWeakPin.value) return PIN_STRENGTH_VARIANT.weak
    if (pinLength.value < PIN_MAX_LENGTH) return PIN_STRENGTH_VARIANT.ok
    return PIN_STRENGTH_VARIANT.strong
  })

  /** 是否满足开启条件：PIN 长度落在 4–6（弱 PIN 仅提示，不硬拦） */
  const canEnableLock = computed(() => pinLength.value >= PIN_MIN_LENGTH && pinLength.value <= PIN_MAX_LENGTH)

  /** 未满足开启条件时的提示文案（满足则为空串） */
  const pinRequirementHint = computed(() => (canEnableLock.value ? '' : '请先设置 4–6 位数字 PIN，再开启设置锁'))

  /** 确保 settingsLock 存在（持久化配置可能缺该字段） */
  function ensureLock() {
    if (!layoutStore.layoutConfig.settingsLock) {
      layoutStore.layoutConfig.settingsLock = { enabled: false }
    }
    return layoutStore.layoutConfig.settingsLock
  }

  /**
   * 切换设置锁；开启前要求 PIN 合法，避免「启用即无人可解锁」。
   *
   * 顺序：先 `PUT /settings-lock/pin` 落哈希，再 `PUT /settings-lock/enabled`。
   * 后端失败时回滚本地开关并提示 —— 否则界面显示"已开启"但服务端没有 PIN，
   * 下次进设置会被锁在门外（或反之，看起来锁着实际没锁）。
   */
  async function refreshLockStatus() {
    const status = await readSettingsLockStatus({ force: true })
    if (!status) return
    lockEnabled.value = Boolean(status.enabled)
    hasPin.value = Boolean(status.hasPin)
    // 设置锁由服务端独立持久化，布局里的 enabled 只是供路由守卫读取的镜像，不算布局编辑
    layoutStore.runWithoutDirtyTracking(() => {
      ensureLock().enabled = Boolean(status.enabled)
    })
  }

  async function loadRestrictions() {
    try {
      const { data } = await apiGet<{ restrictions?: string[] }>('/auth/restrictions')
      restrictionsText.value = (data.restrictions || []).join('\n')
    } catch {
      restrictionsText.value = ''
    }
  }

  async function saveRestrictions() {
    restrictionsSaving.value = true
    try {
      const restrictions = restrictionsText.value
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean)
      const { data } = await apiPut<{ restrictions?: string[] }>('/auth/restrictions', { restrictions })
      restrictionsText.value = (data.restrictions || restrictions).join('\n')
      chrome.notify(restrictions.length ? '实体白名单已保存' : '已清除实体白名单', 'success')
    } catch (error: unknown) {
      const detail = (error as { response?: { data?: { detail?: { message?: string } } } })?.response?.data?.detail
      const message = detail?.message || (error instanceof Error ? error.message : '')
      chrome.notify(message || '实体白名单保存失败', 'error')
    } finally {
      restrictionsSaving.value = false
    }
  }

  async function toggleSettingsLock() {
    const next = !lockEnabled.value
    if (next && !hasPin.value && !canEnableLock.value) {
      chrome.notify('请先设置 4–6 位访问 PIN 再开启设置锁', 'warning')
      return
    }
    if (next && hasPin.value && !oldPinValue.value && !canEnableLock.value) {
      chrome.notify('开启设置锁前请输入当前 PIN', 'warning')
      return
    }
    const pin = pinValue.value
    const currentPin = oldPinValue.value
    try {
      if (next && canEnableLock.value) {
        await apiPut('/settings-lock/pin', hasPin.value ? { pin, oldPin: currentPin } : { pin })
      }
      await apiPut('/settings-lock/enabled', { enabled: next })
      layoutStore.runWithoutDirtyTracking(() => {
        ensureLock().enabled = next
      })
      lockEnabled.value = next
      pinValue.value = ''
      oldPinValue.value = ''
      if (next) {
        // 开启后必须**当场**换一张解锁凭证：用户刚刚亲手输入了 PIN，证明他知道它。
        // 不签的话，他接下来在这个页面点任何「保存」都会被自己的锁 401 打回
        // （后端门禁只看凭证，不看「你刚设置过 PIN」）。
        await layoutStore.unlockSettings(pin || currentPin)
        rememberSettingsLockStatus({ enabled: true, hasPin: true, unlocked: true })
      } else {
        // 关闭：清缓存，让下次导航回源确认。
        rememberSettingsLockStatus({ enabled: false, unlocked: true, hasPin: hasPin.value })
        invalidateSettingsLockStatus()
      }
      chrome.notify(next ? '设置锁已开启，立即生效' : '设置锁已关闭，立即生效', 'success')
    } catch (error: unknown) {
      const detail = (error as { response?: { data?: { detail?: { message?: string } } } })?.response?.data?.detail
      const message = detail?.message || (error instanceof Error ? error.message : '')
      chrome.notify(message || '设置锁保存失败', 'error')
      await refreshLockStatus()
    }
  }

  /**
   * PIN 输入清洗：仅保留数字、截断到 6 位并写回配置。
   * 同时把输入框 DOM 值同步为清洗结果，避免输入非数字时残留脏字符。
   * @param e input 事件
   */
  function sanitizePin(e: Event) {
    const el = e.target as HTMLInputElement | null
    const val = String(el?.value || '')
      .replace(/\D/g, '')
      .slice(0, PIN_MAX_LENGTH)
    // 只写本地缓冲：PIN 提交走 `/settings-lock/pin`，不进布局也不触发保存角标。
    pinValue.value = val
    // 用户输入含非法字符时，DOM 与 ref 会不一致，此处强制回写
    if (el && el.value !== val) el.value = val
  }

  /** 聚焦 PIN 隐藏输入框 */
  function focusPinInput() {
    pinInputRef.value?.focus()
  }

  function sanitizeOldPin(e: Event) {
    const el = e.target as HTMLInputElement | null
    const val = String(el?.value || '')
      .replace(/\D/g, '')
      .slice(0, PIN_MAX_LENGTH)
    oldPinValue.value = val
    if (el && el.value !== val) el.value = val
  }

  onMounted(() => {
    void refreshLockStatus()
    void loadRestrictions()
  })

  return {
    layoutStore,
    pinInputRef,
    lockEnabled,
    hasPin,
    pinValue,
    oldPinValue,
    pinLength,
    isWeakPin,
    pinStrengthPercent,
    pinStrengthLabel,
    pinStrengthVariant,
    canEnableLock,
    pinRequirementHint,
    restrictionsText,
    restrictionsSaving,
    toggleSettingsLock,
    saveRestrictions,
    sanitizePin,
    sanitizeOldPin,
    focusPinInput,
  }
}
