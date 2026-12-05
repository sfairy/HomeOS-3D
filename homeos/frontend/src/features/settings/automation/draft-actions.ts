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
import type { AutomationDraft, AutomationDraftConflict, AutomationDraftTarget } from '@/domain/api/automation'

/** 当前能落成本机计划任务的触发类型（与后端 `landing.build_task_payload` 同口径）。 */
const LANDABLE_TRIGGERS = new Set(['time', 'cron'])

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
