#!/usr/bin/env node
/** 校验下载到的 Caddy release 资产（tarball）的 sha256。为什么必须校验：这个 tarball 解出来的二进制接下来会被**直接执行**。 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PINS_PATH = join(HERE, 'caddy_asset_pins.json')

const [tarball, version, osName, arch] = process.argv.slice(2)
if (!tarball || !version || !osName || !arch) {
  console.error('用法：node ops/ci/verify-caddy-asset.mjs <tarball> <version> <os> <arch>')
  process.exit(1)
}

let pins
try {
  pins = JSON.parse(readFileSync(PINS_PATH, 'utf8')).assets ?? {}
} catch (error) {
  console.error(`::error::读取 ${PINS_PATH} 失败：${error.message}`)
  process.exit(1)
}

const key = `${version}:${osName}_${arch}`
const expected = pins[key]
if (!expected) {
  // fail-closed：不提供「校验不了就跳过」。升级 caddy 时必须同步补摘要。
  console.error(
    `::error::ops/ci/caddy_asset_pins.json 里没有 ${key} 的摘要 —— ` + '升级 caddy 时必须同步补上（取法见该文件 _doc）',
  )
  process.exit(1)
}

const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex')
if (actual !== expected) {
  console.error(`::error::caddy 发包摘要不匹配（${key}）：期望 ${expected}，实际 ${actual}`)
  process.exit(1)
}

console.log(`caddy 发包校验通过（${key}，sha256 ${actual.slice(0, 16)}…）`)
