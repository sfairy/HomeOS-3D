/**
 * 扫地机「轨迹帧」的解析与绘制（上游 `vacuum-map-frame.js`）。
 *
 * ## 背景
 *
 * 追觅 / 科沃斯的部分集成不提供位图地图，而是给一张 **SVG** 或一段 JSON，里面画着
 * 房间轮廓与**清扫轨迹**。上游把这类数据当「底图」用（`traceOnly` 时连位图都不取），
 * 3D 里就只剩轨迹本身 —— 比一张带家具的照片便宜，也更能看清走过哪里。
 *
 * ## 只实现真正需要的部分
 *
 * 上游还有厂商专用的 `dreameTracePaths` / `ecovacsTraceSvg` 格式适配。本仓库先做
 * **通用 SVG 路径解析**（`M/L/H/V/Z`，含相对坐标与 `m` 多子路径），它同时覆盖
 * 追觅与科沃斯的输出；厂商专用增量等真有实机样本再补，避免按猜测写死一套坐标。
 */

export type VacuumTracePoint = { x: number; y: number }

export interface VacuumTraceFrame {
  /** 归一化后的折线（0..1，与地图贴片同一坐标系）。 */
  polylines: VacuumTracePoint[][]
  /** SVG/JSON 声明的原始尺寸（缺失时按 1:1 处理）。 */
  size: { width: number; height: number }
}

const SVG_VIEWBOX = /viewBox\s*=\s*["']([^"']+)["']/i
const SVG_WIDTH = /\bwidth\s*=\s*["']([\d.]+)/i
const SVG_HEIGHT = /\bheight\s*=\s*["']([\d.]+)/i
const PATH_D = /\bd\s*=\s*["']([^"']+)["']/g
const POLYLINE_POINTS = /\bpoints\s*=\s*["']([^"']+)["']/g

/** 把 SVG 路径串拆成折线（只认绝对/相对的 M/L/H/V/Z，其余命令跳过其参数）。 */
export function parseSvgPathData(data: string): VacuumTracePoint[][] {
  const polylines: VacuumTracePoint[][] = []
  const tokens = data.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []
  let index = 0
  let current: VacuumTracePoint[] | null = null
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let command = ''

  const take = () => {
    const token = tokens[index]
    if (token === undefined) return Number.NaN
    index += 1
    return Number(token)
  }
  const flush = () => {
    if (current && current.length > 1) polylines.push(current)
    current = null
  }
  const push = (nextX: number, nextY: number) => {
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return
    if (!current) current = [{ x, y }]
    current.push({ x: nextX, y: nextY })
  }

  while (index < tokens.length) {
    const token = tokens[index]
    if (/^[a-zA-Z]$/.test(token)) {
      command = token
      index += 1
    } else if (!command) {
      index += 1
      continue
    }
    const relative = command === command.toLowerCase()
    switch (command.toUpperCase()) {
      case 'M': {
        const nextX = take()
        const nextY = take()
        if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) break
        flush()
        x = relative ? x + nextX : nextX
        y = relative ? y + nextY : nextY
        startX = x
        startY = y
        current = [{ x, y }]
        // 后续坐标对按 L 处理（SVG 规范）。
        command = relative ? 'l' : 'L'
        break
      }
      case 'L': {
        const nextX = take()
        const nextY = take()
        if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) break
        x = relative ? x + nextX : nextX
        y = relative ? y + nextY : nextY
        push(x, y)
        break
      }
      case 'H': {
        const nextX = take()
        if (!Number.isFinite(nextX)) break
        x = relative ? x + nextX : nextX
        push(x, y)
        break
      }
      case 'V': {
        const nextY = take()
        if (!Number.isFinite(nextY)) break
        y = relative ? y + nextY : nextY
        push(x, y)
        break
      }
      case 'Z':
        push(startX, startY)
        flush()
        index += 0
        // `Z` 不带参数：继续读下一个命令，避免死循环。
        command = ''
        break
      default:
        // 其它命令（C/S/Q/T/A）参数个数不定：跳过到下一个字母为止。
        index += 1
        break
    }
    // 防御：命令不消耗 token 时强制前进。
    if (index < tokens.length && !/^[a-zA-Z]$/.test(tokens[index]) && command === '') index += 1
  }
  flush()
  return polylines
}

