/** 自动导图的「外观」与「机位」双状态（上游 `studio-auto-diagram-state.js`）。为什么外观要单独一份：机位快照每拖动一帧都可能变，混在一起会让「切主题」把视角也标脏；反过来，把主题塞进机位快照会让「恢复视角」把主题一起打回去。 */

/** 父窗口 → 子窗口：外观变更。 */
export const AUTO_DIAGRAM_APPEARANCE_MESSAGE = 'homeos-floorplan-auto-diagram-appearance'

// 机位那一半保持原实现，只是从这里统一导出，避免调用方在两处之间来回找。
export {
  applyAutoDiagramCameraState,
  autoDiagramCameraSignature,
  normalizeAutoDiagramCamera,
  type AutoDiagramCameraSnapshot,
  type AutoDiagramCameraStateContext,
} from '../../dashboard-editor/lifecycle/auto-diagram-camera'
