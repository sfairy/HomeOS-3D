/** 扫地机地图帧的加载、SVG 解析与轨迹绘制（上游 `vacuum-map-frame.js`）。位图 / SVG 底图、科沃斯矢量轨迹、追觅 JSON 轨迹都在这里处理成可直接贴到3D 平面上的 `HTMLImageElement | HTMLCanvasElement`。 */

import { boundedVacuumMapPoint, vacuumPixelProjection } from './vacuum-coordinates'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink'
const MAX_FRAME_DIMENSION = 1536
const MAX_MAP_IMAGE_BYTES = 12 * 1024 * 1024

export interface VacuumFrameDimensions {
  width: number
  height: number
}

export interface VacuumFrameSvgPoints {
  robot: { x: number; y: number } | null
  dock: { x: number; y: number } | null
}

export interface VacuumFrame {
  image?: HTMLImageElement | HTMLCanvasElement | null
  trace?: HTMLCanvasElement | null
  dimensions: VacuumFrameDimensions
  calibrationKey?: string
  geometry?: string
  svg?: VacuumFrameSvgPoints | null
  unchanged?: boolean
  svgInput?: string
}

export interface ParsedVacuumSvg {
  root: Element
  dimensions: VacuumFrameDimensions
  viewBox: number[]
  robot: { x: number; y: number } | null
  dock: { x: number; y: number } | null
  ecovacs: boolean
  paths: string[]
}

const parseNumericAttribute = (element: Element, attributeName: string) => {
  const value = element.getAttribute(attributeName)
  return value?.trim() ? Number(value) : NaN
}

