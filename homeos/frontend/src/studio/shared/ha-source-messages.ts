/** HA 来源变化提示 —— studio 侧的**转发门面**。实现在 `@/modules/home-assistant/model/ha-source-messages`（文案唯一真源，仪表盘刷新与编辑器选择器共用）；studio 统一经此转发，不在各调用点直连 modules。 */

export { haSourceChangedMessage } from '../../modules/home-assistant/model/ha-source-messages'
