/**
 * 办公数码 / 影音游戏 / 计量表具图标（对齐 `public/static/models/library/电器` 里的 GLB 模型）。
 */
import {
  mdAura,
  mdCircle,
  mdEllipse,
  mdLine,
  mdPath,
  mdRect,
  mdShadow,
  mdSlats,
  mdText,
  type MdBuilder,
} from './stage-device-visual-models-kit'

/** 路由器：扁平卧式机身 + 四根后置天线 + 顶面散热槽 + 前缘状态灯与 Wi-Fi 信号弧。 */
export const buildRouter: MdBuilder = (g) => `
  ${mdAura(60, 64, 50, 34)}
  ${mdShadow(60, 98, 42, 3)}
  ${mdPath('M30 66 L18 28', 'none', 'stroke="' + g.metal + '" stroke-width="4.6"')}
  ${mdPath('M42 66 L34 30', 'none', 'stroke="' + g.metal + '" stroke-width="4.6"')}
  ${mdPath('M78 66 L86 30', 'none', 'stroke="' + g.metal + '" stroke-width="4.6"')}
  ${mdPath('M90 66 L102 28', 'none', 'stroke="' + g.metal + '" stroke-width="4.6"')}
  ${mdCircle(18, 27, 3, g.copper)}
  ${mdCircle(34, 29, 3, g.copper)}
  ${mdCircle(86, 29, 3, g.copper)}
  ${mdCircle(102, 27, 3, g.copper)}
  ${mdPath('M46 30 Q60 18 74 30', 'none', 'class="md-wifi" stroke="#8fe6f7" stroke-width="2"')}
  ${mdPath('M40 24 Q60 6 80 24', 'none', 'class="md-wifi md-delay-06" stroke="#8fe6f7" stroke-width="2"')}
  ${mdCircle(60, 38, 2.4, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(14, 62, 92, 32, 10, g.pearl)}
  ${mdRect(14, 76, 92, 18, 9, g.panel)}
  ${mdRect(20, 65, 80, 11, 5, g.metal, 'opacity="0.55"')}
  ${mdSlats(28, 66, 40, 9, 9, g.dark, 1.4)}
  ${mdText(82, 71, 'WiFi 6', 4.2)}
  ${mdCircle(30, 86, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(38, 86, 2, '#8fe6f7', 'class="md-blink md-delay-04"')}
  ${mdCircle(46, 86, 2, g.metal)}
  ${mdCircle(54, 86, 2, g.metal)}
  ${mdRect(70, 83, 28, 5, 2.4, g.dark)}
  ${mdLine(74, 85.5, 94, 85.5, g.copper, 1.4)}
  ${mdRect(22, 94, 10, 3, 1.5, g.dark)}
  ${mdRect(88, 94, 10, 3, 1.5, g.dark)}
`

/** 打印机：桌面多功能一体机 —— 顶部扫描平台 + 控制键区 + 中部出纸口吐出的纸张。 */
export const buildPrinter: MdBuilder = (g) => `
  ${mdAura(60, 64, 48, 42)}
  ${mdShadow(60, 104, 38, 3.2)}
  ${mdRect(20, 22, 80, 30, 7, g.pearl)}
  ${mdRect(26, 26, 52, 9, 4, g.panel)}
  ${mdRect(30, 28, 44, 4, 2, g.glass, 'opacity="0.6"')}
  <rect class="md-scan" x="32" y="28" width="14" height="4" rx="2" fill="#8fe6f7" opacity="0.85"/>
  ${mdLine(82, 29, 92, 29, g.copper, 2)}
  ${mdPath('M20 44 H100 L100 52 H20 Z', g.white)}
  ${mdRect(16, 48, 88, 50, 8, g.pearl)}
  ${mdRect(70, 50, 28, 15, 4, g.screen, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdText(84, 55.6, 'READY', 3.8)}
  ${mdCircle(76, 60, 1.5, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(84, 60, 1.5, g.metal)}
  ${mdCircle(92, 60, 1.5, g.copper)}
  ${mdRect(24, 66, 72, 13, 4, g.dark)}
  ${mdRect(30, 68, 60, 4, 2, g.screen, 'opacity="0.7"')}
  ${mdRect(38, 70, 44, 28, 2, g.paper, 'stroke="#b9b1a1" stroke-width="1"')}
  ${mdLine(44, 76, 76, 76, g.metal, 1.4)}
  ${mdLine(44, 81, 76, 81, g.metal, 1.4)}
  ${mdLine(44, 86, 68, 86, g.metal, 1.4)}
  ${mdRect(34, 88, 52, 5, 2.4, g.metal)}
  ${mdRect(26, 96, 68, 5, 2.4, g.pearl)}
  ${mdRect(98, 54, 3, 12, 1.4, g.copper)}
  ${mdCircle(30, 90, 1.8, '#8fe6f7', 'class="md-blink"')}
`

