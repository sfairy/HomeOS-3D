/**
 * 家电类设备图标（逐一对齐 `public/static/models/library/电器` 里的 GLB 模型）。
 * 所有坐标都在 120×120 的 viewBox 内。
 */
import {
  mdAura,
  mdCircle,
  mdEllipse,
  mdHslats,
  mdLine,
  mdPath,
  mdRect,
  mdShadow,
  mdSlats,
  mdStroke,
  mdText,
  type MdBuilder,
} from './stage-device-visual-models-kit'

/** 管线机：壁挂 / 桌面方形机身，深色玻璃前面板 + 内凹出水腔 + 接水盘 + 顶部数显。 */
export const buildWaterDispenser: MdBuilder = (g) => `
  ${mdAura(60, 62, 44, 44)}
  ${mdShadow(60, 106, 28, 3.4)}
  ${mdRect(20, 14, 80, 90, 13, g.pearl, 'stroke="' + g.copper + '" stroke-width="1.6"')}
  ${mdRect(25, 19, 70, 80, 10, g.panel)}
  ${mdRect(25, 19, 70, 20, 10, g.glass, 'opacity="0.55"')}
  ${mdRect(30, 23, 34, 10, 4, g.screen)}
  ${mdText(47, 28.2, '45°', 6.4)}
  ${mdCircle(78, 27, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(84, 27, 1.8, '#8fe6f7', 'class="md-blink md-delay-05"')}
  ${mdRect(34, 42, 52, 36, 7, g.screen, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdRect(40, 46, 40, 14, 4, g.glass, 'opacity="0.35"')}
  ${mdRect(52, 46, 16, 5, 2.4, g.metal)}
  ${mdRect(57, 49, 6, 3, 1.4, g.copper)}
  ${mdStroke('M60 54 V74', g.water, 3.2, 'class="md-stream" stroke-dasharray="4 5"')}
  ${mdRect(42, 74, 36, 4, 2, g.metal)}
  ${mdRect(42, 79, 36, 10, 3.2, g.dark)}
  ${mdSlats(44, 82, 32, 5, 8, g.metal, 1.4)}
  ${mdText(44, 37.4, 'WATER', 4.4, 'text-anchor="middle"')}
  ${mdPath('M25 23 Q60 16 95 23 L95 36 Q60 29 25 36 Z', '#ffffff', 'opacity="0.22"')}
  ${mdRect(88, 56, 2.4, 12, 1.2, g.copper)}
`

/** 电饭煲：圆润白瓷煲体 + 上盖提手/蒸汽阀 + 正面深色控制面板。 */
export const buildRiceCooker: MdBuilder = (g) => `
  ${mdAura(60, 64, 40, 38)}
  ${mdShadow(60, 104, 30, 3.2)}
  ${mdRect(22, 58, 8, 10, 3, g.pearl)}
  ${mdRect(90, 58, 8, 10, 3, g.pearl)}
  ${mdRect(28, 34, 64, 68, 20, g.pearl)}
  ${mdRect(31, 26, 58, 22, 13, g.white)}
  ${mdRect(36, 28, 48, 6, 4, g.pearl, 'opacity="0.6"')}
  ${mdRect(48, 16, 24, 9, 4.5, g.dark)}
  ${mdCircle(60, 31, 3.4, g.panel)}
  ${mdCircle(60, 31, 1.4, g.copper)}
  ${mdRect(36, 52, 48, 3, 1.5, g.copper, 'opacity="0.85"')}
  ${mdRect(40, 62, 40, 28, 9, g.screen, 'stroke="' + g.metal + '" stroke-width="1.4"')}
  ${mdRect(45, 67, 22, 8, 2.4, g.glass, 'opacity="0.5"')}
  ${mdText(56, 71, '精煮', 5)}
  ${mdCircle(77, 71, 2.2, g.metal)}
  ${mdCircle(77, 79, 2.2, g.copper, 'class="md-blink"')}
  ${mdCircle(70, 79, 2.2, g.metal)}
  ${mdPath('M34 88 Q60 96 86 88 L86 92 Q60 104 34 92 Z', '#000000', 'opacity="0.12"')}
  ${mdStroke('M53 12 C50 8 56 6 53 2', '#ffffff', 2.2, 'class="md-steam"')}
  ${mdStroke('M66 12 C63 8 69 6 66 2', '#ffffff', 2, 'class="md-steam md-delay-11"')}
`

/** 电压力锅：不锈钢煲体 + 锁盖滑槽双耳 + 顶部限压阀喷汽。 */
export const buildPressureCooker: MdBuilder = (g) => `
  ${mdAura(60, 64, 40, 38)}
  ${mdShadow(60, 104, 30, 3.2)}
  ${mdRect(18, 46, 12, 10, 4, g.dark)}
  ${mdRect(90, 46, 12, 10, 4, g.dark)}
  ${mdRect(28, 30, 64, 74, 18, g.metal)}
  ${mdRect(32, 34, 16, 62, 8, '#ffffff', 'opacity="0.28"')}
  ${mdRect(30, 22, 60, 18, 9, g.dark)}
  ${mdRect(37, 25, 46, 4, 2, g.metal, 'opacity="0.55"')}
  ${mdRect(52, 12, 16, 11, 4, g.copper)}
  ${mdRect(57, 6, 6, 7, 2.4, g.metal)}
  ${mdRect(30, 42, 60, 3, 1.5, g.copper, 'opacity="0.8"')}
  ${mdRect(38, 62, 44, 30, 10, g.panel, 'stroke="' + g.copper + '" stroke-width="1.4"')}
  ${mdRect(44, 68, 24, 9, 2.4, g.screen)}
  ${mdText(56, 72.5, '70kPa', 4.4)}
  ${mdCircle(78, 72, 2.4, g.metal)}
  ${mdCircle(78, 81, 2.2, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(70, 81, 2.2, g.metal)}
  ${mdStroke('M60 4 C56 0 62 -2 58 -6', '#ffffff', 2.4, 'class="md-steam"')}
  ${mdStroke('M66 4 C63 1 68 -1 65 -4', '#ffffff', 1.8, 'class="md-steam md-delay-12"')}
`

/** 蒸烤箱：嵌入式黑玻机身 + 顶部数显/旋钮 + 内腔烤架与蒸汽。 */
export const buildSteamOven: MdBuilder = (g) => `
  ${mdAura(60, 62, 48, 42)}
  ${mdShadow(60, 104, 38, 3.4)}
  ${mdRect(12, 22, 96, 82, 8, g.dark)}
  ${mdRect(16, 26, 88, 13, 4, g.screen)}
  ${mdText(40, 32.6, '180°', 6)}
  ${mdCircle(76, 32.5, 3.4, g.metal)}
  ${mdLine(76, 29.8, 76, 35.2, g.dark, 1.2)}
  ${mdCircle(88, 32.5, 3.4, g.copper)}
  ${mdCircle(25, 32.5, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(18, 44, 84, 54, 6, g.glass, 'stroke="' + g.metal + '" stroke-width="1.3"')}
  ${mdRect(24, 50, 72, 42, 4, g.screen, 'opacity="0.55"')}
  ${mdLine(26, 64, 94, 64, g.metal, 1.4, 'opacity="0.7"')}
  ${mdLine(26, 80, 94, 80, g.metal, 1.4, 'opacity="0.7"')}
  ${mdCircle(42, 70, 5, '#e9dcc2', 'opacity="0.85"')}
  ${mdRect(56, 68, 12, 4, 2, '#d8a468', 'opacity="0.9"')}
  ${mdCircle(78, 70, 4.6, '#e9dcc2', 'opacity="0.85"')}
  ${mdPath('M30 88 H90 V90 H30 Z', g.copper, 'opacity="0.7"')}
  ${mdStroke('M44 86 C41 80 47 78 44 72', '#ffffff', 2, 'class="md-steam"')}
  ${mdStroke('M60 86 C57 80 63 78 60 72', '#ffffff', 2, 'class="md-steam md-delay-07"')}
  ${mdStroke('M76 86 C73 80 79 78 76 72', '#ffffff', 2, 'class="md-steam md-delay-14"')}
  ${mdRect(28, 40, 64, 4, 2, g.metal)}
  ${mdRect(34, 38, 52, 2, 1, '#ffffff', 'opacity="0.45"')}
`

