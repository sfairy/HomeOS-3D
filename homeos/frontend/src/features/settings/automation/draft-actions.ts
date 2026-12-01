/**
 * 自动化草案的判定与动作（单一真源）。
 *
 * 这些规则只被设置页的 `SettingsAutomationDraftsPanel.vue` 使用；单独成文件是为了
 * 让「能否落地 / 冲突计数 / 确认文案」这套判定可以脱离 700 行的面板单独审阅与替换，
 * 而不是散落在模板与事件处理之间。
 *
 * 约定：本模块只做判定与「一次动作」，不持有任何 UI 状态；`confirm` / `notify`
 * 由调用方注入，这样调用方可以自己决定弹窗样式与刷新策略。
 */
import {
  applyAutomationDraft,
  deleteAutomationDraft,
  exportAutomationDraftToHa,
  splitAutomationDraft,
  type AutomationDraft,
  type AutomationDraftConflict,
  type AutomationDraftTarget,
} from '@/domain/api/automation'
import { getApiErrorMessage } from '@/kernel/core/error-message'

/** 当前能落成本机计划任务的触发类型（与后端 `landing.build_task_payload` 同口径）。 */
export const LANDABLE_TRIGGERS = new Set(['time', 'cron'])

/** 注入的交互副作用。 */
export interface DraftActionDeps {
  confirm: (message: string, title?: string, options?: Record<string, unknown>) => Promise<boolean>
  notify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void
}

// ── 纯判定（无副作用） ────────────────────────────────────────────────

export function draftTitle(draft: AutomationDraft): string {
  return draft.preview?.intentSummary || draft.rawPrompt || '未命名草案'
}

export function targetsOf(draft: AutomationDraft): AutomationDraftTarget[] {
  return draft.preview?.targetEntities || []
}

export function resolvedTargets(draft: AutomationDraft): number {
  return targetsOf(draft).filter((target) => target.entityId).length
}

/** 触发条件列表：后端给了 `triggers` 数组就用它，否则把整个 spec 当单条。 */
export function triggersOf(draft: AutomationDraft): Array<Record<string, unknown>> {
  const spec = draft.preview?.triggerAndConditionSpec
  if (!spec) return []
  if (Array.isArray(spec.triggers) && spec.triggers.length) return spec.triggers as Array<Record<string, unknown>>
  return [spec as unknown as Record<string, unknown>]
}

export function triggerText(draft: AutomationDraft): string {
  const lines = triggersOf(draft)
    .map((item) => {
      const description = typeof item.description === 'string' ? item.description : ''
      if (description) return description
      return [item.type, item.at].filter(Boolean).join(' ')
    })
    .filter(Boolean)
  return lines.join('；') || '未指定触发条件'
}

export function conditionText(draft: AutomationDraft): string {
  const spec = draft.preview?.triggerAndConditionSpec
  if (!spec) return ''
  const parts: string[] = []
  if (spec.forDuration) parts.push(`持续 ${spec.forDuration}`)
  if (Array.isArray(spec.conditions) && spec.conditions.length) {
    parts.push(`${spec.conditions.length} 条前置条件`)
  }
  return parts.join(' · ')
}

export function actionService(draft: AutomationDraft): string {
  const action = draft.spec?.action as { service?: unknown } | undefined
  return typeof action?.service === 'string' ? action.service : ''
}

export function conflictsOf(
  draft: AutomationDraft,
  kind: 'certain' | 'possible' | 'unknown',
): AutomationDraftConflict[] {
  return draft.preview?.conflictAndBlindspotReport?.[kind] || []
}

export function runtimeImpact(draft: AutomationDraft): string[] {
  return draft.preview?.runtimeAndRestartImpact || []
}

export function highRisk(draft: AutomationDraft): string[] {
  return draft.preview?.highRisk || []
}

/** 冲突条目的人话描述：只印设备名，`entityId` 是技术标识。 */
export function conflictText(item: AutomationDraftConflict | string): string {
  if (!item || typeof item !== 'object') return String(item || '')
  if (item.reason) return item.reason
  const label = item.existingName || item.name || item.refs?.join('、')
  return label ? `${label}（${item.kind || item.source || '未知来源'}）` : item.kind || '未知冲突'
}

/** 动作所属的设备域；用于「目标域与动作域必须一致」的判定。 */
export function targetDomain(draft: AutomationDraft): string {
  const service = actionService(draft)
  return service.includes('.') ? service.split('.', 1)[0] : 'other'
}

/**
 * 这份草案**不能**落成本机计划任务的原因；空串表示可以。
 *
 * 优先用后端在预览里给出的 `landing` 结论（那是唯一真源）；老数据没有该字段时
 * 才回退到本地判断，顺序与后端保持一致。
 */
export function landingReason(draft: AutomationDraft): string {
  const landing = draft.preview?.landing
  if (landing && typeof landing.available === 'boolean') {
    return landing.available ? '' : landing.reason || '这份草案暂时无法生成计划任务。'
  }
  // 老数据：本地逐项判断
  const targets = targetsOf(draft).filter((target) => target.entityId)
  if (!targets.length) return '草案还没有解析出目标设备，暂时无法生成计划任务。'
  const domain = targetDomain(draft)
  const mismatched = targets.find((target) => String(target.entityId).split('.', 1)[0] !== domain)
  if (mismatched && domain !== 'homeassistant') {
    return `动作域 ${domain} 与目标设备 ${mismatched.entityId} 不一致，请把不同域的设备拆成多条规则。`
  }
  const service = actionService(draft)
  if (!service || !service.includes('.')) {
    return '草案的动作缺少设备域（需要「域.服务」），无法生成计划任务。'
  }
  const triggers = triggersOf(draft)
  if (triggers.length !== 1) return '计划任务只支持一个触发条件；请让管家精简这份草案。'
  const type = String(triggers[0]?.type || 'time')
  if (!LANDABLE_TRIGGERS.has(type)) {
    return `「${type}」类型的触发暂不支持生成计划任务（当前支持每天 / 每周定时）。`
  }
  return ''
}

