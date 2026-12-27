/**
 * 场景设备（电脑 / 沙发 / 床 / 绿植 / 汽车）与光伏板图标，对齐 `public/static/models/library` 内的对应 GLB 模型。
 */
import {
  mdAura,
  mdCircle,
  mdEllipse,
  mdLine,
  mdPath,
  mdRect,
  mdShadow,
  type MdBuilder,
} from './stage-device-visual-models-kit'

/** 光伏板：倾斜单晶硅面板 + 电池片网格 + 支架 + 逆变器状态灯。 */
export const buildSolarPanel: MdBuilder = (g) => `
  ${mdAura(60, 54, 46, 40)}
  ${mdShadow(60, 104, 42, 3)}
  ${mdPath('M30 104 L44 60 M90 104 L76 60', 'none', 'stroke="' + g.metal + '" stroke-width="4"')}
  ${mdPath('M38 104 L60 70 L82 104', 'none', 'stroke="' + g.dark + '" stroke-width="2.4" opacity="0.6"')}
  ${mdPath('M16 36 L102 18 L106 72 L22 88 Z', g.panel, 'stroke="' + g.metal + '" stroke-width="2.4"')}
  ${mdPath('M20 39 L98 23 L101 68 L25 82 Z', '#3f73b8', 'opacity="0.82"')}
  ${mdLine(33, 36, 38, 79, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(46, 33, 51, 77, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(59, 30, 64, 74, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(72, 28, 77, 72, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(85, 25, 90, 69, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(22, 52, 100, 37, g.metal, 1.3, 'opacity="0.45"')}
  ${mdLine(23, 67, 102, 51, g.metal, 1.3, 'opacity="0.45"')}
  ${mdPath('M20 39 L60 31 L44 76 L25 80 Z', '#ffffff', 'opacity="0.14"')}
  <g class="md-pulse">
    ${mdCircle(22, 15, 6.4, '#ffd27a', 'opacity="0.9"')}
    ${mdLine(10, 15, 16, 15, '#ffd27a', 2)}
    ${mdLine(28, 15, 34, 15, '#ffd27a', 2)}
    ${mdLine(22, 3, 22, 9, '#ffd27a', 2)}
    ${mdLine(22, 21, 22, 27, '#ffd27a', 2)}
  </g>
  ${mdRect(60, 88, 22, 12, 4, g.dark)}
  ${mdRect(63, 91, 12, 5, 1.6, g.screen)}
  ${mdCircle(78, 93, 1.6, '#8fe6f7', 'class="md-blink"')}
`

/** 台式电脑：显示器（带桌面 UI）+ 侧边立式主机。 */
export const buildDesktop: MdBuilder = (g) => `
  ${mdAura(60, 62, 50, 38)}
  ${mdShadow(60, 104, 44, 3)}
  ${mdEllipse(46, 100, 20, 4, g.metal)}
  ${mdRect(42, 80, 8, 20, 3, g.metal)}
  ${mdRect(6, 22, 78, 58, 7, g.dark)}
  ${mdRect(10, 26, 70, 50, 4, g.screen)}
  ${mdRect(14, 30, 30, 18, 3, g.glass, 'opacity="0.45"')}
  ${mdRect(48, 30, 28, 18, 3, g.glass, 'opacity="0.28"')}
  ${mdRect(14, 52, 62, 3, 1.5, g.metal, 'opacity="0.45"')}
  ${mdRect(14, 59, 44, 3, 1.5, g.metal, 'opacity="0.3"')}
  ${mdRect(14, 66, 32, 3, 1.5, '#8fe6f7', 'class="md-pulse"')}
  ${mdCircle(78, 77.4, 1.4, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M10 28 L46 28 L30 54 L10 54 Z', '#ffffff', 'opacity="0.1"')}
  ${mdRect(88, 36, 24, 62, 6, g.panel, 'stroke="' + g.metal + '" stroke-width="1.4"')}
  ${mdRect(92, 42, 16, 4, 2, g.screen)}
  ${mdRect(92, 50, 10, 4, 2, g.metal, 'opacity="0.5"')}
  ${mdRect(92, 58, 16, 22, 3, g.dark)}
  ${mdCircle(100, 86, 2.4, g.copper)}
  ${mdCircle(100, 92, 1.4, '#8fe6f7', 'class="md-blink"')}
  ${mdRect(84, 98, 32, 4, 2, g.dark)}
`

