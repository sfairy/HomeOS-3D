/** entity（实体域）域根 barrel —— 域的唯一对外出口。 */

// ── 实体选择弹窗（features/settings 的收藏 / 自动化草案两处复用）── 收藏、自动化草案、以及未来任何「挑几个实体」的设置面板都走同一个弹窗：搜索 / 分组 / 最近使用 / 排除已在列表内的项，这些行为分叉一次就会有一处漏掉。
export { default as EntityPickModal } from './components/PickModal.vue'
