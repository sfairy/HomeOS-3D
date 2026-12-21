/** Settings 面板 lazy import（按 NAV_STRUCTURE 六组组织） */
import { defineComponent, h, shallowRef, type Component } from 'vue'
import { lazyComponent } from '@/core/base/lazy-component'
import ErrorBoundary from '@/core/ui/ErrorBoundary.vue'
import { isPinnedSettingsTab, settingsKeepAliveName } from '@/modules/settings/model/shell/keep-alive'

/** 创建懒加载面板组件。 */
function lazyPanel(tabId: string, loader: () => Promise<{ default?: Component }>) {
  const pinned = isPinnedSettingsTab(tabId)
  // 已解析的面板组件；pinned 模式下缓存以常驻 keep-alive
  let resolved: Component | null = null
  // 进行中的加载 Promise，避免重复触发
  let pending: Promise<Component> | null = null

  // 解析面板组件：已解析直接返回，否则触发 loader 并缓存结果
  function resolvePanel(): Promise<Component> {
    if (resolved) return Promise.resolve(resolved)
    if (!pending) {
      pending = loader().then((mod) => {
        const panel = mod.default ?? (mod as unknown as Component)
        resolved = panel
        return panel
      })
    }
    return pending
  }

  // 渲染面板主体：未解析时返回加载占位，解析后用 ErrorBoundary 包裹实际面板
  function renderPanelBody(props: { activeTab: string }) {
    if (!resolved) {
      return h(
        'div',
        {
          class: 'settings-panel-loading',
          role: 'status',
          'aria-live': 'polite',
        },
        '加载中…',
      )
    }
    return h(ErrorBoundary, { title: tabId, fill: true }, () => h(resolved!, { activeTab: props.activeTab }))
  }

  // 非 pinned 路径：复用 lazyComponent，由其处理 Suspense/错误
  if (!pinned) {
    const AsyncPanel = lazyComponent(loader as () => Promise<Component>)
    return defineComponent({
      props: {
        activeTab: { type: String, default: '' },
      },
      setup(props) {
        return () => h(ErrorBoundary, { title: tabId, fill: true }, () => h(AsyncPanel, { activeTab: props.activeTab }))
      },
    })
  }

  // pinned 路径：keep-alive 命名组件，自管理加载 tick 触发重渲染
  return defineComponent({
    name: settingsKeepAliveName(tabId),
    props: {
      activeTab: { type: String, default: '' },
    },
    setup(props) {
      const loadTick = shallowRef(resolved ? 1 : 0)
      if (!resolved) {
        void resolvePanel().then(() => {
          loadTick.value++
        })
      }
      return () => {
        void loadTick.value
        return h('div', { class: 'settings-tab-panel-root' }, [renderPanelBody(props)])
      }
    },
  })
}

/** 入门与连接 */
const connectPanels = {
  'setup-wizard': lazyPanel('setup-wizard', () => import('@/modules/onboarding/components/SetupWizardPanel.vue')),
  connection: lazyPanel('connection', () => import('@/modules/onboarding/components/ConnectionPanel.vue')),
  bindings: lazyPanel('bindings', () => import('@/modules/onboarding/components/BindingsPanel.vue')),
  devices: lazyPanel('devices', () => import('@/modules/onboarding/components/DeviceManagementPanel.vue')),
}

/** 家居配置（空间 + 能源 + 快捷设备） */
const homePanels = {
  rooms: lazyPanel('rooms', () => import('@/modules/settings/components/household/RoomsPanel.vue')),
  'device-profiles': lazyPanel(
    'device-profiles',
    () => import('@/modules/settings/components/household/DeviceProfilesPanel.vue'),
  ),
  'life-accounts': lazyPanel(
    'life-accounts',
    () => import('@/modules/settings/components/household/LifeAccountsPanel.vue'),
  ),
  'smart-charge': lazyPanel(
    'smart-charge',
    () => import('@/modules/settings/components/household/ClientPowerPanel.vue'),
  ),
  favorites: lazyPanel('favorites', () => import('@/modules/settings/components/household/Favorites.vue')),
}

/** 界面与体验 */
const displayPanels = {
  general: lazyPanel('general', () => import('@/modules/settings/components/appearance/GeneralPanel.vue')),
  layout: lazyPanel('layout', () => import('@/modules/settings/components/appearance/LayoutPanel.vue')),
  widgets: lazyPanel('widgets', () => import('@/modules/settings/components/appearance/WidgetsPanel.vue')),
  floating: lazyPanel('floating', () => import('@/modules/settings/components/appearance/FloatingPanel.vue')),
  embeds: lazyPanel('embeds', () => import('@/modules/settings/components/appearance/SettingsEmbeds.vue')),
}

/** 自动化与安防 */
const automatePanels = {
  'home-mode': lazyPanel('home-mode', () => import('@/modules/automation/components/HomeModePanel.vue')),
  'security-modes': lazyPanel('security-modes', () => import('@/modules/automation/components/SecurityModesPanel.vue')),
  'automation-drafts': lazyPanel('automation-drafts', () => import('@/modules/automation/components/DraftsPanel.vue')),
}

/** 感知交互 */
const interactPanels = {
  alerts: lazyPanel('alerts', () => import('@/modules/security/components/panels/AlertRulesPanel.vue')),
  voice: lazyPanel('voice', () => import('@/modules/voice/components/panels/VoicePanel.vue')),
  agent: lazyPanel('agent', () => import('@/modules/agent/components/panels/AgentPanel.vue')),
  media: lazyPanel('media', () => import('@/modules/media/components/panels/MediaPanel.vue')),
}

/** 系统与账户 */
const systemPanels = {
  profiles: lazyPanel('profiles', () => import('@/modules/system/components/ProfilesPanel.vue')),
  family: lazyPanel('family', () => import('@/modules/system/components/FamilyPanel.vue')),
  access: lazyPanel('access', () => import('@/modules/system/components/AccessPanel.vue')),
  diagnostics: lazyPanel('diagnostics', () => import('@/modules/system/components/DiagnosticsPanel.vue')),
  network: lazyPanel('network', () => import('@/modules/system/components/NetworkPanel.vue')),
  params: lazyPanel('params', () => import('@/modules/system/components/ConfigPanel.vue')),
  retention: lazyPanel('retention', () => import('@/modules/backup/components/RetentionPanel.vue')),
  license: lazyPanel('license', () => import('@/modules/license/components/LicensePanel.vue')),
}

/** PANEL_MAP：对象常量，字段 / 方法语义见定义处。 */
export const PANEL_MAP = {
  ...connectPanels,
  ...homePanels,
  ...displayPanels,
  ...automatePanels,
  ...interactPanels,
  ...systemPanels,
}