/** SVG 文本 → 归一化轨迹帧。 */
export function parseVacuumMapSvg(svgText: string): VacuumTraceFrame | null {
  if (typeof svgText !== 'string' || !svgText.includes('<svg')) return null
  const viewBox = SVG_VIEWBOX.exec(svgText)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  let originX = 0
  let originY = 0
  let width = Number(SVG_WIDTH.exec(svgText)?.[1])
  let height = Number(SVG_HEIGHT.exec(svgText)?.[1])
  if (viewBox && viewBox.length === 4 && viewBox.every((value) => Number.isFinite(value))) {
    // viewBox = `minX minY width height`：**原点必须一起减**。
    // 只除以宽高会让 `viewBox="100 200 400 300"` 这类完全合法的 SVG 整体偏移并越界出贴片
    // （实测首点会从 0.0/0.0 变成 0.25/0.67，轨迹和房间对不上，且画在 mesh 上不报错）。
    originX = viewBox[0]
    originY = viewBox[1]
    width = viewBox[2]
    height = viewBox[3]
  }
  if (!(width > 0 && height > 0)) return null

  const raw: VacuumTracePoint[][] = []
  for (const match of svgText.matchAll(PATH_D)) raw.push(...parseSvgPathData(match[1]))
  for (const match of svgText.matchAll(POLYLINE_POINTS)) {
    const points = match[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (points.length < 4) continue
    const polyline: VacuumTracePoint[] = []
    for (let pointIndex = 0; pointIndex + 1 < points.length; pointIndex += 2) {
      polyline.push({ x: points[pointIndex], y: points[pointIndex + 1] })
    }
    if (polyline.length > 1) raw.push(polyline)
  }
  if (!raw.length) return null
  return {
    size: { width, height },
    polylines: raw.map((polyline) =>
      polyline.map((point) => ({ x: (point.x - originX) / width, y: (point.y - originY) / height })),
    ),
  }
}

/**
 * 追觅（Dreame）JSON 轨迹 → 归一化帧。
 *
 * 兼容两种常见形状：`{ trace: [[x,y], ...] }` 与 `{ path: [{x,y}] }`，
 * 坐标按 `size`（缺省 1000）归一化。
 */
export function dreameTracePaths(payload: unknown): VacuumTraceFrame | null {
  const record = payload as Record<string, unknown> | null
  if (!record) return null
  const sizeRecord = (record.size || {}) as Record<string, unknown>
  const width = Number(sizeRecord.width) || Number(record.width) || 1000
  const height = Number(sizeRecord.height) || Number(record.height) || 1000
  if (!(width > 0 && height > 0)) return null
  const raw = record.trace ?? record.path ?? record.points
  if (!Array.isArray(raw) || raw.length < 2) return null
  const polyline: VacuumTracePoint[] = []
  for (const entry of raw) {
    const point = Array.isArray(entry)
      ? { x: Number(entry[0]), y: Number(entry[1]) }
      : { x: Number((entry as any)?.x), y: Number((entry as any)?.y) }
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) polyline.push(point)
  }
  if (polyline.length < 2) return null
  return {
    size: { width, height },
    polylines: [polyline.map((point) => ({ x: point.x / width, y: point.y / height }))],
  }
}

/** 科沃斯（Ecovacs）以 SVG 形式给轨迹：直接复用通用解析。 */
export function ecovacsTraceSvg(svgText: string): VacuumTraceFrame | null {
  return parseVacuumMapSvg(svgText)
}

/** 拉取一帧轨迹（SVG 或 JSON）。失败返回 `null`，由调用方决定是否重试。 */
export async function loadVacuumFrame(
  url: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<VacuumTraceFrame | null> {
  // 裸实体 id（或 `camera./image.` 开头）走后台 map_data 代理：HA 集成常把地图数据
  // 压成 gzip/zlib 的 JSON，浏览器侧不能稳定解压，统一由后端解。
  const target =
    url.startsWith('/') || url.includes('//') ? url : '/api/camera_map_data_proxy/' + encodeURIComponent(url)
  const response = await fetch(target, { credentials: 'same-origin', cache: 'no-store', signal })
  if (!response.ok) return null
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('json')) return dreameTracePaths(await response.json().catch(() => null))
  return parseVacuumMapSvg(await response.text())
}

export interface VacuumTraceOutcome {
  /** 该集成明确不支持地图数据（404）—— 调用方应退回位图/轨迹的通用解析。 */
  unsupported: boolean
  frame: VacuumTraceFrame | null
}

/**
 * 通过 `camera_map_data_proxy` 取扫地机轨迹帧（上游 0.9.4）。
 *
 * `404` 是正常答复：说明这个相机实体没有地图数据接口，不是故障，也不该重试。
 */
export async function loadVacuumTraceFrame(
  entityId: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<VacuumTraceOutcome> {
  const response = await fetch('/api/camera_map_data_proxy/' + encodeURIComponent(entityId), {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (response.status === 404) return { unsupported: true, frame: null }
  if (!response.ok) return { unsupported: false, frame: null }
  const payload = await response.json().catch(() => null)
  return { unsupported: false, frame: dreameTracePaths(payload) }
}

export async function loadDreameTrace(url: string, options: { signal?: AbortSignal } = {}) {
  return loadVacuumFrame(url, options)
}

/** 释放帧缓存（当前实现不持有外部资源，保留入口让调用方语义完整）。 */
export function disposeVacuumFrame(): void {}
