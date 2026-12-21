/** 灯光预编译：把「切灯/切楼层」后要用的 shader program 提前编译，避免首次切灯抖一下。从 `../studio-app.ts` 的巨型闭包抽出（P4 拆单体）：入参全显式，只读时间预算常量。 */

import * as threeModuleMin from '/static/vendor/three/0.188.0/three.module.min.js'

const lightPrecompileBudgetMs = 4500
/** 可见优先阶段更短：尽快让出首帧，剩余由 idle fill 补。 */
export const visiblePrecompileBudgetMs = 1800
/**
 * 单个同步任务里最多提交的材质数：把一次整场景 `renderer.compile` 拆成小批。
 * 每批完成后先等这批 program 链接就绪再提交下一批，避免一次把几十条复杂着色器塞给 GPU 进程 ——
 * Edge 的 Graphite/Dawn Metal 在首屏重编译时会被整场景一次性 link 拖成设备丢失 / GPU 看门狗超时。
 */
const defaultMaxMaterialsPerBatch = 4
/** 连续编译同一批小材质的单帧时间片：缓存命中时能快速走完，真正新建 program 时下一轮会自然停在等待分支。 */
const compileSliceBudgetMs = 6

type PrecompileCamera = {
  layers: { test: (other: unknown) => boolean }
}

type PrecompileMaterial = {
  transmission?: number
}

type PrecompileNode = {
  material?: PrecompileMaterial | PrecompileMaterial[]
  layers: { test: (other: unknown) => boolean }
}

type PrecompileScene = {
  traverseVisible: (visit: (node: PrecompileNode) => void) => void
  traverse?: (visit: (node: PrecompileNode) => void) => void
}

type PrecompileProgram = {
  program?: unknown
  isReady: () => boolean
  getUniforms: () => unknown
  getAttributes: () => unknown
}

type PrecompileRenderer = {
  getContext: () => WebGLRenderingContext
  extensions?: { has: (name: string) => boolean }
  compile: (root: unknown, camera: PrecompileCamera, scene?: PrecompileScene) => void
  info: { programs: PrecompileProgram[] }
  getRenderTarget: () => unknown
  getActiveCubeFace: () => number
  getActiveMipmapLevel: () => number
  setRenderTarget: (target: unknown, cubeFace?: number, mipmap?: number) => void
}

type PrecompileRoot = PrecompileScene & {
  traverse?: (visit: (node: PrecompileNode) => void) => void
}

type PrecompileOptions = {
  visibleOnly?: boolean
  pollInterval?: number
  budgetMs?: number
  /** 只编译这些材质所属的节点（供外部模型局部预编译）；为空时编译整个遍历范围。 */
  materials?: Set<unknown> | null
  maxMaterialsPerBatch?: number
  /** `visibleOnly` 时是否按相机 layers 过滤；默认沿用旧行为（过滤）。 */
  respectCameraLayers?: boolean
  /** 每批同步 compile 前后临时切换现场（灯光预编译用）；返回值在批次提交后立即执行，不能跨越 await。 */
  withBatchScope?: () => (() => void) | void
  /** 首屏 / 场景重建的可见预热：预先占住渲染闸门，批次未完成前主渲染先让出，避免按需链接把 GPU 进程一次压垮。 */
  gateRender?: boolean
}

export type BatchedShaderCompileStep = 'compiled' | 'waiting' | 'completed' | 'aborted' | 'invalid'

export interface BatchedShaderCompiler {
  readonly totalBatches: number
  readonly completedBatches: number
  readonly hasTransmission: boolean
  /** 推进一个时间片：每批材质最多同步提交一次 `renderer.compile`，批间等待 program 链接就绪。 */
  step: () => BatchedShaderCompileStep
}

/** 用已有节点构造一个只遍历这批节点的轻量根对象，交给 `renderer.compile(root, camera, targetScene)`。 */
function createBatchRoot(nodes: PrecompileNode[]): PrecompileRoot {
  const visitNodes = (visit: (node: PrecompileNode) => void) => {
    for (const node of nodes) visit(node)
  }
  return { traverse: visitNodes, traverseVisible: visitNodes } as PrecompileRoot
}

function nodeMaterials(node: PrecompileNode): PrecompileMaterial[] {
  const material = node.material
  return Array.isArray(material) ? material : material ? [material] : []
}

interface CollectedCompileBatches {
  batches: PrecompileNode[][]
  hasTransmission: boolean
}

