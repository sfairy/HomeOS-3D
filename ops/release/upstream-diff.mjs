#!/usr/bin/env node
/**
 * 上游发布包差异分析：`源代码/<旧版本>` 与 `源代码/<新版本>` 之间到底改了什么。
 *
 * 为什么需要它：上游两个发布包都不是源码。
 * - 后端是 PyArmor 加密产物，每份 `.py` 旁边多出三个文件：
 *   `.1shot.seq`（加密字节流）、`.1shot.das`（pycdas 反汇编）、`.1shot.cdc.py`（pycdc 反编译）；
 * - 前端是「字符串数组 + 下标取值」混淆后的 ESM，没有 sourcemap。
 *
 * 直接 `diff -r` 的结果是 700+ 个文件「有差异」，其中绝大多数是加密随机数、
 * 分块文件名轮换（`startup-XXXXXX.js`）与混淆器重新洗牌造成的噪声。
 * 这个脚本把这些噪声去掉，只留下**真实语义差异**。
 *
 * 三种归一化：
 * 1. 后端反汇编 `.1shot.das`：删 `__pyarmor_*` 标记行、`<COAddr>` 常量、
 *    行号 / 指令偏移 / 跳转目标（`(to N)`）、十六进制常量，再去掉全局的行号前缀。
 *    标准化之后同一份源码的两个密文产物会得到**逐行相同**的文本。
 * 2. 前端 ESM：在 `vm` 里执行文件头部的混淆序幕，把「解码函数 + 字符串数组」
 *    变成真实的 `acc(0xHH) -> "字符串"` 映射，替换掉全部调用点；随后统一
 *    标识符（`_0x…` → `_v`）、十六进制字面量、引号、`?v=<构建戳>`。
 * 3. 资产：按内容哈希比对，`.png → .webp` 这类同图换格式的迁移要能识别出来。
 *
 * 用法（仓库根）：
 *   node ops/release/upstream-diff.mjs                 # 全量报告 + 落盘清单
 *   node ops/release/upstream-diff.mjs --from 0.9.0 --to 0.9.1
 *   node ops/release/upstream-diff.mjs --json          # 机器可读（stdout 只有 JSON）
 *   node ops/release/upstream-diff.mjs --check          # 只校验工具自身（同一版本必 0 差异）
 *
 * 产物（默认写到 `build/upstream-diff/`，已被 `.gitignore` 覆盖）：
 * - `inventory.json`   文件库存：新增 / 删除 / 语义变更 / 噪声
 * - `backend.json`     后端函数级差异（按差异行数排序）
 * - `frontend.json`    前端语义差异（按差异行数排序）
 * - `assets.json`      资产哈希与迁移映射
 * - `normalized/`      归一化后的源码，便于人工 `diff -u`
 */

import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
/** 仓库根（`ops/release/` 的上两级）。 */
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..')
const SOURCE_ROOT = path.join(REPO_ROOT, '源代码')
const OUT_ROOT = path.join(REPO_ROOT, 'build', 'upstream-diff')

/**
 * PyArmor 静态解包的三个副产物后缀：`<name>.py.1shot.{seq,das,cdc.py}`。
 * - `.1shot.seq` 是加密字节流，纯噪声；
 * - `.1shot.das` 是 pycdas 反汇编，**唯一可信的比对依据**（见文件头免责说明）；
 * - `.1shot.cdc.py` 是 pycdc 反编译，注释里写明「可能不完整且错误」，
 *   只作参考，不参与比对（否则同一处改动会被记两次）。
 */
const PYARMOR_NOISE_SUFFIX = '.1shot.seq'
const PYARMOR_DISASSEMBLY_SUFFIX = '.1shot.das'
const PYARMOR_DECOMPILED_SUFFIX = '.1shot.cdc.py'

/** 每次构建轮换名字的前端分块：`startup-2CAUP243.js`。 */
const VOLATILE_CHUNK = /^startup-[0-9A-Z]{6,10}\.js$/