/** 笔记本电脑：展开的屏幕 + 键盘底座 + 触控板。 */
export const buildLaptop: MdBuilder = (g) => `
  ${mdAura(60, 62, 44, 36)}
  ${mdShadow(60, 102, 40, 3)}
  ${mdRect(24, 24, 72, 56, 6, g.dark)}
  ${mdRect(28, 28, 64, 48, 3, g.screen)}
  ${mdRect(33, 33, 24, 16, 2.4, g.glass, 'opacity="0.45"')}
  ${mdRect(61, 33, 26, 16, 2.4, g.glass, 'opacity="0.26"')}
  ${mdRect(33, 54, 54, 3, 1.5, g.metal, 'opacity="0.45"')}
  ${mdRect(33, 61, 38, 3, 1.5, g.metal, 'opacity="0.3"')}
  ${mdRect(33, 68, 26, 3, 1.5, '#8fe6f7', 'class="md-pulse"')}
  ${mdCircle(60, 26.5, 1, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M28 30 L58 30 L42 54 L28 54 Z', '#ffffff', 'opacity="0.1"')}
  ${mdCircle(60, 79, 1.2, g.metal)}
  ${mdPath('M24 80 H96 L106 96 Q106 100 100 100 H20 Q14 100 14 96 Z', g.metal)}
  ${mdPath('M28 82 H92 L98 93 H22 Z', g.dark, 'opacity="0.65"')}
  ${mdRect(36, 84, 48, 3, 1.2, g.metal, 'opacity="0.45"')}
  ${mdRect(36, 88.5, 48, 2.6, 1.2, g.metal, 'opacity="0.35"')}
  ${mdRect(46, 92.5, 28, 4, 1.6, g.pearl, 'opacity="0.65"')}
  ${mdRect(8, 97, 4, 2, 1, g.dark)}
  ${mdRect(108, 97, 4, 2, 1, g.dark)}
`

/** 三人位沙发：高靠背 + 三组坐垫 + 宽扶手 + 抱枕。 */
export const buildSofa: MdBuilder = (g) => `
  ${mdAura(60, 66, 50, 30)}
  ${mdShadow(60, 102, 44, 3)}
  ${mdRect(14, 40, 92, 38, 16, g.fabric)}
  ${mdRect(10, 54, 16, 42, 8, g.fabric)}
  ${mdRect(94, 54, 16, 42, 8, g.fabric)}
  ${mdRect(22, 64, 26, 26, 8, g.pearl)}
  ${mdRect(47, 64, 26, 26, 8, g.pearl)}
  ${mdRect(72, 64, 26, 26, 8, g.pearl)}
  ${mdRect(22, 80, 76, 12, 6, g.fabric)}
  ${mdRect(30, 46, 16, 16, 5, g.copper, 'opacity="0.85" transform="rotate(-8 38 54)"')}
  ${mdRect(76, 46, 16, 16, 5, g.plant, 'opacity="0.8" transform="rotate(8 84 54)"')}
  ${mdLine(47, 68, 47, 86, g.dark, 1, 'opacity="0.15"')}
  ${mdLine(72, 68, 72, 86, g.dark, 1, 'opacity="0.15"')}
  ${mdRect(18, 94, 6, 8, 2, g.wood)}
  ${mdRect(96, 94, 6, 8, 2, g.wood)}
  ${mdPath('M18 44 Q60 36 102 44 Q102 50 96 48 Q60 42 24 48 Q18 50 18 44 Z', g.fabric, 'opacity="0.6"')}
`

