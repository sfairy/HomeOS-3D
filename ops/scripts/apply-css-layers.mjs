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
 * `src/styles/` 下所有手写样式（static / fixed / runtime / bundled）都已在迁移时完成包裹，
 * 本脚本跳过该目录；巨型静态表由 build-static-css 生成时包裹，场景静态副本由 sync:scene 生成，只处理真源。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as ROOT } from '../lib/repo.mjs'

const LAYER_STATEMENT = '@layer tokens, reset, theme, base, primitives, components, features, overrides, utilities;'

const SCAN_ROOTS = [
  'homeos/frontend/src',
  'homeos/frontend/public/static',
  'homeos-store/frontend/src',
  'homeos-store/frontend/public/static',
  'packages/shared/src/styles',
  'packages/shared/scene/static',
]

const SKIP = [
  /\/auth\/scene\//, // sync:scene 生成副本
  /\/homeos-store\/frontend\/public\/static\/scene\//, // sync:scene 生成副本
  /^homeos\/frontend\/src\/styles\//,
  // 由 build-static-css 生成的固定路径产物
  /^homeos\/frontend\/public\/static\/renderer\/renderer\.css$/,
  /^homeos\/frontend\/public\/static\/3d-studio\/studio\.css$/,
  /^homeos\/frontend\/public\/static\/app\.css$/,
  /^homeos\/frontend\/src\/studio\/runtime\/core\/stage\.css$/,
  /^homeos\/frontend\/src\/studio\/runtime\/core\/runtime\.css$/,
]

const TOKENS = new Set([
  'packages/shared/src/styles/design-tokens.css',
  'packages/shared/src/styles/theme-overrides.css',
  'homeos/frontend/src/styles/bundled/app/hos-design-system.css',
  'homeos/frontend/src/styles/bundled/kernel/ui/app-premium-tokens.css',
  'homeos/frontend/src/styles/bundled/features/settings/shared/settings-tokens.css',
  'homeos/frontend/public/static/appearance.css',
])

const RESET = new Set([
  'homeos/frontend/public/static/display-boot.css',
  'packages/shared/scene/static/fonts.css',
  'homeos-store/frontend/public/static/font.min.css',
])

const COMPONENTS = new Set([
  'homeos/frontend/src/styles/bundled/app/modal-theme.css',
  'homeos/frontend/src/styles/bundled/app/anchored-popup-shells.css',
  'homeos/frontend/src/styles/bundled/app/widget-glass.css',
  'homeos/frontend/src/styles/bundled/app/widget-hub-theme.css',
  'homeos/frontend/src/styles/bundled/app/multi-color.css',
  'homeos/frontend/src/styles/bundled/app/typography.css',
  'homeos/frontend/src/styles/bundled/app/degrade-banner.css',
  'homeos/frontend/src/styles/bundled/app/scaled-viewport.css',
  'homeos/frontend/src/styles/bundled/app/layouts/main-layout.css',
  'homeos/frontend/src/styles/bundled/app/layouts/tab-bar-mode-switcher.css',
  'homeos/frontend/public/static/global-log.css',
  'homeos/frontend/public/static/apple-install-guide.css',
  'homeos/frontend/public/static/renderer/scene-popup.css',
  'homeos/frontend/public/static/3d-studio/studio-loading.css',
])

const PRIMITIVES_FILES = new Set([
  'homeos/frontend/public/static/range-control.css',
  'homeos/frontend/public/static/ui-icons.css',
  'homeos/frontend/public/static/dashboard-fonts.css',
  'homeos/frontend/public/static/modules/interaction3d/controls.css',
  'homeos/frontend/public/static/renderer/percentage-bar.css',
])

const UTILITIES = new Set([
  'homeos/frontend/src/styles/bundled/app/motion.css',
  'homeos/frontend/src/styles/bundled/features/settings/shared/settings-utilities.css',
])

function classify(rel, body) {
  const important = /!important/.test(body)
  if (TOKENS.has(rel) && !important) return 'tokens'
  if (RESET.has(rel) && !important) return 'reset'
  if (important) return 'features'
  if (rel.startsWith('homeos/frontend/src/styles/bundled/kernel/ui/')) return 'primitives'
  if (PRIMITIVES_FILES.has(rel)) return 'primitives'
  if (COMPONENTS.has(rel)) return 'components'
  if (rel.startsWith('homeos/frontend/src/styles/bundled/features/settings/shared/overrides/')) return 'overrides'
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
      // 纯 @import 转发文件（homeos-store/src/styles/*）：保留原样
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
