/**
 * 通用设备（设备面板）模型化图标的 SVG 绘制工具。
 *
 * 图标造型逐个对齐 `public/static/models/library` 里的 GLB 模型：
 * 暖瓷机身 / 深色玻璃面板 / 铜色饰条 / 青色控制光 四类材质统一由这里定义的渐变提供，
 * 各设备只描述自己的几何部件（`x/y/w/h` 均为 120×120 viewBox 坐标）。
 */

/** 各设备图形共用的材质渐变引用（`url(#<uid>-pearl)` 等）。 */
export type MdGradients = {
  pearl: string
  white: string
  panel: string
  glass: string
  metal: string
  copper: string
  screen: string
  water: string
  paper: string
  wood: string
  fabric: string
  plant: string
  sand: string
  brass: string
  dark: string
}

let drawingSequence = 0

function gradient(
  id: string,
  stops: [offset: string, color: string, opacity?: string][],
  x1 = 0,
  y1 = 0,
  x2 = 1,
  y2 = 1,
) {
  const body = stops
    .map(
      ([offset, color, opacity]) =>
        `<stop offset="${offset}" stop-color="${color}"${opacity ? ` stop-opacity="${opacity}"` : ''}/>`,
    )
    .join('')
  return `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${body}</linearGradient>`
}

/** 为一次绘制生成整套材质渐变定义；每次挂载递增前缀，避免同文档内 id 冲突。 */
export function mdDefs() {
  const uid = 'mdv' + ++drawingSequence
  const id = (name: string) => `${uid}-${name}`
  const definitions = [
    gradient(id('pearl'), [
      ['0', '#ffffff'],
      ['.22', '#f6f1e7'],
      ['.68', '#d7d2c5'],
      ['1', '#8d9499'],
    ]),
    gradient(id('white'), [
      ['0', '#ffffff'],
      ['.42', '#f9f6ee'],
      ['1', '#dbd5c8'],
    ]),
    gradient(id('panel'), [
      ['0', '#3d4f60'],
      ['.46', '#1a2833'],
      ['1', '#080d13'],
    ]),
    gradient(id('glass'), [
      ['0', '#8dbdd6', '.66'],
      ['.46', '#33495c', '.86'],
      ['1', '#0b141d', '.97'],
    ]),
    gradient(id('metal'), [
      ['0', '#f6fafc'],
      ['.44', '#b3bfca'],
      ['1', '#5a6977'],
    ]),
    gradient(id('copper'), [
      ['0', '#f8d6a6'],
      ['.46', '#c08850'],
      ['1', '#6b4220'],
    ]),
    gradient(id('screen'), [
      ['0', '#16303c'],
      ['.58', '#0b1822'],
      ['1', '#071017'],
    ]),
    gradient(id('water'), [
      ['0', '#d6f5fb'],
      ['.45', '#8fd7ea'],
      ['1', '#4fa3c4'],
    ]),
    gradient(id('paper'), [
      ['0', '#fffdf8'],
      ['.6', '#ebe6da'],
      ['1', '#cbc4b5'],
    ]),
    gradient(id('wood'), [
      ['0', '#dcb585'],
      ['.52', '#b58a5c'],
      ['1', '#7c5a37'],
    ]),
    gradient(id('fabric'), [
      ['0', '#f3ecdd'],
      ['.55', '#ddd2bd'],
      ['1', '#b9ab93'],
    ]),
    gradient(id('plant'), [
      ['0', '#9cc777'],
      ['.55', '#6a9b4f'],
      ['1', '#3f6632'],
    ]),
    gradient(id('sand'), [
      ['0', '#ece3cf'],
      ['1', '#cbbfa4'],
    ]),
    gradient(id('brass'), [
      ['0', '#f2dcab'],
      ['.5', '#c39a58'],
      ['1', '#7e5c2c'],
    ]),
    gradient(id('dark'), [
      ['0', '#4a5561'],
      ['.55', '#252e38'],
      ['1', '#0c1116'],
    ]),
    // 竖向高光，用于屏幕 / 玻璃面板顶部的玻璃反光条。
    gradient(
      id('sheen'),
      [
        ['0', '#ffffff', '.5'],
        ['.6', '#ffffff', '.08'],
        ['1', '#ffffff', '0'],
      ],
      0,
      0,
      0,
      1,
    ),
  ].join('')
  const g = new Proxy({} as MdGradients, {
    get: (_target, property) => `url(#${id(String(property))})`,
  })
  return { uid, defs: `<defs>${definitions}</defs>`, g }
}

/* ── SVG 图元速写 ─────────────────────────────────────────── */

export const mdRect = (x: number, y: number, w: number, h: number, rx: number, fill: string, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${extra ? ' ' + extra : ''}/>`

export const mdCircle = (cx: number, cy: number, r: number, fill: string, extra = '') =>
  `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"${extra ? ' ' + extra : ''}/>`

export const mdEllipse = (cx: number, cy: number, rx: number, ry: number, fill: string, extra = '') =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}"${extra ? ' ' + extra : ''}/>`

export const mdPath = (d: string, fill: string, extra = '') =>
  `<path d="${d}" fill="${fill}"${extra ? ' ' + extra : ''}/>`

export const mdStroke = (d: string, stroke: string, width: number, extra = '') =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${extra ? ' ' + extra : ''}/>`

export const mdLine = (x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1, extra = '') =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round"${extra ? ' ' + extra : ''}/>`

export const mdText = (
  x: number,
  y: number,
  text: string,
  size = 7,
  extra = 'text-anchor="middle" dominant-baseline="middle"',
) => `<text x="${x}" y="${y}" font-size="${size}" class="md-text"${extra ? ' ' + extra : ''}>${text}</text>`

/** 一排竖向散热/进气格栅短线。 */
export const mdSlats = (x: number, y: number, w: number, h: number, count: number, stroke: string, width = 1.4) => {
  const gap = w / count
  return Array.from({ length: count }, (_, index) =>
    mdLine(x + gap * (index + 0.5), y, x + gap * (index + 0.5), y + h, stroke, width),
  ).join('')
}

/** 一排横向格栅短线。 */
export const mdHslats = (x: number, y: number, w: number, h: number, count: number, stroke: string, width = 1.4) => {
  const gap = h / count
  return Array.from({ length: count }, (_, index) =>
    mdLine(x, y + gap * (index + 0.5), x + w, y + gap * (index + 0.5), stroke, width),
  ).join('')
}

export const mdAura = (cx: number, cy: number, rx: number, ry: number) =>
  `<ellipse class="md-aura" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`

export const mdShadow = (cx: number, cy: number, rx: number, ry = 3.2) =>
  `<ellipse class="md-shadow" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`

export type MdBuilder = (g: MdGradients) => string

/** 生成一张内嵌 SVG 的 `.i3d-device-drawing` 节点。 */
export function renderModelDrawing(ownerDocument: Document, kind: string, builder: MdBuilder) {
  const { defs, g } = mdDefs()
  const drawing = ownerDocument.createElement('span')
  drawing.className = `i3d-device-drawing i3d-device-drawing--model i3d-device-drawing--${kind}`
  // 外壳页 CSP 是 `style-src 'self'`，内嵌 SVG 里不能带 `style="..."`（会被浏览器拦下），
  // 动画相位偏移一律用 `md-delay-*` 类（见 styles/stage-device-visual-models.css）。
  drawing.innerHTML = `<svg class="md-svg" viewBox="0 0 120 120" width="112" height="112" aria-hidden="true" focusable="false">${defs}${builder(g)}</svg>`
  return { drawing }
}