/** 3D 打印机：龙门架结构 + 打印平台与喷头 + 顶部料盘 + 正在成型的小花瓶。 */
export const buildPrinter3d: MdBuilder = (g) => `
  ${mdAura(60, 64, 40, 46)}
  ${mdShadow(60, 104, 38, 3)}
  ${mdRect(22, 86, 76, 16, 6, g.dark)}
  ${mdRect(30, 91, 24, 7, 2.4, g.screen)}
  ${mdText(42, 94.8, 'PLA', 3.8)}
  ${mdCircle(84, 94, 2.6, g.metal)}
  ${mdCircle(76, 94, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(30, 20, 6, 66, 3, g.metal)}
  ${mdRect(84, 20, 6, 66, 3, g.metal)}
  ${mdRect(30, 20, 60, 6, 3, g.metal)}
  ${mdRect(58, 26, 4, 46, 2, g.copper, 'opacity="0.65"')}
  ${mdRect(46, 70, 28, 4, 2, g.metal)}
  ${mdPath('M50 70 L56 62 L64 62 L70 70 Z', g.pearl)}
  ${mdPath('M54 62 L56 56 H64 L66 62 Z', g.water, 'opacity="0.8"')}
  ${mdRect(48, 40, 26, 13, 4, g.panel, 'stroke="' + g.copper + '" stroke-width="1.2"')}
  <rect class="md-scan" x="50" y="58" width="4" height="12" rx="2" fill="#8fe6f7" opacity="0.85"/>
  ${mdCircle(55, 46.5, 2, g.metal)}
  ${mdPath('M58 53 L64 53 L61 60 Z', g.copper)}
  ${mdCircle(84, 10, 10, g.dark)}
  ${mdCircle(84, 10, 6, g.pearl)}
  ${mdCircle(84, 10, 2.4, g.copper)}
  ${mdPath('M84 12 Q76 20 72 40', 'none', 'stroke="' + g.copper + '" stroke-width="1.4" stroke-dasharray="2 2"')}
  ${mdCircle(47, 55, 1.6, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(26, 24, 2.4, 58, 1.2, '#ffffff', 'opacity="0.3"')}
`

/** 家用网络机柜：立式机柜 + 透视玻璃门内多层设备与闪烁指示灯。 */
export const buildNetworkCabinet: MdBuilder = (g) => `
  ${mdAura(60, 60, 34, 48)}
  ${mdShadow(60, 106, 28, 3)}
  ${mdRect(32, 8, 56, 96, 7, g.dark)}
  ${mdRect(36, 12, 48, 88, 4, g.glass)}
  ${mdRect(36, 12, 48, 14, 4, g.screen, 'opacity="0.8"')}
  ${mdCircle(60, 19, 4, g.metal)}
  ${mdCircle(60, 19, 1.8, g.dark)}
  ${mdSlats(42, 16, 26, 6, 5, g.metal, 1.2)}
  ${mdRect(38, 30, 44, 9, 2, g.metal, 'opacity="0.55"')}
  ${mdRect(38, 42, 44, 9, 2, g.metal, 'opacity="0.55"')}
  ${mdRect(38, 54, 44, 9, 2, g.metal, 'opacity="0.55"')}
  ${mdRect(38, 66, 44, 9, 2, g.metal, 'opacity="0.55"')}
  ${mdRect(38, 78, 44, 9, 2, g.metal, 'opacity="0.55"')}
  ${mdSlats(41, 32, 22, 4, 6, g.dark, 1)}
  ${mdSlats(41, 44, 22, 4, 6, g.dark, 1)}
  ${mdSlats(41, 56, 22, 4, 6, g.dark, 1)}
  ${mdSlats(41, 68, 22, 4, 6, g.dark, 1)}
  ${mdSlats(41, 80, 22, 4, 6, g.dark, 1)}
  ${mdCircle(74, 34, 1.4, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(78, 46, 1.4, '#8fe6f7', 'class="md-blink md-delay-04"')}
  ${mdCircle(74, 58, 1.4, g.copper, 'class="md-blink md-delay-08"')}
  ${mdCircle(78, 70, 1.4, '#8fe6f7', 'class="md-blink md-delay-02"')}
  ${mdCircle(74, 82, 1.4, '#8fe6f7', 'class="md-blink md-delay-10"')}
  <rect class="md-scan" x="42" y="32" width="4" height="52" rx="2" fill="#8fe6f7" opacity="0.5"/>
  ${mdPath('M36 14 L56 14 L46 28 L36 28 Z', '#ffffff', 'opacity="0.14"')}
  ${mdRect(28, 30, 4, 18, 2, g.metal)}
  ${mdRect(88, 30, 4, 18, 2, g.copper)}
  ${mdCircle(30, 56, 2, g.copper)}
  ${mdRect(30, 100, 8, 4, 2, g.dark)}
  ${mdRect(82, 100, 8, 4, 2, g.dark)}
`

