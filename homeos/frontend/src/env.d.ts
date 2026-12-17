/**
 * 全局环境类型声明（主应用唯一的 `.d.ts` 环境入口）。
 *
 * ## 为什么只有一份
 *
 * 这里原本是 `src/env.d.ts` 与 `src/studio/vite-env.d.ts` 两份，两者都被
 * `tsconfig.json` 的 `include`（`src/**\/*.d.ts` + `src/env.d.ts`）纳入，
 * 且**都**声明了 `declare module '*.vue'`、**都**写了 `/// <reference types="vite/client" />`、
 * 还**都**扩展了 `Navigator.deviceMemory`。重复声明因为 `skipLibCheck: true` 而不报错，
 * 实际生效的是「先加载的那份」—— 改一处不生效、又查不出原因，是典型的静默陷阱。
 * 现在合并为一处，`studio/` 下不再保留 `.d.ts`。
 */

/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}

/* ------------------------------------------------------------------ *
 * 主应用：Prioritized Task Scheduling API
 * ------------------------------------------------------------------ */

/**
 * Prioritized Task Scheduling API（浏览器实验性 API）。
 * TS 标准 DOM lib 尚未收录，先按实际用到的 yield() 补齐。
 * 挂在 globalThis 上，浏览器里等同于 window.scheduler。
 */
interface Scheduler {
  /** 让出主线程给浏览器处理其他工作后恢复。 */
  yield(): Promise<void>
  /** 提交一个带优先级的任务（暂未用到，留空）。 */
  // postTask?(callback: () => void, options?: { priority?: Priority }): Task
}

/* ------------------------------------------------------------------ *
 * 主应用：Window 注入
 * ------------------------------------------------------------------ */

interface Window {
  /** HomeOS 暴露的最小 Vue 运行时 API 集合，供 CustomHtmlWidget 动态编译使用 */
  __homeos_vue__?: Record<string, unknown>
  /** Web Speech API 语音识别构造器（标准属性） */
  SpeechRecognition?: new () => SpeechRecognition
  /** Web Speech API 语音识别构造器（WebKit 前缀，Safari/旧 Chrome 兼容） */
  webkitSpeechRecognition?: new () => SpeechRecognition
  /** Prioritized Task Scheduling API，用于主线程让出与任务优先级调度。 */
  scheduler?: Scheduler
}

/* ------------------------------------------------------------------ *
 * 主应用：Web Speech API
 * ------------------------------------------------------------------ */

/**
 * Web Speech API 语音识别实例接口
 * 用于语音控制部件，将用户语音指令转为文本以触发设备操作
 */
interface SpeechRecognition extends EventTarget {
  /** 识别语言，BCP-47 格式（如 zh-CN） */
  lang: string
  /** 是否持续识别（true）或单次识别后停止（false） */
  continuous: boolean
  /** 是否返回中间识别结果 */
  interimResults: boolean
  /** 识别结果回调 */
  onresult: ((ev: SpeechRecognitionEvent) => void) | null
  /** 识别错误回调 */
  onerror: ((ev: Event) => void) | null
  /** 识别结束回调 */
  onend: (() => void) | null
  /** 开始语音识别 */
  start(): void
  /** 停止语音识别 */
  stop(): void
}

/** 语音识别结果列表，支持索引与 length 访问 */
interface SpeechRecognitionResultList {
  readonly length: number
  item(index: number): SpeechRecognitionResult
  [index: number]: SpeechRecognitionResult
}

/** 单次识别结果，可能包含多个候选项 */
interface SpeechRecognitionResult {
  readonly length: number
  /** 是否为最终结果（true 表示识别已稳定） */
  readonly isFinal: boolean
  item(index: number): SpeechRecognitionAlternative
  [index: number]: SpeechRecognitionAlternative
}

/** 识别候选项，包含转写文本与置信度 */
interface SpeechRecognitionAlternative {
  /** 转写后的文本 */
  readonly transcript: string
  /** 置信度，0-1 之间 */
  readonly confidence: number
}

