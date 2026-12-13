/** 设置页侧边栏导航结构与文案映射 */
const NAV_GROUP_LABELS: Record<string, string> = {
  connect: '入门与连接',
  home: '家居配置',
  display: '界面与体验',
  automate: '自动化与安防',
  interact: '感知交互',
  system: '系统与账户',
}

const TAB_LABELS: Record<string, string> = {
  alerts: '告警规则',
  bindings: '集成绑定',
  rooms: '房间配置',
  'device-profiles': '设备画像',
  connection: 'HA 连接',
  'automation-drafts': '自动化草案',
  media: '媒体与入库',
  network: '网络信息',
  'smart-charge': '智能充放电',
  'life-accounts': '生活账户',
  diagnostics: '运维诊断',
  floating: '浮动组件',
  favorites: '常用设备库',
  embeds: '内嵌网页管理',
  general: '基础设置',
  layout: '仪表板编辑',
  'home-mode': '家庭模式',
  params: '高级参数',
  profiles: '方案与备份',
  'security-modes': '安防场景',
  'setup-wizard': '首装向导',
  voice: '语音中心',
  agent: '智能管家',
  widgets: '面板部件',
  family: '家庭状态',
  retention: '数据保留',
  devices: '绑定清理',
  license: '授权状态',
  access: '访问控制',
}

const PAGE_TITLE_LABELS: Record<string, string> = {
  ...TAB_LABELS,
  embeds: '内嵌网页管理',
  favorites: '常用设备库',
  floating: '浮动组件 管理',
  params: '高级运行参数',
  widgets: '面板部件管理',
  devices: '绑定清理',
}

const PAGE_DESC_LABELS: Record<string, string> = {
  alerts: '应用内通知、语音播报、地震预警与免打扰',
  bindings: '天气、摄像与安防实体映射',
  rooms: '全屋房间目录与应用范围',
  'device-profiles': '媒体 / 空调的类型确认、别名与房间默认播放设备',
  connection: 'Home Assistant 服务地址（HA 自己的内网 / 外网地址）、令牌与实体同步',
  devices: '清理 HA 中已消失、但仍被布局 / 房间 / 统计 / HA 配置 / 告警引用的实体',
  diagnostics: '系统健康、HA 连接与诊断导出',
  embeds: '在顶部导航嵌入外部网页',
  favorites: '常用设备写入布局，供总览快捷弹窗',
  floating: '浮动层：芯片与安防/环境/门锁等中心面板',
  general: '站点品牌、导航标签、底部信息栏、大屏背景与显示缩放',
  layout: '仪表盘编辑器与 3D 户型图绘制入口（总览为只读展示）',
  'smart-charge': '按电量自动开关充电器；屏保时开关关→开可亮屏',
  'life-accounts': '电力、燃气、水务与运营商账户绑定',
  'home-mode': '全屋模式、动作序列与自动触发',
  params: '运行阈值与集成配置',
  profiles: '多终端显示方案与备份还原',
  'security-modes': '布防 / 撤防 / 紧急求助联动序列',
  'setup-wizard': '连接 HA → 安防 → 能源 → 环境 → 户型/收藏 → 启用学习期',
  voice: '播报输出、语音交互与命令映射',
  agent: '自然语言家居控制与多轮对话',
  widgets: '右侧面板微件的添加、排序与配置',
  family: '家庭模式、勿扰、通知与儿童模式',
  license: '本机授权状态、租约与权益清单，含重连 / 重激活 / 诊断',
  access: '大屏入口设置锁：启用开关与 4–6 位访问 PIN',
  'automation-drafts': 'Agent 生成的自动化预览草案：冲突、盲区与过期倒计时',
  media: 'Music Assistant 点歌、播放器与 MoviePilot 入库通知',
  network: '本机内网 / 公网地址、端口与升级指引',
}

/** DEFAULT_TAB：常量，取值语义见定义处。 */
export const DEFAULT_TAB = 'setup-wizard'

/**
 * 设置 Tab → 所需功能码。
 *
 * 只登记**与某个增量模块一一对应**的 Tab。刻意不登记的是聚合型 Tab（``alerts`` 一个面板里
 * 同时编排通知、语音播报与地震预警），按单个码收起会把其它已购模块的配置一起藏掉，
 * 这类面板的可用性交由后端路由门禁兜底。
 */