type CompileCollectOptions = Pick<
  PrecompileOptions,
  'visibleOnly' | 'materials' | 'respectCameraLayers' | 'maxMaterialsPerBatch'
>

type BatchedCompilerOptions = CompileCollectOptions & Pick<PrecompileOptions, 'withBatchScope'>

function collectCompileBatches(
  targetScene: PrecompileScene,
  camera: PrecompileCamera,
  options: CompileCollectOptions,
): CollectedCompileBatches {
  const visibleOnly = options.visibleOnly === true,
    materialFilter = options.materials ?? null,
    respectCameraLayers = options.respectCameraLayers ?? visibleOnly,
    maxMaterialsPerBatch = Math.max(1, Math.floor(Number(options.maxMaterialsPerBatch) || defaultMaxMaterialsPerBatch)),
    nodes: PrecompileNode[] = []
  const visit = (node: PrecompileNode) => {
    const materials = nodeMaterials(node)
    if (!materials.length || (materialFilter && !materials.some((material) => materialFilter.has(material)))) return
    nodes.push(node)
  }
  if (visibleOnly) {
    targetScene.traverseVisible((visibleNode) => {
      if (!respectCameraLayers || visibleNode.layers.test(camera.layers)) visit(visibleNode)
    })
  } else if (typeof targetScene.traverse === 'function') targetScene.traverse(visit)
  else targetScene.traverseVisible(visit)

  const batches: PrecompileNode[][] = []
  let currentNodes: PrecompileNode[] = [],
    currentMaterials = new Set<PrecompileMaterial>()
  for (const node of nodes) {
    const materials = nodeMaterials(node)
    let addedMaterials = 0
    for (const material of materials) if (!currentMaterials.has(material)) addedMaterials += 1
    if (currentNodes.length && currentMaterials.size + addedMaterials > maxMaterialsPerBatch) {
      batches.push(currentNodes)
      currentNodes = []
      currentMaterials = new Set()
    }
    currentNodes.push(node)
    for (const material of materials) currentMaterials.add(material)
  }
  if (currentNodes.length) batches.push(currentNodes)

  let hasTransmission = false
  for (const node of nodes) {
    if (!hasTransmission && nodeMaterials(node).some((material) => Number(material?.transmission) > 0))
      hasTransmission = true
  }
  return { batches, hasTransmission }
}

/**
 * 可增量推进的批处理编译器。调用方按自己的节奏反复调用 `step()`：
 * - 上一批 program 还在链接时返回 `waiting`（把 GPU 时间让给渲染）；
 * - 就绪后提交下一批材质；全部就绪返回 `completed`。
 */
export function createBatchedShaderCompiler(
  targetRenderer: PrecompileRenderer,
  targetScene: PrecompileScene,
  camera: PrecompileCamera,
  options: BatchedCompilerOptions = {},
): BatchedShaderCompiler {
  const webglApi = targetRenderer.getContext(),
    { batches, hasTransmission } = collectCompileBatches(targetScene, camera, options),
    withBatchScope = options.withBatchScope
  let nextBatchIndex = 0,
    pendingPrograms: PrecompileProgram[] = [],
    finished = false

  const inspectPendingPrograms = (): 'ready' | 'waiting' | 'invalid' => {
    if (!pendingPrograms.length) return 'ready'
    const liveProgramSet = new Set(targetRenderer.info.programs)
    for (const pendingProgram of pendingPrograms) {
      if (
        !liveProgramSet.has(pendingProgram) ||
        !pendingProgram.program ||
        !webglApi.isProgram(pendingProgram.program as WebGLProgram)
      )
        return 'invalid'
      if (!pendingProgram.isReady()) return 'waiting'
    }
    return 'ready'
  }

  return {
    get totalBatches() {
      return batches.length
    },
    get completedBatches() {
      return nextBatchIndex
    },
    get hasTransmission() {
      return hasTransmission
    },
    step() {
      if (finished) return 'completed'
      if (targetRenderer.getContext() !== webglApi || webglApi.isContextLost()) {
        finished = true
        return 'aborted'
      }
      const pendingState = inspectPendingPrograms()
      if (pendingState === 'waiting') return 'waiting'
      if (pendingState === 'invalid') {
        finished = true
        return 'invalid'
      }
      if (nextBatchIndex >= batches.length) {
        finished = true
        return 'completed'
      }
      const restoreBatchScope = withBatchScope?.()
      try {
        targetRenderer.compile(createBatchRoot(batches[nextBatchIndex++]), camera, targetScene)
      } finally {
        restoreBatchScope?.()
      }
      pendingPrograms = [...targetRenderer.info.programs]
      return 'compiled'
    },
  }
}

