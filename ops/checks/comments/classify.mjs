/**
 * 注释分类规则：Python 与 TS/Vue/CSS 共用的唯一判定入口。
 *
 * 规则集中在这里，是因为抽取端（ast / babel / postcss）只能回答「注释在哪」，
 * 而「算不算版本类、该删还是该改」必须是同一套标准 —— 否则同一句话在 .py 与 .ts 里
 * 会得到相反结论，报告就失去可复核性。
 */
import path from 'node:path'

/** 版本号默认匹配当前仓库在用的 0.7–0.9 与 1.x.y，避免把 0.3 秒这类度量当成版本。 */
export const DEFAULT_VERSION_PATTERN = String.raw`(?:v)?(?:0\.[789](?:\.[0-9x]+)?|1\.[0-9]+\.[0-9x]+)`

const UNIT_AFTER = String.raw`(?![0-9]|%|秒|毫秒|ms|px|em|rem|度|米|倍|hz|Hz|个|次|人|天|小时|分钟|元|GiB|MiB|KB|MB|GB)`

const DIRECTIVE_PATTERNS = [
  /^#!/,
  /^#\s*-?\*-\s*coding[:=]/i,
  /^#\s*coding[:=]/i,
  /\/\/\/\s*<reference/,
  /@ts-expect-error|@ts-ignore|@ts-nocheck|@ts-check/,
  /biome-ignore|eslint-disable|eslint-enable|prettier-ignore|@vite-ignore|webpackIgnore/,
  /sourceMappingURL=/,
  /sourceURL=/,
  /^#\s*(?:noqa|type:\s*ignore|pyright:|pragma:|fmt:|ruff:|nosec|pylint:|mypy:|isort:|flake8:)/i,
  /^#\s*region|^#\s*endregion/,
]

const WHY_PATTERN =
  /必须|禁止|不要|切勿|务必|注意|安全|并发|唯一|否则|会导致|会破坏|性能|单位|边界|上限|下限|不能|只能|仅|以免|避免|前提|约束|不变量|幂等|原子|加锁|超时|精度|顺序|静默|兜底|降级|永不|绝不|不得|别把|别用|别写|别改|别删|别忘|切忌|小心|当心|容易|误删|踩坑/

const HARD_HISTORY_PATTERN =
  /原来|原先|以前|曾(?:经)?|旧实现|旧代码|初版|最初|后来|改为|改成|替换掉|重构前|之前版本|之前是|之前用|之前写|迁移自|来自旧|previously|used to|formerly|originally/i

const SOFT_HISTORY_PATTERN = /旧版|历史上|历史实现|历史包袱|已移除|已废弃|尚未接线|待接|legacy|no longer/i
const SOFT_ADVERB_CODE = /(?:此前|上一次)[^。；\n]{0,6}(?:只|未|不|是|用|写|丢|漏|走|会|就|已|把|直接|恒|无|没有)/

function softHistoryHit(text) {
  return SOFT_HISTORY_PATTERN.test(text) || SOFT_ADVERB_CODE.test(text)
}

/** 行级剔除用：命中这些词且不含约束词的整行视为「叙述过去」而非「约束现在」。 */
const HISTORY_LINE_PATTERN = new RegExp(`${HARD_HISTORY_PATTERN.source}|${SOFT_HISTORY_PATTERN.source}`, 'i')

const API_HINT = /FastAPI|APIRouter|@router\.|@app\.(?:get|post|put|patch|delete)/

/** 剥离后这类残留说明句子已不完整，宁可交给人判断也不自动改。 */
const LEFTOVER_PATTERN = /（同）|^[:：]|^新增\s*[:：]/

export const AREA_RULES = [
  ['homeos/backend/', 'backend'],
  ['homeos/frontend/public/static/', 'frontend-static'],
  ['homeos/frontend/scripts/', 'frontend-scripts'],
  ['homeos/frontend/', 'frontend'],
  ['homeos-store/frontend/', 'store-frontend'],
  ['homeos-store/backend/', 'store-backend'],
  ['homeos-store/', 'store'],
  ['packages/shared-py/', 'packages-py'],
  ['packages/', 'packages'],
  ['ops/', 'ops'],
]