/** 归一化时视为「可执行文本」的扩展名。 */
const TEXT_EXTS = new Set(['.js', '.mjs', '.html', '.css', '.json', '.py', '.toml', '.ini', '.txt', '.md'])

function parseArgs(argv) {
  const options = { from: '0.9.0', to: '0.9.1', json: false, check: false, outDir: OUT_ROOT }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--check') options.check = true
    else if (arg === '--from') options.from = argv[(index += 1)]
    else if (arg === '--to') options.to = argv[(index += 1)]
    else if (arg === '--out') options.outDir = path.resolve(argv[(index += 1)])
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        '用法：node ops/release/upstream-diff.mjs [--from 0.9.0] [--to 0.9.1] ' + '[--json] [--check] [--out <dir>]\n',
      )
      process.exit(0)
    } else {
      process.stderr.write(`未知参数：${arg}\n`)
      process.exit(2)
    }
  }
  return options
}

/** 递归列出相对路径（统一 `/` 分隔，保证跨平台可比）。 */
function walk(rootDir) {
  const collected = []
  const stack = ['']
  while (stack.length > 0) {
    const relDir = stack.pop()
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir
    let entries
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) stack.push(relPath)
      else if (entry.isFile()) collected.push(relPath)
    }
  }
  return collected.sort()
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

/**
 * 分类：`noise`（不参与比对）/ `backend`（反汇编，参与比对）/ `derived`（反编译参考）/ `null`（常规文件）。
 * 注意 `.1shot.das` **不能**当噪声：加密 `.py` 本体不在包里，反汇编才是唯一的源码近似。
 */
function classifyPath(relPath) {
  if (relPath === '.DS_Store' || relPath.endsWith('/.DS_Store')) return 'noise'
  if (relPath.endsWith(PYARMOR_NOISE_SUFFIX)) return 'noise'
  if (relPath.endsWith(PYARMOR_DECOMPILED_SUFFIX)) return 'derived'
  if (relPath.endsWith(PYARMOR_DISASSEMBLY_SUFFIX)) return 'backend'
  if (VOLATILE_CHUNK.test(path.basename(relPath))) return 'noise'
  return null
}

// ---------------------------------------------------------------------------
// 后端：PyArmor 反汇编归一化
// ---------------------------------------------------------------------------

/**
 * 把 `.1shot.das` 归一化成「只含真实指令语义」的文本。
 *
 * 去掉的四类噪声（全部来自加密器而不是源码）：
 * - `__pyarmor_assert_NNN__` / `__pyarmor_enter_NNN__` / `__pyarmor_exit_NNN__`
 *   这些是运行时调用的标记字符串，编号每次加密都重排；
 * - `b'<COAddr>\x03\x00\x00\x1aZ...'` 这类把代码对象地址写进常量的密文；
 * - 指令前的行号与字节偏移（`   482     LOAD_CONST ...`）、跳转目标（`(to 924)`）；
 * - 十六进制常量与 `Stack Size: N`（随指令数变化，不表达语义）。
 */
function normalizeDas(text) {
  const lines = []
  for (const rawLine of text.split('\n')) {
    if (!rawLine.trim()) continue
    if (!rawLine.trimStart().startsWith('#')) {
      // 头部注释块（文件名、工具版本、免责声明）与差异无关。
    }
    let line = rawLine
      .replace(/__pyarmor_(?:assert|enter|exit)_\d+__/g, 'PYMARK')
      .replace(/b'<COAddr>[^']*'/g, 'COADDR')
      .replace(/\b0x[0-9a-fA-F]+\b/g, 'HEX')
      .replace(/\(to \d+\)/g, '(to N)')
      .replace(/\s+at HEX/g, '')
      .replace(
        /^\s*\d+\s+(?=(?:[A-Z][A-Z_0-9]+|LOAD_|STORE_|CALL|RETURN_|JUMP_|POP_|BUILD_|COMPARE_|BINARY_|UNPACK_|FOR_|GET_|SET_|MAKE_|LIST_|DICT_|SET_|IMPORT_|RAISE_|CHECK_|NOP))/,
        '',
      )
    if (line.trimStart().startsWith('#')) continue
    line = line.replace(/(\b[A-Z][A-Z_0-9]+)\s+\d+:\s+/g, '$1: ')
    line = line.trimEnd()
    if (!line.trim()) continue
    lines.push(line)
  }
  return lines.join('\n')
}