/** 微波炉：横向白瓷机身 + 左侧大面积黑玻视窗（带转盘）+ 右侧控制面板。 */
export const buildMicrowave: MdBuilder = (g) => `
  ${mdAura(60, 64, 50, 34)}
  ${mdShadow(60, 96, 44, 3.4)}
  ${mdRect(12, 36, 96, 58, 9, g.pearl)}
  ${mdRect(16, 40, 62, 48, 6, g.panel, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdRect(20, 44, 54, 40, 4, g.screen, 'opacity="0.8"')}
  ${mdEllipse(47, 68, 17, 6, g.metal, 'opacity="0.55"')}
  ${mdEllipse(47, 68, 12, 4, g.glass, 'opacity="0.8"')}
  ${mdStroke('M29 60 Q36 54 43 60', g.water, 2, 'class="md-pulse"')}
  ${mdStroke('M45 56 Q52 50 59 56', g.water, 2, 'class="md-pulse md-delay-08"')}
  ${mdPath('M20 46 L74 46 L58 64 L20 64 Z', '#ffffff', 'opacity="0.12"')}
  ${mdRect(80, 42, 5, 44, 2.2, g.metal)}
  ${mdRect(82, 46, 1.4, 36, 0.7, '#ffffff', 'opacity="0.5"')}
  ${mdRect(87, 44, 17, 12, 3, g.screen)}
  ${mdText(95.5, 50.2, '01:30', 4.4)}
  ${mdCircle(90, 64, 2.6, g.metal)}
  ${mdCircle(97, 64, 2.6, g.copper)}
  ${mdRect(87, 71, 8, 5, 1.8, g.dark)}
  ${mdRect(97, 71, 7, 5, 1.8, g.dark)}
  ${mdRect(87, 80, 8, 5, 1.8, g.dark)}
  ${mdRect(97, 80, 7, 5, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(20, 92, 8, 4, 2, g.dark)}
  ${mdRect(92, 92, 8, 4, 2, g.dark)}
`

/** 洗碗机：不锈钢门体 + 顶部控制条 + 透视玻璃门内双层碗架/喷淋臂。 */
export const buildDishwasher: MdBuilder = (g) => `
  ${mdAura(60, 62, 48, 44)}
  ${mdShadow(60, 106, 40, 3.4)}
  ${mdRect(16, 16, 88, 86, 7, g.metal)}
  ${mdRect(20, 20, 80, 12, 3.4, g.panel)}
  ${mdCircle(26, 26, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdText(48, 26.2, 'ECO', 4.6)}
  ${mdCircle(82, 26, 2.4, g.metal)}
  ${mdCircle(90, 26, 2.4, g.copper)}
  ${mdRect(24, 36, 72, 4, 2, g.pearl)}
  ${mdLine(32, 38, 88, 38, g.screen, 1.4, 'opacity="0.7"')}
  ${mdRect(20, 43, 80, 52, 5, g.glass, 'stroke="' + g.pearl + '" stroke-width="1.4"')}
  ${mdRect(24, 47, 72, 44, 3, g.screen, 'opacity="0.55"')}
  ${mdLine(26, 66, 94, 66, g.metal, 1.4, 'opacity="0.8"')}
  ${mdLine(26, 82, 94, 82, g.metal, 1.4, 'opacity="0.8"')}
  ${mdCircle(38, 61, 4.4, '#f4f1e8', 'opacity="0.85"')}
  ${mdCircle(50, 61, 4.4, '#f4f1e8', 'opacity="0.85"')}
  ${mdCircle(62, 61, 4.4, '#f4f1e8', 'opacity="0.85"')}
  ${mdRect(72, 58, 14, 6, 2, '#f4f1e8', 'opacity="0.8"')}
  ${mdEllipse(44, 77, 9, 3.4, '#f4f1e8', 'opacity="0.8"')}
  ${mdEllipse(64, 77, 9, 3.4, '#e9c89d', 'opacity="0.8"')}
  ${mdStroke('M30 88 Q44 82 58 88 Q72 94 86 88', g.water, 2, 'class="md-stream" stroke-dasharray="4 6"')}
  ${mdPath('M24 48 L70 48 L54 62 L24 62 Z', '#ffffff', 'opacity="0.12"')}
  ${mdRect(46, 98, 28, 4, 2, g.dark)}
`

/** 洗衣机：白色滚筒机身 + 顶部控制面板 + 圆形舷窗与旋转滚筒。 */
export const buildWasher: MdBuilder = (g) => `
  ${mdAura(60, 64, 40, 42)}
  ${mdShadow(60, 106, 32, 3.4)}
  ${mdRect(22, 10, 76, 94, 11, g.pearl)}
  ${mdRect(27, 14, 66, 14, 4, g.panel)}
  ${mdRect(30, 17, 24, 8, 2, g.screen)}
  ${mdText(42, 21.4, '45°', 5)}
  ${mdCircle(83, 21, 4, g.metal)}
  ${mdLine(83, 18, 83, 24, g.dark, 1.2)}
  ${mdCircle(30, 33, 1.6, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(46, 92, 28, 7, 2.4, g.dark)}
  ${mdRect(20, 100, 8, 4, 2, g.dark)}
  ${mdRect(92, 100, 8, 4, 2, g.dark)}
  ${mdCircle(60, 60, 27, g.metal)}
  ${mdCircle(60, 60, 22, g.panel, 'stroke="' + g.copper + '" stroke-width="1.8"')}
  ${mdCircle(60, 60, 16, g.glass)}
  <g class="md-spin">
    ${mdEllipse(53, 58, 8, 5, '#f3efe4', 'opacity="0.8"')}
    ${mdEllipse(66, 64, 7, 4.4, '#e7b88f', 'opacity="0.8"')}
    ${mdEllipse(59, 68, 5.4, 3.4, '#a9c6dd', 'opacity="0.75"')}
  </g>
  ${mdPath('M40 48 A23 23 0 0 1 76 46 A30 30 0 0 0 40 48 Z', g.water, 'opacity="0.5"')}
  ${mdPath('M40 54 Q50 60 60 54 Q70 48 82 54', '#ffffff', 'opacity="0.5"')}
  ${mdRect(40, 32, 40, 3, 1.5, g.pearl, 'opacity="0.75"')}
`