export function canApply(draft: AutomationDraft): boolean {
  return draft.status === 'READY' && !landingReason(draft)
}

/** 多目标草案可以机械拆成「每个目标一条」；单目标拆分后端会拒绝。 */
export function canSplit(draft: AutomationDraft): boolean {
  return draft.status === 'READY' && resolvedTargets(draft) > 1
}

/** 目标设备可编辑的状态：待确认 / 待补充（已拦截的不允许绕过风险改回可用）。 */
export function canEditTargets(draft: AutomationDraft): boolean {
  return draft.status === 'READY' || draft.status === 'CLARIFYING'
}

/** 落地的确认文案：把「会做什么、有什么风险」一次说清。 */
export function applyConfirmMessage(draft: AutomationDraft): string {
  const parts: string[] = [triggerText(draft)]
  const targets = targetsOf(draft)
    .map((target) => target.name || '未解析目标')
    .filter(Boolean)
  if (targets.length) parts.push(`目标：${targets.join('、')}`)
  if (actionService(draft)) parts.push(`动作：${actionService(draft)}`)
  if (targets.length > 1) parts.push(`到点会依次控制 ${targets.length} 台设备`)
  const certain = conflictsOf(draft, 'certain')
  if (certain.length) parts.push(`注意：与 ${certain.length} 条已有规则存在确定性冲突。`)
  parts.push('确认后会创建一条本机计划任务，可随时在计划任务里停用或删除。')
  return parts.filter(Boolean).join('；')
}

// ── 动作（每次调用只做一件事，返回是否真的执行成功） ────────────────

/** 落成本机计划任务。 */
export async function applyDraftAction(draft: AutomationDraft, deps: DraftActionDeps): Promise<boolean> {
  if (!canApply(draft)) {
    deps.notify(landingReason(draft) || '这份草案暂时无法生成计划任务', 'warning')
    return false
  }
  const confirmed = await deps.confirm(applyConfirmMessage(draft), '确认并生成计划任务', {
    confirmText: '确认生成',
    cancelText: '取消',
  })
  if (!confirmed) return false
  try {
    // 存在确定性冲突时必须带确认标记，否则后端会 409。
    await applyAutomationDraft(draft.draftId, conflictsOf(draft, 'certain').length > 0)
    deps.notify(`已创建计划任务「${draftTitle(draft)}」`, 'success')
    return true
  } catch (error) {
    deps.notify(getApiErrorMessage(error, '生成计划任务失败'), 'error')
    return false
  }
}

/** 写成 HA 自动化（由 HA 执行，重复导出覆盖同一条）。 */
export async function exportDraftAction(draft: AutomationDraft, deps: DraftActionDeps): Promise<boolean> {
  if (!canApply(draft)) {
    deps.notify(landingReason(draft) || '这份草案暂时无法导出到 HA', 'warning')
    return false
  }
  const confirmed = await deps.confirm(
    '这条规则会写进 Home Assistant 的自动化配置，之后由 HA 自己执行（不再是 HomeOS 计划任务）。重复导出会覆盖同一条自动化。继续？',
    '写入 HA 自动化',
    { confirmText: '写入 HA', cancelText: '取消' },
  )
  if (!confirmed) return false
  try {
    await exportAutomationDraftToHa(draft.draftId, conflictsOf(draft, 'certain').length > 0)
    deps.notify(`已写入 HA 自动化「${draftTitle(draft)}」`, 'success')
    return true
  } catch (error) {
    deps.notify(getApiErrorMessage(error, '写入 HA 自动化失败'), 'error')
    return false
  }
}

/** 按目标拆成多条单目标草案（原草案作废）。 */
export async function splitDraftAction(draft: AutomationDraft, deps: DraftActionDeps): Promise<boolean> {
  if (!canSplit(draft)) {
    deps.notify('只有多个目标设备的草案才需要拆分', 'warning')
    return false
  }
  const names = targetsOf(draft)
    .map((target) => target.name || '未解析目标')
    .filter(Boolean)
  const confirmed = await deps.confirm(
    `会按目标拆成 ${names.length} 条单目标草案（${names.join('、')}），原草案作废；拆出的每条可单独确认生成计划任务。`,
    '拆分为多条草案',
    { confirmText: '拆分', cancelText: '取消' },
  )
  if (!confirmed) return false
  try {
    const { data } = await splitAutomationDraft(draft.draftId)
    deps.notify(`已拆成 ${data?.items?.length || names.length} 条草案`, 'success')
    return true
  } catch (error) {
    deps.notify(getApiErrorMessage(error, '拆分失败'), 'error')
    return false
  }
}

/** 作废草案（不可恢复）。 */
export async function discardDraftAction(draft: AutomationDraft, deps: DraftActionDeps): Promise<boolean> {
  const confirmed = await deps.confirm('作废后这份草案会立即从列表移除，且不能恢复。', '作废自动化草案', {
    confirmText: '作废',
    cancelText: '取消',
    type: 'danger',
  })
  if (!confirmed) return false
  try {
    await deleteAutomationDraft(draft.draftId)
    deps.notify('草案已作废', 'success')
    return true
  } catch (error) {
    deps.notify(getApiErrorMessage(error, '作废失败'), 'error')
    return false
  }
}
