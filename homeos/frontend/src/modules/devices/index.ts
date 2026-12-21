/** device（设备域）域根 barrel —— 域的唯一对外出口。 */

// ── 摄像头取流（features/security 的 MonitorPanel / CameraTile 复用）── 安防页与设备页都要渲染同一路 MJPEG 流：取流、重连预算、错误态必须共用一份实现，各写一份会导致「设备页能看、安防页黑屏」这类只在特定入口复现的差异。
export { default as HaCameraStream } from './components/HaCameraStream.vue'