/** 烘干机：与洗衣机同宽，但舷窗为暖色热风滚筒 + 顶部滤网槽。 */
export const buildDryer: MdBuilder = (g) => `
  ${mdAura(60, 64, 40, 42)}
  ${mdShadow(60, 106, 32, 3.4)}
  ${mdRect(22, 10, 76, 94, 11, g.pearl)}
  ${mdRect(27, 14, 66, 14, 4, g.panel)}
  ${mdRect(30, 17, 24, 8, 2, g.screen)}
  ${mdText(42, 21.4, '60°', 5)}
  ${mdCircle(83, 21, 4, g.metal)}
  ${mdLine(83, 18, 83, 24, g.dark, 1.2)}
  ${mdRect(29, 31, 20, 4, 2, g.dark)}
  ${mdCircle(62, 33, 1.6, '#ffc07a', 'class="md-blink"')}
  ${mdRect(20, 100, 8, 4, 2, g.dark)}
  ${mdRect(92, 100, 8, 4, 2, g.dark)}
  ${mdCircle(60, 61, 27, g.metal)}
  ${mdCircle(60, 61, 22, '#2b2118', 'stroke="' + g.copper + '" stroke-width="1.8"')}
  ${mdCircle(60, 61, 16, '#4a3524')}
  <g class="md-spin">
    ${mdEllipse(53, 59, 8, 5, '#d7c9b6', 'opacity="0.85"')}
    ${mdEllipse(66, 65, 7, 4.4, '#c7a582', 'opacity="0.8"')}
    ${mdEllipse(59, 69, 5.4, 3.4, '#f1dcc2', 'opacity="0.7"')}
  </g>
  ${mdStroke('M44 58 Q51 51 58 58', '#ffb066', 2.2, 'class="md-pulse"')}
  ${mdStroke('M56 68 Q63 61 70 68', '#ffb066', 2.2, 'class="md-pulse md-delay-08"')}
  ${mdPath('M40 48 A23 23 0 0 1 76 46 A30 30 0 0 0 40 48 Z', '#ffe6c2', 'opacity="0.28"')}
  ${mdStroke('M50 98 C47 94 53 92 50 88', '#ffffff', 2, 'class="md-steam"')}
  ${mdStroke('M68 98 C65 94 71 92 68 88', '#ffffff', 2, 'class="md-steam md-delay-10"')}
`

/** 空气炸锅：黑色哑光立式机身 + 上部触控屏 + 前部抽拉炸篮。 */
export const buildAirFryer: MdBuilder = (g) => `
  ${mdAura(60, 66, 32, 40)}
  ${mdShadow(60, 104, 28, 3)}
  ${mdRect(31, 18, 58, 84, 16, g.dark)}
  ${mdRect(35, 22, 12, 76, 6, '#ffffff', 'opacity="0.07"')}
  ${mdRect(44, 23, 32, 15, 4, g.screen, 'stroke="' + g.copper + '" stroke-width="1.2"')}
  ${mdText(60, 30.5, '180°', 5.2)}
  ${mdRect(39, 46, 42, 46, 11, g.panel, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdRect(43, 50, 34, 22, 6, g.glass, 'opacity="0.6"')}
  ${mdRect(47, 58, 5, 12, 1.6, '#f2c25c')}
  ${mdRect(54, 56, 5, 14, 1.6, '#f0b44b')}
  ${mdRect(61, 59, 5, 11, 1.6, '#f6cf74')}
  ${mdRect(69, 57, 5, 13, 1.6, '#e9aa3f')}
  ${mdRect(46, 78, 28, 6, 3, g.metal)}
  ${mdStroke('M44 52 Q52 46 60 52 Q68 58 76 52', '#ffb066', 2, 'class="md-pulse"')}
  ${mdRect(51, 99, 6, 4, 2, g.dark)}
  ${mdRect(63, 99, 6, 4, 2, g.dark)}
`

/** 茶吧机：下柜（带透视水桶窗）+ 上部背板/龙头 + 茶壶与接水杯。 */
export const buildTeaBarMachine: MdBuilder = (g) => `
  ${mdAura(58, 62, 44, 46)}
  ${mdShadow(58, 108, 34, 3.2)}
  ${mdRect(28, 54, 60, 52, 8, g.pearl)}
  ${mdRect(32, 58, 52, 20, 4, g.screen, 'stroke="' + g.copper + '" stroke-width="1.2"')}
  ${mdRect(38, 62, 26, 12, 2.4, g.water, 'opacity="0.75"')}
  ${mdRect(70, 63, 8, 8, 2, g.dark)}
  ${mdCircle(74, 67, 2, g.copper, 'class="md-blink"')}
  ${mdRect(33, 82, 50, 2, 1, g.copper, 'opacity="0.7"')}
  ${mdRect(38, 86, 16, 3, 1.5, g.metal)}
  ${mdRect(64, 86, 16, 3, 1.5, g.metal)}
  ${mdRect(50, 12, 26, 46, 8, g.pearl)}
  ${mdRect(53, 16, 20, 18, 4, g.panel)}
  ${mdText(63, 24, '100°', 4.6)}
  ${mdCircle(58, 42, 2.4, g.metal)}
  ${mdCircle(66, 42, 2.4, g.copper)}
  ${mdPath('M52 24 H36 Q30 24 30 30 V36', 'none', 'stroke="' + g.metal + '" stroke-width="4"')}
  ${mdRect(27, 34, 6, 7, 2, g.copper)}
  ${mdStroke('M30 41 V52', g.water, 2.8, 'class="md-stream" stroke-dasharray="4 5"')}
  ${mdPath('M22 52 H38 L36 68 H24 Z', g.glass, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdPath('M24 60 H36 L35 67 H25 Z', g.water, 'opacity="0.75"')}
  ${mdPath('M84 50 H98 Q101 50 101 53 V57 Q101 60 98 60 H84 Z', g.panel)}
  ${mdPath('M94 50 L100 50 L97 45 Z', g.metal)}
  ${mdCircle(91, 55, 2.2, g.copper)}
  ${mdStroke('M88 44 C86 40 90 38 88 34', '#ffffff', 1.8, 'class="md-steam"')}
`

/** 净水器主机：修长立式机身 + 顶部三支滤芯口 + 正面发光水质状态环。 */
export const buildWaterPurifier: MdBuilder = (g) => `
  ${mdAura(60, 64, 30, 46)}
  ${mdShadow(60, 108, 24, 3)}
  ${mdRect(37, 12, 46, 96, 12, g.pearl)}
  ${mdRect(41, 16, 8, 86, 4, '#ffffff', 'opacity="0.35"')}
  ${mdCircle(46, 17, 5, g.copper)}
  ${mdCircle(60, 17, 5, g.copper)}
  ${mdCircle(74, 17, 5, g.copper)}
  ${mdCircle(46, 17, 2.6, g.dark)}
  ${mdCircle(60, 17, 2.6, g.dark)}
  ${mdCircle(74, 17, 2.6, g.dark)}
  ${mdRect(43, 27, 34, 64, 6, g.panel, 'stroke="' + g.copper + '" stroke-width="1.3"')}
  ${mdRect(47, 31, 26, 18, 4, g.screen, 'opacity="0.8"')}
  ${mdCircle(60, 42, 10, 'none', 'stroke="' + g.metal + '" stroke-width="2.4" opacity="0.5"')}
  ${mdCircle(60, 42, 10, 'none', 'class="md-pulse" stroke="#7fe6f2" stroke-width="2.4"')}
  ${mdPath('M60 36 C63 40 63 44 60 46 C57 44 57 40 60 36 Z', '#8fe6f7')}
  ${mdLine(48, 58, 72, 58, g.copper, 1.4, 'opacity="0.85"')}
  ${mdText(60, 65, 'TDS 12', 4.4)}
  ${mdRect(49, 70, 22, 4, 2, g.glass, 'opacity="0.6"')}
  ${mdRect(49, 76, 15, 4, 2, g.glass, 'opacity="0.45"')}
  ${mdSlats(48, 83, 24, 6, 6, g.metal, 1.4)}
  ${mdRect(42, 92, 36, 3, 1.5, g.dark)}
  ${mdStroke('M34 70 Q30 76 34 82', '#8fe6f7', 1.8, 'class="md-pulse"')}
  ${mdStroke('M86 70 Q90 76 86 82', '#8fe6f7', 1.8, 'class="md-pulse md-delay-07"')}
`

