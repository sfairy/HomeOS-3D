/**
 * TS/JS/Vue/CSS 的注释抽取端：只负责定位与原文，分类交给 classify.mjs。
 *
 * 用 `@babel/parser` 而不是手写词法扫描：正则字面量与模板字符串里的 `//`、`/*` 会被
 * 简易扫描器误判成注释，导致报告里出现根本不存在的条目，反而增加复核成本。
 */
import { parse as parseScript } from '@babel/parser'
import { parse as parseSfc } from '@vue/compiler-sfc'
import postcss from 'postcss'

const PLUGINS = ['typescript', 'decorators-legacy', 'explicitResourceManagement', 'importAttributes']

function makeLocator(text) {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1)
  }
  return (offset) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (starts[mid] <= offset) low = mid
      else high = mid - 1
    }
    return { line: low + 1, column: offset - starts[low] }
  }
}

function placementOf(text, offset) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1
  return text.slice(lineStart, offset).trim() ? 'trailing' : 'own-line'
}

function blockStyleOf(raw) {
  const inner = raw.slice(2, -2).split('\n')
  if (inner.length === 1) return 'plain'
  const meaningful = inner.filter((line) => line.trim() !== '')
  if (meaningful.length === 0) return 'plain'
  return meaningful.every((line) => /^\s*\*/.test(line)) ? 'star' : 'plain'
}

function logicalOfBlock(raw) {
  const inner = raw.slice(2, -2)
  return inner
    .split('\n')
    .map((line) => line.replace(/^\s*\*?\s?/, '').trimEnd())
    .join('\n')
    .trim()
}

function collectScriptComments({ file, source, text, baseOffset, lang }) {
  const locate = makeLocator(source)
  const items = []
  let parsed
  try {
    parsed = parseScript(text, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      tokens: true,
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      plugins: PLUGINS,
    })
  } catch (error) {
    return { items, error: error.message }
  }

  for (const comment of parsed.comments ?? []) {
    const absStart = baseOffset + comment.start
    const absEnd = baseOffset + comment.end
    const startLoc = locate(absStart)
    const endLoc = locate(absEnd)
    const raw = text.slice(comment.start, comment.end)
    if (comment.type === 'CommentLine') {
      items.push({
        file,
        lang,
        kind: 'line-comment',
        startLine: startLoc.line,
        endLine: endLoc.line,
        startCol: startLoc.column,
        endCol: endLoc.column,
        placement: placementOf(source, absStart),
        scope: 'unknown',
        scopeKind: 'unknown',
        marker: raw.startsWith('//:') ? 'slash-colon' : 'slash',
        text: raw,
        logical: comment.value,
      })
      continue
    }
    const isJsdoc = raw.startsWith('/**')
    items.push({
      file,
      lang,
      kind: isJsdoc ? 'jsdoc' : 'block-comment',
      startLine: startLoc.line,
      endLine: endLoc.line,
      startCol: startLoc.column,
      endCol: endLoc.column,
      placement: placementOf(source, absStart),
      scope: 'unknown',
      scopeKind: 'unknown',
      marker: 'star',
      blockStyle: blockStyleOf(raw),
      text: raw,
      logical: logicalOfBlock(raw),
    })
  }

  const firstToken = (parsed.tokens ?? []).find((token) => token.type.label && token.type.label !== 'eof')
  return { items, firstCodeLine: firstToken ? locate(baseOffset + firstToken.start).line : 0 }
}

function firstCodeLineFromCss(text) {
  const lines = text.split('\n')
  let inBlock = false
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false
      continue
    }
    if (!trimmed) continue
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlock = true
      continue
    }
    return index + 1
  }
  return 0
}

function firstCodeLineFromText(text) {
  const lines = text.split('\n')
  let inBlock = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (inBlock) {
      if (line.includes('*/')) inBlock = false
      continue
    }
    if (!line) continue
    if (line.startsWith('//')) continue
    if (line.startsWith('/*')) {
      if (!line.includes('*/')) inBlock = true
      continue
    }
    if (line.startsWith('*')) continue
    return index + 1
  }
  return 0
}

export function extractScript(file, source, lang) {
  const result = collectScriptComments({ file, source, text: source, baseOffset: 0, lang })
  const meta = {
    __file: file,
    lang,
    lines: source.split('\n').length,
    parseError: Boolean(result.error),
    parseErrorText: result.error ?? null,
    firstCodeLine: result.firstCodeLine ?? firstCodeLineFromText(source),
  }
  return { items: result.items, meta }
}

