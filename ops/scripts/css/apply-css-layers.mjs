#!/usr/bin/env node
/**
 * 一次性迁移工具：将全仓 CSS 源文件包进统一级联层（@layer）。
 *
 * 规则：
 * - 含 `!important` 的文件统一放入 `features` 层：important 在级联层里的优先序反向，
 *   把所有 important 收进同一层可避免跨层 important 覆盖顺序翻转。
 * - 无 important 的纯令牌 / 字体表放 `tokens` 或 `reset`；
 * - 原件基础控件 / 共享 UI 原语放 `primitives`；
 * - 共享外壳基础件放 `components`；
 * - 设置域覆盖表放 `overrides`，纯工具类放 `utilities`；
 * - 其余业务与静态表默认 `features`（同层内保持原有源顺序）。
 *
 * 各模块/工作室 `styles/` 下所有手写样式都已在迁移时完成包裹；巨型静态表与固定路径副本由
 * build-static-css 生成时包裹，场景静态副本由 sync:scene 生成，只处理真源。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as ROOT } from '../../shared/repo.mjs'

const LAYER_STATEMENT = '@layer tokens, reset, theme, base, primitives, components, features, overrides, utilities;'

const SCAN_ROOTS = [
  'homeos/frontend/src',
  'homeos-store/frontend/src',
  'homeos-store/frontend/public/static',
  'packages/shared/src/styles',
  'packages/shared/assets/scene/static',
]

const SKIP = [
  /\/auth\/scene\//, // sync:scene 生成副本
  /\/store\/frontend\/public\/static\/scene\//, // sync:scene 生成副本
  /^homeos\/frontend\/public\/static\/.*\.css$/, // build-static-css 生成的固定路径产物
  /^homeos\/frontend\/src\/studio\/runtime\/(core\/(stage|runtime)|presence\/presence-editor)\.css$/, // build-static-css 生成产物
  /^store\/frontend\/public\/static\/font\.min\.css$/, // build-font-subset 生成产物
]

const TOKENS = new Set([
  'packages/shared/src/styles/design-tokens.css',
  'packages/shared/src/styles/theme-overrides.css',
  'homeos/frontend/src/app/styles/hos-design-system.css',
  'homeos/frontend/src/core/styles/ui-app-premium-tokens.css',
  'homeos/frontend/src/modules/settings/styles/shared-settings-tokens.css',
  'homeos/frontend/src/app/styles/appearance.css',
])

const RESET = new Set([
  'homeos/frontend/src/app/styles/display-boot.css',
  'packages/shared/assets/scene/static/fonts.css',
  'homeos-store/frontend/public/static/font.min.css',
])

const COMPONENTS = new Set([
  'homeos/frontend/src/app/styles/modal-theme.css',
  'homeos/frontend/src/app/styles/anchored-popup-shells.css',
  'homeos/frontend/src/app/styles/widget-glass.css',
  'homeos/frontend/src/app/styles/widget-hub-theme.css',
  'homeos/frontend/src/app/styles/multi-color.css',
  'homeos/frontend/src/app/styles/typography.css',
  'homeos/frontend/src/app/styles/degrade-banner.css',
  'homeos/frontend/src/app/styles/scaled-viewport.css',
  'homeos/frontend/src/app/styles/layouts-main-layout.css',
  'homeos/frontend/src/app/styles/layouts-tab-bar-mode-switcher.css',
  'homeos/frontend/src/app/styles/apple-install-guide.css',
  'homeos/frontend/src/modules/events/styles/global-log.css',
  'homeos/frontend/src/studio/renderer/styles/scene-popup.css',
  'homeos/frontend/src/studio/authoring/styles/studio-loading.css',
])

const PRIMITIVES_FILES = new Set([
  'homeos/frontend/src/app/styles/range-control.css',
  'homeos/frontend/src/app/styles/ui-icons.css',
  'homeos/frontend/src/app/styles/dashboard-fonts.css',
  'homeos/frontend/src/studio/interaction3d/styles/controls.css',
  'homeos/frontend/src/studio/renderer/styles/percentage-bar.css',
])

const UTILITIES = new Set([
  'homeos/frontend/src/app/styles/motion.css',
  'homeos/frontend/src/modules/settings/styles/shared-settings-utilities.css',
])

function classify(rel, body) {
  const important = /!important/.test(body)
  if (TOKENS.has(rel) && !important) return 'tokens'
  if (RESET.has(rel) && !important) return 'reset'
  if (important) return 'features'
  if (rel.startsWith('homeos/frontend/src/core/styles/')) return 'primitives'
  if (PRIMITIVES_FILES.has(rel)) return 'primitives'
  if (COMPONENTS.has(rel)) return 'components'
  if (rel.startsWith('homeos/frontend/src/modules/settings/styles/')) return 'overrides'
  if (UTILITIES.has(rel)) return 'utilities'
  return 'features'
}

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.css')) out.push(full)
  }
  return out
}

const report = []
let wrapped = 0
let skipped = 0
for (const root of SCAN_ROOTS) {
  const abs = path.join(ROOT, root)
  for (const file of walk(abs)) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    if (SKIP.some((re) => re.test(rel))) continue
    const raw = readFileSync(file, 'utf8')
    if (raw.includes(LAYER_STATEMENT)) {
      skipped += 1
      continue
    }
    const charset = []
    let text = raw.replace(/^[ \t]*@charset\s+[^;]+;[ \t]*\r?\n?/gm, (s) => {
      charset.push(s.trim())
      return ''
    })
    const imports = []
    text = text.replace(/^[ \t]*@import\s+[^;]+;[ \t]*\r?\n?/gm, (s) => {
      imports.push(s.trim())
      return ''
    })
    if (!text.trim()) {
      // 纯 @import 转发文件（homeos-store/frontend/src/styles/*）：保留原样
      skipped += 1
      continue
    }
    const layer = classify(rel, raw)
    const out = [
      ...(charset.length ? charset : []),
      LAYER_STATEMENT,
      ...imports,
      `@layer ${layer} {`,
      text.trimEnd(),
      '}',
      '',
    ].join('\n')
    writeFileSync(file, out, 'utf8')
    wrapped += 1
    report.push(`${layer.padEnd(10)} ${rel}`)
  }
}

console.log(report.sort().join('\n'))
console.log(`\nwrapped=${wrapped} skipped=${skipped}`)