/** 86 型智能插座：方形面板 + 五孔插套 + 双 USB + 状态指示灯。 */
export const buildSocket: MdBuilder = (g) => `
  ${mdAura(60, 62, 34, 40)}
  ${mdShadow(60, 104, 28, 2.8)}
  ${mdRect(24, 14, 72, 90, 15, g.pearl)}
  ${mdRect(29, 19, 62, 80, 11, g.white)}
  ${mdRect(43, 30, 6, 15, 3, g.dark)}
  ${mdRect(71, 30, 6, 15, 3, g.dark)}
  ${mdRect(56, 50, 8, 15, 3, g.dark)}
  ${mdRect(45, 60, 7, 14, 3, g.dark, 'transform="rotate(30 48.5 67)"')}
  ${mdRect(68, 60, 7, 14, 3, g.dark, 'transform="rotate(-30 71.5 67)"')}
  ${mdRect(45, 78, 13, 9, 3, g.panel)}
  ${mdRect(62, 78, 13, 9, 3, g.panel)}
  ${mdLine(47.5, 82.5, 55.5, 82.5, g.metal, 1.4)}
  ${mdLine(64.5, 82.5, 72.5, 82.5, g.metal, 1.4)}
  ${mdCircle(60, 24, 1.8, '#8fe6f7', 'class="md-blink"')}
  <circle class="md-pulse" cx="60" cy="24" r="5.6" fill="none" stroke="#8fe6f7" stroke-width="1.4"/>
  ${mdLine(24, 28, 24, 90, g.metal, 1.2, 'opacity="0.4"')}
`

/** 电表：白色表箱 + 深色液晶读数窗 + 校验封印 + 顶部进出线管。 */
export const buildElectricMeter: MdBuilder = (g) => `
  ${mdAura(60, 62, 42, 42)}
  ${mdShadow(60, 104, 34, 3)}
  ${mdRect(40, 8, 8, 18, 3, g.metal)}
  ${mdRect(72, 8, 8, 18, 3, g.metal)}
  ${mdRect(22, 22, 76, 82, 10, g.pearl)}
  ${mdRect(28, 28, 64, 29, 5, g.panel, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdRect(32, 32, 56, 17, 3, g.screen)}
  ${mdText(60, 41, '1024.6', 8)}
  ${mdText(82, 51.5, 'kWh', 4.2, 'text-anchor="end"')}
  ${mdCircle(34, 64, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdText(44, 64.6, '220V', 4.2, 'text-anchor="start"')}
  ${mdRect(30, 72, 60, 24, 5, g.white, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdRect(38, 79, 22, 4, 2, g.dark, 'opacity="0.7"')}
  ${mdRect(38, 86, 22, 4, 2, g.dark, 'opacity="0.5"')}
  ${mdCircle(76, 84, 5, g.copper)}
  ${mdCircle(76, 84, 2, g.dark)}
  ${mdRect(26, 98, 68, 4, 2, g.dark)}
`