/** 咖啡机：顶部豆仓 + 正面冲煮头/手柄 + 滴落咖啡的玻璃杯 + 蒸汽棒。 */
export const buildCoffeeMachine: MdBuilder = (g) => `
  ${mdAura(58, 64, 46, 42)}
  ${mdShadow(58, 104, 36, 3.2)}
  ${mdRect(18, 34, 82, 68, 9, g.pearl)}
  ${mdRect(24, 14, 36, 24, 6, g.panel, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdEllipse(35, 22, 4.2, 3, '#7a4b2b')}
  ${mdEllipse(47, 25, 4.2, 3, '#8a5833')}
  ${mdEllipse(42, 31, 4.2, 3, '#6b3f22')}
  ${mdRect(66, 16, 26, 16, 4, g.screen)}
  ${mdText(79, 24.5, '92°', 5.6)}
  ${mdRect(22, 40, 74, 42, 5, g.panel)}
  ${mdRect(28, 45, 18, 8, 3, g.metal)}
  ${mdCircle(33, 49, 2, g.copper)}
  ${mdPath('M52 46 H66 V52 H58 V57 H60 V60 H56 V57 H58 V52 H52 Z', g.metal)}
  ${mdRect(48, 44, 24, 5, 2.4, g.dark)}
  ${mdCircle(37, 60, 2.2, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(44, 60, 2.2, g.metal)}
  ${mdCircle(51, 60, 2.2, g.metal)}
  ${mdStroke('M57 60 V72', '#b9793f', 2.6, 'class="md-stream" stroke-dasharray="4 5"')}
  ${mdStroke('M71 60 V72', '#b9793f', 2.6, 'class="md-stream md-delay-04" stroke-dasharray="4 5"')}
  ${mdPath('M50 78 H68 V91 Q59 96 50 91 Z', g.glass, 'stroke="' + g.metal + '" stroke-width="1.3"')}
  ${mdPath('M52 82 H66 V90 Q59 94 52 90 Z', '#8a5a30', 'opacity="0.9"')}
  ${mdPath('M68 81 Q76 81 75 86 Q74 90 68 89', 'none', 'stroke="' + g.metal + '" stroke-width="2.4"')}
  ${mdPath('M84 52 Q92 54 92 64 V80', 'none', 'stroke="' + g.metal + '" stroke-width="3"')}
  ${mdStroke('M88 84 C85 80 91 78 88 74', '#ffffff', 1.8, 'class="md-steam"')}
  ${mdRect(36, 94, 44, 7, 2.4, g.metal)}
  ${mdSlats(40, 95, 36, 5, 9, g.dark, 1.1)}
  ${mdRect(22, 100, 8, 4, 2, g.dark)}
  ${mdRect(88, 100, 8, 4, 2, g.dark)}
`

/** 电热水壶：不锈钢/珍珠白壶身 + 左侧壶嘴 + 右侧弧形把手 + 圆形电源底座。 */
export const buildElectricKettle: MdBuilder = (g) => `
  ${mdAura(56, 64, 40, 40)}
  ${mdShadow(56, 104, 32, 3.2)}
  ${mdEllipse(56, 96, 33, 8, g.dark)}
  ${mdEllipse(56, 94, 28, 6, g.metal)}
  ${mdRect(56, 90, 10, 4, 2, g.copper)}
  ${mdPath('M34 42 L20 40 L18 48 L34 58 Z', g.metal)}
  ${mdPath('M34 44 L24 43 L23 48 L34 54 Z', g.dark, 'opacity="0.5"')}
  ${mdRect(30, 32, 52, 60, 14, g.metal)}
  ${mdRect(36, 36, 10, 48, 5, '#ffffff', 'opacity="0.32"')}
  ${mdRect(34, 76, 44, 3, 1.5, g.copper, 'opacity="0.75"')}
  ${mdRect(64, 42, 4, 28, 2, g.screen, 'opacity="0.65"')}
  ${mdLine(66, 44, 66, 68, '#8fe6f7', 1.6, 'opacity="0.8"')}
  ${mdRect(34, 26, 44, 10, 6, g.pearl)}
  ${mdCircle(56, 24, 4.4, g.dark)}
  ${mdCircle(56, 22, 2, g.copper)}
  ${mdPath('M82 40 Q100 44 94 62 Q90 74 82 78', 'none', 'stroke="' + g.dark + '" stroke-width="5"')}
  ${mdPath('M82 40 Q100 44 94 62 Q90 74 82 78', 'none', 'stroke="' + g.metal + '" stroke-width="2" opacity="0.6"')}
  ${mdCircle(56, 92, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdStroke('M22 34 C18 28 24 26 20 20', '#ffffff', 2.4, 'class="md-steam"')}
  ${mdStroke('M28 30 C25 25 30 23 27 18', '#ffffff', 2, 'class="md-steam md-delay-12"')}
`

/** 养生壶：透明玻璃壶身 + 琥珀色茶汤与食材 + 右侧把手 + 带触控环的加热底座。 */
export const buildHealthKettle: MdBuilder = (g) => `
  ${mdAura(58, 62, 40, 42)}
  ${mdShadow(58, 104, 32, 3.2)}
  ${mdRect(30, 84, 60, 18, 8, g.pearl)}
  ${mdEllipse(60, 88, 22, 5, g.panel)}
  ${mdEllipse(60, 88, 14, 3.2, 'none', 'stroke="#8fe6f7" stroke-width="1.8" class="md-pulse"')}
  ${mdText(60, 88.4, '60°', 4.4)}
  ${mdCircle(60, 96, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(32, 78, 56, 5, 2.4, g.copper)}
  ${mdPath('M38 30 H82 V74 Q82 82 74 82 H46 Q38 82 38 74 Z', g.glass, 'stroke="' + g.metal + '" stroke-width="1.6"')}
  ${mdPath('M41 52 H79 V73 Q79 79 72 79 H48 Q41 79 41 73 Z', g.copper, 'opacity="0.45"')}
  ${mdPath('M41 52 Q50 47 60 52 Q70 57 79 52 V60 Q70 65 60 60 Q50 55 41 60 Z', g.copper, 'opacity="0.3"')}
  ${mdCircle(52, 64, 3.4, '#b34832', 'opacity="0.85"')}
  ${mdCircle(66, 70, 2.8, '#c2553a', 'opacity="0.8"')}
  ${mdCircle(58, 72, 2.4, '#f0dfb2', 'opacity="0.85"')}
  ${mdRect(56, 40, 8, 26, 3, g.metal, 'opacity="0.55"')}
  ${mdSlats(51, 42, 18, 24, 5, g.metal, 1.1)}
  ${mdPath('M38 34 L30 32 L28 39 L38 46 Z', g.glass)}
  ${mdRect(36, 20, 48, 11, 5, g.panel)}
  ${mdCircle(60, 18, 4.2, g.copper)}
  ${mdCircle(60, 16.4, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M84 38 Q102 42 98 62 Q94 76 82 76', 'none', 'stroke="' + g.dark + '" stroke-width="5"')}
  ${mdPath('M84 38 Q102 42 98 62 Q94 76 82 76', 'none', 'stroke="' + g.metal + '" stroke-width="2" opacity="0.6"')}
  ${mdStroke('M54 14 C51 9 57 7 54 2', '#ffffff', 2.2, 'class="md-steam"')}
  ${mdStroke('M66 14 C63 9 69 7 66 2', '#ffffff', 2, 'class="md-steam md-delay-11"')}
`

