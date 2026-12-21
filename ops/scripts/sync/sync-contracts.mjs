#!/usr/bin/env node
/**
 * 跨端契约真源统一同步器：`ops/contracts/*.json` → TS / Python 生成物。
 *
 * 用法：
 * - `node ops/scripts/sync/sync-contracts.mjs` 重新生成全部
 * - `node ops/scripts/sync/sync-contracts.mjs --check` 门禁校验（不一致退出 1）
 * - 也可只同步一个：`... sync-contracts.mjs embed-rules [--check]`
 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as repoRoot } from '../../shared/repo.mjs'

const SCRIPT_REF = 'node ops/scripts/sync/sync-contracts.mjs'
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const selected = args.filter((arg) => !arg.startsWith('--'))

// 复用同一套单引号 / Python 字符串转义。
const q = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const pyStr = (value) => JSON.stringify(String(value))
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'))

function fatal(message) {
  console.error(message)
  process.exit(1)
}

/* 产物版本号：ops/contracts/artifact-versions.json */
function artifactVersions() {
  const source = readJson('ops/contracts/artifact-versions.json')

  /** 键名 → 两侧标识符。新增产物版本时同时改这份表和 JSON。 */
  const FIELDS = [
    ['dashboard', 'DASHBOARD_SCHEMA_VERSION', 'dashboard'],
    ['scene', 'SCENE_SCHEMA_VERSION', 'scene'],
    ['exportManifest', 'EXPORT_MANIFEST_SCHEMA_VERSION', 'exportManifest'],
    ['panelDocument', 'PANEL_DOCUMENT_SCHEMA_VERSION', 'panelDocument'],
  ]
  for (const [jsonKey] of FIELDS) {
    if (typeof source[jsonKey] !== 'number') fatal(`artifact-versions.json 缺少数字字段 \`${jsonKey}\`。`)
  }

  const tsBody = [
    '/**',
    ' * 产物版本号的生成物 —— 不要手改。',
    ' *',
    ' * 真源：ops/contracts/artifact-versions.json',
    ` * 生成：${SCRIPT_REF}（--check 用于门禁）`,
    ' *',
    ' * 这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单），改动必须同时通过',
    ' * 后端 shared_py/contracts/artifact_versions.py 的同一份生成结果与版本闸门校验。',
    ' */',
    ...FIELDS.map(([jsonKey, tsName]) => `export const ${tsName} = ${source[jsonKey]}`),
    '',
    '/** 某产物当前版本；后端闸门用同一组值判断「受支持区间」。 */',
    'export const ARTIFACT_VERSIONS = {',
    ...FIELDS.map(([jsonKey, tsName, dtsKey]) => `  ${dtsKey}: ${tsName},`),
    '} as const',
    '',
  ].join('\n')

  const pyBody = [
    '"""产物版本号的生成物 —— 不要手改。',
    '',
    '真源：``ops/contracts/artifact-versions.json``',
    `生成：\`\`${SCRIPT_REF}\`\`（\`\`--check\`\` 用于门禁）`,
    '',
    '这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单）；前端同一份生成结果见',
    '``packages/shared/src/infra/contracts/artifact-versions.ts``。',
    '"""',
    '',
    'from __future__ import annotations',
    '',
    ...FIELDS.map(([jsonKey, pyName]) => `${pyName} = ${source[jsonKey]}`),
    '',
    'ARTIFACT_VERSIONS: dict[str, int] = {',
    ...FIELDS.map(([, pyName, dtsKey]) => `    "${dtsKey}": ${pyName},`),
    '}',
    '',
    '__all__ = [',
    // RUF022 要求 __all__ 按字母序；生成物也要满足仓库自己的 lint 口径。
    ...FIELDS.map(([, pyName]) => pyName)
      .concat('ARTIFACT_VERSIONS')
      .sort()
      .map((pyName) => `    "${pyName}",`),
    ']',
    '',
  ].join('\n')

  return {
    ok: '产物版本生成物与 ops/contracts/artifact-versions.json 一致。',
    pending: [
      ['packages/shared/src/infra/contracts/artifact-versions.ts', tsBody],
      ['packages/shared_py/contracts/artifact_versions.py', pyBody],
    ],
  }
}

