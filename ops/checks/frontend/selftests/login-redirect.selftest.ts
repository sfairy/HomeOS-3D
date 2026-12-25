/** 登录回跳：未登录访问受保护页要带 next，登录页同时接受 next / redirect。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { loginPathWithNext } from '../../../../homeos/frontend/src/app/router/auth'

const root = path.resolve(import.meta.dirname, '../../../..')
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

assert.equal(
  loginPathWithNext({ path: '/settings', fullPath: '/settings?tab=access' }),
  '/login?next=%2Fsettings%3Ftab%3Daccess',
)
assert.equal(loginPathWithNext({ path: '/login', fullPath: '/login' }), '/login')
assert.equal(loginPathWithNext({ path: '/', fullPath: '/' }), '/login?next=%2F')

const loginView = read('homeos/frontend/src/modules/auth/views/LoginView.vue')
assert.match(loginView, /params\.get\('next'\) \|\| params\.get\('redirect'\)/)

const mainSource = read('homeos/frontend/src/main.ts')
assert.match(mainSource, /query:\s*redirect && redirect !== '\/login' \? \{ next: redirect \}/)

const routerSource = read('homeos/frontend/src/app/router/index.ts')
assert.match(routerSource, /loginPathWithNext\(to\)/)

console.log('login-redirect: next/redirect 回跳契约成立')
