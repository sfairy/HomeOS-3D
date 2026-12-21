/** agent（智能管家域）域根 barrel —— 域的唯一对外出口。 */

// ── 管家形象（features/settings 的管家面板页头复用）── 形象会随语音状态动起来（说话 / 聆听 / 待机），设置页的预览与聊天页的外观必须是同一份，否则「设置里看到的」和「实际弹出的」不是同一个东西。
export { default as AgentMechaAvatar } from './components/agent-companion/MechaAvatar.vue'
