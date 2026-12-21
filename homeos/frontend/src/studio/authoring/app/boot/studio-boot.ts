/** 引导序列（原 `studio-app.ts` 里的顶层 `startupStudio()`）：建渲染器 → 拉草稿 → 净化文档 → 应用草稿 → 按嵌入与否挂载舞台 / 打开导出面板，失败时按嵌入契约向宿主报错。它是**编排**，不是实现：15 个外部依赖全部按 deps 显式传入，其中 `stageLoadTiming` 是文件顶层的计时器单例（必须与宿主共用同一个实例，新建一个会把耗时算丢）。 */

import {
  createDashboardFonts,
  reportDashboardFontError,
  type DashboardFontsController,
} from '@/studio/shared/dashboard-fonts'
import { onPermanentPageHide } from '@/studio/runtime/core/page-disposal'
import { prepareSceneDocument } from '../cache'
import { getStageStartup } from '../stage-startup'
import { describeStageFailure } from '@/studio/shared/util/stage-failure-message'
import { writeStudioPanelRatios } from '@/studio/shared/panel-ratios'
import { STUDIO_COMPAT_NOTICE, studioCompatModeSource } from '../../render/gpu-compat'
import { nextAnimationFrame } from '@/studio/shared/viewport-transition'
import {
  studioStartupActive,
  studioStartupFail,
  studioStartupPhase,
  studioStartupReady,
  studioStartupWait,
} from '@/core/ui/studio-startup'

/** 引导序列需要的外部状态：入口判定 / 取数 / 渲染器与舞台挂载 / 状态提示 / 嵌入契约。 */
interface StudioBootDeps {
  /** 启动生命周期信号：teardown / 路由切换时 abort，所有 await 检查点立即退出。 */
  signal?: AbortSignal
  isStudioEntry: boolean
  isEmbeddedStage: boolean
  isAutoDiagramEmbed: boolean
  autoDiagramComponentId: any
  projectNameElement: any
  stageLoadTiming: (label: string) => void
  showSaveState: (text: string, state: string) => void
  showToast: (text: string, state: string) => void
  fetchStudioApi: (path: string, options: any, response: any) => Promise<any>
  createStudioRenderer: () => void
  resizePlanStage: () => void
  applyLoadedDraft: (payload: any, sceneDocument: any) => Promise<any>
  runStudioRenderLoop: () => any
  openExportPanel: () => void
  normalizeDocument: (rawDocument: any) => any
}

/** `/3d-studio?fontChinese=…` 打开时的仪表盘字体；SPA 内离开户型图时由 `disposeStudioFonts` 撤掉。 */
let studioFonts: DashboardFontsController | null = null

/** 编辑器「户型图绘制」带上当前仪表盘字体：独立户型图只写 `--hb-dashboard-font` 供 canvas 名牌 / 标注使用，不改编辑界面字体；自动导图嵌入页整页跟随。 */
async function applyStudioFontsFromQuery(applyToDom: boolean, signal?: AbortSignal) {
  const searchParams = new URLSearchParams(window.location.search)
  if (!searchParams.has('fontChinese')) return
  disposeStudioFonts()
  const controller = createDashboardFonts(document.documentElement, {
    applyToDom,
    onError: reportDashboardFontError('studio-fonts'),
  })
  studioFonts = controller
  await controller.apply({
    chinese: searchParams.get('fontChinese') || 'device',
    latin: searchParams.get('fontLatin') || 'device',
  })
  if (signal?.aborted) {
    if (studioFonts === controller) disposeStudioFonts()
    else controller.dispose()
  }
}

/** 走 stage 预热时字体已随草稿并行加载；否则（独立户型图 / 自动导图）在这里按查询串加载。 */
function waitForStudioFonts(applyToDom: boolean, signal?: AbortSignal) {
  const startup = getStageStartup()
  return startup ? startup.fontReady : applyStudioFontsFromQuery(applyToDom, signal)
}

export function disposeStudioFonts() {
  studioFonts?.dispose()
  studioFonts = null
}

if (typeof window !== 'undefined') onPermanentPageHide(window, disposeStudioFonts)

/** 兼容模式是**自动**触发的（近期反复出现 GPU 故障），必须让用户知道画质为什么变低、以及怎么退出 —— 否则「怎么突然糊了」会被当成又一个 bug。抽出成函数是为了不让 `startupStudio` 继续堆叠阶段细节。 */
function announceStudioCompatMode(deps: StudioBootDeps): void {
  const source = studioCompatModeSource()
  if (!source) return
  deps.showToast(STUDIO_COMPAT_NOTICE, 'warning')
  window.HomeOSLog?.warn?.(STUDIO_COMPAT_NOTICE, {
    phase: 'studio-gpu-compat',
    source,
  })
}