/**
 * CSS 注释正文按行保留：这里若拍平成一行，按行重写时会把整段多行注释压成一条长句，
 * 代码没问题但可读性直接崩掉。
 */
function cssLogical(raw) {
  return raw
    .split('\n')
    .map((line) => line.replace(/^\s*\*?\s?/, '').trimEnd())
    .join('\n')
    .trim()
}

function collectCssComments({ file, source, text, baseOffset, lang }) {
  const locate = makeLocator(source)
  const items = []
  let root
  try {
    root = postcss.parse(text, { from: undefined })
  } catch (error) {
    return { items, error: error.message }
  }
  root.walkComments((comment) => {
    if (comment.source?.start?.offset === undefined) return
    const start = baseOffset + comment.source.start.offset
    const end = baseOffset + comment.source.end.offset + 1
    const startLoc = locate(start)
    // postcss 的 end.offset 指向注释最后一个字符；再 +1 会落到下一行的第一个字符，
    // 行号因此多算一行，删除时会连带吃掉紧随其后的选择器。
    const endLoc = locate(end - 1)
    items.push({
      file,
      lang,
      kind: 'css-comment',
      startLine: startLoc.line,
      endLine: endLoc.line,
      startCol: startLoc.column,
      endCol: endLoc.column,
      placement: placementOf(source, start),
      scope: 'style',
      scopeKind: 'style',
      marker: 'css',
      blockStyle: blockStyleOf(source.slice(start, end)),
      text: source.slice(start, end),
      logical: cssLogical(comment.text),
    })
  })
  return { items }
}

export function extractVue(file, source) {
  const items = []
  const meta = { __file: file, lang: 'vue', lines: source.split('\n').length, parseError: false, parseErrorText: null }
  let descriptor
  try {
    const parsed = parseSfc(source, { filename: file })
    descriptor = parsed.descriptor
    if (parsed.errors?.length) {
      meta.parseError = true
      meta.parseErrorText = parsed.errors.map((error) => String(error.message ?? error)).join('; ')
    }
  } catch (error) {
    meta.parseError = true
    meta.parseErrorText = error.message
    meta.firstCodeLine = firstCodeLineFromText(source)
    return { items, meta }
  }

  const locate = makeLocator(source)
  for (const block of [descriptor.script, descriptor.scriptSetup].filter(Boolean)) {
    const inner = collectScriptComments({
      file,
      source,
      text: block.content,
      baseOffset: block.loc.start.offset,
      lang: block.lang === 'ts' ? 'ts' : 'js',
    })
    if (inner.error) {
      meta.parseError = true
      meta.parseErrorText = [meta.parseErrorText, inner.error].filter(Boolean).join('; ')
    }
    items.push(...inner.items)
  }

  if (descriptor.template) {
    const base = descriptor.template.loc.start.offset
    // 模板注释直接扫 HTML 文本，不走 AST：Vue 的模板节点 loc 偏移在 SFC 里可能已经
    // 相对整份文件，再叠加块偏移就会整体错行，按错行的位置删除会吃掉相邻元素。
    const content = descriptor.template.content
    const pattern = /<!--([\s\S]*?)-->/g
    let match = pattern.exec(content)
    while (match !== null) {
      const start = base + match.index
      const end = start + match[0].length
      const startLoc = locate(start)
      const endLoc = locate(end - 1)
      items.push({
        file,
        lang: 'vue',
        kind: 'html-comment',
        startLine: startLoc.line,
        endLine: endLoc.line,
        startCol: startLoc.column,
        endCol: endLoc.column,
        placement: placementOf(source, start),
        scope: 'template',
        scopeKind: 'template',
        marker: 'html',
        blockStyle: 'plain',
        text: match[0],
        logical: match[1].trim(),
      })
      match = pattern.exec(content)
    }
  }

  for (const block of descriptor.styles ?? []) {
    const inner = collectCssComments({
      file,
      source,
      text: block.content,
      baseOffset: block.loc.start.offset,
      lang: 'vue',
    })
    if (inner.error) {
      meta.parseError = true
      meta.parseErrorText = [meta.parseErrorText, inner.error].filter(Boolean).join('; ')
    }
    items.push(...inner.items)
  }

  meta.firstCodeLine = firstCodeLineFromText(source)
  return { items, meta }
}

export function extractCss(file, source) {
  const result = collectCssComments({ file, source, text: source, baseOffset: 0, lang: 'css' })
  const meta = {
    __file: file,
    lang: 'css',
    lines: source.split('\n').length,
    parseError: Boolean(result.error),
    parseErrorText: result.error ?? null,
    firstCodeLine: firstCodeLineFromCss(source),
  }
  return { items: result.items, meta }
}
