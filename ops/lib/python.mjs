#!/usr/bin/env node
/**
 * ops 共用 Python 解释器发现。之前两处各写一份候选列表且有 bug（POSIX 路径写死、HOMEOS_PYTHON 重复进表），这里统一：候选顺序、去重、按平台取 venv、可用由探测命令决定。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from './repo.mjs'

/** 共享 venv 的解释器路径（Windows 的目录布局不同）。 */
export const VENV_PYTHON = path.join(
  REPO_ROOT,
  '.venv-store',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)

/**
 * 按优先级排列的解释器候选（已去重）。
 * @param {string[]} [extra] 额外候选，排在环境变量与 venv 之前（命令行显式指定的解释器）
 * @returns {string[]} 候选列表（是否存在由 {@link resolvePython} 逐个判定）
 */
export function pythonCandidates(extra = []) {
  const list = [...extra]
  const override = process.env.HOMEOS_PYTHON?.trim()
  if (override) list.push(override)
  if (existsSync(VENV_PYTHON)) list.push(VENV_PYTHON)
  list.push(process.platform === 'win32' ? 'python' : 'python3')
  if (process.platform === 'win32') list.push('python3')
  // 同一路径可能既是 `extra` 又是 HOMEOS_PYTHON（调用方传了环境变量值），去重后少试跑一次。
  return [...new Set(list.filter(Boolean))]
}

/**
 * 逐个候选试跑，返回第一个真正可用的解释器。路径存在不等于能执行，直接试跑比先 --version 再跑更省进程。
 * @param {{probeArgs?: string[], extra?: string[]}} [options] `probeArgs` 决定「可用」判定：
 *   py.mjs 只要解释器能启动，字体子集要能 `import fontTools, brotli`
 * @returns {string | null} 找不到返回 null
 */
export function resolvePython(options = {}) {
  const { probeArgs = ['-c', ''], extra = [] } = options
  for (const candidate of pythonCandidates(extra)) {
    if (candidate.includes(path.sep) && !existsSync(candidate)) continue
    const probe = spawnSync(candidate, probeArgs, { stdio: 'ignore' })
    if (!probe.error && probe.status === 0) return candidate
  }
  return null
}