function fitFrameDimensions(width: number, height: number, preserveAspect = false): VacuumFrameDimensions {
  const scale = preserveAspect
    ? MAX_FRAME_DIMENSION / Math.max(width, height)
    : Math.min(1, MAX_FRAME_DIMENSION / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export function releaseImageSource(image: any) {
  if (!image) return
  if (image.getContext) {
    image.width = 0
    image.height = 0
    return
  }
  image.onload = image.onerror = null
  image.src = ''
}

/** 解析厂商 SVG 地图，抽出科沃斯路径与机器人/基站标记。 */
function createFallbackSvgDocument(svgText: string): { documentElement: Element } {
  const createNode = (tagName: string, attributes: Record<string, string>, namespaceURI: string) => {
    const attributeMap = new Map(Object.entries(attributes)),
      node: any = {
        localName: tagName.includes(':') ? tagName.split(':').pop() : tagName,
        namespaceURI: namespaceURI || SVG_NAMESPACE,
        children: [] as any[],
        getAttribute: (name: string) => attributeMap.get(name) ?? null,
        getAttributeNS: (_namespace: string, name: string) => attributeMap.get(`xlink:${name}`) ?? null,
        setAttribute: (name: string, value: string) => {
          attributeMap.set(name, value)
        },
      }
    return node
  }
  const root = createNode('svg', {}, SVG_NAMESPACE),
    stack: any[] = [root],
    tagPattern = /<\/?([a-zA-Z0-9:_-]+)([^>]*)>/g
  let match: RegExpExecArray | null
  while ((match = tagPattern.exec(svgText))) {
    const [markup, rawTag, rawAttributes] = match
    if (markup.startsWith('<?') || markup.startsWith('<!')) continue
    if (markup.startsWith('</')) {
      stack.length > 1 && stack.pop()
      continue
    }
    const attributes: Record<string, string> = {},
      attributePattern = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    let attributeMatch: RegExpExecArray | null
    while ((attributeMatch = attributePattern.exec(rawAttributes))) {
      attributes[attributeMatch[1]] = attributeMatch[2] ?? attributeMatch[3] ?? ''
    }
    const parent = stack[stack.length - 1]
    if (rawTag === 'svg' && stack.length === 1 && root.children.length === 0) {
      for (const [attributeName, attributeValue] of Object.entries(attributes))
        root.setAttribute(attributeName, attributeValue)
      if (!markup.endsWith('/>')) stack.push(root)
      continue
    }
    const node = createNode(rawTag, attributes, parent?.namespaceURI || SVG_NAMESPACE)
    parent.children.push(node)
    if (!markup.endsWith('/>')) stack.push(node)
  }
  return { documentElement: root }
}

export function parseVacuumMapSvg(svgText: string, parser?: DOMParser): ParsedVacuumSvg | null {
  const documentParser =
      parser ??
      (typeof DOMParser === 'undefined'
        ? ({ parseFromString: (markup: string) => createFallbackSvgDocument(markup) } as unknown as DOMParser)
        : new DOMParser()),
    root = documentParser.parseFromString(svgText, 'image/svg+xml').documentElement
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NAMESPACE) return null
  const viewBox = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  if (viewBox?.length !== 4 || !viewBox.every(Number.isFinite)) return null
  const [originX, originY, viewWidth, viewHeight] = viewBox
  if (!(viewWidth > 0 && viewHeight > 0)) return null
  const dimensions = fitFrameDimensions(viewWidth, viewHeight, true)
  let robot: { x: number; y: number } | null = null
  let dock: { x: number; y: number } | null = null
  let ecovacs = false
  const paths: string[] = []
  for (const child of Array.from(root.children)) {
    if (child.namespaceURI !== SVG_NAMESPACE) continue
    if (child.localName === 'use') {
      const href = child.getAttribute('href') ?? child.getAttributeNS(XLINK_NAMESPACE, 'href')
      if (href !== '#d' && href !== '#c') continue
      ecovacs = true
      const normalized = boundedVacuumMapPoint({
        x: (parseNumericAttribute(child, 'x') - originX) / viewWidth,
        y: (parseNumericAttribute(child, 'y') - originY) / viewHeight,
      })
      if (!normalized) continue
      href === '#d' ? (robot = normalized) : (dock ||= normalized)
    } else if (child.localName === 'path') {
      const pathData = child.getAttribute('d') || '',
        transform = child.getAttribute('transform') || ''
      child.getAttribute('fill') === 'none' &&
        /^scale\(\s*0\.2\s*,?\s*-0\.2\s*\)$/.test(transform) &&
        /^[Mm][MmLlHhVvZz0-9.+,\s-]+$/.test(pathData) &&
        (paths.push(pathData), (ecovacs = true))
    }
  }
  root.setAttribute('width', String(dimensions.width))
  root.setAttribute('height', String(dimensions.height))
  return { root, dimensions, viewBox, robot, dock, ecovacs, paths }
}

/** 科沃斯矢量路径 → 独立轨迹 SVG 字符串。 */
export function ecovacsTraceSvg({
  dimensions,
  viewBox,
  paths,
}: Pick<ParsedVacuumSvg, 'dimensions' | 'viewBox' | 'paths'>): string {
  const { width, height } = dimensions,
    strokeWidth = Math.max(viewBox[2], viewBox[3]) * 0.012,
    pathMarkup = paths.map((pathData) => `<path d="${pathData}" transform="scale(0.2 -0.2)"/>`).join('')
  return `<svg xmlns="${SVG_NAMESPACE}" width="${width}" height="${height}" viewBox="${viewBox.join(' ')}" fill="none" stroke="#c2edff" stroke-opacity=".9" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${pathMarkup}</svg>`
}

/** 追觅 JSON 轨迹：`size` 尾部元组（宽度/高度/分辨率/角度/边界）+ `path/paths` 段数组。不同固件会在前面多塞若干字段，按首个嵌套数组动态定位。 */
export function dreameTracePaths(payload: any): number[][] | null {
  const size = payload?.size
  if (!Array.isArray(size) || payload.empty_map === true) return null
  const nestedIndex = size.findIndex(Array.isArray)
  if (nestedIndex < 6 || !size.slice(0, nestedIndex).every(Number.isFinite)) return null
  const [width, height, resolution, angle, bounds] = size.slice(nestedIndex - 4, nestedIndex + 1)
  if (
    width <= 0 ||
    height <= 0 ||
    resolution <= 0 ||
    angle % 90 !== 0 ||
    !Array.isArray(bounds) ||
    bounds.length !== 4 ||
    !bounds.every(Number.isFinite)
  )
    return null
  const paths = payload.path ?? payload.paths
  if (paths == null) return []
  return Array.isArray(paths)
    ? paths.filter(
        (segment: any) =>
          Array.isArray(segment) &&
          segment.length >= 5 &&
          segment.length % 2 === 1 &&
          [1, 2, 3].includes(segment[0]) &&
          segment.slice(1).every(Number.isFinite),
      )
    : null
}

const DREAME_TRACE_STYLES: Record<number, { color: string; width: number }> = {
  1: { color: 'rgba(224,247,255,.96)', width: 2.1 },
  2: { color: 'rgba(88,202,186,.85)', width: 3.4 },
  3: { color: 'rgba(109,167,255,.67)', width: 4.5 },
}

/** 追觅轨迹段按三点标定投到画布（支持扫地/拖地/扫拖三种色宽）。 */
export function drawDreameTrace(
  paths: number[][] | null,
  calibrationPoints: unknown,
  mapSize: VacuumFrameDimensions | null | undefined,
  createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
): HTMLCanvasElement | null {
  const project = vacuumPixelProjection(calibrationPoints)
  if (
    paths === null ||
    !project ||
    !(mapSize?.width && mapSize?.width > 0) ||
    !(mapSize?.height && mapSize?.height > 0)
  )
    return null
  const { width, height } = fitFrameDimensions(mapSize.width, mapSize.height),
    canvas = createCanvas()
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return null
  const scaleX = width / mapSize.width,
    scaleY = height / mapSize.height,
    lineScale = Math.max(0.65, Math.max(width, height) / 640)
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const segment of paths) {
    const style = DREAME_TRACE_STYLES[segment[0]]
    context.strokeStyle = style.color
    context.lineWidth = style.width * lineScale
    context.beginPath()
    for (let coordinateIndex = 1; coordinateIndex < segment.length; coordinateIndex += 2) {
      const pixelPoint = project({ x: segment[coordinateIndex], y: segment[coordinateIndex + 1] })
      coordinateIndex === 1
        ? context.moveTo(pixelPoint.x * scaleX, pixelPoint.y * scaleY)
        : context.lineTo(pixelPoint.x * scaleX, pixelPoint.y * scaleY)
    }
    context.stroke()
  }
  return canvas
}