function waitForNextTask(delayMs: number) {
  return new Promise<void>((resolveWait) => {
    globalThis.setTimeout(resolveWait, delayMs)
  })
}

/** 串行化所有整场景着色器预热：避免外部模型预编译、灯光预编译、idle 补全同时把大批 program 灌进 GPU。 */
let shaderCompileQueueTail: Promise<void> = Promise.resolve()

function enqueueShaderCompile<T>(task: () => Promise<T>): Promise<T> {
  const runTask = shaderCompileQueueTail.then(task, task)
  shaderCompileQueueTail = runTask.then(
    () => {},
    () => {},
  )
  return runTask
}

type RenderWarmupGate = {
  pendingCount: number
  waiters: Set<() => void>
}

const renderWarmupGates = new WeakMap<object, RenderWarmupGate>()

function beginRenderWarmupGate(targetRenderer: PrecompileRenderer) {
  let gate = renderWarmupGates.get(targetRenderer)
  if (!gate) {
    gate = {
      pendingCount: 0,
      waiters: new Set(),
    }
    renderWarmupGates.set(targetRenderer, gate)
  }
  gate.pendingCount += 1
  return () => {
    const currentGate = renderWarmupGates.get(targetRenderer)
    if (!currentGate) return
    currentGate.pendingCount = Math.max(0, currentGate.pendingCount - 1)
    if (currentGate.pendingCount > 0) return
    for (const resolveWaiter of currentGate.waiters) resolveWaiter()
    currentGate.waiters.clear()
  }
}

/** 是否还有带渲染闸门的可见预热在排队 / 编译（首帧与重建期间据此暂缓主渲染）。 */
export function hasPendingVisibleShaderWarmup(targetRenderer: unknown): boolean {
  if (!targetRenderer || typeof targetRenderer !== 'object') return false
  const gate = renderWarmupGates.get(targetRenderer)
  return !!gate && gate.pendingCount > 0
}

/** 等可见预热全部结束（或没有闸门任务时立即完成）。 */
export function whenVisibleShaderWarmupSettled(targetRenderer: unknown): Promise<void> {
  if (!targetRenderer || typeof targetRenderer !== 'object') return Promise.resolve()
  const gate = renderWarmupGates.get(targetRenderer)
  if (!gate || gate.pendingCount <= 0) return Promise.resolve()
  return new Promise<void>((resolveWaiter) => {
    gate.waiters.add(resolveWaiter)
  })
}

function createVisiblePrecompileRoot(
  targetScene: PrecompileScene,
  camera: PrecompileCamera,
  respectCameraLayers: boolean,
): PrecompileRoot {
  const visibleNodes: PrecompileNode[] = []
  targetScene.traverseVisible((visibleNode) => {
    if (!respectCameraLayers || visibleNode.layers.test(camera.layers)) visibleNodes.push(visibleNode)
  })
  return createBatchRoot(visibleNodes)
}

function warmProgramInterfaces(
  targetRenderer: PrecompileRenderer,
  webglApi: WebGLRenderingContext,
  programs: PrecompileProgram[],
): boolean {
  const isLiveProgram = (candidateProgram: PrecompileProgram) => {
    const liveProgramSet = new Set(targetRenderer.info.programs)
    return (
      liveProgramSet.has(candidateProgram) &&
      !!candidateProgram.program &&
      webglApi.isProgram(candidateProgram.program as WebGLProgram)
    )
  }
  for (const trackedProgram of programs) {
    if (!isLiveProgram(trackedProgram)) return false
    trackedProgram.getUniforms()
    if (!isLiveProgram(trackedProgram)) return false
    trackedProgram.getAttributes()
  }
  return true
}