/** 燃气表：金属壳体 + 上翻窗内的字轮读数与流量表盘 + 两侧燃气管接口。 */
export const buildGasMeter: MdBuilder = (g) => `
  ${mdAura(60, 62, 44, 36)}
  ${mdShadow(60, 104, 36, 3)}
  ${mdRect(8, 70, 22, 12, 4, g.brass)}
  ${mdRect(90, 70, 22, 12, 4, g.brass)}
  ${mdRect(12, 66, 6, 20, 3, g.copper)}
  ${mdRect(102, 66, 6, 20, 3, g.copper)}
  ${mdRect(20, 24, 80, 78, 12, g.metal)}
  ${mdRect(26, 30, 68, 38, 6, g.panel, 'stroke="' + g.copper + '" stroke-width="1.4"')}
  ${mdRect(31, 35, 58, 13, 3, g.screen)}
  ${mdText(60, 42.2, '0356', 8)}
  ${mdCircle(40, 58, 5, g.pearl)}
  ${mdCircle(58, 58, 5, g.pearl)}
  ${mdCircle(76, 58, 5, g.pearl)}
  ${mdLine(40, 58, 43, 55, g.dark, 1.2)}
  ${mdLine(58, 58, 55, 55, g.dark, 1.2)}
  ${mdLine(76, 58, 79, 56, g.dark, 1.2)}
  ${mdRect(28, 74, 64, 4, 2, '#f0c04a', 'opacity="0.85"')}
  ${mdText(60, 86, 'GAS', 4.8)}
  ${mdCircle(86, 36, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M31 36 L56 36 L46 48 L31 48 Z', '#ffffff', 'opacity="0.16"')}
`

/** 水表：水平管段 + 圆形表头 + 读数窗 + 蓝色计数环。 */
export const buildWaterMeter: MdBuilder = (g) => `
  ${mdAura(60, 62, 48, 28)}
  ${mdShadow(60, 96, 42, 2.6)}
  ${mdRect(6, 56, 108, 12, 5, g.brass)}
  ${mdRect(12, 51, 7, 22, 3, g.copper)}
  ${mdRect(101, 51, 7, 22, 3, g.copper)}
  ${mdCircle(60, 62, 26, g.metal)}
  ${mdCircle(60, 62, 22, '#5b9bd5')}
  ${mdCircle(60, 62, 18, g.pearl)}
  ${mdCircle(60, 62, 14, g.screen)}
  ${mdText(60, 59, '12.6', 5.6)}
  ${mdText(60, 67.4, 'm³', 4.2)}
  ${mdCircle(60, 62, 14, 'none', 'stroke="#8fe6f7" stroke-width="1.4" opacity="0.8"')}
  ${mdPath('M44 52 Q52 44 64 46 Q52 50 48 58 Z', '#ffffff', 'opacity="0.3"')}
  ${mdCircle(38, 62, 1.8, g.copper)}
  ${mdCircle(82, 62, 1.8, g.copper)}
  ${mdCircle(60, 82, 2, '#8fe6f7', 'class="md-blink"')}
`

/** Switch 游戏机：中间平板屏 + 左蓝右红 Joy-Con。 */
export const buildSwitchConsole: MdBuilder = (g) => `
  ${mdAura(60, 62, 46, 34)}
  ${mdShadow(60, 102, 40, 3)}
  ${mdRect(16, 30, 18, 56, 8, '#4aa6e8')}
  ${mdRect(86, 30, 18, 56, 8, '#e8635f')}
  ${mdCircle(25, 46, 4.4, '#2f3742')}
  ${mdRect(21.5, 43.5, 7, 5, 1.6, '#1b2129')}
  ${mdCircle(25, 68, 3, '#2f3742')}
  ${mdCircle(93, 44, 3.2, '#2f3742')}
  ${mdCircle(95.5, 58, 3.2, '#2f3742')}
  ${mdCircle(90.5, 58, 3.2, '#2f3742')}
  ${mdCircle(93, 70, 4.4, '#2f3742')}
  ${mdRect(31, 28, 58, 60, 7, g.dark)}
  ${mdRect(35, 32, 50, 52, 4, g.glass)}
  ${mdRect(39, 36, 42, 44, 3, g.screen)}
  ${mdPath('M46 66 Q60 46 74 66', 'none', 'stroke="#8fe6f7" stroke-width="3" stroke-linecap="round"')}
  ${mdPath('M52 68 Q60 56 68 68', 'none', 'stroke="#8fe6f7" stroke-width="2.4" stroke-linecap="round"')}
  <rect class="md-scan" x="40" y="39" width="4" height="38" rx="2" fill="#8fe6f7" opacity="0.7"/>
  ${mdPath('M31 32 L68 32 L52 58 L31 58 Z', '#ffffff', 'opacity="0.12"')}
  ${mdCircle(34, 83, 1.4, g.metal)}
  ${mdCircle(86, 83, 1.4, g.metal)}
  ${mdCircle(40, 44, 1.8, '#8fe6f7', 'class="md-blink"')}
`

