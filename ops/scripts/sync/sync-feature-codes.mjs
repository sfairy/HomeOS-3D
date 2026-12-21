#!/usr/bin/env node
/** 功能码目录的单一真源：`ops/contracts/feature_codes.json`。
 *
 *  生成物：
 *  - `packages/shared_python/contracts/feature_codes.py`（内嵌 JSON + 磁盘回退加载器）
 *  - `homeos/frontend/src/core/registry/feature-labels.ts`（功能码 → 中文名 / 分组）
 *
 * 用法：
 *  - `node ops/scripts/sync/sync-feature-codes.mjs` 重新生成两份副本
 *  - `node ops/scripts/sync/sync-feature-codes.mjs --check` 门禁校验（不一致退出 1）
 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as repoRoot } from '../../shared/repo.mjs'

const sourcePath = path.join(repoRoot, 'ops/contracts/feature_codes.json')
const pyTarget = path.join(repoRoot, 'packages/shared_python/contracts/feature_codes.py')
const tsTarget = path.join(repoRoot, 'homeos/frontend/src/core/registry/feature-labels.ts')
const checkOnly = process.argv.includes('--check')

const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))

if (!source || typeof source !== 'object' || !Array.isArray(source.features) || !Array.isArray(source.groups)) {
  console.error('feature_codes.json 必须是包含 groups / features 数组的对象。')
  process.exit(1)
}

const seenCodes = new Set()
const seenGroups = new Set()
for (const group of source.groups) {
  if (typeof group?.key !== 'string' || typeof group?.label !== 'string') {
    console.error('feature_codes.json 的 groups 每项必须包含字符串 key / label。')
    process.exit(1)
  }
  if (seenGroups.has(group.key)) {
    console.error(`feature_codes.json 存在重复分组 key：${group.key}`)
    process.exit(1)
  }
  seenGroups.add(group.key)
}
for (const feature of source.features) {
  if (
    typeof feature?.code !== 'string' ||
    typeof feature?.label !== 'string' ||
    typeof feature?.group !== 'string' ||
    !seenGroups.has(feature.group)
  ) {
    console.error(`feature_codes.json 的功能码条目缺少合法字段：${JSON.stringify(feature)}`)
    process.exit(1)
  }
  if (seenCodes.has(feature.code)) {
    console.error(`feature_codes.json 存在重复功能码：${feature.code}`)
    process.exit(1)
  }
  seenCodes.add(feature.code)
}

const catalogText = JSON.stringify(source, null, 2)
if (catalogText.includes('"""')) {
  console.error('feature_codes.json 内容不能包含三连双引号（会破坏 Python 内嵌字符串）。')
  process.exit(1)
}

const pyBody = `"""功能码目录加载（两端共用）。

真源是仓库根 \`\`ops/contracts/feature_codes.json\`\`。开发态优先读磁盘；发行镜像没有 \`\`ops/\`\`，
回退到本模块内嵌的 \`\`EMBEDDED_CATALOG\`\`（须与 JSON 逐字段一致）。

本文件由 \`\`node ops/scripts/sync/sync-feature-codes.mjs\`\` 生成 —— 不要手改。
"""

from __future__ import annotations

import json
import os
from pathlib import Path

#: 内嵌副本（与 \`\`ops/contracts/feature_codes.json\`\` 逐字段一致）。
_CATALOG_JSON = """
${catalogText}
"""

EMBEDDED_CATALOG: dict = json.loads(_CATALOG_JSON)


def find_catalog_file(*, start: Path | None = None) -> Path | None:
    """定位 \`\`ops/contracts/feature_codes.json\`\`。

    优先 \`\`HOMEOS_FEATURE_CODES_PATH\`\`；否则从 \`\`start\`\`（默认本文件）逐级上溯。
    """
    override = os.getenv("HOMEOS_FEATURE_CODES_PATH", "").strip()
    if override:
        candidate = Path(override)
        if candidate.is_file():
            return candidate
    anchor = (start or Path(__file__)).resolve()
    for parent in [anchor, *anchor.parents]:
        candidate = parent / "ops" / "contracts" / "feature_codes.json"
        if candidate.is_file():
            return candidate
    return None


def load_catalog(*, start: Path | None = None) -> dict:
    """读取能力码目录：优先磁盘真源，缺失/损坏时回退内嵌副本。"""
    path = find_catalog_file(start=start)
    if path is not None:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = None
        if isinstance(data, dict) and data.get("features"):
            return data
    return EMBEDDED_CATALOG


__all__ = [
    "EMBEDDED_CATALOG",
    "find_catalog_file",
    "load_catalog",
]
`

/** 与项目单引号风格一致的字符串字面量。 */
function tsString(value) {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`
}
function tsKey(value) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : tsString(value)
}

const groupUnion = source.groups.map((group) => tsString(group.key)).join(' | ')
const tsBody = `/** 功能码 → 中文名映射（授权状态面板与权益清单展示用）。
 *
 * 本文件由 \`node ops/scripts/sync/sync-feature-codes.mjs\` 从真源
 * \`ops/contracts/feature_codes.json\` 生成 —— 不要手改。
 */

/** 功能码分组：与真源 \`groups[].key\` 对齐。 */
type FeatureGroup = ${groupUnion}

/** 单个功能码的展示信息。 */
interface FeatureLabelEntry {
  /** 中文名。 */
  label: string
  /** 所属分组。 */
  group: FeatureGroup
}

/** 功能码展示表（顺序与真源 \`ops/contracts/feature_codes.json\` 一致；供 featureLabel 解析）。 */
const FEATURE_LABELS: Record<string, FeatureLabelEntry> = {
${source.features.map((feature) => `  ${tsKey(feature.code)}: { label: ${tsString(feature.label)}, group: ${tsString(feature.group)} },`).join('\n')}
}

/** 取功能码的中文名。 */
export function featureLabel(code: string): string {
  return FEATURE_LABELS[code]?.label ?? code
}
`

const pending = [
  [pyTarget, pyBody, 'packages/shared_python/contracts/feature_codes.py'],
  [tsTarget, tsBody, 'homeos/frontend/src/core/registry/feature-labels.ts'],
]

if (checkOnly) {
  const drifted = []
  for (const [target, body, rel] of pending) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) drifted.push(rel)
  }
  if (drifted.length) {
    console.error('功能码生成物与 ops/contracts/feature_codes.json 不一致：')
    for (const rel of drifted) console.error(`  ✗ ${rel}`)
    console.error('\n运行 `node ops/scripts/sync/sync-feature-codes.mjs` 重新生成。')
    process.exit(1)
  }
  console.log(`功能码生成物与 ops/contracts/feature_codes.json 一致（${source.features.length} 个码）。`)
} else {
  for (const [target, body, rel] of pending) {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) {
      fs.writeFileSync(target, body, 'utf8')
      console.log(`已更新 ${rel}`)
    } else {
      console.log(`无变化 ${rel}`)
    }
  }
}