/** 榨汁机：白色机身底座 + 透明榨汁杯（橙汁/果肉）+ 顶部进料管与提手。 */
export const buildJuicer: MdBuilder = (g) => `
  ${mdAura(60, 62, 34, 44)}
  ${mdShadow(60, 104, 30, 3.2)}
  ${mdRect(32, 76, 56, 28, 10, g.pearl)}
  ${mdRect(38, 81, 22, 10, 3, g.screen)}
  ${mdText(49, 86.2, 'JUICE', 4.2)}
  ${mdCircle(76, 86, 5, g.metal)}
  ${mdCircle(76, 86, 2.4, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M42 24 H78 V70 Q78 78 70 78 H50 Q42 78 42 70 Z', g.glass, 'stroke="' + g.metal + '" stroke-width="1.6"')}
  ${mdPath('M45 46 H75 V69 Q75 74 69 74 H51 Q45 74 45 69 Z', '#f4b454', 'opacity="0.85"')}
  ${mdPath('M45 46 Q52 42 60 46 Q68 50 75 46 V54 Q68 58 60 54 Q52 50 45 54 Z', '#f8c66e', 'opacity="0.7"')}
  <g class="md-spin">
    ${mdCircle(58, 60, 5.4, '#fbe3a5', 'opacity="0.9"')}
    ${mdCircle(58, 60, 3, '#f4a63a')}
    ${mdLine(58, 52, 58, 68, '#fff5dd', 1.2)}
    ${mdLine(50, 60, 66, 60, '#fff5dd', 1.2)}
  </g>
  ${mdPath('M78 34 Q96 38 92 56 Q90 66 80 70', 'none', 'stroke="' + g.dark + '" stroke-width="4.6"')}
  ${mdRect(38, 16, 44, 10, 5, g.panel)}
  ${mdRect(55, 6, 10, 12, 4, g.dark)}
  ${mdRect(57, 8, 6, 3, 1.4, g.copper)}
  ${mdRect(44, 28, 6, 34, 3, '#ffffff', 'opacity="0.28"')}
  ${mdCircle(60, 92, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(40, 100, 8, 4, 2, g.dark)}
  ${mdRect(72, 100, 8, 4, 2, g.dark)}
`

/** 破壁机：黑色触控底座 + 高杯体与涡流果昔 + 顶部投料盖。 */
export const buildPowerBlender: MdBuilder = (g) => `
  ${mdAura(60, 62, 32, 44)}
  ${mdShadow(60, 104, 30, 3.2)}
  ${mdRect(30, 70, 60, 34, 11, g.dark)}
  ${mdRect(36, 75, 26, 11, 3.4, g.screen)}
  ${mdText(49, 80.6, '25000', 4.2)}
  ${mdCircle(76, 80, 6, g.metal)}
  ${mdLine(76, 76, 76, 84, g.dark, 1.4)}
  ${mdCircle(40, 93, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M44 18 H76 L72 68 H48 Z', g.glass, 'stroke="' + g.metal + '" stroke-width="1.6"')}
  ${mdPath('M48 40 H72 L70 65 H50 Z', '#9d5a8d', 'opacity="0.78"')}
  <g class="md-spin">
    ${mdPath('M50 44 Q60 54 70 44', 'none', 'stroke="#f3d1e8" stroke-width="2.2" opacity="0.75"')}
    ${mdPath('M51 54 Q60 64 69 54', 'none', 'stroke="#f3d1e8" stroke-width="2" opacity="0.6"')}
    ${mdEllipse(60, 62, 6, 3, '#e8b6dd', 'opacity="0.7"')}
  </g>
  ${mdPath('M44 22 L34 22 L32 28 L44 34 Z', g.glass)}
  ${mdRect(40, 12, 40, 10, 5, g.dark)}
  ${mdRect(52, 4, 16, 8, 3.6, g.panel)}
  ${mdCircle(60, 8, 2, g.copper)}
  ${mdRect(48, 24, 5, 34, 2.5, '#ffffff', 'opacity="0.26"')}
  ${mdRect(36, 99, 8, 4, 2, g.dark)}
  ${mdRect(76, 99, 8, 4, 2, g.dark)}
`

/** 面包机：横向圆润机身 + 顶部观察窗盖板 + 正面数显与按键。 */
export const buildBreadMaker: MdBuilder = (g) => `
  ${mdAura(60, 64, 48, 34)}
  ${mdShadow(60, 102, 40, 3.2)}
  ${mdRect(16, 44, 88, 56, 15, g.pearl)}
  ${mdRect(24, 32, 72, 24, 12, g.white)}
  ${mdRect(34, 35, 52, 11, 5, g.panel, 'stroke="' + g.copper + '" stroke-width="1.2"')}
  ${mdPath('M40 42 Q48 37 56 42 Q64 47 72 42 Q78 38 82 41 L80 44 H40 Z', '#e8c27a', 'opacity="0.9"')}
  ${mdRect(40, 26, 40, 6, 3, g.metal)}
  ${mdRect(34, 56, 52, 28, 8, g.screen, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdText(51, 66, '1:30', 5.4)}
  ${mdCircle(72, 64, 2.6, g.metal)}
  ${mdCircle(79, 64, 2.6, g.copper, 'class="md-blink"')}
  ${mdCircle(65, 74, 2.4, g.metal)}
  ${mdCircle(72, 74, 2.4, g.metal)}
  ${mdCircle(79, 74, 2.4, g.metal)}
  ${mdSlats(82, 50, 14, 8, 4, g.dark, 1.2)}
  ${mdRect(20, 98, 8, 4, 2, g.dark)}
  ${mdRect(92, 98, 8, 4, 2, g.dark)}
  ${mdStroke('M44 24 C41 19 47 17 44 12', '#ffffff', 2, 'class="md-steam"')}
  ${mdStroke('M60 24 C57 19 63 17 60 12', '#ffffff', 2, 'class="md-steam md-delay-08"')}
  ${mdStroke('M74 24 C71 19 77 17 74 12', '#ffffff', 2, 'class="md-steam md-delay-15"')}
`

/** 加湿器：圆润白色机身 + 半透明水仓气泡 + 顶部雾化口与上升水雾。 */
export const buildHumidifier: MdBuilder = (g) => `
  ${mdAura(60, 62, 36, 42)}
  ${mdShadow(60, 104, 30, 3.2)}
  ${mdRect(32, 40, 56, 63, 20, g.pearl)}
  ${mdRect(37, 45, 9, 52, 4.5, '#ffffff', 'opacity="0.32"')}
  ${mdRect(40, 66, 40, 29, 10, g.water, 'opacity="0.55"')}
  ${mdCircle(50, 84, 2.2, '#ffffff', 'class="md-bubble" opacity="0.8"')}
  ${mdCircle(62, 80, 1.8, '#ffffff', 'class="md-bubble md-delay-10" opacity="0.7"')}
  ${mdCircle(70, 87, 2.4, '#ffffff', 'class="md-bubble md-delay-18" opacity="0.7"')}
  ${mdRect(40, 36, 40, 15, 8, g.panel)}
  ${mdCircle(60, 34, 5.4, g.dark)}
  ${mdCircle(60, 34, 3, 'none', 'stroke="#8fe6f7" stroke-width="1.8" class="md-pulse"')}
  ${mdCircle(47, 44, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(36, 98, 48, 5, 2.5, g.copper, 'opacity="0.7"')}
  ${mdRect(42, 102, 8, 3, 1.5, g.dark)}
  ${mdRect(70, 102, 8, 3, 1.5, g.dark)}
  ${mdStroke('M55 30 C51 23 58 20 54 12', '#cfeff7', 3, 'class="md-mist"')}
  ${mdStroke('M65 30 C61 23 68 20 64 12', '#cfeff7', 3, 'class="md-mist md-delay-09"')}
  ${mdStroke('M60 28 C57 22 63 19 60 10', '#e6f8fc', 2.4, 'class="md-mist md-delay-16"')}
`