/** PlayStation 5：竖立主机 —— 左右白色弧形护翼 + 黑色中核 + 蓝色灯带 + 底座。 */
export const buildPlayStation: MdBuilder = (g) => `
  ${mdAura(60, 62, 34, 46)}
  ${mdShadow(60, 104, 26, 2.8)}
  ${mdRect(34, 98, 52, 6, 3, g.dark)}
  ${mdPath('M50 16 Q28 20 24 44 L22 96 Q22 104 34 102 L48 98 Z', g.white)}
  ${mdPath('M70 16 Q92 20 96 44 L98 96 Q98 104 86 102 L72 98 Z', g.white)}
  ${mdPath('M32 24 Q28 46 28 90 L32 92 Q32 46 38 22 Z', '#ffffff', 'opacity="0.6"')}
  ${mdRect(47, 16, 26, 84, 9, g.dark)}
  ${mdPath('M52 20 Q50 50 52 96', 'none', 'class="md-pulse" stroke="#8fe6f7" stroke-width="2.4"')}
  ${mdPath('M68 20 Q70 50 68 96', 'none', 'class="md-pulse md-delay-08" stroke="#8fe6f7" stroke-width="2.4"')}
  ${mdLine(54, 32, 66, 32, g.metal, 1.6, 'opacity="0.7"')}
  ${mdRect(58, 62, 4, 4, 1, g.copper)}
  ${mdRect(57, 80, 6, 2.4, 1.2, g.metal)}
`

/** 宠物喂食器：立式机身 + 顶部储粮仓透视窗 + 出粮口 + 底部食盆。 */
export const buildPetFeeder: MdBuilder = (g) => `
  ${mdAura(60, 64, 38, 40)}
  ${mdShadow(60, 104, 34, 3)}
  ${mdRect(36, 24, 48, 72, 15, g.pearl)}
  ${mdRect(40, 30, 40, 36, 9, g.glass, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdEllipse(52, 42, 3.6, 2.6, '#b98a55')}
  ${mdEllipse(64, 38, 3.6, 2.6, '#a87945')}
  ${mdEllipse(58, 50, 3.6, 2.6, '#c79a66')}
  ${mdEllipse(70, 48, 3.6, 2.6, '#b0804b')}
  ${mdEllipse(48, 54, 3.6, 2.6, '#a87945')}
  ${mdEllipse(62, 60, 3.6, 2.6, '#c79a66')}
  ${mdRect(38, 18, 44, 12, 6, g.panel)}
  ${mdCircle(60, 24, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M50 70 L70 70 L66 78 H54 Z', g.dark)}
  ${mdPath('M60 72 V82', 'none', 'class="md-stream" stroke="#c79a66" stroke-width="3.2" stroke-dasharray="3 4"')}
  ${mdRect(32, 84, 56, 18, 8, g.white)}
  ${mdEllipse(60, 91, 21, 6, g.dark)}
  ${mdEllipse(60, 92, 16, 4.2, g.pearl)}
  ${mdCircle(52, 92, 2.2, '#b98a55')}
  ${mdCircle(59, 93, 2, '#a87945')}
  ${mdCircle(66, 92, 2.2, '#c79a66')}
  ${mdRect(42, 98, 8, 3, 1.5, g.dark)}
  ${mdRect(70, 98, 8, 3, 1.5, g.dark)}
`

