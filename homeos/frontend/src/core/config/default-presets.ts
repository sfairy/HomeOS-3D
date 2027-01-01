/** 前端公开配置的代码兜底默认预设（纯常量，无运行期依赖）。 */

/** 智能管家快捷指令：短标签 + 完整指令 + 读屏说明 */
interface AgentQuickPromptPreset {
  label: string
  prompt: string
  hint: string
}

/** 面板底部展示的默认快捷指令，顺序即从左到右、从上到下的展示顺序 */
export const AGENT_QUICK_PROMPTS: readonly AgentQuickPromptPreset[] = [
  { label: '全关所有灯', prompt: '把家里所有开着的灯都关掉', hint: '灯光：一键关闭全屋照明' },
  { label: '空调调到25度', prompt: '把客厅空调调到25度', hint: '温控：设定客厅空调温度' },
  { label: '窗帘开一半', prompt: '把客厅窗帘打开一半', hint: '窗帘：按比例开合' },
  { label: '开启睡眠模式', prompt: '切换到睡眠模式', hint: '家庭模式：一键切换全屋场景' },
  { label: '家里什么状态', prompt: '家里现在什么状态', hint: '全屋感知：灯、温湿度、安防概览' },
  { label: '今天耗电多少', prompt: '今天用了多少电', hint: '能耗：今日用电统计' },
] as const

/** 屏保默认配置（与配置文件合并使用） */
export const SS_DEFAULTS = {
  style: 'classic',
  palette: 'dusk',
  motion: true,
  scene: 'city',
  scale: 1.35,
  defaultMode: 'random',
  enableWeatherMode: false,
  instantEnter: true,
  instantLeave: true,
  brightness: 1,
  showBrand: true,
  showSeconds: true,
  showGregorianDate: true,
  showLunar: true,
  showWeatherIcon: true,
  showWeatherDesc: true,
  showWeatherStats: true,
  showWeatherMeta: true,
  timeSizeVw: 24,
  sepSizeVw: 17,
  secSizeVw: 7,
  metaSizeVw: 3,
  subMetaSizeVw: 2,
  brandSizePx: 22,
  weatherTempSizeVw: 22,
  weatherIconSizeVw: 10,
  weatherStatsSizePx: 15,
  brandTopVh: 5,
  contentShiftVh: 0,
} as const

export type ScreensaverDefaults = typeof SS_DEFAULTS