/** 单人沙发：圆润高背 + 双扶手 + 单个抱枕。 */
export const buildSofaSingle: MdBuilder = (g) => `
  ${mdAura(60, 64, 38, 32)}
  ${mdShadow(60, 102, 34, 3)}
  ${mdRect(28, 32, 64, 46, 22, g.fabric)}
  ${mdRect(16, 52, 18, 44, 9, g.fabric)}
  ${mdRect(86, 52, 18, 44, 9, g.fabric)}
  ${mdRect(32, 60, 56, 30, 11, g.pearl)}
  ${mdRect(34, 80, 52, 13, 6, g.fabric)}
  ${mdRect(48, 40, 24, 22, 7, g.copper, 'opacity="0.85" transform="rotate(-4 60 51)"')}
  ${mdRect(32, 94, 6, 8, 2, g.wood)}
  ${mdRect(82, 94, 6, 8, 2, g.wood)}
  ${mdPath('M32 38 Q60 28 88 38 Q60 34 32 44 Z', g.fabric, 'opacity="0.6"')}
`

/** L 型沙发：主位三座 + 右侧贵妃榻延伸段。 */
export const buildSofaL: MdBuilder = (g) => `
  ${mdAura(58, 68, 50, 30)}
  ${mdShadow(58, 103, 46, 3)}
  ${mdRect(8, 36, 78, 38, 15, g.fabric)}
  ${mdRect(6, 54, 14, 42, 7, g.fabric)}
  ${mdRect(18, 64, 24, 24, 7, g.pearl)}
  ${mdRect(43, 64, 24, 24, 7, g.pearl)}
  ${mdRect(18, 80, 50, 12, 6, g.fabric)}
  ${mdRect(68, 58, 40, 40, 12, g.fabric)}
  ${mdRect(72, 62, 32, 22, 8, g.pearl)}
  ${mdRect(72, 80, 32, 13, 6, g.fabric)}
  ${mdRect(28, 42, 15, 15, 5, g.copper, 'opacity="0.85" transform="rotate(-8 35 49)"')}
  ${mdLine(43, 68, 43, 86, g.dark, 1, 'opacity="0.15"')}
  ${mdRect(12, 94, 6, 8, 2, g.wood)}
  ${mdRect(66, 94, 6, 8, 2, g.wood)}
  ${mdRect(100, 94, 6, 8, 2, g.wood)}
  ${mdPath('M12 40 Q50 32 82 40 Q50 38 14 46 Z', g.fabric, 'opacity="0.6"')}
`

/** 双人床：木质床头板 + 两个枕头 + 白色床垫 + 垂坠被子。 */
export const buildBed: MdBuilder = (g) => `
  ${mdAura(60, 64, 48, 34)}
  ${mdShadow(60, 102, 42, 3)}
  ${mdRect(14, 26, 92, 52, 10, g.wood)}
  ${mdRect(20, 32, 80, 34, 7, g.wood, 'opacity="0.55"')}
  ${mdRect(18, 68, 84, 28, 9, g.white)}
  ${mdRect(24, 54, 32, 20, 8, g.pearl)}
  ${mdRect(64, 54, 32, 20, 8, g.pearl)}
  ${mdRect(20, 78, 80, 20, 8, g.fabric)}
  ${mdPath('M20 82 Q60 74 100 82 L100 88 Q60 80 20 88 Z', g.pearl, 'opacity="0.75"')}
  ${mdRect(20, 90, 80, 4, 2, g.copper, 'opacity="0.55"')}
  ${mdLine(60, 80, 60, 94, g.dark, 1, 'opacity="0.12"')}
  ${mdRect(16, 96, 6, 7, 2, g.dark)}
  ${mdRect(98, 96, 6, 7, 2, g.dark)}
`