/** 智能猫砂盆：圆润封闭筒体 + 正面圆形入口 + 踏板底座 + 状态灯。 */
export const buildLitterBox: MdBuilder = (g) => `
  ${mdAura(60, 64, 42, 38)}
  ${mdShadow(60, 104, 34, 3)}
  ${mdRect(22, 26, 76, 70, 26, g.pearl)}
  ${mdRect(27, 31, 12, 52, 6, '#ffffff', 'opacity="0.3"')}
  ${mdCircle(60, 58, 23, g.dark)}
  ${mdCircle(60, 58, 19, g.panel)}
  ${mdEllipse(60, 66, 15, 8, g.sand, 'opacity="0.5"')}
  <g class="md-pulse">
    ${mdPath('M54 56 L54 50 Q60 44 66 50 L66 56', 'none', 'stroke="#8fe6f7" stroke-width="2"')}
  </g>
  ${mdCircle(84, 38, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M70 32 Q82 36 84 48', 'none', 'stroke="' + g.copper + '" stroke-width="2" opacity="0.7"')}
  ${mdRect(34, 84, 52, 12, 6, g.white)}
  ${mdSlats(40, 87, 40, 6, 10, g.metal, 1.2)}
  ${mdCircle(60, 90, 2.2, g.copper)}
  ${mdRect(40, 98, 8, 3, 1.5, g.dark)}
  ${mdRect(72, 98, 8, 3, 1.5, g.dark)}
`

/** 宠物饮水机：圆形水盘 + 中央涌泉花托 + 溢流水幕与涟漪。 */
export const buildPetFountain: MdBuilder = (g) => `
  ${mdAura(60, 66, 42, 30)}
  ${mdShadow(60, 100, 36, 3)}
  ${mdRect(20, 58, 80, 40, 13, g.pearl)}
  ${mdEllipse(60, 62, 38, 12, g.white)}
  ${mdEllipse(60, 62, 32, 9, g.water, 'opacity="0.8"')}
  ${mdEllipse(60, 62, 22, 5.6, 'none', 'class="md-ripple" stroke="#ffffff" stroke-width="1.6" opacity="0.8"')}
  ${mdEllipse(60, 62, 12, 3.2, 'none', 'class="md-ripple md-delay-10" stroke="#ffffff" stroke-width="1.4" opacity="0.7"')}
  ${mdRect(53, 38, 14, 24, 6, g.pearl)}
  ${mdEllipse(60, 38, 9, 4, g.white, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdCircle(60, 36, 2.4, g.copper)}
  ${mdPath('M50 38 Q44 42 44 50', 'none', 'class="md-stream" stroke="#bfe9ff" stroke-width="2.4" stroke-dasharray="4 4"')}
  ${mdPath('M70 38 Q76 42 76 50', 'none', 'class="md-stream md-delay-05" stroke="#bfe9ff" stroke-width="2.4" stroke-dasharray="4 4"')}
  ${mdRect(30, 82, 10, 3, 1.5, g.copper, 'opacity="0.7"')}
  ${mdCircle(78, 88, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(36, 98, 8, 3, 1.5, g.dark)}
  ${mdRect(76, 98, 8, 3, 1.5, g.dark)}
`

/** 宠物烘干机：圆角方箱 + 正面圆形观察窗（可见宠物轮廓）+ 暖风循环 + 侧面散热格栅。 */
export const buildPetDryer: MdBuilder = (g) => `
  ${mdAura(60, 64, 42, 40)}
  ${mdShadow(60, 104, 34, 3)}
  ${mdRect(20, 22, 80, 78, 14, g.pearl)}
  ${mdRect(44, 26, 32, 10, 4, g.panel)}
  ${mdText(60, 31.4, '38°', 4.8)}
  ${mdCircle(82, 31, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(60, 62, 25, g.metal)}
  ${mdCircle(60, 62, 21, '#5b4631')}
  ${mdCircle(60, 62, 17, g.glass)}
  ${mdCircle(54, 60, 8, '#f2e3ce')}
  ${mdPath('M47 55 L43 47 L51 51 Z', '#f2e3ce')}
  ${mdPath('M73 55 L77 47 L69 51 Z', '#f2e3ce')}
  ${mdCircle(51, 60, 1.6, g.dark)}
  ${mdCircle(57, 60, 1.6, g.dark)}
  ${mdPath('M52 65 Q54 68 57 65', 'none', 'stroke="' + g.dark + '" stroke-width="1.4"')}
  <g class="md-heat">
    ${mdPath('M42 46 Q48 40 56 46', 'none', 'stroke="#ffb066" stroke-width="1.8" opacity="0.7"')}
    ${mdPath('M64 46 Q72 40 78 46', 'none', 'stroke="#ffb066" stroke-width="1.8" opacity="0.7"')}
  </g>
  ${mdPath('M30 44 A24 24 0 0 1 60 38 A34 34 0 0 0 30 44 Z', '#ffffff', 'opacity="0.18"')}
  ${mdSlats(26, 44, 5, 30, 4, g.dark, 1.2)}
  ${mdRect(34, 96, 8, 4, 2, g.dark)}
  ${mdRect(78, 96, 8, 4, 2, g.dark)}
`

