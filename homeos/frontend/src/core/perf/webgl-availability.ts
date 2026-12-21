/** WebGL 可用性预检。Edge 在 GPU 进程连续崩溃后会以 `--use-gl=disabled` 重启 GPU 进程（报错里能看到 `GL_VENDOR = Disabled`、`BindToCurrentSequence failed`），这种状态下 `new WebGLRenderer` 必然失败。 */

/** 失败时给用户看的话：只讲可执行的动作，不复述浏览器内部报错。 */
const WEBGL_UNAVAILABLE_MESSAGE =
  '当前浏览器无法创建 3D 画面：WebGL 已被禁用（常见于浏览器关闭了「使用图形加速」，或 GPU 进程崩溃后被降级）。请开启浏览器图形加速并重启浏览器；仍不行请改用 Chrome / Safari。'

type WebglProbeApi = 'webgl2' | 'webgl'

export interface WebglAvailability {
  available: boolean
  /** 探测拿到的最高版本；不可用时为 null。 */
  api: WebglProbeApi | null
  renderer: string
  vendor: string
  /** SwiftShader / llvmpipe 之类的软件光栅化：能画但很慢，质量档应主动降级。 */
  isSoftware: boolean
}

type ProbeContext = WebGLRenderingContext | WebGL2RenderingContext

const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|softpipe|software|microsoft basic|angle \(google/i

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: true,
  failIfMajorPerformanceCaveat: false,
  powerPreference: 'default',
  preserveDrawingBuffer: false,
  stencil: false,
}

let cachedAvailability: WebglAvailability | null = null
let probeContextsInFlight = false

function isProbeDisabled(): boolean {
  try {
    const flag = String(new URLSearchParams(window.location.search).get('webgl-probe') || '').toLowerCase()
    return flag === '0' || flag === 'false' || flag === 'off'
  } catch {
    return false
  }
}

function readString(gl: ProbeContext, parameter: number): string {
  try {
    return String(gl.getParameter(parameter) ?? '')
  } catch {
    return ''
  }
}

function releaseProbeContext(gl: ProbeContext): void {
  try {
    const loseContextExtension = gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null
    loseContextExtension?.loseContext?.()
  } catch {
    /* 归还失败没有补救手段：预检上下文本身只有 1×1，等 GC 即可 */
  }
}

function createProbeCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    canvas.style.display = 'none'
    return canvas
  } catch {
    return null
  }
}

/** 每次探测都用**新画布**：一次失败的 `webgl2` 请求在部分内核上会把画布锁到失败状态，复用同一画布再要 `webgl` 必然也跟着失败。 */
function tryContext(api: WebglProbeApi): ProbeContext | null {
  const canvas = createProbeCanvas()
  if (!canvas) return null
  try {
    return (canvas.getContext(api, CONTEXT_ATTRIBUTES) as ProbeContext | null) ?? null
  } catch {
    return null
  }
}

function unavailable(): WebglAvailability {
  return { available: false, api: null, renderer: '', vendor: '', isSoftware: false }
}

/** 探测一次 WebGL。 */
export function probeWebglAvailability(): WebglAvailability {
  if (cachedAvailability) return cachedAvailability
  if (probeContextsInFlight) return unavailable()
  if (isProbeDisabled()) return { available: true, api: 'webgl2', renderer: '', vendor: '', isSoftware: false }

  probeContextsInFlight = true
  try {
    let api: WebglProbeApi | null = null
    let gl = tryContext('webgl2')
    if (gl) api = 'webgl2'
    else {
      gl = tryContext('webgl')
      if (gl) api = 'webgl'
    }
    if (!gl || !api) return unavailable()
    const renderer = readString(gl, gl.RENDERER)
    const vendor = readString(gl, gl.VENDOR)
    const availability: WebglAvailability = {
      available: true,
      api,
      renderer,
      vendor,
      isSoftware: SOFTWARE_RENDERER_PATTERN.test(`${renderer} ${vendor}`),
    }
    // 只缓存成功：失败多半是临时的（GPU 进程重启后可能又好了），不该被一次探测钉死。
    cachedAvailability = availability
    releaseProbeContext(gl)
    return availability
  } finally {
    probeContextsInFlight = false
  }
}

/** 失败文案；预检没跑（`?webgl-probe=0`）时也能直接用。 */
export function webglUnavailableMessage(): string {
  return WEBGL_UNAVAILABLE_MESSAGE
}