/** 圆形双人床：半圆软包床头 + 圆形床垫/被褥 + 圆抱枕。 */
export const buildBedRound: MdBuilder = (g) => `
  ${mdAura(60, 64, 44, 34)}
  ${mdShadow(60, 102, 40, 3)}
  ${mdPath('M16 76 Q16 26 60 26 Q104 26 104 76 Z', g.fabric)}
  ${mdPath('M24 72 Q26 34 60 34 Q94 34 96 72 Z', g.pearl, 'opacity="0.4"')}
  ${mdEllipse(60, 80, 42, 16, g.wood)}
  ${mdEllipse(60, 74, 40, 15, g.white)}
  ${mdEllipse(60, 78, 34, 11, g.fabric)}
  ${mdPath('M28 78 Q60 68 92 78 Q60 84 28 78 Z', g.pearl, 'opacity="0.55"')}
  ${mdCircle(44, 58, 10, g.pearl)}
  ${mdCircle(60, 54, 10, g.pearl)}
  ${mdCircle(76, 58, 10, g.pearl)}
  ${mdCircle(60, 61, 8, g.copper, 'opacity="0.85"')}
  ${mdRect(24, 94, 5, 7, 2, g.dark)}
  ${mdRect(91, 94, 5, 7, 2, g.dark)}
`

/** 绿植（龟背竹/橡皮树类大叶盆栽）：陶盆 + 宽大叶片。 */
export const buildPlant: MdBuilder = (g) => `
  ${mdAura(60, 60, 38, 42)}
  ${mdShadow(60, 104, 26, 3)}
  ${mdPath('M42 78 H78 L72 104 H48 Z', g.sand)}
  ${mdRect(40, 74, 40, 8, 3.4, g.pearl)}
  <g class="md-sway">
    ${mdPath('M60 76 Q58 58 60 46', 'none', 'stroke="' + g.plant + '" stroke-width="3"')}
    ${mdPath('M60 52 Q42 46 34 28 Q52 30 60 46 Z', g.plant)}
    ${mdPath('M60 50 Q78 44 86 26 Q68 28 60 44 Z', g.plant)}
    ${mdPath('M60 62 Q40 62 28 48 Q46 44 60 56 Z', g.plant, 'opacity="0.88"')}
    ${mdPath('M60 60 Q80 60 92 46 Q74 42 60 54 Z', g.plant, 'opacity="0.88"')}
    ${mdPath('M60 44 Q56 28 60 14 Q66 28 60 44 Z', g.plant)}
    ${mdPath('M42 32 Q50 38 56 46', 'none', 'stroke="#ffffff" stroke-width="1.2" opacity="0.35"')}
    ${mdPath('M78 30 Q70 38 64 46', 'none', 'stroke="#ffffff" stroke-width="1.2" opacity="0.35"')}
  </g>
  ${mdLine(44, 96, 76, 96, g.dark, 1.4, 'opacity="0.18"')}
`

/** 龟背竹：带裂口的大叶片。 */
export const buildPlantMonstera: MdBuilder = (g) => `
  ${mdAura(60, 60, 40, 42)}
  ${mdShadow(60, 104, 26, 3)}
  ${mdPath('M42 78 H78 L72 104 H48 Z', g.white)}
  ${mdRect(40, 74, 40, 8, 3.4, g.pearl)}
  <g class="md-sway">
    ${mdPath('M60 76 Q56 56 56 40', 'none', 'stroke="' + g.plant + '" stroke-width="3"')}
    ${mdPath('M56 44 Q30 46 24 22 Q46 14 62 34 Q58 38 56 44 Z', g.plant)}
    ${mdPath('M58 38 Q82 34 92 14 Q70 8 54 28 Q56 32 58 38 Z', g.plant)}
    ${mdPath('M60 64 Q40 64 32 48 Q52 44 62 56 Z', g.plant, 'opacity="0.88"')}
    ${mdPath('M62 58 Q82 56 90 42 Q72 38 60 50 Z', g.plant, 'opacity="0.88"')}
    ${mdLine(34, 34, 46, 30, g.dark, 2, 'opacity="0.28"')}
    ${mdLine(32, 28, 44, 25, g.dark, 2, 'opacity="0.28"')}
    ${mdLine(78, 26, 74, 18, g.dark, 2, 'opacity="0.28"')}
    ${mdLine(84, 26, 82, 18, g.dark, 2, 'opacity="0.28"')}
    ${mdPath('M42 28 Q48 32 52 38', 'none', 'stroke="#ffffff" stroke-width="1.2" opacity="0.35"')}
    ${mdPath('M76 22 Q68 26 62 34', 'none', 'stroke="#ffffff" stroke-width="1.2" opacity="0.35"')}
  </g>
`