export async function startupStudio(deps: StudioBootDeps) {
  if (!deps.isStudioEntry) {
    deps.showSaveState('地址无效', 'error')
    return
  }
  const signal = deps.signal
  /** 每个 await 之后检查生命周期：teardown 后立即退出，不再改 DOM / 挂舞台 / 弹失败提示。 */
  const ensureActive = () => {
    if (signal?.aborted) throw new DOMException('Studio 启动已取消', 'AbortError')
  }
  // 首屏遮罩（`/static/scripts/studio-loading.js`）是否在管这一屏。为 false 时下面所有阶段调用都是 no-op —— 嵌入态 / 自动导图 / 直接 vite dev 都没有遮罩。
  const overlayActive = studioStartupActive()
  const startupState = getStageStartup()
  try {
    ensureActive()
    // 阶段①：先把「正在准备户型模型…」这一帧真正画出来，再开始初始化渲染器与等组件 chunk。少了这一帧等待，浏览器会一口气把主线程占满，用户看到的永远是初始文案。
    if (overlayActive) {
      studioStartupPhase('正在准备户型模型…')
      await studioStartupWait(new Promise(requestAnimationFrame))
      ensureActive()
    }
    // 组件族由空闲分片预取（见 app-boot 的 prefetchRegistryComponentsIdle）：不再阻塞启动等待全量注册表；当前文档所需族由渲染路径精确加载。
    deps.createStudioRenderer()
    deps.stageLoadTiming('renderer-created')
    deps.resizePlanStage()
    announceStudioCompatMode(deps)
    // 阶段②：渲染器就位，接下来是一次草稿往返 —— 这时说「读取户型」才是用户真正在等的事。
    studioStartupPhase('正在读取户型…')
    const draftRequest = deps.fetchStudioApi(startupState?.path || '/studio3d', {}, startupState?.response)
    // 草稿请求与遮罩共用中止信号：用户点重试 / 关页面时不再白等一次往返。
    const startupDraft = await (overlayActive ? studioStartupWait(draftRequest) : draftRequest)
    ensureActive()
    // 首帧面板比例缓存：记下**服务端草稿里的原值**（未经布局夹紧），下次进入绘制台先按它排布，避免「先按 CSS 兜底画一帧、再跳到用户宽度」的列宽跳变。必须用原始 payload 而不是净化后的文档：后者会被引擎的夹紧写回，重复进入时会带上一次错误测量的结果。
    const draftSceneRecord = startupDraft?.scene
    const draftFloorRecord = Array.isArray(draftSceneRecord?.floors)
      ? draftSceneRecord.floors.find((floor: any) => floor?.id === draftSceneRecord.activeFloorId) ||
        draftSceneRecord.floors[0]
      : null
    const draftViewSettings = draftFloorRecord?.scene?.settings
    if (draftViewSettings && typeof draftViewSettings === 'object') {
      writeStudioPanelRatios({
        detailsPanelWidthRatio: draftViewSettings.detailsPanelWidthRatio,
        previewPanelRatio: draftViewSettings.previewPanelRatio,
      })
    }
    deps.projectNameElement.textContent = '户型图绘制'
    deps.stageLoadTiming('draft-fetched')
    document.title = '户型图绘制'
    let sceneDocument: any = null
    if (startupState) {
      const { cache: startupCache, key: startupKey } = startupState,
        preparedDocument = prepareSceneDocument(startupDraft, startupCache.peek(startupKey), deps.normalizeDocument)
      sceneDocument = preparedDocument.document
      deps.stageLoadTiming(preparedDocument.reused ? 'scene-preparation-reused' : 'scene-preparation-built')
      preparedDocument.reused || startupCache.schedule(startupKey, startupDraft, sceneDocument)
    }
    await waitForStudioFonts(deps.isAutoDiagramEmbed, signal)
    ensureActive()
    // 阶段③：整篇草稿落进文档模型后，真正的建场景在下一帧的 rAF 里跑（requestSceneRebuild）。文案在这里换成「构建」，用户才不会以为还卡在网络请求上。
    studioStartupPhase('正在构建户型…')
    ensureActive()
    const draftApplied = await deps.applyLoadedDraft(startupDraft, sceneDocument)
    ensureActive()
    deps.stageLoadTiming('draft-loaded')
    if (deps.isEmbeddedStage) {
      const module = await startupState!.module
      ensureActive()
      // 后台标签页里 rAF 不触发；用带超时兜底的等帧，避免连 ready 都发不出去。
      await nextAnimationFrame()
      ensureActive()
      module.mountStage(deps.runStudioRenderLoop())
      deps.stageLoadTiming('stage-mounted')
      return
    }
    void draftApplied
    deps.showSaveState('已自动保存', 'saved')
    if (deps.autoDiagramComponentId) {
      if (deps.isAutoDiagramEmbed) deps.openExportPanel()
      else
        window.setTimeout(() => {
          if (!signal?.aborted) deps.openExportPanel()
        }, 180)
    }
    // 阶段④：等建场景那一帧落地再撤遮罩。这里等的两帧不是凑数——第一帧跑 rebuild，第二帧才有真实画面；提前撤掉会让用户看见一帧空壳。
    if (overlayActive) {
      studioStartupPhase('正在准备预览画面…')
      await studioStartupWait(new Promise(requestAnimationFrame))
      ensureActive()
      await studioStartupWait(new Promise(requestAnimationFrame))
      ensureActive()
      studioStartupReady()
    }
  } catch (startupError: any) {
    // teardown / 路由切换导致的中止不是失败：静默退出，不弹遮罩错误也不向宿主报错。
    if (signal?.aborted || (startupError && startupError.name === 'AbortError')) return
    // 失败优先交给遮罩：它负责「暂时无法打开 + 原因 + 重新加载」，比擦肩而过的 toast 有用得多。文案走 `describeStageFailure`：模块 import 失败时原始 message 是浏览器英文，见该模块说明。
    const friendlyFailure = describeStageFailure(startupError) || '无法载入 3D 户型。'
    studioStartupFail(friendlyFailure)
    if (deps.isEmbeddedStage) {
      window.parent.postMessage(
        { channel: 'hb-i3d-v1', type: 'error', message: friendlyFailure },
        window.location.origin,
      )
    }
    deps.showSaveState('载入失败', 'error')
    deps.showToast(friendlyFailure, 'error')
  }
}