/* embed 规则：ops/contracts/embed-rules.json */
function embedRules() {
  const source = readJson('ops/contracts/embed-rules.json')

  const stringArrayKeys = [
    'HOMEOS_FRONTEND_RESOURCE_PREFIXES',
    'HOMEOS_FRONTEND_ROOT_FILES',
    'EMBED_PROXY_STRIP_RESPONSE_HEADERS',
    'EMBED_PROXY_SKIP_REQUEST_HEADERS',
  ]
  for (const key of stringArrayKeys) {
    const value = source[key]
    if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== 'string')) {
      fatal(`embed-rules.json 的 \`${key}\` 必须是非空字符串数组。`)
    }
  }
  if (
    !source.STATIC_MIME ||
    typeof source.STATIC_MIME !== 'object' ||
    Array.isArray(source.STATIC_MIME) ||
    !Object.keys(source.STATIC_MIME).length ||
    Object.values(source.STATIC_MIME).some((value) => typeof value !== 'string')
  ) {
    fatal('embed-rules.json 的 `STATIC_MIME` 必须是非空字符串映射。')
  }
  if (typeof source.EMBED_STATIC_ASSET_EXT !== 'string' || !source.EMBED_STATIC_ASSET_EXT.trim()) {
    fatal('embed-rules.json 的 `EMBED_STATIC_ASSET_EXT` 必须是非空字符串。')
  }

  const tsBody = [
    '/**',
    ' * embed 规则生成物 —— 不要手改。',
    ' *',
    ' * 真源：ops/contracts/embed-rules.json',
    ` * 生成：${SCRIPT_REF}（--check 用于门禁）`,
    ' */',
    '',
    `export const HOMEOS_FRONTEND_RESOURCE_PREFIXES = [`,
    ...source.HOMEOS_FRONTEND_RESOURCE_PREFIXES.map((item) => `  ${q(item)},`),
    `] as const`,
    '',
    `export const HOMEOS_FRONTEND_ROOT_FILES: ReadonlySet<string> = new Set([${source.HOMEOS_FRONTEND_ROOT_FILES.map(q).join(', ')}])`,
    '',
    `export const STATIC_MIME: Readonly<Record<string, string>> = {`,
    ...Object.entries(source.STATIC_MIME).map(([key, value]) => `  ${q(key)}: ${q(value)},`),
    `}`,
    '',
    `export const STATIC_RESOURCE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(STATIC_MIME))`,
    '',
    `export const EMBED_PROXY_STRIP_RESPONSE_HEADERS: ReadonlySet<string> = new Set([`,
    ...source.EMBED_PROXY_STRIP_RESPONSE_HEADERS.map((item) => `  ${q(item)},`),
    `])`,
    '',
    `export const EMBED_PROXY_SKIP_REQUEST_HEADERS: ReadonlySet<string> = new Set([`,
    ...source.EMBED_PROXY_SKIP_REQUEST_HEADERS.map((item) => `  ${q(item)},`),
    `])`,
    '',
    `export const EMBED_STATIC_ASSET_EXT =`,
    `  ${q(source.EMBED_STATIC_ASSET_EXT)}`,
    '',
  ].join('\n')

  const pyBody = [
    '"""embed 规则生成物 —— 不要手改。',
    '',
    '真源：``ops/contracts/embed-rules.json``',
    `生成：\`\`${SCRIPT_REF}\`\`（\`\`--check\`\` 用于门禁）`,
    '',
    'TS 侧同一份生成物见 ``packages/shared/src/domain/embed/rules.ts``。',
    '"""',
    '',
    'from __future__ import annotations',
    '',
    'HOMEOS_FRONTEND_RESOURCE_PREFIXES: tuple[str, ...] = (',
    ...source.HOMEOS_FRONTEND_RESOURCE_PREFIXES.map((item) => `    ${pyStr(item)},`),
    ')',
    '',
    'HOMEOS_FRONTEND_ROOT_FILES: frozenset[str] = frozenset(',
    '    {',
    ...source.HOMEOS_FRONTEND_ROOT_FILES.map((item) => `        ${pyStr(item)},`),
    '    }',
    ')',
    '',
    'STATIC_MIME: dict[str, str] = {',
    ...Object.entries(source.STATIC_MIME).map(([key, value]) => `    ${pyStr(key)}: ${pyStr(value)},`),
    '}',
    '',
    'STATIC_RESOURCE_EXTENSIONS: frozenset[str] = frozenset(STATIC_MIME)',
    '',
    'EMBED_PROXY_STRIP_RESPONSE_HEADERS: frozenset[str] = frozenset(',
    '    {',
    ...source.EMBED_PROXY_STRIP_RESPONSE_HEADERS.map((item) => `        ${pyStr(item)},`),
    '    }',
    ')',
    '',
    'EMBED_PROXY_SKIP_REQUEST_HEADERS: frozenset[str] = frozenset(',
    '    {',
    ...source.EMBED_PROXY_SKIP_REQUEST_HEADERS.map((item) => `        ${pyStr(item)},`),
    '    }',
    ')',
    '',
    `EMBED_STATIC_ASSET_EXT = ${pyStr(source.EMBED_STATIC_ASSET_EXT)}`,
    '',
    '__all__ = [',
    ...[
      'EMBED_PROXY_SKIP_REQUEST_HEADERS',
      'EMBED_PROXY_STRIP_RESPONSE_HEADERS',
      'EMBED_STATIC_ASSET_EXT',
      'HOMEOS_FRONTEND_RESOURCE_PREFIXES',
      'HOMEOS_FRONTEND_ROOT_FILES',
      'STATIC_MIME',
      'STATIC_RESOURCE_EXTENSIONS',
    ]
      .sort()
      .map((name) => `    ${pyStr(name)},`),
    ']',
    '',
  ].join('\n')

  return {
    ok: 'embed 规则生成物与 ops/contracts/embed-rules.json 一致。',
    pending: [
      ['packages/shared/src/domain/embed/rules.ts', tsBody],
      ['packages/shared_py/contracts/embed.py', pyBody],
    ],
  }
}