export function disposeVacuumFrame(frame: VacuumFrame | null | undefined) {
  if (!frame) return
  for (const source of [frame.image, frame.trace]) if (source) releaseImageSource(source)
}

function fetchImageSource(
  source: string,
  signal: AbortSignal,
  onLoad: (image: HTMLImageElement) => void,
  onError: () => void,
) {
  if (signal.aborted) return
  const image = new Image(),
    cleanup = () => {
      image.onload = image.onerror = null
      signal.removeEventListener('abort', handleAbort)
    },
    handleAbort = () => {
      cleanup()
      releaseImageSource(image)
    }
  signal.addEventListener('abort', handleAbort, { once: true })
  image.onload = () => {
    cleanup()
    if (!signal.aborted) onLoad(image)
  }
  image.onerror = () => {
    handleAbort()
    if (!signal.aborted) onError()
  }
  image.src = source
}

function loadBlobImage(blob: Blob, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob),
      cleanup = () => {
        URL.revokeObjectURL(objectUrl)
        signal.removeEventListener('abort', handleAbort)
      },
      handleAbort = () => {
        cleanup()
        reject(signal.reason)
      }
    signal.addEventListener('abort', handleAbort, { once: true })
    if (signal.aborted) {
      handleAbort()
      return
    }
    fetchImageSource(
      objectUrl,
      signal,
      (image) => {
        cleanup()
        resolve(image)
      },
      () => {
        cleanup()
        reject(new Error('Invalid map image'))
      },
    )
  })
}

async function readMapImageBlob(response: Response): Promise<Blob> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Map image is empty')
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > MAX_MAP_IMAGE_BYTES) throw new Error('Map image exceeds size limit')
      chunks.push(value)
    }
  } catch (mapReadError) {
    await reader.cancel().catch(() => {})
    throw mapReadError
  } finally {
    reader.releaseLock()
  }
  return new Blob(chunks as BlobPart[], { type: response.headers.get('content-type') || '' })
}

