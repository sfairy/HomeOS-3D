/**
 * 告警规则面板 composables 门面。
 *
 * 按职责分布在六个模块：
 * - ``alert-rules-condition``：条件表达式 ↔ 可视化子句（纯函数）与归一化；
 * - ``alert-rules-crud``：规则列表 CRUD；
 * - ``alert-rules-dnd``：免打扰时段编辑；
 * - ``alert-rules-earthquake``：地震预警布局切片；
 * - ``alert-rules-rule-editor``：规则编辑与条件表达式；
 * - ``alert-rules-recommend``：基于事件日志的推荐芯片；
 * - ``alert-rules-panel-context``：面板上下文组装。
 *
 * 既有 import 方全部走本门面，保持零改动。
 */

export { defaultAlertClause } from './alert-rules-condition'
export { useAlertRulesRecommend } from './alert-rules-recommend'
export { useAlertRulesPanel } from './alert-rules-panel'