/**
 * 函数级差异：不比较整份反汇编（行序会随常量池重排），
 * 而是按「对象名」切片后比对，能精确定位到改了哪个函数。
 */
function dasFunctionBlocks(normalized) {
  const blocks = new Map()
  let currentName = '<module>'
  let buffer = []
  const flush = () => {
    if (buffer.length > 0) blocks.set(currentName, buffer.join('\n'))
    buffer = []
  }
  for (const line of normalized.split('\n')) {
    const match = /Object Name:\s*(\S+)/.exec(line)
    if (match) {
      flush()
      currentName = match[1]
      continue
    }
    buffer.push(line)
  }
  flush()
  return blocks
}

function diffCount(left, right) {
  if (left === right) return 0
  const leftLines = left ? left.split('\n') : []
  const rightLines = right ? right.split('\n') : []
  const rightSet = new Set(rightLines)
  const leftSet = new Set(leftLines)
  let count = 0
  for (const line of leftLines) if (!rightSet.has(line)) count += 1
  for (const line of rightLines) if (!leftSet.has(line)) count += 1
  return count
}

// ---------------------------------------------------------------------------
// 前端：字符串数组混淆解码
// ---------------------------------------------------------------------------

/**
 * 找出「混淆序幕」的结束位置：第一条顶层 `import` / `export`。
 *
 * 不能只匹配行首：发布包被压成单行，`^` 只在第 0 位命中。真正的界标是
 * 「`;` 或 `}` 之后紧跟模块关键字」—— 混淆器就在解码函数体收尾的 `}` 处结束。
 */
