#!/usr/bin/env node
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

/**
 * @param {string} text 生成器拼好的文本（不要求已含结尾换行）
 * @param {string} filePath 该文本最终落盘的**绝对路径**：Biome 用它定位属于哪一片
 *   `files.includes` 与哪一条 `overrides`（例如 `homeos-store/**` 仍是双引号 + 分号）。
 * @returns {string} 与磁盘文件应逐字节一致的文本
 */
export function formatGenerated(text, filePath) {
  const require = createRequire(import.meta.url)
  const biome = path.join(path.dirname(require.resolve('@biomejs/biome/package.json')), 'bin', 'biome')
  const result = spawnSync(biome, ['format', `--stdin-file-path=${path.resolve(filePath)}`], {
    input: text,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    // 静默回退会直接重现「格式化一次、门禁红一次」的老问题，所以这里必须硬失败。
    throw new Error(
      `Biome 格式化生成物失败（${path.basename(filePath)}）：` +
        `${(result.stderr || '').trim() || result.error || '未知错误'}`,
    )
  }
  return result.stdout
}
