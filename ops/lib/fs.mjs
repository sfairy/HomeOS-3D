#!/usr/bin/env node
/**
 * ops 共用文件遍历。
 *
 * 背景：目录遍历曾在 11 个脚本里各写一份 —— 跳过的目录名、是否跟随符号链接、
 * 返回绝对路径还是相对路径、遇到不可读目录是否继续，全都不一致。同一次门禁里两个
 * 检查器可能扫到不同的文件集合，排查时却看不出差异来自遍历本身。
 *
 * 三种形状覆盖全部调用点：
 * - `walkFiles`：收集文件清单（扩展名 / 过滤 / 相对或绝对路径）；
 * - `walkDirs`：自上而下访问目录，回调返回 false 表示不进入该目录；
 * - `walkDirsBottomUp`：自底向上访问目录（判空目录需要先看子目录）。
 *
 * 统一语义（与旧实现逐条对齐）：
 * - **不跟随符号链接**：用 `readdirSync(..., { withFileTypes: true })` 的 Dirent 直接判型，
 *   链接既不算目录也不算文件（precompress 明确要求不把产物目录外的文件压进产物）。
 * - **跳过集合**：默认 node_modules / dist / __pycache__ / .git 与点开头的目录；需要别的
 *   集合时传 `skipDirs` / `skipDirPrefixes` / `includeHiddenDirs`。
 * - **不可读目录**：ENOENT / ENOTDIR / EACCES / EPERM 静默跳过（原来是 try/catch continue），
 *   其它错误照常抛出 —— 门禁检查不该因为权限问题静默给出「通过」。
 * - **顺序**：同一层按 readdir 返回顺序深度优先，与旧的递归实现一致（报告条目顺序可复跑比对）。
 */
import { readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import process from 'node:process'

/** 默认跳过的目录名（任意层级命中即跳过）。 */
export const DEFAULT_SKIP_DIRS = new Set(['node_modules', 'dist', '__pycache__', '.git'])

/** 不跳过任何目录（产物清单 / 样式语法检查这类「目录内全部子目录都要看」的调用点）。 */
export const NO_SKIP_DIRS = new Set()

/**
 * 原子写：同目录临时文件 + rename，避免并发读取方看到半截文件。
 *
 * 背景：minify-dist-assets 与 precompress-static 各写了一份「先写临时文件再 rename」，
 * 临时文件命名、失败清理、是否对齐 mtime 三处细节各不相同。
 *
 * @param {string} targetPath 目标文件绝对路径
 * @param {string | Buffer} data 文件内容
 * @param {{ label?: string, mtime?: { atime: Date, mtime: Date } }} [options]
 *   label 决定临时文件后缀（默认 `tmp`，保留调用方原有的临时文件命名）；
 *   mtime 存在时先对齐临时文件时间戳再 rename（幂等判断依赖 mtime 的产物需要）。
 */
export function writeFileAtomic(targetPath, data, options = {}) {
  const { label = 'tmp', mtime } = options
  const tempPath = `${targetPath}.${label}-${process.pid}`
  try {
    writeFileSync(tempPath, data)
    if (mtime) utimesSync(tempPath, mtime.atime, mtime.mtime)
    renameSync(tempPath, targetPath)
  } catch (error) {
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // 清理失败不掩盖原始错误
    }
    throw error
  }
}

const SKIPPABLE_ERRORS = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'])

/**
 * 读取目录项；不可读时返回 null。
 * @param {string} dir 目录绝对路径
 * @returns {import('node:fs').Dirent[] | null}
 */
function readEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (SKIPPABLE_ERRORS.has(error.code)) return null
    throw error
  }
}

/**
 * 相对路径 + 正斜杠（跨平台稳定，报告与断言都用这个形状）。
 * @param {string} from 起点目录
 * @param {string} to 目标路径
 * @returns {string}
 */
export function relativePosix(from, to) {
  return relative(from, to).split(sep).join('/')
}