/** 油烟机：T 型不锈钢机身 + 顶部烟管 + 倾斜黑玻面板 + 双油网 + 底部 LED 灯带与拢烟气流。 */
export const buildRangeHood: MdBuilder = (g) => `
  ${mdAura(60, 62, 50, 42)}
  ${mdShadow(60, 104, 40, 3)}
  ${mdRect(50, 4, 20, 44, 3, g.metal)}
  ${mdRect(54, 8, 4, 36, 2, '#ffffff', 'opacity="0.4"')}
  ${mdRect(66, 8, 3, 36, 1.5, g.dark, 'opacity="0.2"')}
  ${mdRect(46, 42, 28, 5, 2, g.copper, 'opacity="0.75"')}
  ${mdRect(8, 44, 104, 17, 6, g.metal)}
  ${mdRect(12, 46, 96, 3, 1.5, '#ffffff', 'opacity="0.55"')}
  ${mdRect(44, 49, 32, 2, 1, '#8fe6f7', 'class="md-pulse"')}
  ${mdCircle(36, 53, 1.6, g.dark)}
  ${mdCircle(42, 53, 1.6, g.dark)}
  ${mdCircle(78, 53, 1.6, g.dark)}
  ${mdCircle(84, 53, 1.6, g.dark)}
  ${mdPath('M18 59 H102 L94 80 H26 Z', g.glass, 'stroke="' + g.dark + '" stroke-width="1.2"')}
  ${mdPath('M22 61 H58 L42 78 H28 Z', '#ffffff', 'opacity="0.16"')}
  ${mdRect(30, 66, 25, 12, 2.4, g.dark, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdSlats(32, 68, 21, 8, 6, g.metal, 1.1)}
  ${mdLine(31, 68, 53, 76, g.metal, 1, 'opacity="0.65"')}
  ${mdRect(65, 66, 25, 12, 2.4, g.dark, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdSlats(67, 68, 21, 8, 6, g.metal, 1.1)}
  ${mdLine(66, 68, 88, 76, g.metal, 1, 'opacity="0.65"')}
  ${mdRect(38, 80, 44, 4, 2, g.panel)}
  ${mdRect(46, 81, 28, 2, 1, '#ffd9a0', 'class="md-pulse"')}
  ${mdPath('M40 84 H80 L94 104 H26 Z', '#ffe4b8', 'opacity="0.1" class="md-hood-cone"')}
  ${mdStroke('M32 88 Q44 94 30 102', '#8fe6f7', 2.2, 'class="md-suction" stroke-dasharray="5 6"')}
  ${mdStroke('M60 88 Q72 95 58 103', '#8fe6f7', 2.2, 'class="md-suction md-delay-05" stroke-dasharray="5 6"')}
  ${mdStroke('M88 88 Q100 94 86 102', '#8fe6f7', 2.2, 'class="md-suction md-delay-10" stroke-dasharray="5 6"')}
`

/** 除湿机：立式机身 + 顶部出风口/把手 + 正面数显 + 下部透明水箱。 */
export const buildDehumidifier: MdBuilder = (g) => `
  ${mdAura(60, 64, 38, 42)}
  ${mdShadow(60, 106, 32, 3.2)}
  ${mdCircle(36, 102, 4.4, g.dark)}
  ${mdCircle(84, 102, 4.4, g.dark)}
  ${mdRect(27, 22, 66, 84, 11, g.pearl)}
  ${mdRect(44, 27, 32, 5, 2.4, g.dark)}
  ${mdRect(35, 35, 50, 10, 4, g.dark)}
  ${mdSlats(38, 37, 44, 6, 9, g.metal, 1.3)}
  ${mdRect(34, 49, 52, 23, 5, g.screen, 'stroke="' + g.metal + '" stroke-width="1.2"')}
  ${mdText(52, 60.6, '55%', 6)}
  ${mdPath('M68 55 C71 59 71 63 68 65 C65 63 65 59 68 55 Z', '#8fe6f7')}
  ${mdCircle(42, 65, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(38, 76, 44, 23, 6, g.glass, 'stroke="' + g.metal + '" stroke-width="1.3"')}
  ${mdRect(41, 85, 38, 11, 3.4, g.water, 'opacity="0.65"')}
  ${mdLine(41, 85, 79, 85, '#d6f5fb', 1.5, 'opacity="0.8"')}
  ${mdLine(60, 78, 60, 97, g.metal, 1.2, 'opacity="0.6"')}
  ${mdRect(36, 68, 6, 34, 3, '#ffffff', 'opacity="0.28"')}
  ${mdStroke('M24 40 Q18 46 22 54', '#8fe6f7', 1.8, 'class="md-pulse"')}
  ${mdStroke('M96 40 Q102 46 98 54', '#8fe6f7', 1.8, 'class="md-pulse md-delay-07"')}
`

/** 取暖器：立式塔炉 + 正面格栅内的暖色发热管 + 上升热浪。 */
export const buildHeater: MdBuilder = (g) => `
  ${mdAura(60, 64, 34, 42)}
  ${mdShadow(60, 106, 32, 3.2)}
  ${mdRect(28, 98, 64, 8, 4, g.metal)}
  ${mdRect(34, 22, 52, 80, 13, g.pearl)}
  ${mdRect(40, 34, 40, 56, 5, g.dark)}
  <g class="md-heat">${mdHslats(43, 38, 34, 48, 6, '#ffb066', 4.2)}</g>
  ${mdSlats(44, 40, 32, 46, 8, g.dark, 2.2)}
  ${mdRect(40, 25, 40, 7, 3, g.panel)}
  ${mdText(56, 28.6, '26°', 4.4)}
  ${mdCircle(72, 28.6, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(38, 26, 4, 70, 2, '#ffffff', 'opacity="0.3"')}
  ${mdRect(34, 92, 52, 3, 1.5, g.copper, 'opacity="0.65"')}
  ${mdCircle(50, 14, 2.2, '#ffffff', 'class="md-steam" opacity="0.5"')}
  ${mdStroke('M46 16 C42 10 49 7 45 1', '#ffcaa0', 2.4, 'class="md-heat"')}
  ${mdStroke('M60 16 C56 10 63 7 59 1', '#ffcaa0', 2.4, 'class="md-heat md-delay-09"')}
  ${mdStroke('M74 16 C70 10 77 7 73 1', '#ffcaa0', 2.4, 'class="md-heat md-delay-16"')}
`