/** 散尾葵：高挑陶盆 + 羽状棕榈叶。 */
export const buildPlantPalm: MdBuilder = (g) => `
  ${mdAura(60, 58, 42, 44)}
  ${mdShadow(60, 104, 24, 3)}
  ${mdPath('M44 80 H76 L72 104 H48 Z', g.white)}
  ${mdRect(42, 76, 36, 8, 3.4, g.pearl)}
  <g class="md-sway">
    ${mdPath('M60 78 Q58 56 58 40', 'none', 'stroke="' + g.plant + '" stroke-width="3"')}
    ${mdPath('M58 44 Q36 40 22 16', 'none', 'stroke="' + g.plant + '" stroke-width="2.6"')}
    ${mdPath('M58 42 Q42 24 46 6', 'none', 'stroke="' + g.plant + '" stroke-width="2.6"')}
    ${mdPath('M60 42 Q60 22 60 6', 'none', 'stroke="' + g.plant + '" stroke-width="2.6"')}
    ${mdPath('M60 44 Q78 28 86 8', 'none', 'stroke="' + g.plant + '" stroke-width="2.6"')}
    ${mdPath('M60 46 Q82 40 96 20', 'none', 'stroke="' + g.plant + '" stroke-width="2.6"')}
    ${mdPath('M30 24 Q44 20 58 38 Q42 34 30 24 Z', g.plant, 'opacity="0.85"')}
    ${mdPath('M42 22 Q50 16 58 30 Q48 26 42 22 Z', g.plant)}
    ${mdPath('M62 30 Q70 16 78 22 Q72 28 62 30 Z', g.plant)}
    ${mdPath('M64 38 Q80 30 90 24 Q78 36 64 38 Z', g.plant, 'opacity="0.85"')}
    ${mdPath('M36 30 Q44 38 58 46 Q44 44 36 30 Z', g.plant, 'opacity="0.8"')}
    ${mdPath('M84 30 Q82 40 62 46 Q78 44 84 30 Z', g.plant, 'opacity="0.8"')}
    ${mdPath('M44 14 Q52 20 58 34 Q48 24 44 14 Z', g.plant, 'opacity="0.9"')}
  </g>
`

/** 虎皮兰：直立剑形叶片，带浅色横纹。 */
export const buildPlantSnake: MdBuilder = (g) => `
  ${mdAura(60, 62, 32, 40)}
  ${mdShadow(60, 104, 24, 3)}
  ${mdPath('M42 78 H78 L72 104 H48 Z', g.sand)}
  ${mdRect(40, 74, 40, 8, 3.4, g.dark)}
  <g class="md-sway">
    ${mdPath('M50 74 Q46 46 50 22 Q54 46 54 74 Z', g.plant)}
    ${mdPath('M58 74 Q56 40 60 12 Q64 40 64 74 Z', g.plant)}
    ${mdPath('M68 74 Q70 48 76 26 Q78 48 74 74 Z', g.plant)}
    ${mdPath('M42 74 Q38 56 40 40 Q46 54 46 74 Z', g.plant, 'opacity="0.85"')}
    ${mdPath('M76 74 Q82 58 84 42 Q86 58 82 74 Z', g.plant, 'opacity="0.85"')}
    ${mdPath('M50 40 L54 40 M50 50 L54 50 M52 60 L54 60', 'none', 'stroke="#e7e0a8" stroke-width="1.6" opacity="0.5"')}
    ${mdPath('M59 30 L63 30 M58 42 L63 42 M58 54 L63 54', 'none', 'stroke="#e7e0a8" stroke-width="1.6" opacity="0.5"')}
    ${mdPath('M70 44 L74 44 M69 56 L74 56', 'none', 'stroke="#e7e0a8" stroke-width="1.6" opacity="0.5"')}
  </g>
`

