/** Studio 命令分发处理（原 `app-boot.ts` 引导体内的 `registerStudioCommandHandler` switch）：外壳派发的编辑命令 → 宿主方法。 */

import { patchStudioFacadeState, registerStudioCommandHandler } from '@/studio/engine/facades'

/** 命令处理需要的外部状态：选择/工具/工作流跳转的宿主方法。 */
export interface BootCommandHandlerDeps {
  undoStudioHistory: () => Promise<any> | void
  redoStudioHistory: () => Promise<any> | void
  clearSelection: () => void
  mirrorSelection: () => void
  rotateSelection: () => void
  selectStudioTool: (tool: string) => void
  jumpWorkflowStep: (step: string) => void
}

export function registerBootCommandHandlers(deps: BootCommandHandlerDeps): void {
  registerStudioCommandHandler((command) => {
    switch (command.type) {
      case 'undo':
        void deps.undoStudioHistory()
        break
      case 'redo':
        void deps.redoStudioHistory()
        break
      case 'delete':
        deps.clearSelection()
        break
      case 'copy':
        deps.mirrorSelection()
        break
      case 'paste':
        deps.rotateSelection()
        break
      case 'setTool':
        deps.selectStudioTool(command.tool)
        break
      case 'setWorkflowStep':
        deps.jumpWorkflowStep(command.step)
        break
      case 'setPlanFocus':
        document.querySelector('.studio-chrome-root')?.classList.toggle('sc-shell--plan-focus', !!command.focus)
        patchStudioFacadeState({ planFocus: !!command.focus })
        window.dispatchEvent(new Event('resize'))
        break
      case 'setLibraryCollapsed':
        document.querySelector('.studio-chrome-root')?.classList.toggle('sc-shell--library-rail', !!command.collapsed)
        patchStudioFacadeState({ libraryCollapsed: !!command.collapsed })
        window.dispatchEvent(new Event('resize'))
        break
      default:
        break
    }
  })
}