/** 电动阀门：黄铜阀体 + 两端法兰 + 顶部执行器 + 正面阀位指示。 */
export const buildElectricValve: MdBuilder = (g) => `
  ${mdAura(60, 62, 50, 30)}
  ${mdShadow(60, 100, 42, 2.8)}
  ${mdRect(10, 56, 100, 10, 5, g.brass)}
  ${mdRect(16, 49, 8, 24, 3, g.copper)}
  ${mdRect(96, 49, 8, 24, 3, g.copper)}
  ${mdLine(18, 52, 18, 70, g.dark, 1, 'opacity="0.35"')}
  ${mdLine(102, 52, 102, 70, g.dark, 1, 'opacity="0.35"')}
  ${mdRect(40, 46, 40, 30, 9, g.brass, 'stroke="' + g.copper + '" stroke-width="1.6"')}
  ${mdCircle(60, 61, 10, g.metal)}
  ${mdCircle(60, 61, 6, g.dark)}
  ${mdLine(60, 52, 60, 70, g.copper, 2.2)}
  ${mdLine(51, 61, 69, 61, g.copper, 2.2)}
  <g class="md-valve">
    ${mdRect(60, 53, 3, 8, 1.5, '#8fe6f7')}
  </g>
  ${mdRect(48, 22, 24, 28, 6, g.dark)}
  ${mdRect(51, 26, 18, 4, 2, g.metal, 'opacity="0.5"')}
  ${mdRect(52, 14, 16, 10, 4, g.panel)}
  ${mdCircle(60, 18, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M48 30 Q30 32 26 44', 'none', 'stroke="' + g.dark + '" stroke-width="3"')}
  ${mdRect(24, 70, 72, 2.4, 1.2, g.dark, 'opacity="0.35"')}
  ${mdCircle(44, 55, 1.4, g.copper)}
  ${mdCircle(76, 55, 1.4, g.copper)}
  ${mdCircle(44, 67, 1.4, g.copper)}
  ${mdCircle(76, 67, 1.4, g.copper)}
`

/** 香氛机：木纹/砂瓷圆润机身 + 顶部雾化口 + 细雾与环形氛围灯。 */
export const buildAromaDiffuser: MdBuilder = (g) => `
  ${mdAura(60, 64, 34, 34)}
  ${mdShadow(60, 102, 28, 3.2)}
  ${mdRect(34, 52, 52, 50, 20, g.sand)}
  ${mdRect(38, 56, 8, 38, 4, '#ffffff', 'opacity="0.3"')}
  ${mdRect(38, 46, 44, 16, 8, g.wood)}
  ${mdEllipse(60, 50, 9, 4.4, g.dark)}
  ${mdEllipse(60, 49, 6, 2.6, g.copper)}
  ${mdCircle(60, 74, 6, 'none', 'stroke="#8fe6f7" stroke-width="2" class="md-pulse"')}
  ${mdCircle(60, 74, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(50, 88, 20, 3, 1.5, g.copper, 'opacity="0.6"')}
  ${mdStroke('M55 44 C51 37 58 34 54 26', '#e7f6fa', 2.8, 'class="md-mist"')}
  ${mdStroke('M64 44 C60 37 67 34 63 26', '#e7f6fa', 2.6, 'class="md-mist md-delay-09"')}
  ${mdStroke('M60 42 C57 36 63 33 60 24', '#ffffff', 2.2, 'class="md-mist md-delay-16"')}
`

/** 消毒柜：宽幅不锈钢箱体 + 双玻璃门透出碗架 + UV 蓝光循环。 */
export const buildDisinfectionCabinet: MdBuilder = (g) => `
  ${mdAura(60, 62, 50, 40)}
  ${mdShadow(60, 104, 42, 3.2)}
  ${mdRect(12, 30, 96, 72, 8, g.metal)}
  ${mdRect(16, 34, 88, 12, 3.4, g.panel)}
  ${mdText(42, 40.2, 'UV 60°', 4.8)}
  ${mdCircle(78, 40, 2.2, g.metal)}
  ${mdCircle(86, 40, 2.2, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(94, 40, 2.2, g.copper)}
  ${mdRect(18, 50, 38, 46, 5, g.glass, 'stroke="' + g.pearl + '" stroke-width="1.4"')}
  ${mdRect(64, 50, 38, 46, 5, g.glass, 'stroke="' + g.pearl + '" stroke-width="1.4"')}
  ${mdRect(22, 54, 30, 38, 3, g.screen, 'opacity="0.55"')}
  ${mdRect(68, 54, 30, 38, 3, g.screen, 'opacity="0.55"')}
  <rect class="md-uv" x="20" y="52" width="80" height="42" rx="4" fill="#6fd8ff" opacity="0.16"/>
  ${mdLine(22, 68, 52, 68, g.metal, 1.4, 'opacity="0.85"')}
  ${mdLine(22, 82, 52, 82, g.metal, 1.4, 'opacity="0.85"')}
  ${mdLine(68, 68, 98, 68, g.metal, 1.4, 'opacity="0.85"')}
  ${mdLine(68, 82, 98, 82, g.metal, 1.4, 'opacity="0.85"')}
  ${mdCircle(32, 64, 4, '#f4f1e8', 'opacity="0.85"')}
  ${mdCircle(43, 64, 4, '#f4f1e8', 'opacity="0.85"')}
  ${mdRect(76, 61, 14, 6, 2.4, '#f4f1e8', 'opacity="0.8"')}
  ${mdEllipse(84, 78, 9, 3.4, '#e9c89d', 'opacity="0.8"')}
  ${mdEllipse(34, 78, 9, 3.4, '#f4f1e8', 'opacity="0.8"')}
  ${mdRect(57, 52, 2.6, 42, 1.3, g.metal)}
  ${mdRect(60.4, 52, 2.6, 42, 1.3, g.copper)}
  ${mdPath('M18 52 L42 52 L30 64 L18 64 Z', '#ffffff', 'opacity="0.12"')}
  ${mdPath('M64 52 L88 52 L76 64 L64 64 Z', '#ffffff', 'opacity="0.12"')}
`

/** 智能马桶：水箱 + 掀起的盖板 + 座圈/内胆开口 + 底座与侧边控制灯。 */
export const buildToilet: MdBuilder = (g) => `
  ${mdAura(60, 66, 36, 40)}
  ${mdShadow(60, 104, 28, 3)}
  ${mdRect(36, 14, 48, 12, 6, g.pearl)}
  ${mdRect(38, 22, 44, 34, 7, g.white)}
  ${mdRect(43, 26, 6, 24, 3, '#ffffff', 'opacity="0.5"')}
  ${mdEllipse(60, 62, 29, 14, g.pearl)}
  ${mdEllipse(60, 62, 29, 14, 'none', 'stroke="' + g.copper + '" stroke-width="1.4" opacity="0.7"')}
  ${mdEllipse(60, 62, 21, 9, g.pearl)}
  ${mdEllipse(60, 62, 21, 9, 'none', 'stroke="' + g.metal + '" stroke-width="1.6"')}
  ${mdEllipse(60, 62, 15, 5.6, g.screen)}
  ${mdEllipse(60, 63.4, 10, 3.2, g.water, 'opacity="0.55"')}
  ${mdStroke('M54 57 Q56 60 58 63', '#8fe6f7', 1.5, 'class="md-stream" stroke-dasharray="2.6 3"')}
  ${mdStroke('M66 57 Q64 60 62 63', '#8fe6f7', 1.5, 'class="md-stream md-delay-04" stroke-dasharray="2.6 3"')}
  ${mdCircle(55, 61.5, 1.1, '#bfe9ff', 'class="md-bubble"')}
  ${mdCircle(65, 61, 1, '#bfe9ff', 'class="md-bubble md-delay-06"')}
  ${mdPath('M35 66 Q60 82 85 66 Q84 86 74 94 H46 Q36 86 35 66 Z', g.white)}
  ${mdPath('M40 70 Q60 82 80 70 Q78 84 72 90 H48 Q42 84 40 70 Z', '#ffffff', 'opacity="0.35"')}
  ${mdRect(44, 96, 32, 6, 3, g.pearl)}
  ${mdCircle(88, 60, 3.4, g.panel)}
  ${mdCircle(88, 60, 1.6, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(43, 34, 1.6, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M46 58 Q60 54 74 58', 'none', 'stroke="' + g.copper + '" stroke-width="1.6" opacity="0.6"')}
`