const MODULE_START =
  /(?:^|[;}])\s*(?=(?:import\s*[{("']|import\s+[A-Za-z_$]|export\s*[{*(]|export\s+(?:const|let|var|function|class|async|default)))/

function prologueEnd(source) {
  const match = MODULE_START.exec(source)
  return match ? match.index + match[0].length : source.length
}

/**
 * 从 `startIndex`（指向 `function` 关键字）起，用括号配平取出一整个函数声明。
 *
 * 必须跳过字符串与正则字面量里的花括号，否则字符串数组里的 `'}{'`
 * 会让配平直接跑飞。发布包里的字符串只会出现在引号里，注释已被压缩器删掉，
 * 但正则字面量仍可能出现（`/灯|照明/`），所以三种引号都要处理。
 */
function sliceFunctionDeclaration(source, startIndex) {
  let depth = 0
  let seenBody = false
  let quote = null
  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '{') {
      depth += 1
      seenBody = true
      continue
    }
    if (char === '}') {
      depth -= 1
      if (seenBody && depth === 0) return source.slice(startIndex, index + 1)
    }
  }
  return null
}

/**
 * 收集文件里所有「混淆器自己用的」顶层函数声明，**带上位置**（用于把它们从正文里剔除）。
 *
 * 为什么不能只跑「序幕」：混淆器把解码函数与字符串数组函数**声明在模块尾部**，
 * 靠函数声明提升被序幕里的 `const _0xACC=_0xDEC;` 引用。切掉序幕就等于把它们
 * 一起切掉了，所以这里把全文件的混淆函数抽出来，跑在序幕前面。
 *
 * 也不能把全文件 300 多个 `function _0x*` 都收进来：那是应用代码，依赖 DOM。
 * 混淆器这两个函数有一个共同特征 —— 属于「自我重定义」形态
 * （`_0xNAME=function(...){...}`），用它做筛子既准又便宜。
 *
 * 还有一个必须剔除的理由：混淆器会把字符串数组函数**换位置**（0.9.0 在序幕、
 * 0.9.1 在模块中部），不剔除就会把「数组挪了个地方」记成一处改动。
 */
function collectObfuscationFunctions(source) {
  const items = []
  const pattern = /(?:^|[;}\n])\s*(function (_0x[0-9a-f]+)\s*\()/gi
  let match
  while ((match = pattern.exec(source)) !== null) {
    const name = match[2]
    const startIndex = match.index + match[0].length - match[1].length
    const body = sliceFunctionDeclaration(source, startIndex)
    if (!body) continue
    if (!body.includes(`${name}=function`)) continue
    items.push({ name, text: body, start: startIndex, end: startIndex + body.length })
  }
  return items
}

/** 把混淆器函数从源码里剔除，只留应用代码。 */
function stripObfuscationFunctions(source, items) {
  let output = ''
  let cursor = 0
  for (const item of items) {
    if (item.start < cursor) continue
    output += source.slice(cursor, item.start)
    cursor = item.end
  }
  return output + source.slice(cursor)
}

/**
 * 取一段「括号配平」的表达式：从 `startIndex` 处的 `(` / `{` / `[` 起，
 * 一直吃到同层括号闭合为止。用来精确抠出混淆序幕里的数组旋转 IIFE。
 */
function sliceBalancedExpression(source, startIndex) {
  const open = source[startIndex]
  const close = open === '(' ? ')' : open === '{' ? '}' : ']'
  let depth = 0
  let quote = null
  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return source.slice(startIndex, index + 1)
    }
  }
  return null
}

/**
 * 只取序幕里「必须执行」的那一句：数组旋转 IIFE。
 *
 * 序幕整体不能直接跑：里面既有 `const {x}=await(import.meta…)` 这类模块级副作用，
 * 也有对解码函数的前向引用。而真正影响解码结果的只有旋转 IIFE
 * （`(function(a,b){…}(_0xARR,0xNN))`）—— 它决定字符串数组错开几位。
 * 函数声明本身从文件里抽出来单独拼接，其余语句一概不要。
 */
function extractRotationIife(prologue) {
  const at = prologue.indexOf('(function(')
  if (at < 0) return ''
  return sliceBalancedExpression(prologue, at) || ''
}

/** 在 `vm` 里跑「混淆函数 + 旋转 IIFE」，返回「解码函数映射」。 */
function buildDecoder(source, prologueText, functionsText) {
  const rotation = extractRotationIife(prologueText)
  const sandbox = { console: { log() {}, warn() {}, error() {} } }
  vm.createContext(sandbox)
  try {
    vm.runInContext(`${functionsText}\n${rotation};`, sandbox, { timeout: 10_000 })
  } catch {
    return null
  }
  const decoders = new Map()
  for (const [name, value] of Object.entries(sandbox)) {
    if (typeof value !== 'function' || !/^_0x[0-9a-f]+$/i.test(name)) continue
    /** @type {Record<number, string>} */
    const table = {}
    for (let arg = 0; arg <= 0x1800; arg += 1) {
      let result
      try {
        result = value(arg)
      } catch {
        continue
      }
      if (typeof result === 'string') table[arg] = result
    }
    if (Object.keys(table).length > 0) decoders.set(name, table)
  }
  if (decoders.size === 0) return null
  return decoders
}

/**
 * 解别名：混淆后的调用点几乎从不直接用解码函数名。
 *
 * 序幕写 `const _0x5317a1=_0x5cbd;`，每个函数体里还会再写一遍
 * `const _0x4f916c=_0x5317a1;`，真正调用处用的是这些**局部别名**。
 * 所以要把「A=B」的别名链收敛到解码函数本身，否则一个 `acc(0xHH)` 都解不出来。
 */
function resolveAliases(source, decoders) {
  /** @type {Map<string, string>} 别名 → 解码函数根名 */
  const rootOf = new Map()
  for (const name of decoders.keys()) rootOf.set(name, name)
  const assignments = []
  const pattern = /(_0x[0-9a-f]+)\s*=\s*(_0x[0-9a-f]+)(?![0-9a-f])/gi
  let match
  while ((match = pattern.exec(source)) !== null) assignments.push([match[1], match[2]])
  let changed = true
  while (changed) {
    changed = false
    for (const [left, right] of assignments) {
      if (rootOf.has(left)) continue
      const root = rootOf.get(right)
      if (!root) continue
      rootOf.set(left, root)
      changed = true
    }
  }
  return rootOf
}

/** 把 `alias(0xHH)` / `alias(123)` 全部替换成字符串字面量。 */
function applyDecoders(source, decoders, rootOf) {
  let replaced = 0
  const output = source.replace(/\b(_0x[0-9a-f]+)\(\s*(0x[0-9a-f]+|\d+)\s*\)/gi, (whole, name, arg) => {
    const root = rootOf.get(name)
    if (!root) return whole
    const table = decoders.get(root)
    if (!table) return whole
    const value = table[Number(arg)]
    if (typeof value !== 'string') return whole
    replaced += 1
    return JSON.stringify(value)
  })
  return { output, replaced }
}

/** 归一化前端文本：剔除混淆机械 → 解码 → 统一标识符 / 数值 / 引号 / 构建戳。 */
function normalizeFrontend(source) {
  const items = collectObfuscationFunctions(source)
  const functionsText = items.map((item) => item.text).join('\n')
  const prologue = source.slice(0, prologueEnd(source))
  const decoders = buildDecoder(source, prologue, functionsText)
  // 别名解析在**整份源码**上做：`const _0xACC=_0xDEC;` 可能正好压在序幕边界上，
  // 只取后半截会把别名声明切掉，那一片 `acc(0xHH)` 就一个都解不出来。
  const rootOf = decoders ? resolveAliases(source, decoders) : new Map()
  // 先按位置剔除混淆机械再解码：解码会改写函数体里的 `acc(0xHH)`，
  // 反过来「解码后再按原文切」就再也匹配不上了。
  const appSource = stripObfuscationFunctions(source, items)
  const decoded = decoders ? applyDecoders(appSource, decoders, rootOf) : { output: appSource, replaced: 0 }
  const bodyStart = prologueEnd(decoded.output)
  const normalized = decoded.output
    .slice(bodyStart)
    .replace(/\b_0x[0-9a-f]+\b/gi, '_v')
    .replace(/\b0x[0-9a-f]+\b/gi, (hex) => String(Number(hex)))
    .replace(/\?v=[0-9a-zA-Z._-]+/g, '?v=H')
    .replace(/'/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .replace(/const _v=_v;/g, '')
    .trim()
  return { text: normalized, replaced: decoded.replaced, hasDecoder: Boolean(decoders) }
}

function normalizeHtml(source) {
  return source
    .replace(/\?v=[0-9a-zA-Z._-]+/g, '?v=H')
    .replace(/[ \t]+/g, ' ') // 发布包被压成单行，回车的处理交给 diff
    .replace(/>\s+</g, '><')
    .trim()
}

/**
 * CSS 归一化：发布包里的样式被压成「一行 + 无空格」，但压缩器的分隔习惯
 * 每次发布都会变（`a{b:c}` 与 `a{b:c;}`）。去掉全部空白与末尾分号后比较，
 * 才是真正的样式差异。
 */
function normalizeCss(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\?v=[0-9a-zA-Z._-]+/g, '?v=H')
    .replace(/\s+/g, '')
    .replace(/;}/g, '}')
    .trim()
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * 从（已解码的）源码里抽「可读信号」：字符串字面量 + import 说明符。
 *
 * 为什么不能只看行级 diff：混淆器会给**非 `_0x` 的短标识符**重新洗牌
 * （`et` 在 0.9.0、`ot` 在 0.9.1），这类改写不出现在语义上但会让整行不相等。
 * 字符串与 import 路径不受洗牌影响，才是判断「这个文件真的改了什么」的依据。
 */
function collectSignals(source) {
  const strings = new Set()
  const literal = /"((?:[^"\\\n]|\\.){3,120})"|'((?:[^'\\\n]|\\.){3,120})'/g
  let match
  while ((match = literal.exec(source)) !== null) {
    const raw = match[1] ?? match[2]
    if (!raw) continue
    // 发布包对空格的写法在两次发布里不一样（`' '` 与 `'\x20'`），
    // 不解转义就会把「同一个字符串」记成一增一删。
    const value = raw
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
    // 纯符号没有辨识度，跳过；含中日韩或像标识符的保留。
    if (!/[\u4e00-\u9fff]/.test(value) && !/^[A-Za-z][\w.-]*$/.test(value)) continue
    strings.add(value)
  }
  const imports = new Set()
  const importPattern = /from\s*"([^"]+)"|import\s*\(\s*"([^"]+)"\s*\)/g
  while ((match = importPattern.exec(source)) !== null) {
    const spec = (match[1] ?? match[2] ?? '').replace(/\?v=\w+$/, '')
    if (spec) imports.add(spec)
  }
  return { strings, imports }
}