/** 绿萝：圆润盆器 + 垂坠藤蔓与心形叶。 */
export const buildPlantPothos: MdBuilder = (g) => `
  ${mdAura(60, 62, 38, 38)}
  ${mdShadow(60, 102, 26, 3)}
  ${mdPath('M40 66 H80 L74 96 H46 Z', g.white)}
  ${mdRect(38, 62, 44, 8, 3.4, g.pearl)}
  <g class="md-sway">
    ${mdPath('M44 64 Q36 48 22 54 Q32 60 40 64 Z', g.plant)}
    ${mdPath('M50 64 Q46 40 34 34 Q42 50 48 64 Z', g.plant)}
    ${mdPath('M60 64 Q58 36 60 24 Q66 40 62 64 Z', g.plant)}
    ${mdPath('M70 64 Q76 40 88 34 Q80 52 72 64 Z', g.plant)}
    ${mdPath('M76 66 Q90 50 100 58 Q88 62 78 68 Z', g.plant)}
    ${mdPath('M40 70 Q28 78 24 94', 'none', 'stroke="' + g.plant + '" stroke-width="2"')}
    ${mdPath('M80 70 Q90 80 92 98', 'none', 'stroke="' + g.plant + '" stroke-width="2"')}
    ${mdPath('M26 82 Q18 78 14 84 Q20 90 28 86 Z', g.plant, 'opacity="0.9"')}
    ${mdPath('M24 94 Q18 94 16 100 Q24 100 26 96 Z', g.plant, 'opacity="0.85"')}
    ${mdPath('M86 86 Q94 82 98 88 Q92 94 84 90 Z', g.plant, 'opacity="0.9"')}
    ${mdPath('M90 98 Q96 98 98 104 Q92 104 88 100 Z', g.plant, 'opacity="0.85"')}
  </g>
`

/** 蝴蝶兰/开花盆栽：花盆 + 弯垂花梗与成串花朵。 */
export const buildPlantFlower: MdBuilder = (g) => `
  ${mdAura(60, 62, 36, 40)}
  ${mdShadow(60, 104, 22, 3)}
  ${mdPath('M46 78 H74 L70 104 H50 Z', g.pearl)}
  ${mdRect(44, 74, 32, 8, 3.4, g.copper, 'opacity="0.75"')}
  <g class="md-sway">
    ${mdPath('M58 76 Q52 60 44 44', 'none', 'stroke="' + g.plant + '" stroke-width="3"')}
    ${mdPath('M62 76 Q66 58 72 42', 'none', 'stroke="' + g.plant + '" stroke-width="3"')}
    ${mdPath('M54 74 Q40 70 26 60 Q42 58 54 68 Z', g.plant)}
    ${mdPath('M66 74 Q80 70 94 60 Q78 56 66 68 Z', g.plant)}
    ${mdPath('M52 60 Q40 52 40 38 Q52 44 54 58 Z', g.plant, 'opacity="0.85"')}
    ${mdCircle(44, 38, 7, '#f3d6e4')}
    ${mdCircle(36, 48, 6, '#efbdd4')}
    ${mdCircle(48, 28, 5.4, '#f7e6ee')}
    ${mdCircle(72, 42, 7, '#f3d6e4')}
    ${mdCircle(82, 34, 6, '#efbdd4')}
    ${mdCircle(64, 26, 5.4, '#f7e6ee')}
    ${mdCircle(44, 38, 2, '#e7a33e')}
    ${mdCircle(72, 42, 2, '#e7a33e')}
    ${mdPath('M64 50 Q88 46 98 32', 'none', 'stroke="' + g.plant + '" stroke-width="2"')}
    ${mdCircle(88, 40, 5, '#f2cfe0')}
    ${mdCircle(96, 32, 4.4, '#f7e6ee')}
  </g>
`