/** 鱼缸：底柜 + 透明玻璃缸（水草/游鱼/气泡/底砂）+ 顶部照明灯条。 */
export const buildAquarium: MdBuilder = (g) => `
  ${mdAura(60, 60, 50, 46)}
  ${mdShadow(60, 106, 40, 3)}
  ${mdRect(16, 14, 88, 10, 4, g.dark)}
  ${mdRect(24, 17, 72, 3, 1.5, '#8fe6f7', 'class="md-pulse"')}
  ${mdRect(18, 24, 84, 60, 4, g.glass, 'stroke="' + g.metal + '" stroke-width="2"')}
  ${mdRect(22, 28, 76, 52, 2, g.water, 'opacity="0.45"')}
  ${mdRect(22, 68, 76, 12, 2, g.sand, 'opacity="0.85"')}
  <g class="md-sway">
    ${mdPath('M32 70 Q28 58 34 46 Q36 58 34 70 Z', g.plant)}
    ${mdPath('M38 70 Q38 54 42 44 Q44 58 42 70 Z', g.plant, 'opacity="0.85"')}
  </g>
  <g class="md-sway md-delay-12">
    ${mdPath('M84 70 Q80 58 86 48 Q88 60 86 70 Z', g.plant)}
    ${mdPath('M78 70 Q76 60 80 52 Q82 62 80 70 Z', g.plant, 'opacity="0.8"')}
  </g>
  <g class="md-swim">
    ${mdPath('M48 48 Q56 42 64 48 Q56 54 48 48 Z M48 48 L42 44 L43 52 Z', '#f0a04a')}
    ${mdCircle(61, 46.6, 1, g.dark)}
  </g>
  <g class="md-swim md-delay-15">
    ${mdPath('M70 58 Q76 54 82 58 Q76 62 70 58 Z M70 58 L66 55 L67 61 Z', '#6fd0e8')}
    ${mdCircle(80, 57.2, 0.9, g.dark)}
  </g>
  ${mdCircle(40, 60, 1.6, '#ffffff', 'class="md-bubble" opacity="0.8"')}
  ${mdCircle(43, 52, 1.3, '#ffffff', 'class="md-bubble md-delay-10" opacity="0.7"')}
  ${mdRect(22, 30, 8, 34, 3, '#ffffff', 'opacity="0.16"')}
  ${mdRect(16, 84, 88, 22, 7, g.wood)}
  ${mdLine(60, 86, 60, 104, g.dark, 1.2, 'opacity="0.5"')}
  ${mdRect(34, 93, 12, 3, 1.5, g.copper)}
  ${mdRect(74, 93, 12, 3, 1.5, g.copper)}
`

export const TECH_MODEL_BUILDERS: Record<string, MdBuilder> = {
  router: buildRouter,
  printer: buildPrinter,
  'printer-3d': buildPrinter3d,
  'network-cabinet': buildNetworkCabinet,
  socket: buildSocket,
  'electric-meter': buildElectricMeter,
  'gas-meter': buildGasMeter,
  'water-meter': buildWaterMeter,
  'switch-console': buildSwitchConsole,
  playstation: buildPlayStation,
  'pet-feeder': buildPetFeeder,
  'litter-box': buildLitterBox,
  'pet-fountain': buildPetFountain,
  'pet-dryer': buildPetDryer,
  aquarium: buildAquarium,
}