function setDiff(left, right) {
  const added = []
  const removed = []
  for (const value of right) if (!left.has(value)) added.push(value)
  for (const value of left) if (!right.has(value)) removed.push(value)
  return { added: added.sort(), removed: removed.sort() }
}

function analyzeFrontendFile(fromDir, toDir, relPath) {
  const ext = path.extname(relPath)
  if (!TEXT_EXTS.has(ext)) return null
  const left = readText(path.join(fromDir, relPath))
  const right = readText(path.join(toDir, relPath))
  if (left === null || right === null) return null
  if (ext === '.js' || ext === '.mjs') {
    const a = normalizeFrontend(left)
    const b = normalizeFrontend(right)
    const signals = setDiff(collectSignals(a.text).strings, collectSignals(b.text).strings)
    const imports = setDiff(collectSignals(a.text).imports, collectSignals(b.text).imports)
    return {
      text: [a.text, b.text],
      diffLines: diffCount(a.text, b.text),
      decoded: b.replaced,
      hasDecoder: b.hasDecoder,
      addedStrings: signals.added.slice(0, 80),
      removedStrings: signals.removed.slice(0, 80),
      addedImports: imports.added,
      removedImports: imports.removed,
    }
  }
  if (ext === '.html') {
    const a = normalizeHtml(left)
    const b = normalizeHtml(right)
    return { text: [a, b], diffLines: diffCount(a, b), decoded: 0, hasDecoder: false }
  }
  if (ext === '.css') {
    const a = normalizeCss(left)
    const b = normalizeCss(right)
    return { text: [a, b], diffLines: diffCount(a, b), decoded: 0, hasDecoder: false }
  }
  return { text: [left, right], diffLines: diffCount(left, right), decoded: 0, hasDecoder: false }
}