/* 功能码目录：ops/contracts/feature_codes.json */
function featureCodes() {
  const source = readJson('ops/contracts/feature_codes.json')

  if (!source || typeof source !== 'object' || !Array.isArray(source.features) || !Array.isArray(source.groups)) {
    fatal('feature_codes.json 必须是包含 groups / features 数组的对象。')
  }
  const seenCodes = new Set()
  const seenGroups = new Set()
  for (const group of source.groups) {
    if (typeof group?.key !== 'string' || typeof group?.label !== 'string') {
      fatal('feature_codes.json 的 groups 每项必须包含字符串 key / label。')
    }
    if (seenGroups.has(group.key)) fatal(`feature_codes.json 存在重复分组 key：${group.key}`)
    seenGroups.add(group.key)
  }
  for (const feature of source.features) {
    if (
      typeof feature?.code !== 'string' ||
      typeof feature?.label !== 'string' ||
      typeof feature?.group !== 'string' ||
      !seenGroups.has(feature.group)
    ) {
      fatal(`feature_codes.json 的功能码条目缺少合法字段：${JSON.stringify(feature)}`)
    }
    if (seenCodes.has(feature.code)) fatal(`feature_codes.json 存在重复功能码：${feature.code}`)
    seenCodes.add(feature.code)
  }

  const catalogText = JSON.stringify(source, null, 2)
  if (catalogText.includes('"""')) {
    fatal('feature_codes.json 内容不能包含三连双引号（会破坏 Python 内嵌字符串）。')
  }

  const pyBody = `"""功能码目录加载（两端共用）。

真源是仓库根 \`\`ops/contracts/feature_codes.json\`\`。开发态优先读磁盘；发行镜像没有 \`\`ops/\`\`，
回退到本模块内嵌的 \`\`EMBEDDED_CATALOG\`\`（须与 JSON 逐字段一致）。

本文件由 \`\`${SCRIPT_REF}\`\` 生成 —— 不要手改。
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
  const tsString = (value) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`
  const tsKey = (value) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : tsString(value))

  const groupUnion = source.groups.map((group) => tsString(group.key)).join(' | ')
  const tsBody = `/** 功能码 → 中文名映射（授权状态面板与权益清单展示用）。
 *
 * 本文件由 \`${SCRIPT_REF}\` 从真源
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

  return {
    ok: `功能码生成物与 ops/contracts/feature_codes.json 一致（${source.features.length} 个码）。`,
    pending: [
      ['packages/shared_py/contracts/feature_codes.py', pyBody],
      ['homeos/frontend/src/core/registry/feature-labels.ts', tsBody],
    ],
  }
}

/* HTTP 错误文案 / 正则：ops/contracts/http-messages.json */
function httpMessages() {
  const source = readJson('ops/contracts/http-messages.json')
  if (!source?.texts || typeof source.texts !== 'object' || Array.isArray(source.texts)) {
    fatal('http-messages.json 缺少对象 `texts`。')
  }
  if (!source?.statusMessages || typeof source.statusMessages !== 'object' || Array.isArray(source.statusMessages)) {
    fatal('http-messages.json 缺少对象 `statusMessages`。')
  }
  if (!Array.isArray(source.patterns) || !source.patterns.length) {
    fatal('http-messages.json 缺少非空数组 `patterns`。')
  }

  for (const key of [
    'badRequest',
    'forbidden',
    'notFound',
    'conflict',
    'timeout',
    'rateLimited',
    'internalServerError',
    'csrf',
    'tokenExpired',
  ]) {
    if (typeof source.texts[key] !== 'string') fatal(`http-messages.json 的 texts 缺少字符串字段 \`${key}\`。`)
  }
  for (const [status, textKey] of Object.entries(source.statusMessages)) {
    if (!/^\d{3}$/.test(status) || typeof textKey !== 'string' || typeof source.texts[textKey] !== 'string') {
      fatal(`http-messages.json 的 statusMessages 条目非法：${status} -> ${textKey}`)
    }
  }
  const patternNames = new Set()
  for (const pattern of source.patterns) {
    if (
      typeof pattern?.name !== 'string' ||
      typeof pattern?.source !== 'string' ||
      typeof pattern?.flags !== 'string' ||
      !/^[imsu]*$/.test(pattern.flags) ||
      patternNames.has(pattern.name)
    ) {
      fatal(`http-messages.json 的 patterns 条目非法：${JSON.stringify(pattern)}`)
    }
    patternNames.add(pattern.name)
    try {
      new RegExp(pattern.source, pattern.flags)
    } catch (error) {
      fatal(`http-messages.json 正则无法编译（${pattern.name}）：${error.message}`)
    }
  }

  const tsRegexLiteral = (pattern) => `/${pattern.source.replace(/\//g, '\\/')}/${pattern.flags}`

  const tsBody = [
    '/**',
    ' * @file http-messages.ts',
    ' * @module @homeos/shared/errors',
    ' * @brief HTTP 错误「英文文案/状态码 → 中文用户提示」的共享映射表。',
    ' *',
    ' * 生成物 —— 不要手改。真源：ops/contracts/http-messages.json',
    ` * 生成：${SCRIPT_REF}（--check 用于门禁）`,
    ' *',
    ' * 后端等价模块见 packages/shared_py/http/http_messages.py。',
    ' * 正则均不带 g 标志，可安全跨模块复用（无 lastIndex 状态）。',
    ' */',
    '',
    '/** 共享文案常量（关键词命中与状态码兜底共用） */',
    'export const HTTP_MESSAGE_TEXTS = {',
    ...Object.entries(source.texts).map(([key, value]) => `  ${key}: ${q(value)},`),
    '} as const',
    '',
    '/**',
    ' * HTTP 状态码 → 中文文案（仅两侧一致的条目）。',
    ' * 401 故意缺席：两端口径不同，由各端自行处理。',
    ' */',
    'export const HTTP_STATUS_MESSAGES: Readonly<Record<number, string>> = {',
    ...Object.entries(source.statusMessages).map(([status, textKey]) => `  ${status}: HTTP_MESSAGE_TEXTS.${textKey},`),
    '}',
    '',
    '/** 共享关键词匹配正则（两侧 source 完全一致的条目） */',
    'export const HTTP_MESSAGE_PATTERNS = {',
    ...source.patterns.map((pattern) => `  ${pattern.name}: ${tsRegexLiteral(pattern)},`),
    '} as const',
    '',
  ].join('\n')

  const pyBody = [
    '"""HTTP 错误文案与正则生成物 —— 不要手改。',
    '',
    '真源：``ops/contracts/http-messages.json``',
    `生成：\`\`${SCRIPT_REF}\`\`（\`\`--check\`\` 用于门禁）`,
    '',
    'TS 侧同一份生成物见 ``packages/shared/src/infra/errors/http-messages.ts``。',
    '"""',
    '',
    'from __future__ import annotations',
    '',
    'import re',
    '',
    'HTTP_MESSAGE_TEXTS: dict[str, str] = {',
    ...Object.entries(source.texts).map(([key, value]) => `    ${pyStr(key)}: ${pyStr(value)},`),
    '}',
    '',
    'HTTP_STATUS_MESSAGES: dict[int, str] = {',
    ...Object.entries(source.statusMessages).map(
      ([status, textKey]) => `    ${status}: HTTP_MESSAGE_TEXTS[${pyStr(textKey)}],`,
    ),
    '}',
    '',
    'HTTP_MESSAGE_PATTERNS: dict[str, re.Pattern[str]] = {',
    ...source.patterns.map((pattern) => {
      const reFlags = pattern.flags
        .split('')
        .map((flag) =>
          flag === 'i' ? 're.IGNORECASE' : flag === 'm' ? 're.MULTILINE' : flag === 's' ? 're.DOTALL' : '',
        )
        .filter(Boolean)
        .join(' | ')
      const flagsArg = reFlags ? `, ${reFlags}` : ''
      return `    ${pyStr(pattern.name)}: re.compile(${pyStr(pattern.source)}${flagsArg}),`
    }),
    '}',
    '',
    '__all__ = [',
    ...['HTTP_MESSAGE_PATTERNS', 'HTTP_MESSAGE_TEXTS', 'HTTP_STATUS_MESSAGES']
      .sort()
      .map((name) => `    ${pyStr(name)},`),
    ']',
    '',
  ].join('\n')

  return {
    ok: 'HTTP 错误文案生成物与 ops/contracts/http-messages.json 一致。',
    pending: [
      ['packages/shared/src/infra/errors/http-messages.ts', tsBody],
      ['packages/shared_py/http/http_messages.py', pyBody],
    ],
  }
}