export function precompileShaderPrograms(
  targetRenderer: PrecompileRenderer,
  targetScene: PrecompileScene,
  precompileShaderProgramsTargetCamera: PrecompileCamera,
  shouldContinueCompile: () => boolean,
  {
    visibleOnly: shouldCompileVisibleOnly = false,
    pollInterval: pollIntervalMs = 32,
    budgetMs: compileBudgetMs = lightPrecompileBudgetMs,
    materials = null,
    maxMaterialsPerBatch = defaultMaxMaterialsPerBatch,
    respectCameraLayers,
    withBatchScope,
    gateRender = false,
  }: PrecompileOptions = {},
): Promise<boolean> {
  const releaseRenderWarmupGate = gateRender ? beginRenderWarmupGate(targetRenderer) : null
  const compileTask = enqueueShaderCompile(async () => {
    const webglApi = targetRenderer.getContext()
    if (
      !shouldContinueCompile() ||
      webglApi.isContextLost() ||
      targetRenderer.extensions?.has('KHR_parallel_shader_compile') === false
    )
      return false
    const compileOptions: CompileCollectOptions = {
        visibleOnly: shouldCompileVisibleOnly,
        materials,
        maxMaterialsPerBatch,
        respectCameraLayers,
      },
      compiler = createBatchedShaderCompiler(targetRenderer, targetScene, precompileShaderProgramsTargetCamera, {
        ...compileOptions,
        withBatchScope,
      }),
      compileDeadlineMs = performance.now() + compileBudgetMs
    for (;;) {
      if (!shouldContinueCompile() || targetRenderer.getContext() !== webglApi || webglApi.isContextLost()) return false
      const sliceStartedMs = performance.now()
      let stepResult: BatchedShaderCompileStep
      for (;;) {
        stepResult = compiler.step()
        if (stepResult !== 'compiled' || performance.now() - sliceStartedMs >= compileSliceBudgetMs) break
      }
      if (stepResult === 'completed') break
      if (stepResult === 'aborted' || stepResult === 'invalid') return false
      if (performance.now() >= compileDeadlineMs) return false
      await waitForNextTask(stepResult === 'waiting' ? pollIntervalMs : 0)
    }
    if (compiler.hasTransmission) {
      const precompileRoot: PrecompileRoot = shouldCompileVisibleOnly
          ? createVisiblePrecompileRoot(
              targetScene,
              precompileShaderProgramsTargetCamera,
              respectCameraLayers ?? shouldCompileVisibleOnly,
            )
          : (targetScene as PrecompileRoot),
        renderTarget = targetRenderer.getRenderTarget(),
        activeCubeFace = targetRenderer.getActiveCubeFace(),
        activeMipmapLevel = targetRenderer.getActiveMipmapLevel(),
        transmissionTarget = new threeModuleMin.WebGLRenderTarget(1, 1)
      try {
        targetRenderer.setRenderTarget(transmissionTarget)
        targetRenderer.compile(precompileRoot, precompileShaderProgramsTargetCamera, targetScene)
      } finally {
        targetRenderer.setRenderTarget(renderTarget, activeCubeFace, activeMipmapLevel)
        transmissionTarget.dispose()
      }
    }
    const trackedPrograms = [...targetRenderer.info.programs]
    for (let programIndex = 0; programIndex < trackedPrograms.length; programIndex += 8) {
      if (!shouldContinueCompile() || webglApi.isContextLost()) return false
      if (!warmProgramInterfaces(targetRenderer, webglApi, trackedPrograms.slice(programIndex, programIndex + 8)))
        return false
      if (programIndex + 8 < trackedPrograms.length) await waitForNextTask(0)
    }
    return true
  })
  return releaseRenderWarmupGate ? compileTask.finally(releaseRenderWarmupGate) : compileTask
}

/** 首帧之后在空闲时补全非可见 shader（不阻塞 iframeReady / 首绘）。失败静默：按需编译仍正确。 */
export function scheduleIdleShaderPrecompileFill(
  targetRenderer: PrecompileRenderer,
  targetScene: PrecompileScene,
  targetCamera: PrecompileCamera,
  shouldContinueCompile: () => boolean,
) {
  if (typeof window === 'undefined' || !targetRenderer || !targetScene || !targetCamera) return
  const runFill = () => {
    if (!shouldContinueCompile()) return
    precompileShaderPrograms(targetRenderer, targetScene, targetCamera, shouldContinueCompile, {
      visibleOnly: false,
      pollInterval: 48,
      budgetMs: lightPrecompileBudgetMs,
    }).catch(() => {
      /* idle 补全失败不影响渲染正确性 */
    })
  }
  const idleWindow = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
  }
  if (typeof idleWindow.requestIdleCallback === 'function') {
    idleWindow.requestIdleCallback(runFill, { timeout: 2500 })
  } else {
    window.setTimeout(runFill, 120)
  }
}
