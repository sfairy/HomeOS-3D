/** 顶栏导航：注册表一致性、功能码 fail-closed 门禁、顺序/放置/内嵌页与顶栏 CSS 单源约束。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { buildMainLayoutNavMenu } from '../../../../homeos/frontend/src/app/shell/main-layout-nav'
import { embedNavTabId } from '../../../../homeos/frontend/src/modules/layout/index'
import {
  NAV_TAB_PATHS,
  NAV_TAB_REGISTRY,
  resolveNavTabFeature,
} from '../../../../homeos/frontend/src/modules/layout/nav-tab-registry'
import { REPO_ROOT } from '../../../shared/repo.mjs'

const idsOf = (menu: { barItems: Array<{ id: string }>; dropdownItems: Array<{ id: string }> }) => ({
  bar: menu.barItems.map((item) => item.id),
  dropdown: menu.dropdownItems.map((item) => item.id),
})

// ── 注册表元数据自洽：唯一路径、id 对齐、总览不可编辑、门禁项声明功能码
const registryEntries = Object.values(NAV_TAB_REGISTRY)
const registryIds = registryEntries.map((def) => def.id)
assert.equal(new Set(registryIds).size, registryIds.length, 'NAV_TAB_REGISTRY 的 id 必须唯一')
const paths = registryEntries.map((def) => def.path)
assert.equal(new Set(paths).size, paths.length, 'NAV_TAB_REGISTRY 的 path 必须唯一')
assert.equal(NAV_TAB_REGISTRY.dashboard.editable, false, '总览固定不可移除')
assert.equal(resolveNavTabFeature('devices'), undefined, '设备不参与功能码门禁')
assert.equal(resolveNavTabFeature('security'), 'module.security')
assert.equal(resolveNavTabFeature('notifications'), 'module.notifications')
assert.equal(resolveNavTabFeature('earthquake-history'), 'module.earthquake')
assert.equal(resolveNavTabFeature('media'), 'module.media')
assert.equal(NAV_TAB_PATHS.security, '/security')
assert.equal(embedNavTabId('nas'), 'embed-nas')

// ── 默认配置：总览固定在首位，其余按默认顺序补齐可选 Tab
assert.deepEqual(idsOf(buildMainLayoutNavMenu({})), {
  bar: ['dashboard', 'devices', 'security', 'events', 'notifications', 'earthquake-history'],
  dropdown: [],
})

// ── 功能码明细未加载：受门禁项 fail-closed 收起，无门禁项保留
assert.deepEqual(idsOf(buildMainLayoutNavMenu({}, { featureAccessLoaded: false })), {
  bar: ['dashboard', 'devices', 'events'],
  dropdown: [],
})
assert.deepEqual(
  idsOf(buildMainLayoutNavMenu({}, { featureAccessLoaded: true, featureAccess: { 'module.security': false } })).bar,
  ['dashboard', 'devices', 'events', 'notifications', 'earthquake-history'],
)
assert.deepEqual(
  idsOf(
    buildMainLayoutNavMenu(
      {},
      {
        featureAccessLoaded: true,
        featureAccess: {
          'module.security': true,
          'module.notifications': false,
          'module.earthquake': false,
        },
      },
    ),
  ).bar,
  ['dashboard', 'devices', 'security', 'events'],
)

// ── 显式隐藏与“更多”下拉放置
assert.equal(idsOf(buildMainLayoutNavMenu({ navTabVisibility: { security: false } })).bar.includes('security'), false)
const placed = idsOf(buildMainLayoutNavMenu({ navTabPlacement: { devices: 'dropdown' } }))
assert.equal(placed.bar.includes('devices'), false)
assert.deepEqual(placed.dropdown, ['devices'])

// ── 排序：总览仍固定首位，navTabOrder 决定后续顺序
assert.deepEqual(
  idsOf(
    buildMainLayoutNavMenu({ navTabOrder: ['events', 'devices', 'security'], navTabVisibility: { events: true } }),
  ).bar.slice(0, 4),
  ['dashboard', 'events', 'devices', 'security'],
)

// ── 内嵌页：替代默认影视入口，按序分配强调色与路径
const embedded = buildMainLayoutNavMenu({
  customEmbeds: [
    { id: 'nas', name: 'NAS' },
    { id: 'tv', name: 'TV' },
  ],
})
assert.deepEqual(
  embedded.barItems.slice(-2).map((item) => [item.id, item.label, item.path]),
  [
    ['embed-nas', 'NAS', '/embed/nas'],
    ['embed-tv', 'TV', '/embed/tv'],
  ],
)
assert.equal(
  embedded.barItems.some((item) => item.id === 'media'),
  false,
  '存在内嵌页时不再追加默认影视入口',
)
const media = buildMainLayoutNavMenu({ mediaConfig: { mpUrl: 'http://moviepilot.local' } })
assert.equal(
  media.barItems.some((item) => item.id === 'media'),
  true,
  '配置 MoviePilot 后应出现影视入口',
)

// ── 顶栏样式职责划分：基础布局在 features 层，子组件覆写在 components 层且不重复声明基础块
const mainLayoutCss = fs.readFileSync(
  path.join(REPO_ROOT, 'homeos/frontend/src/app/styles/layouts-main-layout.css'),
  'utf8',
)
assert.match(mainLayoutCss, /@layer features\s*\{/, '顶栏基础样式声明在 @layer features')
assert.match(mainLayoutCss, /^\s*\.tab-bar\s*\{/m, '顶栏基础布局 .tab-bar 缺失')
assert.match(mainLayoutCss, /^\s*\.tab-bar__nav-wrap\s*\{/m, '导航容器 .tab-bar__nav-wrap 缺失')
assert.match(mainLayoutCss, /\.tab-bar__measure\s*\{/, '隐藏测量行样式缺失（真实宽度收纳依赖它）')
assert.match(
  mainLayoutCss,
  /var\(--weather-glow,\s*var\(--nav-glow/,
  '天气环境光变量需与用户主题 --nav-* 解耦并保留回退',
)

const switcherCss = fs.readFileSync(
  path.join(REPO_ROOT, 'homeos/frontend/src/app/styles/layouts-tab-bar-mode-switcher.css'),
  'utf8',
)
assert.match(switcherCss, /@layer components\s*\{/, '模式切换器覆写样式声明在 @layer components')
assert.match(switcherCss, /\.tab-bar__mode-switcher\.home-mode-switcher\s*\{/, '模式切换器覆写缺失')
assert.doesNotMatch(switcherCss, /^\s*\.tab-bar__nav-wrap\s*\{/m, '覆写文件不应重复声明导航基础布局')

// 家庭模式两个下拉浮层必须共用同一圆角 token（跨顶栏/teleport 上下文均解析为 15px）
const homeModeSwitcherCss = fs.readFileSync(
  path.join(REPO_ROOT, 'homeos/frontend/src/modules/home-mode/styles/switcher.css'),
  'utf8',
)
const popBlock = homeModeSwitcherCss.match(/\.home-mode-switcher__presence-pop\s*\{[^}]*\}/)?.[0] ?? ''
const menuBlock = homeModeSwitcherCss.match(/\.home-mode-switcher__menu\s*\{[^}]*\}/)?.[0] ?? ''
assert.match(popBlock, /border-radius:\s*var\(--wk-radius-card,\s*15px\)/, 'presence 浮层圆角未对齐 15px')
assert.match(menuBlock, /border-radius:\s*var\(--wk-radius-card,\s*15px\)/, '模式菜单圆角未对齐 15px')

// 顶栏两个触发按钮必须同圆角：presence 不再使用全圆 pill，与模式按钮统一为 card token
const presenceBlock = homeModeSwitcherCss.match(/\.home-mode-switcher__presence\s*\{[^}]*\}/)?.[0] ?? ''
const triggerBlock = homeModeSwitcherCss.match(/\.home-mode-switcher__btn\s*\{[^}]*\}/)?.[0] ?? ''
assert.match(presenceBlock, /border-radius:\s*var\(--hos-radius-card\)/, 'presence 触发按钮圆角未与模式按钮统一')
assert.match(triggerBlock, /border-radius:\s*var\(--hos-radius-card\)/, '模式按钮圆角 token 变化，需同步 presence')

console.log('顶栏导航自检通过')