const CONTRACTS = {
  'artifact-versions': artifactVersions,
  'embed-rules': embedRules,
  'feature-codes': featureCodes,
  'http-messages': httpMessages,
}

const names = selected.length ? selected : Object.keys(CONTRACTS)
for (const name of names) {
  if (!CONTRACTS[name]) fatal(`未知契约：${name}。可用：${Object.keys(CONTRACTS).join(' / ')}`)
}

if (checkOnly) {
  const drifted = []
  for (const name of names) {
    const result = CONTRACTS[name]()
    for (const [rel, body] of result.pending) {
      const target = path.join(repoRoot, rel)
      const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
      if (actual !== body) drifted.push(rel)
    }
    console.log(result.ok)
  }
  if (drifted.length) {
    console.error('契约生成物与真源不一致：')
    for (const rel of drifted) console.error(`  ✗ ${rel}`)
    console.error(`\n运行 \`${SCRIPT_REF}\` 重新生成。`)
    process.exit(1)
  }
} else {
  for (const name of names) {
    const result = CONTRACTS[name]()
    for (const [rel, body] of result.pending) {
      const target = path.join(repoRoot, rel)
      const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
      if (actual === body) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, body, 'utf8')
      console.log(`已更新 ${rel}`)
    }
    console.log(result.ok)
  }
}
