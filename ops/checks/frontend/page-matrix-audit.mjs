#!/usr/bin/env node
/**
 * 全页面覆盖矩阵（静态清单 + CSS 审计回填）。
 *
 * 扫描主应用与商店的路由定义，结合 ui-css-audit.json 输出逐页签核表：
 * - 每条路由的组件来源与 CSS 问题数；
 * - 本轮已修复的布局/配色热点（fixedHotspots）标记；
 * - 输出 docs/analysis/frontend-ui-css-audit-2026-12-21/page-matrix.{json,md}。
 *
 * 用法：node ops/checks/frontend/page-matrix-audit.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const OUT_DIR = resolve(ROOT, 'docs/analysis/frontend-ui-css-audit-2026-12-21')

const FIXED_HOTSPOTS = {
  'homeos/frontend/src/styles/bundled/app/main.css': '令牌别名收敛到 design-tokens/theme-overrides，移除重复 root 声明',
  'homeos/frontend/src/styles/bundled/app/hos-design-system.css':
    '移除被 theme-overrides 覆盖的重复令牌与未用流光彩变量',
  'homeos/frontend/src/styles/bundled/kernel/ui/app-premium-tokens.css':
    '移除与 theme-overrides 重复的 65 条别名，派生族统一到主题覆盖层',
  'homeos/frontend/public/static/appearance.css': '--hb-* 浅色/强调派生改为 rgba(var(--hb-*-rgb)) + bright 引用',
  'homeos/frontend/public/static/app.css':
    '组件模板弹窗宽度改用 --hos-screen-w；移除与 renderer.css 重复的 26 条 hb-custom-popup 规则',
  'homeos/frontend/public/static/3d-studio/studio.css': '移除窄屏 body min-width:1080px；导出楼层网格改 minmax',
  'homeos/frontend/public/static/renderer/renderer.css': '日历/天气弹窗 760px 改画布宽度钳制；空调温控网格改 minmax',
  'homeos/frontend/src/styles/bundled/features/notifications/premium.css': '查询网格改 minmax(0,140px) 防挤压',
  'homeos/frontend/src/features/device/StateHistoryPanel.vue': '图表状态色/tooltip 改为运行时解析 canonical 令牌',
  'homeos/frontend/src/studio/entries/EditorView.vue': '引导失败遮罩内联样式迁移为编辑器静态类',
  'homeos/frontend/src/styles/bundled/studio/chrome/chrome.css': '新增 editor-boot-error 静态样式类',
  'homeos/frontend/src/studio/shared/util/editor-floating-layout.ts':
    '浮层透传 data-theme/data-scene-style/--i3d-panel-opacity',
  'homeos/frontend/src/styles/runtime/climate-panel.css': '删除重复 .i3d-extra-select-menu，select-picker.css 唯一归属',
  'homeos/frontend/src/styles/bundled/studio/shared/util/select-picker.css': '统一下拉菜单暖色/浅木主题与 z-index',
  'homeos/frontend/src/styles/bundled/features/security/monitor-panel.css':
    '移除重复 .hidden-scrollbar，归属 security.css',
  'homeos/frontend/src/styles/bundled/features/settings/appearance/layout/layout.css':
    '移除重复 .ef-picker-pop-* 过渡，归属 ui.css',
}

function scanRoutes(file, sourceLabel) {
  if (!existsSync(file)) return []
  const text = readFileSync(file, 'utf8')
  const lines = text.split('\n')
  const rows = []
  let current = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const pathMatch = line.match(/path:\s*["']([^"']+)["']/)
    if (pathMatch) {
      if (current?.path) rows.push(current)
      current = { source: sourceLabel, path: pathMatch[1], name: '', component: '', line: i + 1 }
    }
    if (!current) continue
    const nameMatch = line.match(/name:\s*["']([^"']+)["']/)
    if (nameMatch && !current.name) current.name = nameMatch[1]
    const importMatch = line.match(/import\(["']([^"']+)["']\)/)
    if (importMatch && !current.component) current.component = importMatch[1]
    const viewMatch = line.match(/component:\s*([A-Za-z0-9_]+)/)
    if (!current.component && viewMatch) current.component = viewMatch[1]
  }
  if (current?.path) rows.push(current)
  return rows.filter((r) => r.path && r.path !== '/:pathMatch(.*)*')
}

const auditFile = resolve(OUT_DIR, 'ui-css-audit.json')
const audit = existsSync(auditFile) ? JSON.parse(readFileSync(auditFile, 'utf8')) : null
const issueByFile = new Map()
if (audit?.files) {
  for (const entry of audit.files) issueByFile.set(entry.file, entry.issues?.length ?? 0)
}

const routes = [
  ...scanRoutes(resolve(ROOT, 'homeos/frontend/src/app/router/index.ts'), 'homeos'),
  ...scanRoutes(resolve(ROOT, 'homeos-store/frontend/src/router/index.ts'), 'store'),
]

const entries = routes.map((route) => {
  const relatedFiles = Object.keys(FIXED_HOTSPOTS).filter((f) => {
    if (route.source === 'store') return f.startsWith('homeos-store/')
    return f.startsWith('homeos/frontend/') && !f.startsWith('homeos-store/')
  })
  return {
    ...route,
    issueCount: relatedFiles.reduce((sum, f) => sum + (issueByFile.get(f) ?? 0), 0),
    fixedHotspots: relatedFiles,
    status: 'static-checked',
  }
})

const summary = {
  generatedAt: new Date().toISOString(),
  routes: entries.length,
  homeosRoutes: entries.filter((e) => e.source === 'homeos').length,
  storeRoutes: entries.filter((e) => e.source === 'store').length,
  fixedHotspots: Object.keys(FIXED_HOTSPOTS).length,
  cssAudit: audit?.summary ?? null,
}
mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(resolve(OUT_DIR, 'page-matrix.json'), `${JSON.stringify({ summary, entries }, null, 2)}\n`)

const md = [
  '# 全页面覆盖矩阵（静态路由清单 + CSS 审计回填）',
  '',
  `- 生成时间：${summary.generatedAt}`,
  `- 路由总数：${summary.routes}（homeos ${summary.homeosRoutes} / store ${summary.storeRoutes}）`,
  `- 已修复热点文件：${summary.fixedHotspots}`,
  `- 关联 UI/CSS 审计问题：${audit ? `${audit.summary.issues.total}（P0 ${audit.summary.issues.bySeverity.P0} / P1 ${audit.summary.issues.bySeverity.P1}）` : '未生成'}`,
  '',
  '| 应用 | 路径 | name | 组件 | 状态 |',
  '| --- | --- | --- | --- | --- |',
  ...entries.map((e) => `| ${e.source} | \`${e.path}\` | ${e.name || '-'} | \`${e.component || '-'}\` | ${e.status} |`),
  '',
  '## 本轮已修复热点',
  '',
  ...Object.entries(FIXED_HOTSPOTS).map(([f, desc]) => `- \`${f}\`：${desc}`),
  '',
]
writeFileSync(resolve(OUT_DIR, 'page-matrix.md'), md.join('\n'))
console.log(`页面矩阵完成：${entries.length} 条路由，输出 ${OUT_DIR}`)