/** 语音识别结果事件 */
interface SpeechRecognitionEvent extends Event {
  /** 本次识别的所有结果 */
  results: SpeechRecognitionResultList
}

/* ------------------------------------------------------------------ *
 * 主应用：Navigator / Performance 扩展（浏览器实验性 API）
 * ------------------------------------------------------------------ */

/**
 * Navigator 接口扩展（浏览器实验性 API）
 * 用于设备性能探测与网络状况感知，驱动智能性能模式决策
 */
interface Navigator {
  /** 设备内存大小（GB），Chrome 实验性属性，用于性能分级 */
  deviceMemory?: number
  /** 网络连接信息（effectiveType/downtime/rtt/saveData），用于自适应降级 */
  connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean }
  /** 电池状态 Promise，用于低电量时降低刷新率 */
  getBattery?: () => Promise<{ level: number; charging: boolean }>
}

/** Performance 接口扩展，暴露 JS 堆内存信息用于内存压力监测 */
interface Performance {
  memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number }
}

/* ------------------------------------------------------------------ *
 * Studio：日志桥与展示页启动/预热钩子
 * ------------------------------------------------------------------ */

/** 全局日志桥接对象（由 client-log / global-log 系列注入）。 */
interface HomeOSLog {
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
  debug?: (...args: unknown[]) => void
  linkError?: (error: Error, response?: Response | null) => Error
  /** display 启动时写入上下文（项目 id 等）。 */
  setContext?: (context: { [key: string]: unknown }) => void
  report?: (level: string, category?: string, message?: string, details?: unknown) => void
  [key: string]: unknown
}

interface HomeOSDisplayBoot {
  mark?: (phase: string) => void
  done?: () => void
  fail?: (reason?: unknown) => void
  /** 拿到项目草稿后交给渲染器。 */
  setDocument?: (document: unknown) => void
  /** 首屏渲染完成。 */
  ready?: (rootElement: HTMLElement) => void
  /**
   * 收起启动 splash 并放行外壳（不改写 splash 文案）。
   * 供「总览尚无仪表盘」等空状态使用：提示文案要求用户去「设置 → 布局」，
   * 必须让 MainLayout 的导航可见可点，不能被整屏 splash 挡住。
   */
  reveal?: () => void
  [key: string]: unknown
}

/** display 首屏预热请求：按路径取走已发起的请求，避免重复请求。 */
interface HomeOSDisplayStartup {
  take?: (requestPath: string) =>
    | {
        controller?: AbortController
        result: Promise<{ response: Response; payload: any }>
      }
    | null
    | undefined
}

interface Window {
  HomeOSLog?: HomeOSLog
  HomeOSDisplayBoot?: HomeOSDisplayBoot
  HomeOSDisplayStartup?: HomeOSDisplayStartup
  /** 外模型是否走延后加载（studio-app 置位，外模型管理器读取）。 */
  externalModelLoadsDeferred?: boolean
  /** 正在释放延后加载的模型：避免同一帧又被排回队列。 */
  __homeosReleasingDeferredModels?: boolean
  /** 把某个外模型类型排进延后加载队列。 */
  __homeosDeferExternalModel?: (modelTypeName: string) => void
  /** 导出家具 JSON 的桥接钩子（由 bridge 侧注入）。 */
  __homeosExportFurnitureJson?: (exportType: string, presets: any) => any
  [key: string]: unknown
}

/** User-Agent Client Hints（UA-CH）还没有进入 TS 的 lib.dom，renderer 用 navigator.userAgentData.platform 判平台，这里按实际用到的字段补齐。 */
interface Navigator {
  standalone?: boolean
  userAgentData?: {
    platform?: string
    mobile?: boolean
    brands?: { brand: string; version: string }[]
  }
}

declare const HomeOSLog: HomeOSLog | undefined
declare const HomeOSDisplayBoot: HomeOSDisplayBoot | undefined