/** 小盆栽：小巧盆器 + 莲座状多肉。 */
export const buildPlantSmall: MdBuilder = (g) => `
  ${mdAura(60, 64, 28, 28)}
  ${mdShadow(60, 102, 22, 2.8)}
  ${mdPath('M44 78 H76 L72 100 H48 Z', g.white)}
  ${mdRect(42, 74, 36, 7, 3.2, g.pearl)}
  <g class="md-sway">
    ${mdPath('M60 74 Q60 62 60 56', 'none', 'stroke="' + g.plant + '" stroke-width="2.4"')}
    ${mdPath('M60 62 Q46 60 40 48 Q54 48 60 58 Z', g.plant)}
    ${mdPath('M60 60 Q74 58 80 46 Q66 46 60 56 Z', g.plant)}
    ${mdPath('M60 54 Q50 46 50 34 Q60 40 62 52 Z', g.plant, 'opacity="0.9"')}
    ${mdPath('M62 54 Q72 44 70 32 Q62 40 60 52 Z', g.plant, 'opacity="0.9"')}
    ${mdPath('M60 52 Q58 40 60 28 Q64 40 60 52 Z', g.plant)}
    ${mdPath('M60 60 Q48 68 42 64 Q50 58 60 56 Z', g.plant, 'opacity="0.8"')}
    ${mdPath('M60 60 Q72 68 78 64 Q70 58 60 56 Z', g.plant, 'opacity="0.8"')}
  </g>
`

/** 小汽车：圆润电动轿车侧面轮廓 + 双色车身 + 亮起的大灯与充电指示。 */
export const buildCar: MdBuilder = (g) => `
  ${mdAura(60, 66, 50, 28)}
  ${mdShadow(60, 94, 44, 3.4)}
  ${mdPath('M12 82 Q12 64 26 60 L38 42 Q42 36 52 36 H72 Q82 36 88 44 L98 60 Q108 64 108 78 V86 Q108 90 104 90 H16 Q12 90 12 86 Z', g.pearl)}
  ${mdPath('M40 58 L46 44 Q48 42 52 42 H70 Q76 42 80 46 L88 58 Z', g.glass)}
  ${mdPath('M42 57 L48 45 H58 V57 Z', '#ffffff', 'opacity="0.18"')}
  ${mdLine(60, 42, 60, 58, g.dark, 1.4, 'opacity="0.45"')}
  ${mdRect(24, 70, 84, 3, 1.5, g.copper, 'opacity="0.6"')}
  <g class="md-charge">${mdPath('M102 48 L96 57 H102 L98 67 L108 55 H103 Z', '#8fe6f7', 'stroke="#0d2f45" stroke-width="0.8"')}</g>
  ${mdRect(100, 68, 8, 5, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M12 74 H20 Q24 74 24 78 V82 H12 Z', '#fff3d6')}
  ${mdCircle(34, 88, 11, g.dark)}
  ${mdCircle(34, 88, 6, g.metal)}
  ${mdCircle(34, 88, 2.4, g.copper)}
  ${mdCircle(86, 88, 11, g.dark)}
  ${mdCircle(86, 88, 6, g.metal)}
  ${mdCircle(86, 88, 2.4, g.copper)}
  ${mdPath('M76 76 L86 76 L90 82 L78 82 Z', g.dark, 'opacity="0.4"')}
`

