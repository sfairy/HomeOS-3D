/** media（媒体域）域根 barrel —— 域的唯一对外出口。跨域唯一需要的是歌单编辑器 —— 设置页的「媒体与入库」面板要就地编辑歌单，而不能把整个播放器拖进来。 */

// 歌单编辑器（features/settings 的媒体面板复用）
export { default as PlaylistWidget } from './components/PlaylistWidget.vue'
