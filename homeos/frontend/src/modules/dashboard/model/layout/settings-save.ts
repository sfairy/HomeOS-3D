/** 设置编排内核 · 保存编排 */
import { handleSystemConfigPatchError } from '@/modules/dashboard/model/layout/use-system-config'
import { useChromeStore } from '../../../../core/ui/chrome-store'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { notifyError } from '@/core/ui/toast'
import { ref } from 'vue'

export function useSettingsSave() {
  const layoutStore = useLayoutStore()
  const chrome = useChromeStore()
  const saving = ref(false)

  async function runSave(
    fn: () => unknown | Promise<unknown>,
    { errorContext, onError }: { errorContext?: string; onError?: (error: unknown) => unknown | Promise<unknown> } = {},
  ) {
    saving.value = true
    try {
      return await fn()
    } catch (e) {
      if (await handleSystemConfigPatchError(e, chrome)) {
        if (onError) await onError(e)
        return false
      }
      if (onError) {
        await onError(e)
        return false
      }
      notifyError(e, errorContext || '保存设置')
      return false
    } finally {
      saving.value = false
    }
  }

  async function onSave(options?: { errorContext?: string; onError?: (error: unknown) => void }) {
    return runSave(async () => {
      const ok = await layoutStore.saveConfig()
      // saveConfig 失败时已 toast 并返回 false（不抛异常）
      return ok
    }, options)
  }

  return { saving, onSave, runSave }
}