/** SUV / 越野车：更高的车身 + 车顶行李架 + 大尺寸轮毂。 */
export const buildSuv: MdBuilder = (g) => `
  ${mdAura(60, 64, 50, 30)}
  ${mdShadow(60, 96, 44, 3.4)}
  ${mdPath('M10 84 V66 Q10 58 22 56 L32 34 Q36 28 46 28 H76 Q88 28 92 36 L100 56 Q110 58 110 68 V84 Q110 90 104 90 H16 Q10 90 10 84 Z', g.white)}
  ${mdPath('M34 54 L42 34 Q44 32 48 32 H56 V54 Z', g.glass)}
  ${mdPath('M60 32 H74 Q82 32 86 38 L93 54 H60 Z', g.glass)}
  ${mdPath('M37 52 L44 36 H52 V52 Z', '#ffffff', 'opacity="0.16"')}
  ${mdRect(38, 24, 42, 4, 2, g.dark)}
  ${mdRect(42, 20, 4, 8, 1.6, g.metal)}
  ${mdRect(70, 20, 4, 8, 1.6, g.metal)}
  ${mdRect(20, 72, 90, 3, 1.5, g.copper, 'opacity="0.55"')}
  <g class="md-charge">${mdPath('M104 46 L98 55 H104 L100 65 L110 53 H105 Z', '#8fe6f7', 'stroke="#0d2f45" stroke-width="0.8"')}</g>
  ${mdRect(100, 66, 8, 5, 2, '#8fe6f7', 'class="md-blink"')}
  ${mdPath('M10 74 H20 Q24 74 24 78 V82 H10 Z', '#fff3d6')}
  ${mdPath('M84 78 V88 M84 78 H94 V88', 'none', 'stroke="' + g.dark + '" stroke-width="1.6" opacity="0.45"')}
  ${mdCircle(32, 88, 13, g.dark)}
  ${mdCircle(32, 88, 7, g.metal)}
  ${mdCircle(32, 88, 2.6, g.copper)}
  ${mdCircle(88, 88, 13, g.dark)}
  ${mdCircle(88, 88, 7, g.metal)}
  ${mdCircle(88, 88, 2.6, g.copper)}
`

/** 电动踏板车：小车轮 + 低踏板 + 竖向车把 + 座垫与大灯。 */
export const buildScooter: MdBuilder = (g) => `
  ${mdAura(60, 66, 42, 32)}
  ${mdShadow(60, 98, 42, 3)}
  ${mdCircle(28, 88, 11, g.dark)}
  ${mdCircle(28, 88, 6, g.metal)}
  ${mdCircle(28, 88, 2.2, g.copper)}
  ${mdCircle(92, 88, 11, g.dark)}
  ${mdCircle(92, 88, 6, g.metal)}
  ${mdCircle(92, 88, 2.2, g.copper)}
  ${mdPath('M30 84 H82 Q88 84 90 76 L94 56 H100', 'none', 'stroke="' + g.dark + '" stroke-width="5"')}
  ${mdPath('M32 76 H76 L82 84 H34 Z', g.pearl)}
  ${mdRect(64, 68, 26, 8, 4, g.copper)}
  ${mdPath('M90 78 L98 46', 'none', 'stroke="' + g.metal + '" stroke-width="5"')}
  ${mdPath('M94 42 H108', 'none', 'stroke="' + g.dark + '" stroke-width="4.4"')}
  ${mdCircle(95, 44, 5.4, g.panel)}
  ${mdCircle(95, 44, 2.4, '#8fe6f7', 'class="md-blink"')}
  <g class="md-charge">${mdPath('M78 38 L72 48 H78 L74 58 L84 46 H79 Z', '#8fe6f7', 'stroke="#0d2f45" stroke-width="0.8"')}</g>
  ${mdPath('M76 58 Q82 48 92 50 L94 58 Q86 56 80 64 Z', g.white)}
  ${mdRect(86, 54, 5, 3.4, 1.6, '#fff3d6')}
  ${mdLine(42, 76, 42, 86, g.dark, 2, 'opacity="0.5"')}
`

export const LIVING_MODEL_BUILDERS: Record<string, MdBuilder> = {
  'solar-panel': buildSolarPanel,
  desktop: buildDesktop,
  laptop: buildLaptop,
  sofa: buildSofa,
  'sofa-single': buildSofaSingle,
  'sofa-l': buildSofaL,
  bed: buildBed,
  'bed-round': buildBedRound,
  plant: buildPlant,
  'plant-monstera': buildPlantMonstera,
  'plant-palm': buildPlantPalm,
  'plant-snake': buildPlantSnake,
  'plant-pothos': buildPlantPothos,
  'plant-flower': buildPlantFlower,
  'plant-small': buildPlantSmall,
  car: buildCar,
  suv: buildSuv,
  scooter: buildScooter,
}