/** 洗地机：立式手持机身 + 顶部提手/屏幕 + 透明水箱 + 底部滚刷地头。 */
export const buildFloorWasher: MdBuilder = (g) => `
  ${mdAura(60, 64, 34, 44)}
  ${mdShadow(60, 104, 36, 3)}
  ${mdRect(44, 10, 32, 10, 5, g.dark)}
  ${mdPath('M60 18 V28', 'none', 'stroke="' + g.metal + '" stroke-width="5"')}
  ${mdRect(48, 26, 24, 34, 9, g.panel, 'stroke="' + g.copper + '" stroke-width="1.4"')}
  ${mdRect(51, 30, 18, 10, 3, g.screen)}
  ${mdText(60, 35.4, '80%', 4.2)}
  ${mdCircle(53, 50, 1.8, '#8fe6f7', 'class="md-blink"')}
  ${mdCircle(60, 50, 1.8, g.metal)}
  ${mdCircle(67, 50, 1.8, g.copper)}
  ${mdRect(53, 58, 14, 30, 5, g.dark)}
  ${mdRect(55, 60, 10, 24, 3.4, g.water, 'opacity="0.6"')}
  ${mdCircle(60, 68, 1.8, '#ffffff', 'class="md-bubble" opacity="0.8"')}
  ${mdCircle(58, 76, 1.6, '#ffffff', 'class="md-bubble md-delay-10" opacity="0.7"')}
  ${mdRect(56, 86, 8, 10, 3, g.metal)}
  ${mdPath('M24 92 H96 Q100 92 100 96 V100 Q100 104 96 104 H24 Q20 104 20 100 V96 Q20 92 24 92 Z', g.dark)}
  ${mdRect(28, 96, 64, 3, 1.5, '#8fe6f7', 'class="md-pulse"')}
  ${mdCircle(34, 101, 3, g.metal)}
  ${mdCircle(86, 101, 3, g.metal)}
  ${mdCircle(26, 84, 1.8, '#bfe9ff', 'class="md-bubble" opacity="0.8"')}
  ${mdCircle(95, 82, 2.2, '#bfe9ff', 'class="md-bubble md-delay-13" opacity="0.7"')}
  ${mdPath('M44 28 L50 28 L50 34 L44 34 Z', '#ffffff', 'opacity="0.18"')}
`

/** 燃气灶：黑色晶面双眼灶 + 铸铁锅架 + 前置旋钮；运行态点燃蓝色环形火焰。 */
export const buildGasStove: MdBuilder = (g) => {
  const flameDelays = Object.freeze([
      '',
      ' md-delay-02',
      ' md-delay-04',
      ' md-delay-06',
      ' md-delay-08',
      ' md-delay-10',
      ' md-delay-12',
      ' md-delay-14',
      ' md-delay-05',
      ' md-delay-09',
      ' md-delay-13',
      ' md-delay-15',
    ]),
    burners = (
      [
        [38, 55],
        [82, 55],
      ] as const
    )
      .map(([cx, cy]) => {
        const spokes = [45, 135, 225, 315]
            .map((degrees) => {
              const radians = (degrees * Math.PI) / 180
              return mdLine(
                cx + Math.cos(radians) * 10,
                cy + Math.sin(radians) * 10,
                cx + Math.cos(radians) * 18.5,
                cy + Math.sin(radians) * 18.5,
                '#151c23',
                2.1,
              )
            })
            .join(''),
          flames = Array.from({ length: 12 }, (_, flameIndex) => {
            const angle = (Math.PI * 2 * flameIndex) / 12 - Math.PI / 2,
              baseX = (cx + Math.cos(angle) * 11.5).toFixed(1),
              baseY = (cy + Math.sin(angle) * 7.4).toFixed(1),
              rotation = ((angle * 180) / Math.PI + 90).toFixed(0),
              delay = flameDelays[flameIndex % flameDelays.length]
            return `<g transform="translate(${baseX} ${baseY}) rotate(${rotation})"><path class="md-flame${delay}" d="M0 0 C-2.3 -1.5 -2.2 -4.2 0 -6.4 C2.2 -4.2 2.3 -1.5 0 0 Z" fill="#6fd9ff"/><path class="md-flame-core${delay}" d="M0 -0.8 C-1.1 -1.6 -1 -3 0 -4.2 C1 -3 1.1 -1.6 0 -0.8 Z" fill="#e9fcff"/></g>`
          }).join('')
        return `
  ${mdCircle(cx, cy, 19.4, 'none', 'stroke="#151c23" stroke-width="2.4"')}
  ${spokes}
  ${mdCircle(cx, cy, 15.4, g.dark, 'stroke="' + g.metal + '" stroke-width="1"')}
  ${mdEllipse(cx, cy, 11.4, 7.4, '#4cc8ff', 'class="md-flame-glow"')}
  ${mdCircle(cx, cy, 7.4, g.metal, 'stroke="' + g.dark + '" stroke-width="1.2"')}
  ${mdCircle(cx, cy, 3.2, g.copper)}
  ${flames}`
      })
      .join('')
  return `
  ${mdAura(60, 56, 50, 42)}
  ${mdShadow(60, 106, 40, 3.2)}
  ${mdRect(8, 24, 104, 68, 11, g.dark, 'stroke="' + g.metal + '" stroke-width="1.5"')}
  ${mdRect(12, 28, 96, 58, 8, g.panel, 'stroke="' + g.metal + '" stroke-width="1"')}
  ${mdPath('M14 30 H66 L40 86 H12 Z', '#ffffff', 'opacity="0.09"')}
  ${burners}
  ${mdRect(18, 78, 84, 13, 5, g.screen, 'stroke="' + g.metal + '" stroke-width="1"')}
  ${mdCircle(26, 84.5, 1.6, '#8fe6f7', 'class="md-blink"')}
  ${mdText(60, 84.8, 'GAS', 4.2)}
  ${mdCircle(40, 84.5, 4.5, g.metal, 'stroke="' + g.dark + '" stroke-width="1.1"')}
  ${mdLine(40, 81.2, 40, 84.2, g.dark, 1.4)}
  ${mdCircle(80, 84.5, 4.5, g.metal, 'stroke="' + g.dark + '" stroke-width="1.1"')}
  ${mdLine(80, 81.2, 80, 84.2, g.dark, 1.4)}
  ${mdRect(16, 91, 88, 2.2, 1.1, g.copper, 'opacity="0.55"')}
`
}

export const HOME_MODEL_BUILDERS: Record<string, MdBuilder> = {
  'water-dispenser': buildWaterDispenser,
  'water-purifier': buildWaterPurifier,
  'range-hood': buildRangeHood,
  'gas-stove': buildGasStove,
  'rice-cooker': buildRiceCooker,
  'pressure-cooker': buildPressureCooker,
  'steam-oven': buildSteamOven,
  microwave: buildMicrowave,
  dishwasher: buildDishwasher,
  washer: buildWasher,
  dryer: buildDryer,
  'air-fryer': buildAirFryer,
  'tea-bar-machine': buildTeaBarMachine,
  'coffee-machine': buildCoffeeMachine,
  'electric-kettle': buildElectricKettle,
  'health-kettle': buildHealthKettle,
  juicer: buildJuicer,
  'power-blender': buildPowerBlender,
  'bread-maker': buildBreadMaker,
  humidifier: buildHumidifier,
  dehumidifier: buildDehumidifier,
  heater: buildHeater,
  'electric-valve': buildElectricValve,
  'aroma-diffuser': buildAromaDiffuser,
  'disinfection-cabinet': buildDisinfectionCabinet,
  toilet: buildToilet,
  'floor-washer': buildFloorWasher,
}