const TAB_FEATURES: Record<string, string> = {
  voice: 'module.voice',
  agent: 'module.agent',
  media: 'module.media',
  'device-profiles': 'module.agent',
  'automation-drafts': 'module.agent',
  'home-mode': 'module.home_mode',
  'security-modes': 'module.security',
  'life-accounts': 'module.energy',
  'smart-charge': 'module.energy',
}

/**
 * 判定 Tab 是否被授权放行（仅界面显隐）。
 *
 * 与路由 ``isLicenseFeatureGranted`` 对齐：明细未加载时对**已登记门禁的 Tab** fail-closed，
 * 避免侧栏「看得见」、直链却被挡；未登记 Tab（含聚合 alerts）仍放行，由后端 403 兜底。
 *
 * @param tabId Tab id
 * @param featureAccess 功能码明细
 * @param featuresLoaded 是否已拿到过明细；缺省时用 ``featureAccess`` 是否传入推断
 */
export function isTabFeatureGranted(tabId: string, featureAccess?: Record<string, boolean>, featuresLoaded?: boolean) {
  const code = TAB_FEATURES[tabId]
  if (!code) return true
  const loaded = featuresLoaded ?? featureAccess != null
  if (!loaded || featureAccess == null) return false
  return featureAccess[code] !== false
}

/** NAV_STRUCTURE：常量集合，成员语义见定义处。 */
export const NAV_STRUCTURE = [
  { id: 'connect', tabs: ['setup-wizard', 'connection', 'bindings', 'devices'] },
  { id: 'home', tabs: ['rooms', 'device-profiles', 'life-accounts', 'smart-charge', 'favorites'] },
  { id: 'display', tabs: ['general', 'layout', 'widgets', 'floating', 'embeds'] },
  { id: 'automate', tabs: ['home-mode', 'security-modes', 'automation-drafts'] },
  { id: 'interact', tabs: ['voice', 'agent', 'alerts', 'media'] },
  {
    id: 'system',
    tabs: ['family', 'access', 'profiles', 'license', 'retention', 'diagnostics', 'network', 'params'],
  },
]

const ALL_TAB_IDS = new Set(NAV_STRUCTURE.flatMap((g) => g.tabs))

/** 使用面板内独立保存，不受侧边栏「保存全部」影响 */
export const INDEPENDENT_SAVE_TABS = new Set([
  'params',
  'voice',
  'agent',
  'rooms',
  'bindings',
  'connection',
  'alerts',
  'security-modes',
  'smart-charge',
  'life-accounts',
  'home-mode',
  'retention',
])

/** 查询分组中文标签；未命中回退原始 id */
export function groupLabel(id: string) {
  return NAV_GROUP_LABELS[id] ?? id
}

/** 查询 Tab 中文标签；未命中回退原始 id */
export function tabLabel(id: string) {
  return TAB_LABELS[id] ?? id
}

/** 查询页面标题；未命中回退 Tab 标签 */
export function pageTitle(tabId: string) {
  return PAGE_TITLE_LABELS[tabId] ?? tabLabel(tabId)
}

/** 查询页面描述文案；未命中返回空字符串 */
export function pageDescription(tabId: string) {
  return PAGE_DESC_LABELS[tabId] ?? ''
}

const LEGACY_TAB_ALIASES: Record<string, string> = {
  assets: 'general',
}

/** 已下线 Tab 在目标 Tab 内的落点 section（供设置页一次性改写 URL）。 */
export const LEGACY_TAB_SECTIONS: Record<string, string> = {
  assets: 'backdrop',
}

/** 规范化 Tab：空、非法或已下线别名按上表折回 */
export function resolveTab(tab: string | undefined | null) {
  const raw = tab || DEFAULT_TAB
  if (ALL_TAB_IDS.has(raw)) return raw
  const alias = LEGACY_TAB_ALIASES[raw]
  return alias && ALL_TAB_IDS.has(alias) ? alias : DEFAULT_TAB
}

export function isValidSettingsTab(tab: string | undefined | null) {
  if (!tab) return false
  return ALL_TAB_IDS.has(tab)
}