export function areaOf(file) {
  for (const [prefix, area] of AREA_RULES) {
    if (file.startsWith(prefix)) return area
  }
  return 'root'
}

function versionRe(pattern) {
  return new RegExp(String.raw`(?<![0-9A-Za-z_./-])(?:${pattern})${UNIT_AFTER}`, 'g')
}

/** 版本号出现的位置特征：句首、括号内、紧跟「与/对齐/自/从」或后接冒号。 */
const VERSION_LEAD = /(?:版本|自|从|与|同|对齐|较|比|新增|升级|公告|发布|收在|引入|迁移到)\s*$/
const VERSION_TRAIL = /^\s*(?:[:：]|后|起|之后|新增|引入)/

function isVersionRef(text, index, length) {
  const before = text.slice(Math.max(0, index - 14), index)
  const after = text.slice(index + length, index + length + 14)
  if (/https?:\/\/\S*$/.test(before)) return false
  if (/\/[\w.-]*$/.test(before) && /^\//.test(after)) return false
  if (/\d+\.$/.test(before) && /^\.\d/.test(after)) return false
  if (/:\d*$/.test(before)) return false
  // 反引号包住的字面量示例（``允许 `v0.7.2` 前缀``）不是版本注记。
  if (before.endsWith('`') && after.startsWith('`')) return false
  const value = text.slice(index, index + length).replace(/^v/, '')
  if (value.split('.').length >= 3) return true
  if (/(?:^|\n)\s*$/.test(before)) return true
  if (VERSION_LEAD.test(before)) return true
  if (VERSION_TRAIL.test(after)) return true
  if (/[（(【\[]\s*$/.test(before)) return true
  return false
}

function tidy(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .replace(/\s+([，。；：、）】」』!?！？]|\.)/g, '$1')
    .replace(/([，、])\s+(?=[0-9\u4e00-\u9fff])/g, '$1')
    .replace(/([（【「『(])\s+/g, '$1')
    .replace(/[（(]\s*[)）]/g, '')
    .replace(/^[\s，。、）】」』!?！？)\]]+/, '')
    .trim()
}

function buildCleanup(pattern) {
  const core = String.raw`(?:${pattern})`
  return [
    [new RegExp(String.raw`@since\s+${core}\S*`, 'g'), ''],
    [new RegExp(String.raw`@version\s+${core}\S*`, 'g'), ''],
    [new RegExp(String.raw`[（(\[【]\s*${core}(?:\s*[-~—～]\s*${core})?\s*[)）\]】]`, 'g'), ''],
    [new RegExp(String.raw`第\s*${core}\s*版`, 'g'), ''],
    [new RegExp(String.raw`版本\s*[:：]\s*${core}`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*[-~—～]\s*${core}`, 'g'), ''],
    [new RegExp(String.raw`[（(]\s*${core}\s*同\s*[)）]`, 'g'), '（同上）'],
    [new RegExp(String.raw`[（(]\s*${core}\s*口径\s*[)）]`, 'g'), '（同口径）'],
    [new RegExp(String.raw`${core}\s*的\s*新增的?\s*[:：]?\s*`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*新增的?\s*[:：]?\s*`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*的`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*起`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*[:：]\s*`, 'g'), ''],
    [new RegExp(String.raw`${core}\s*`, 'g'), ''],
  ]
}

function displayWidth(text) {
  let width = 0
  for (const char of text)
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(char)
      ? 2
      : 1
  return width
}

/** 标题条的分隔线靠全角破折号对齐：删掉版本号后按原显示宽度补回来。 */
function padRule(original, cleaned) {
  if (!/[─━]{5,}/.test(original)) return cleaned
  if (!/[─━]\s*$/.test(cleaned.trimEnd())) return cleaned
  const gap = displayWidth(original) - displayWidth(cleaned)
  if (gap <= 0) return cleaned
  const filler = /━/.test(cleaned) ? '━' : '─'
  return cleaned.trimEnd() + filler.repeat(Math.round(gap / 2))
}

/** 剥离版本标记：逐行处理，保留原本的段落结构，供按行渲染复用。 */
export function stripVersion(text, pattern = DEFAULT_VERSION_PATTERN) {
  const hits = []
  const scan = versionRe(pattern)
  let match = scan.exec(text)
  while (match !== null) {
    if (isVersionRef(text, match.index, match[0].length)) hits.push(match[0])
    match = scan.exec(text)
  }
  const rawLines = text.split('\n')
  if (hits.length === 0) return { text, lines: rawLines, hits }

  const cleanup = buildCleanup(pattern)
  const lines = rawLines.map((line) => {
    let out = line
    for (const [cleanPattern, replacement] of cleanup) out = out.replace(cleanPattern, replacement)
    out = tidy(out)
      .replace(/^[:：](?![A-Za-z_])/, '')
      .trim()
    return padRule(line, out)
  })
  return { text: tidy(lines.join(' ')), lines, hits }
}

function startsAwkward(text) {
  return /^(?:的|起|并且|而|则|于是|所以|即|也就是)/.test(text)
}

function residualMeaningful(original, stripped) {
  if (!stripped || stripped === original) return false
  if (stripped.length < 4) return false
  if (startsAwkward(stripped)) return false
  if (!/[\w\u4e00-\u9fff]/.test(stripped)) return false
  return true
}

function splitWords(text) {
  return text
    .split(/[^\w\u4e00-\u9fff]+/)
    .filter(Boolean)
    .map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase())
    .flatMap((part) => part.split(/[\s_]+/))
    .filter(Boolean)
}

/** 复述判定：注释里的词几乎都能在紧随其后的一行代码里找到，且不含约束词。 */
function looksRestating(text, lines, endLine) {
  const body = text.replace(/^[/#*!\s]+/, '').trim()
  if (!body || body.length > 30) return false
  if (WHY_PATTERN.test(body)) return false
  if (/[0-9]/.test(body)) return false
  if (/[。！？；：]/.test(body)) return false
  let next = ''
  for (let index = endLine; index < Math.min(endLine + 3, lines.length); index += 1) {
    const line = lines[index].trim()
    if (!line || /^[/#*]/.test(line)) continue
    next = line
    break
  }
  if (!next) return false
  const tokens = splitWords(body).filter((token) => token.length > 1)
  if (tokens.length === 0) return false
  const haystack = next.toLowerCase()
  const hit = tokens.filter((token) => haystack.includes(token)).length
  return hit / tokens.length >= 0.6
}

function headerRestatesFilename(text, file) {
  if (text.replace(/\s+/g, '').length > 40) return false
  if (WHY_PATTERN.test(text)) return false
  // 引用了另一个文件/模块的头注释是交叉引用，不是复述文件名。
  if (/[\w-]+\.(?:css|ts|js|vue|py|mjs)\b/.test(text.replace(file.split('/').pop() ?? '', ''))) return false
  if (/见|参见|详见|定义在|位于/.test(text)) return false
  const base = path.basename(file).replace(/\.[^.]+$/, '')
  const words = splitWords(base).filter((word) => word.length > 2)
  if (words.length === 0) return false
  const haystack = text.toLowerCase()
  const hit = words.filter((word) => haystack.includes(word)).length
  return hit / words.length >= 0.5
}

const LINE_RENDERERS = {
  hash: (line) => (line ? `# ${line}` : '#'),
  'hash-colon': (line) => (line ? `#: ${line}` : '#:'),
  slash: (line) => (line ? `// ${line}` : '//'),
  'slash-colon': (line) => (line ? `//: ${line}` : '//:'),
  css: (line) => `/* ${line} */`,
  html: (line) => `<!-- ${line} -->`,
}

/**
 * 去掉一行的注释标记，只保留正文。
 *
 * 按标记分支处理而不用一串正则顺序剥：`// **必须**` 这类行开头的星号是强调而不是
 * JSDoc 星号，顺序剥会把正文吃掉，改出来的注释会静默丢字。
 */
function stripLinePrefix(line) {
  const text = line.trimStart()
  if (text.startsWith('<!--'))
    return text
      .replace(/^<!--\s?/, '')
      .replace(/\s?-->\s*$/, '')
      .trimEnd()
  if (text.startsWith('-->')) return ''
  if (text.startsWith('//:')) return text.slice(3).replace(/^\s/, '').trimEnd()
  if (text.startsWith('//'))
    return text
      .replace(/^\/\/+/, '')
      .replace(/^\s/, '')
      .trimEnd()
  if (text.startsWith('/*!'))
    return text
      .slice(3)
      .replace(/^\s?/, '')
      .replace(/\s*\*\/\s*$/, '')
      .trimEnd()
  if (text.startsWith('/*'))
    return text
      .slice(2)
      .replace(/^\s?/, '')
      .replace(/\s*\*\/\s*$/, '')
      .trimEnd()
  if (text.startsWith('*/')) return ''
  if (text.startsWith('*')) return text.replace(/^\*+/, '').replace(/^\s/, '').trimEnd()
  if (text.startsWith('#:')) return text.slice(2).replace(/^\s/, '').trimEnd()
  if (text.startsWith('#')) return text.slice(1).replace(/^\s/, '').trimEnd()
  return text.trimEnd()
}

export function logicalLines(text) {
  return text.split('\n').map((line) => tidy(stripLinePrefix(line)))
}

/** 保留原样的注释正文行（只去掉标记前缀），用于行级剔除后按原排版重写。 */
function reindentDoc(logical, cleanedLines) {
  const sourceLines = logical.split('\n')
  return cleanedLines
    .map((line, index) => {
      const lead = (sourceLines[index] ?? '').match(/^\s*/)?.[0] ?? ''
      if (!line) return lead
      return lead + line
    })
    .join('\n')
}

export function commentLines(text) {
  return text.split('\n').map((line) => {
    const stripped = stripLinePrefix(line).trimEnd()
    return stripped.startsWith(' ') ? stripped.slice(1) : stripped
  })
}

const NARRATION_START = /^\s*(?:以前|原来|原先|此前|曾经|旧实现|旧代码|旧版|最初的|最初|初版|后来|当时|过去)/

function isHistoryLine(line) {
  if (!line.trim()) return false
  if (!NARRATION_START.test(line)) return false
  if (!HISTORY_LINE_PATTERN.test(line)) return false
  if (WHY_PATTERN.test(line)) return false
  return true
}

/** 剔除后仍像一句完整的话：不以承接词开头，且以标点收尾。 */
const CONTINUATION_START =
  /^\s*(?:而|且|并|就|则|才|但|不过|因此|所以|于是|否则|同时|还|也|都会|会让|都能|再从|再去|再算|等于)/
const SENTENCE_END = /[。．.!！?？]\s*$/
const TAIL_OK = /(?:[。．.!！?？]|[`）)\]】」』"”'])\s*$/

function pruneHistoryLines(lines) {
  const dropped = []
  const kept = []
  for (const line of lines) {
    if (isHistoryLine(line)) dropped.push(line)
    else kept.push(line)
  }
  const meaningful = kept.filter((line) => line.trim())
  if (meaningful.length === 0) {
    // 整条都在讲过去：只有每一行都是完整句子时才敢删（否则是跨行句子的一半）。
    if (dropped.every((line) => SENTENCE_END.test(line))) return null
    return undefined
  }
  // 被删的行必须自身是完整句子，否则会切断跨行句子、留下半截话。
  if (!dropped.every((line) => SENTENCE_END.test(line))) return undefined
  if (CONTINUATION_START.test(meaningful[0])) return undefined
  if (!TAIL_OK.test(meaningful[meaningful.length - 1])) return undefined
  if (WHY_PATTERN.test(dropped.join(''))) return undefined
  return kept
}

function renderBlock(item, lines) {
  const opener = item.text.startsWith('/**') ? '/**' : item.text.startsWith('/*!') ? '/*!' : '/*'
  if (item.blockStyle === 'plain') {
    if (lines.length === 1) return `${opener} ${lines[0]} */`
    return [opener, ...lines.map((line) => (line ? ` ${line}` : '')), ' */'].join('\n')
  }
  const parts = [opener, ...lines.map((line) => (line ? ` * ${line}` : ' *')), ' */']
  return parts.join('\n')
}

/** HTML 注释没有 `*` 前缀约定：续行缩进两个空格即可。 */
function renderHtml(lines) {
  if (lines.length === 1) return `<!-- ${lines[0]} -->`
  return ['<!--', ...lines.map((line) => (line ? `  ${line}` : '')), '-->'].join('\n')
}

/** 把新内容按原注释的外形重新渲染；无法还原外形的返回 null（交给人工）。 */
export function renderComment(item, lines) {
  if (item.kind === 'block-comment' || item.kind === 'jsdoc' || item.kind === 'css-comment') {
    return renderBlock(item, lines)
  }
  if (item.kind === 'html-comment') return renderHtml(lines)
  const render = LINE_RENDERERS[item.marker]
  if (!render) return null
  return lines.map(render).join('\n')
}

function finish(item, result) {
  return {
    ...result,
    id: item.id,
    area: item.area,
    file: item.file,
    lang: item.lang,
    kind: item.kind,
    startLine: item.startLine,
    endLine: item.endLine,
    startCol: item.startCol,
    endCol: item.endCol,
    placement: item.placement,
    scope: item.scope,
    text: item.text,
    logical: item.logical ?? '',
    lineCount: item.endLine - item.startLine + 1,
    proposed: result.proposed ?? null,
    proposedKind: result.proposedKind ?? null,
  }
}

/**
 * 对一条注释（可能是已按行合并的块）给出结论。
 *
 * action：delete 整条删除；rewrite 换成 proposed；review 需人判断；keep 保留。
 * confidence 只表示「按本套规则有多确定」，不表示业务判断正确。
 * suggested 给出 review 项的倾向（delete / rewrite / keep），供 approvals 按类批准。
 */
export function classifyItem(item, context) {
  const { lines, versions, file } = context
  const text = item.text
  const logical = item.logical ?? ''
  const flags = []

  if (item.kind !== 'docstring' && DIRECTIVE_PATTERNS.some((pattern) => pattern.test(text.trim()))) {
    return finish(item, {
      category: 'directive',
      action: 'keep',
      suggested: 'keep',
      confidence: 'high',
      protected: true,
      reason: 'lint/运行时指令',
      tags: ['directive'],
    })
  }
  if (item.kind === 'shebang' || item.kind === 'encoding') {
    return finish(item, {
      category: 'directive',
      action: 'keep',
      suggested: 'keep',
      confidence: 'high',
      protected: true,
      reason: item.kind,
      tags: [item.kind],
    })
  }

  const stripped = stripVersion(logical, versions)
  const hasVersion = stripped.hits.length > 0
  const hardHistory = HARD_HISTORY_PATTERN.test(logical)
  const softHistory = softHistoryHit(logical)
  const hasHistory = hardHistory || softHistory
  const hasWhy = WHY_PATTERN.test(logical)

  if (hasVersion) flags.push('version')
  if (hasHistory) flags.push('history')
  if (hardHistory) flags.push('hard-history')
  if (softHistory) flags.push('soft-history')
  if (hasWhy) flags.push('why')

  const isDocLike = item.kind === 'docstring' || item.kind === 'attribute-docstring' || item.kind === 'jsdoc'
  const isFieldDoc = item.kind === 'field-doc'
  const isSingleLine = item.startLine === item.endLine
  const isHeader =
    item.placement === 'own-line' &&
    (item.scope === 'module' ? item.startLine <= Math.max(1, context.firstCodeLine) : item.startLine === 1)
  const isApiDoc = isDocLike && API_HINT.test(context.source)
  const isTypedJsdoc =
    item.kind === 'jsdoc' &&
    /@(?:type|param|returns?|template|typedef|satisfies|deprecated|example|see)\b/.test(logical)

  if (isDocLike && context.usesDoc && item.scope === 'module') {
    return finish(item, {
      category: 'api-doc',
      action: 'keep',
      suggested: 'keep',
      confidence: 'high',
      protected: true,
      reason: '模块 __doc__ 参与运行期输出（argparse 等）',
      tags: ['api-doc', ...flags],
    })
  }

  if (hasVersion) {
    const clean = stripped.text
    const reason = `剥离版本标记：${stripped.hits.join(' / ')}`
    const reviewItem = (why) =>
      finish(item, {
        category: hasHistory ? 'mixed' : 'version',
        action: 'review',
        suggested: 'rewrite',
        confidence: 'medium',
        protected: false,
        reason: `${reason}${why}`,
        tags: flags,
        proposed: clean,
      })
    const trivial = clean.length < 4 || !/[\w\u4e00-\u9fff]/.test(clean)
    if (trivial) {
      if (isDocLike) return reviewItem('；文档串需人工确认删改范围')
      return finish(item, {
        category: 'version',
        action: 'delete',
        suggested: 'delete',
        confidence: 'high',
        protected: false,
        reason: '整条仅为版本标记',
        tags: flags,
      })
    }
    const isStringDoc = item.kind === 'docstring' || item.kind === 'attribute-docstring'
    const rendered = isStringDoc ? reindentDoc(logical, stripped.lines) : renderComment(item, stripped.lines)
    if (rendered === null) return reviewItem('；外形无法自动还原，需人工改写')
    if (!residualMeaningful(logical, clean)) return reviewItem('；剥离后句子不完整，需人工改写')
    if (LEFTOVER_PATTERN.test(clean)) return reviewItem('；剥离后可能留下悬空措辞，需人工确认')
    return finish(item, {
      category: hasHistory ? 'mixed' : 'version',
      action: 'rewrite',
      suggested: 'rewrite',
      confidence: hasHistory ? 'medium' : 'high',
      protected: false,
      reason,
      tags: flags,
      proposed: rendered,
      proposedKind: isStringDoc ? 'docstring' : 'comment',
    })
  }

  if (hasHistory) {
    if (isFieldDoc) {
      return finish(item, {
        category: 'history',
        action: 'review',
        suggested: 'rewrite',
        confidence: 'low',
        protected: false,
        reason: '字段注释含历史叙述，需人工改写',
        tags: flags,
      })
    }

    // 文档串与样式注释不能按行乱删：只能整条判断，或交给人。
    const linePrunable = !isDocLike && item.kind !== 'html-comment'
    if (linePrunable) {
      const kept = pruneHistoryLines(commentLines(text))
      if (kept === undefined) {
        return finish(item, {
          category: 'history',
          action: 'review',
          suggested: 'rewrite',
          confidence: 'low',
          protected: false,
          reason: '历史叙述与当前约束交织在同一句里，需人工改写',
          tags: flags,
        })
      }
      if (kept === null) {
        return finish(item, {
          category: 'history',
          action: 'delete',
          suggested: 'delete',
          confidence: hardHistory ? 'high' : 'medium',
          protected: false,
          reason: '整条都在叙述旧实现，无约束信息',
          tags: flags,
        })
      }
      if (kept.length === commentLines(text).length) {
        return finish(item, {
          category: 'history',
          action: 'review',
          suggested: 'rewrite',
          confidence: 'low',
          protected: false,
          reason: '历史叙述与当前约束交织在同一句里，需人工改写',
          tags: flags,
        })
      }
      const rendered = renderComment(item, kept)
      const leftover = kept.join('').replace(/\s+/g, '')
      if (rendered && leftover.length >= 4 && !LEFTOVER_PATTERN.test(kept.join(''))) {
        return finish(item, {
          category: 'history',
          action: 'rewrite',
          suggested: 'rewrite',
          confidence: hardHistory ? 'high' : 'medium',
          protected: false,
          reason: '剔除叙述旧实现的行，保留约束与机制',
          tags: flags,
          proposed: rendered,
          proposedKind: 'comment',
        })
      }
      return finish(item, {
        category: 'history',
        action: 'review',
        suggested: 'rewrite',
        confidence: 'low',
        protected: false,
        reason: '剔除后剩余内容不完整，需人工改写',
        tags: flags,
      })
    }

    if (isDocLike && !hasWhy && pruneHistoryLines(commentLines(text)) === null) {
      return finish(item, {
        category: 'history',
        action: 'review',
        suggested: 'delete',
        confidence: 'medium',
        protected: false,
        reason: '文档串整段都在叙述旧实现（删除会动到签名说明）',
        tags: flags,
      })
    }
    return finish(item, {
      category: 'history',
      action: 'review',
      suggested: 'rewrite',
      confidence: 'low',
      protected: false,
      reason: '文档串/样式注释含历史叙述，需人工改写',
      tags: flags,
    })
  }

  if (isFieldDoc) {
    return finish(item, {
      category: 'field-doc',
      action: 'keep',
      suggested: 'keep',
      confidence: 'high',
      protected: true,
      reason: '字段语义文档',
      tags: ['field-doc'],
    })
  }

  if (isDocLike) {
    if (isTypedJsdoc) {
      return finish(item, {
        category: 'api-doc',
        action: 'keep',
        suggested: 'keep',
        confidence: 'high',
        protected: true,
        reason: 'JSDoc 类型契约',
        tags: ['api-doc'],
      })
    }
    if (isApiDoc) {
      return finish(item, {
        category: 'api-doc',
        action: 'keep',
        suggested: 'keep',
        confidence: 'high',
        protected: true,
        reason: '接口/公共 API 文档串',
        tags: ['api-doc'],
      })
    }
    if (looksRestating(logical, lines, item.endLine)) {
      // 单行 JSDoc 只是属性名换个说法（`/** Tab ID */`），删掉不损失契约；
      // 多行文档串通常还带着行为说明，仍交给人判断。
      return finish(item, {
        category: 'restatement',
        action: item.kind === 'jsdoc' && isSingleLine ? 'delete' : 'review',
        suggested: 'delete',
        confidence: 'medium',
        protected: false,
        reason: '文档串仅复述签名/标识符',
        tags: ['restatement'],
      })
    }
    return finish(item, {
      category: 'keep',
      action: 'keep',
      suggested: 'keep',
      confidence: 'medium',
      protected: false,
      reason: '文档串保留（非版本/历史）',
      tags: [],
    })
  }

  if (isHeader) {
    if (headerRestatesFilename(logical, file)) {
      return finish(item, {
        category: 'module-header',
        action: 'delete',
        suggested: 'delete',
        confidence: 'medium',
        protected: false,
        reason: '模块头仅在复述文件名',
        tags: ['module-header'],
      })
    }
    return finish(item, {
      category: 'module-header',
      action: 'keep',
      suggested: 'keep',
      confidence: 'medium',
      protected: false,
      reason: '模块头保留（非版本/历史）',
      tags: ['module-header'],
    })
  }

  if (looksRestating(logical, lines, item.endLine)) {
    return finish(item, {
      category: 'restatement',
      action: 'delete',
      suggested: 'delete',
      confidence: 'medium',
      protected: false,
      reason: '注释与紧邻代码同义',
      tags: ['restatement'],
    })
  }

  return finish(item, {
    category: 'keep',
    action: 'keep',
    suggested: 'keep',
    confidence: 'medium',
    protected: false,
    reason: '无版本/历史标记',
    tags: [],
  })
}
