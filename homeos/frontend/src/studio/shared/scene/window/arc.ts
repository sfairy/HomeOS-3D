/** 弧墙上的窗：沿弧位姿、窗扇切片与推拉轨校验。移植自 1.0.0 `studio-window-arc.js`。 */

export function flattenWindowLayout(
  node: any,
  width: number,
  height: number,
  x = 0,
  y = 0,
  ancestors: any[] = [],
  out: any[] = [],
) {
  const record = { node, x, y, width, height, ancestors }
  out.push(record)
  if (node?.children) {
    const split = (node.axis === 'x' ? width : height) * node.ratio,
      nextAncestors = [...ancestors, node.id]
    if (node.axis === 'x') {
      flattenWindowLayout(node.children[0], split, height, x, y, nextAncestors, out)
      flattenWindowLayout(node.children[1], width - split, height, x + split, y, nextAncestors, out)
    } else {
      flattenWindowLayout(node.children[0], width, split, x, y, nextAncestors, out)
      flattenWindowLayout(node.children[1], width, height - split, x, y + split, nextAncestors, out)
    }
  }
  return out
}

export const windowLayoutEntries = (windowRecord: any) =>
  flattenWindowLayout(windowRecord.windowDesign.layout, windowRecord.width, windowRecord.height)

/** `arcPose`：沿半径 `n`、弧长 `t` 取点；`c` 为径向偏移。 */
export function arcPose(radius: number, arcLength: number, radialOffset = 0) {
  const angle = arcLength / radius
  return {
    x: (radius - radialOffset) * Math.sin(angle),
    z: 2 * radius * Math.sin(angle / 2) ** 2 + radialOffset * Math.cos(angle),
    yaw: -angle,
  }
}

export function paneBounds(pane: any, windowWidth: number, windowHeight: number) {
  const left = pane.x < 1e-8 ? 0.045 : 0.0175,
    right = pane.x + pane.width > windowWidth - 1e-8 ? 0.045 : 0.0175,
    top = pane.y < 1e-8 ? 0.045 : 0.0175,
    bottom = pane.y + pane.height > windowHeight - 1e-8 ? 0.045 : 0.0175,
    width = pane.width - left - right - 0.006,
    height = pane.height - top - bottom - 0.006
  return {
    w: width,
    h: height,
    cx: pane.x - windowWidth / 2 + left + 0.003 + width / 2,
    cy: windowHeight - pane.y - top - 0.003 - height / 2,
  }
}

export const trackPitch = 0.046
export const trackLane = (index: number, count: number) => (index - (count - 1) / 2) * trackPitch
export const panelSpan = (width: number, count: number) => (width + 0.025 * (count - 1)) / count

export function arcWindowError(windowRecord: any, wall: { radius: number; thickness: number }) {
  const radius = Math.abs(wall.radius),
    halfThickness = wall.thickness / 2
  if (radius <= Math.max(halfThickness + 0.001, 0.0425))
    return '弧墙内侧不足以安装窗框，请减小弯曲。'
  if (windowRecord.windowDesign?.mode !== 'custom') return ''
  for (const pane of windowLayoutEntries(windowRecord)) {
    const { node } = pane
    if (node.children || node.kind !== 'sliding') continue
    const { w } = paneBounds(pane, windowRecord.width, windowRecord.height),
      lane = trackLane(node.count - 1, node.count) + 0.0175
    if (lane + 0.002 > halfThickness || (1 - lane / radius) * panelSpan(w, node.count) < 0.06)
      return '弧窗推拉轨距或内轨净空不足，请加厚墙体、减小弯曲或调整轨数。'
  }
  return ''
}