async function drawSvgImage(
  svgText: string,
  dimensions: VacuumFrameDimensions,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  const image = await loadBlobImage(new Blob([svgText], { type: 'image/svg+xml' }), signal)
  try {
    signal.throwIfAborted()
    const canvas = document.createElement('canvas')
    Object.assign(canvas, dimensions)
    canvas.getContext('2d')!.drawImage(image, 0, 0, dimensions.width, dimensions.height)
    return canvas
  } finally {
    releaseImageSource(image)
  }
}

const imageDimensions = (image: HTMLImageElement): VacuumFrameDimensions => ({
  width: image.naturalWidth,
  height: image.naturalHeight,
})

const fetchOptions = (signal: AbortSignal): RequestInit => ({
  cache: 'no-store',
  credentials: 'same-origin',
  signal,
})

interface LoadVacuumFrameOptions {
  signal: AbortSignal
  trace?: boolean
  ecovacs?: boolean
  overlay?: boolean
  wantOriginal?: boolean
  inspectImage?: boolean
  previous?: VacuumFrame | null
}

async function loadAndInspectVacuumFrame(url: string, options: LoadVacuumFrameOptions): Promise<VacuumFrame> {
  const { signal, trace, ecovacs, overlay, wantOriginal } = options,
    response = await fetch(url, fetchOptions(signal))
  if (!response.ok) throw new Error('Map image unavailable')
  const blob = await readMapImageBlob(response)
  if (blob.type.split(';')[0] !== 'image/svg+xml') {
    if (!blob.type.startsWith('image/')) throw new Error('Unsupported map image')
    const image = await loadBlobImage(blob, signal)
    return { image, dimensions: imageDimensions(image) }
  }
  const svgText = await blob.text()
  signal.throwIfAborted()
  if (svgText && options.previous?.svgInput === svgText) return { unchanged: true, dimensions: { width: 0, height: 0 } }
  const parsed = parseVacuumMapSvg(svgText)
  if (!parsed) throw new Error('Invalid SVG map')
  const frame: VacuumFrame = {
    dimensions: parsed.dimensions,
    svg: parsed.ecovacs || ecovacs ? { robot: parsed.robot, dock: parsed.dock } : null,
  }
  try {
    svgText.length <= 131072 &&
      !/<(?:[\w.-]+:)?(?:animate\w*|set|style)\b|animation\s*:/i.test(svgText) &&
      (frame.svgInput = svgText)
    const extractedTrace = trace && (parsed.ecovacs || ecovacs)
    if (overlay && (!extractedTrace || wantOriginal))
      frame.image = await drawSvgImage(new XMLSerializer().serializeToString(parsed.root), parsed.dimensions, signal)
    if (extractedTrace) frame.trace = await drawSvgImage(ecovacsTraceSvg(parsed), parsed.dimensions, signal)
    return frame
  } catch (frameError) {
    disposeVacuumFrame(frame)
    throw frameError
  }
}

export function loadVacuumFrame(
  url: string,
  options: LoadVacuumFrameOptions,
  onLoad: (frame: VacuumFrame) => void,
  onError: (error: any) => void,
) {
  const { signal, inspectImage } = options
  inspectImage
    ? loadAndInspectVacuumFrame(url, options).then(onLoad, onError)
    : fetchImageSource(
        url,
        signal,
        (image) => onLoad({ image, dimensions: imageDimensions(image) }),
        () => onError(new Error('Map image unavailable')),
      )
}

export async function loadDreameTrace(
  entityId: string,
  attributes: Record<string, any> | null | undefined,
  signal: AbortSignal,
): Promise<{ unsupported: boolean; paths: number[][] | null; geometry: string }> {
  const response = await fetch(`/api/camera_map_data_proxy/${encodeURIComponent(entityId)}`, fetchOptions(signal))
  if (!response.ok) return { unsupported: response.status === 404, paths: null, geometry: '' }
  const payload = await response.json()
  signal.throwIfAborted()
  for (const attributeName of ['saved_map_id', 'map_id', 'map_index'])
    if (attributes?.[attributeName] != null && payload?.[attributeName] != null) {
      if (String(attributes[attributeName]) !== String(payload[attributeName]))
        return { unsupported: false, paths: null, geometry: '' }
    }
  return { unsupported: false, paths: dreameTracePaths(payload), geometry: JSON.stringify(payload?.size ?? null) }
}
