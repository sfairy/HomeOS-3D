import type { Ref } from 'vue'
import { ChevronDown, Inbox, Loader2, Moon, Plus, Save, Sun, Trash2, Volume2 } from '@lucide/vue'
import { useAlertRulesPanelContext } from './alert-rules-panel-context'

/** 告警规则面板 */

/** 设置 → 告警规则面板逻辑 */
export function useAlertRulesPanel(activeTabSource: Ref<string | undefined> | string) {
  const ctx = useAlertRulesPanelContext(activeTabSource)
  return {
    ...ctx,
    Save,
    Loader2,
    Plus,
    Trash2,
    ChevronDown,
    Inbox,
    Volume2,
    Moon,
    Sun,
  }
}
