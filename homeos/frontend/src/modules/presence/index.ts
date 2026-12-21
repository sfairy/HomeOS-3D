/** presence（在家人 / 人员域）域根 barrel —— 域的唯一对外出口。它也依赖上面那批域设施，这正是 feature 依赖 domain 的正常方向。 */

// 人员名单编辑器（features/settings 的自动化-在场实体分区复用）
export { default as PresencePersonListInput } from './components/PersonListInput.vue'