/**
 * @typedef {object} WalkOptions
 * @property {string[]} [exts] 扩展名白名单（含点；空数组或 `['']` 表示不过滤）
 * @property {Set<string>} [skipDirs] 覆盖默认跳过集合
 * @property {string[]} [skipDirPrefixes] 按前缀额外跳过的目录名（如 `.venv`）
 * @property {boolean} [includeHiddenDirs] 是否进入点开头的目录（默认 false）
 * @property {(file: string) => boolean} [filter] 额外过滤（收到绝对路径）
 * @property {(file: string) => void} [onFile] 每个普通文件回调一次（绝对路径，在 exts/filter 之前；
 *   需要「同一趟遍历里顺带收集别的文件」时用，避免调用方再写一遍递归）
 * @property {string} [relativeTo] 返回相对该目录的路径（`/` 分隔）；省略返回绝对路径
 */

/**
 * 目录项是否被跳过。
 * @param {import('node:fs').Dirent} entry 目录项
 * @param {{ skipDirs: Set<string>, skipDirPrefixes: string[], includeHiddenDirs: boolean }} options
 * @returns {boolean}
 */
function isSkippedDir(entry, options) {
  if (options.skipDirs.has(entry.name)) return true
  if (!options.includeHiddenDirs && entry.name.startsWith('.')) return true
  return options.skipDirPrefixes.some((prefix) => entry.name.startsWith(prefix))
}

/**
 * 收集文件清单（深度优先，同一层保持 readdir 顺序）。
 * @param {string} dir 目录绝对路径
 * @param {WalkOptions} [options]
 * @returns {string[]} 绝对路径，或 relativeTo 存在时为其相对路径
 */
export function walkFiles(dir, options = {}) {
  const {
    exts = [],
    skipDirs = DEFAULT_SKIP_DIRS,
    skipDirPrefixes = [],
    includeHiddenDirs = false,
    filter,
    onFile,
    relativeTo,
  } = options
  const out = []
  const walk = (current) => {
    const entries = readEntries(current)
    if (entries === null) return
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (isSkippedDir(entry, { skipDirs, skipDirPrefixes, includeHiddenDirs })) continue
        walk(join(current, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      const absolute = join(current, entry.name)
      if (onFile) onFile(absolute)
      if (exts.length > 0 && !exts.some((ext) => absolute.endsWith(ext))) continue
      if (filter && !filter(absolute)) continue
      out.push(relativeTo ? relativePosix(relativeTo, absolute) : absolute)
    }
  }
  walk(dir)
  return out
}

/**
 * 自上而下访问目录：先回调目录自身，再递归子目录。
 * @param {string} dir 目录绝对路径
 * @param {(directory: string) => boolean | void} visit 回调；返回 false 表示不进入该目录
 * @param {{ skipDirs?: Set<string>, skipDirPrefixes?: string[], includeHiddenDirs?: boolean }} [options]
 */
export function walkDirs(dir, visit, options = {}) {
  const { skipDirs = DEFAULT_SKIP_DIRS, skipDirPrefixes = [], includeHiddenDirs = false } = options
  if (visit(dir) === false) return
  const entries = readEntries(dir)
  if (entries === null) return
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (isSkippedDir(entry, { skipDirs, skipDirPrefixes, includeHiddenDirs })) continue
    walkDirs(join(dir, entry.name), visit, options)
  }
}

/**
 * 自底向上访问目录：先子目录、后父目录；不可读目录整个跳过（判定不了是否为空）。
 * @param {string} dir 目录绝对路径
 * @param {(directory: string) => void} visit 回调（绝对路径）
 * @param {{ skipDirs?: Set<string>, skipDirPrefixes?: string[], includeHiddenDirs?: boolean }} [options]
 */
export function walkDirsBottomUp(dir, visit, options = {}) {
  const { skipDirs = DEFAULT_SKIP_DIRS, skipDirPrefixes = [], includeHiddenDirs = false } = options
  const entries = readEntries(dir)
  if (entries === null) return
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (isSkippedDir(entry, { skipDirs, skipDirPrefixes, includeHiddenDirs })) continue
    walkDirsBottomUp(join(dir, entry.name), visit, options)
  }
  visit(dir)
}