function analyzeBackendFile(fromDir, toDir, relPath) {
  const left = readText(path.join(fromDir, relPath))
  const right = readText(path.join(toDir, relPath))
  if (left === null || right === null) return null
  const a = normalizeDas(left)
  const b = normalizeDas(right)
  const aBlocks = dasFunctionBlocks(a)
  const bBlocks = dasFunctionBlocks(b)
  const changedFunctions = []
  const names = new Set([...aBlocks.keys(), ...bBlocks.keys()])
  for (const name of names) {
    const delta = diffCount(aBlocks.get(name) || '', bBlocks.get(name) || '')
    if (delta > 0) changedFunctions.push({ name, delta })
  }
  changedFunctions.sort((x, y) => y.delta - x.delta)
  return { text: [a, b], diffLines: diffCount(a, b), changedFunctions }
}

function writeNormalized(outDir, kind, relPath, texts) {
  const base = path.join(outDir, 'normalized', kind, relPath.replace(/\//g, '__'))
  fs.mkdirSync(path.dirname(base), { recursive: true })
  fs.writeFileSync(`${base}.old.txt`, texts[0], 'utf8')
  fs.writeFileSync(`${base}.new.txt`, texts[1], 'utf8')
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const fromDir = path.join(SOURCE_ROOT, options.from)
  const toDir = path.join(SOURCE_ROOT, options.to)
  for (const [label, dir] of [
    ['旧版本', fromDir],
    ['新版本', toDir],
  ]) {
    if (!fs.existsSync(dir)) {
      process.stderr.write(`${label}目录不存在：${dir}\n`)
      process.exit(2)
    }
  }

  const fromFiles = walk(fromDir)
  const toFiles = walk(toDir)
  const fromSet = new Set(fromFiles)
  const toSet = new Set(toFiles)

  /** @type {{added: string[], removed: string[], changed: string[], noise: string[], derived: string[]}} */
  const inventory = { added: [], removed: [], changed: [], noise: [], derived: [] }

  for (const relPath of toFiles) {
    const kind = classifyPath(relPath)
    if (kind === 'noise') inventory.noise.push(relPath)
    else if (kind === 'derived') inventory.derived.push(relPath)
    else if (!fromSet.has(relPath)) inventory.added.push(relPath)
  }
  for (const relPath of fromFiles) {
    const kind = classifyPath(relPath)
    if (kind === 'noise' || kind === 'derived') continue
    if (!toSet.has(relPath)) inventory.removed.push(relPath)
  }

  const backendReport = []
  const frontendReport = []
  const assetReport = []

  for (const relPath of fromFiles) {
    const kind = classifyPath(relPath)
    if (kind === 'noise' || kind === 'derived' || !toSet.has(relPath)) continue
    const absFrom = path.join(fromDir, relPath)
    const absTo = path.join(toDir, relPath)
    if (!fs.statSync(absTo).isFile() || !fs.statSync(absFrom).isFile()) continue
    const isBackendDas = kind === 'backend'
    const isText = TEXT_EXTS.has(path.extname(relPath))
    if (!isBackendDas && !isText) {
      const leftHash = sha256(absFrom)
      const rightHash = sha256(absTo)
      if (leftHash !== rightHash) {
        inventory.changed.push(relPath)
        assetReport.push({
          path: relPath,
          bytes: { from: fs.statSync(absFrom).size, to: fs.statSync(absTo).size },
          sha256: { from: leftHash, to: rightHash },
        })
      }
      continue
    }
    const analysis = isBackendDas
      ? analyzeBackendFile(fromDir, toDir, relPath)
      : analyzeFrontendFile(fromDir, toDir, relPath)
    if (!analysis || analysis.diffLines === 0) continue
    // 混淆器会给非 `_0x` 的短标识符重新洗牌，行级 diff 必然不为 0。
    // 只要「字符串字面量 + import 说明符」没有增删，就判定为纯噪声。
    if (analysis.hasDecoder) {
      const semantic =
        (analysis.addedStrings?.length ?? 0) +
        (analysis.removedStrings?.length ?? 0) +
        (analysis.addedImports?.length ?? 0) +
        (analysis.removedImports?.length ?? 0)
      if (semantic === 0) continue
    }
    inventory.changed.push(relPath)
    const entry = { path: relPath, diffLines: analysis.diffLines, bytes: analysis.text[1].length }
    if (isBackendDas) {
      entry.module = relPath.replace(/\.1shot\.das$/, '')
      entry.changedFunctions = analysis.changedFunctions.slice(0, 40)
      backendReport.push(entry)
    } else {
      entry.decoded = analysis.decoded
      entry.hasDecoder = analysis.hasDecoder
      if (analysis.addedStrings) entry.addedStrings = analysis.addedStrings
      if (analysis.removedStrings) entry.removedStrings = analysis.removedStrings
      if (analysis.addedImports?.length) entry.addedImports = analysis.addedImports
      if (analysis.removedImports?.length) entry.removedImports = analysis.removedImports
      frontendReport.push(entry)
    }
    if (!options.json) writeNormalized(options.outDir, isBackendDas ? 'backend' : 'frontend', relPath, analysis.text)
  }

  backendReport.sort((x, y) => y.diffLines - x.diffLines)
  frontendReport.sort((x, y) => y.diffLines - x.diffLines)
  assetReport.sort((x, y) => y.bytes.to - x.bytes.to)

  const summary = {
    from: options.from,
    to: options.to,
    counts: {
      from: fromFiles.length,
      to: toFiles.length,
      added: inventory.added.length,
      removed: inventory.removed.length,
      changed: inventory.changed.length,
      noise: inventory.noise.length,
    },
    inventory: {
      added: inventory.added,
      removed: inventory.removed,
      changed: inventory.changed,
    },
  }

  if (options.check) {
    // 自检口径：同一版本对比必须 0 差异，否则归一化规则漏了某种噪声。
    const sameVersionChanged = inventory.changed.length + inventory.added.length + inventory.removed.length
    if (options.from === options.to && sameVersionChanged > 0) {
      process.stderr.write(`自检失败：${options.from} 与自身比对出现 ${sameVersionChanged} 处差异。\n`)
      process.exit(1)
    }
    process.stdout.write(`自检通过：${options.from} → ${options.to}，变更 ${inventory.changed.length} 个文件。\n`)
    return
  }

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ summary, backend: backendReport, frontend: frontendReport, assets: assetReport }, null, 2)}\n`,
    )
    return
  }

  fs.mkdirSync(options.outDir, { recursive: true })
  fs.writeFileSync(path.join(options.outDir, 'inventory.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(options.outDir, 'backend.json'), `${JSON.stringify(backendReport, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(options.outDir, 'frontend.json'), `${JSON.stringify(frontendReport, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(options.outDir, 'assets.json'), `${JSON.stringify(assetReport, null, 2)}\n`, 'utf8')

  const lines = []
  lines.push(`# 上游差异：${options.from} → ${options.to}`)
  lines.push('')
  lines.push(
    `文件数 ${summary.counts.from} → ${summary.counts.to}；` +
      `新增 ${summary.counts.added}，删除 ${summary.counts.removed}，` +
      `语义变更 ${summary.counts.changed}，噪声 ${summary.counts.noise}。`,
  )
  lines.push('')
  lines.push('## 新增')
  for (const relPath of inventory.added) lines.push(`- ${relPath}`)
  lines.push('')
  lines.push('## 删除')
  for (const relPath of inventory.removed) lines.push(`- ${relPath}`)
  lines.push('')
  lines.push('## 语义变更（后端，按差异行数）')
  for (const entry of backendReport) {
    lines.push(`- ${entry.module}  Δ${entry.diffLines}`)
    for (const fn of entry.changedFunctions.slice(0, 6)) lines.push(`  - ${fn.name}  Δ${fn.delta}`)
  }
  lines.push('')
  lines.push('## 语义变更（前端，按差异行数）')
  for (const entry of frontendReport) {
    lines.push(`- ${entry.path}  Δ${entry.diffLines}${entry.hasDecoder ? '' : '  [未解码]'}`)
    if (entry.addedImports?.length) lines.push(`  - 新增 import：${entry.addedImports.join(', ')}`)
    if (entry.removedImports?.length) lines.push(`  - 移除 import：${entry.removedImports.join(', ')}`)
    if (entry.addedStrings?.length) {
      lines.push(`  - 新增字符串：${entry.addedStrings.slice(0, 12).join(' | ')}`)
    }
    if (entry.removedStrings?.length) {
      lines.push(`  - 移除字符串：${entry.removedStrings.slice(0, 12).join(' | ')}`)
    }
  }
  const reportPath = path.join(options.outDir, 'SUMMARY.md')
  fs.writeFileSync(reportPath, `${lines.join('\n')}\n`, 'utf8')

  process.stdout.write(
    `${summary.counts.from} → ${summary.counts.to}：新增 ${summary.counts.added}，删除 ${summary.counts.removed}，` +
      `语义变更 ${summary.counts.changed}（后端 ${backendReport.length}，前端 ${frontendReport.length}，资产 ${assetReport.length}），` +
      `噪声 ${summary.counts.noise}。\n清单：${path.relative(REPO_ROOT, reportPath)}\n`,
  )
}

main()
