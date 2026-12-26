/** 悬浮伴侣可在整页任意拖动，只夹在视口内。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { clampCompanionCenter } from '../../../../homeos/frontend/src/modules/agent/model/agent-companion/companion-geometry'

const root = path.resolve(import.meta.dirname, '../../../..')
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

const viewport = { width: 1252, height: 842 }
const dragged = clampCompanionCenter({ x: 1180, y: 180 }, viewport, 1)
assert.ok(dragged.x > 1100)
assert.equal(dragged.y, 180)

const companion = read('homeos/frontend/src/modules/agent/components/Companion.vue')
assert.doesNotMatch(companion, /readSidebarKeepOut/)
assert.doesNotMatch(companion, /COMPANION_SIDEBAR_GAP/)
assert.match(companion, /clampCompanionCenter\(center, viewportSize\(\), shellScale\(\)\)/)
assert.match(read('homeos/frontend/src/modules/agent/components/panels/AgentCompanionSection.vue'), /拖到画面任意位置/)

console.log('companion-sidebar: 图标可在整页任意拖动')
