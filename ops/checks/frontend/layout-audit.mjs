#!/usr/bin/env node
/**
 * 布局与交互审计：把「模板写得出来、跑起来也像能用，但键盘 / 读屏 / 慢网下会坏」的问题找出来。
 *
 * 为什么需要它：Vue 模板的类型检查只看 props 与事件签名，看不见
 * `role="dialog"` 有没有焦点陷阱、表单控件有没有可访问名、`v-for` 的 key
 * 用的是不是下标。这些缺陷**永远不会**让 `vue-tsc` 失败，只能靠结构审计。
 *
 * 用法：
 *   node ops/checks/frontend/layout-audit.mjs            # 只报告
 *   node ops/checks/frontend/layout-audit.mjs --check    # P1 及以上即失败
 *   node ops/checks/frontend/layout-audit.mjs --json     # 机器可读摘要
 *
 * 判定口径（每条都在代码里写明了为什么这样判）：
 * - 原生 `<dialog>` + `showModal()` 的焦点陷阱由浏览器提供，不要求调用 `useFocusTrap`；
 * - 被 `<label>` 包裹的控件已有隐含可访问名，不再要求 `aria-label`；
 * - `aria-hidden="true"` 的遮罩层点击关闭属正确写法，不算「非语义可交互元素」。
 */
import { readFileSync } from 'node:fs'
import {
  attrValue,
  collectAuditFiles,
  finish,
  hasAttr,
  insideLabel,
  parseVueScript,
  parseVueTemplate,
  scanTags,
} from './_audit-lib.mjs'

/** @type {import('./_audit-lib.mjs').Issue[]} */
const issues = []

const files = collectAuditFiles().filter((entry) => entry.rel.endsWith('.vue'))

/** 原生 dialog 模式：焦点陷阱与 Esc 由浏览器接管。 */
const NATIVE_DIALOG_HINT = /<dialog\b|showModal\s*\(/

/** 统一的焦点陷阱 / 背景隔离 / 滚动锁实现（任一出现即认为该组件已具备对应能力）。 */
const TRAP_SOURCES = /useFocusTrap|trapFocus|handleShellKeydown|installPopupHistoryGuard/
const INERT_SOURCES = /useBackgroundInert|inert\b/
const SCROLL_LOCK_SOURCES = /useBodyScrollLock|overflow\s*=\s*['"]hidden/

/** 表单控件：需要可访问名的类型（`hidden` / `submit` / `button` 不需要）。 */
const NEEDS_NAME = new Set(['input', 'select', 'textarea'])

/** 可变列表的常见命名：这些集合用下标当 key，中段增删会整段重渲染。 */
const MUTABLE_LIST_HINT = /(items|rows|entries|messages|clauses|list|records|results|options|candidates|sources)/i

/**
 * 已人工核对过的 `v-html`：来源固定、不含任何请求数据 / 用户输入。
 *
 * 每条必须写清「那份 HTML 到底从哪来」。新增条目要求同样的核对，
 * 不允许只写「已确认安全」—— 这类声明的价值全在理由里。
 */
const VERIFIED_V_HTML = new Map([
  [
    'homeos/frontend/src/kernel/ui/primitives/VNotification.vue',
    'getIcon(type) 是一个 switch，返回写死的 SVG 字符串常量；type 只来自内部枚举',
  ],
  [
    'homeos-store/frontend/src/features/admin/PurgeDialog.vue',
    'dialogs.purge.impact 由 DiagnosticsView 以源码里的静态字面量传入（含 <b>/<code> 强调），不经过接口',
  ],
])

/** in-flight 状态位命名：命中任一即认为该入口已有防连点能力。 */
const IN_FLIGHT_WORDS =
  /(submitting|saving|creating|updating|deleting|running|busy|pending|locked|working|inFlight|inflight|loading|sending|applying|testing|refreshing)/i

/** 页面自己在拉数据的证据：只有这几种页面才谈得上「缺 loading/empty/error」。 */
const OWNS_DATA_FETCH = /useApiQuery|useRestList|usePaged\w*|api\.(?:get|post|put|delete)|fetch\(/
/** 页面必须有 loading / empty / error 三态之一的证据词。 */
const STATE_WORDS = /loading|isLoading|skeleton|Skeleton|empty|Empty|error|Error|VEmptyState|StatePanel/

for (const entry of files) {
  const template = parseVueTemplate(entry.file)
  if (!template) continue
  const script = parseVueScript(entry.file)
  const whole = readFileSync(entry.file, 'utf8')
  const tags = scanTags(template.content, template.lineBase)

  auditDialogs(entry.rel, tags, whole, script)
  auditControls(entry.rel, tags, template.content, script)
  auditLists(entry.rel, tags)
  auditImages(entry.rel, tags)
  auditDeadLinks(entry.rel, tags)
  auditNonSemanticClicks(entry.rel, tags)
  auditPageStates(entry.rel, whole)
  auditAsyncEntries(entry.rel, script)
  auditVHtml(entry.rel, template.content)
}

// ── 规则实现 ──

function auditDialogs(rel, tags, whole, script) {
  const dialogTags = tags.filter((tag) => {
    const role = attrValue(tag.attrs, 'role')
    return role.value === 'dialog' || role.value === 'alertdialog'
  })
  if (!dialogTags.length) return

  const nativeDialog = NATIVE_DIALOG_HINT.test(whole)
  const hasTrap = nativeDialog || TRAP_SOURCES.test(`${whole}\n${script}`)
  const hasInert = INERT_SOURCES.test(`${whole}\n${script}`)
  const hasScrollLock = SCROLL_LOCK_SOURCES.test(`${whole}\n${script}`)

  for (const tag of dialogTags) {
    const ariaModal = attrValue(tag.attrs, 'aria-modal')
    const role = attrValue(tag.attrs, 'role').value
    const isModal = ariaModal.present && ariaModal.value !== 'false' && !ariaModal.value.includes('undefined')

    if (isModal && !hasTrap) {
      issues.push({
        rule: 'dialog-modal-without-trap',
        severity: 'P1',
        file: rel,
        line: tag.line,
        message: `声明了 aria-modal 但没有焦点陷阱（原生 <dialog> 或 useFocusTrap）`,
      })
    }
    if (isModal && !hasInert) {
      issues.push({
        rule: 'dialog-modal-without-inert',
        severity: 'P2',
        file: rel,
        line: tag.line,
        message: `声明了 aria-modal 但没有背景隔离（useBackgroundInert），读屏仍会念到背景`,
      })
    }
    if (isModal && !hasScrollLock) {
      issues.push({
        rule: 'dialog-modal-without-scroll-lock',
        severity: 'P2',
        file: rel,
        line: tag.line,
        message: `声明了 aria-modal 但没有滚动锁（useBodyScrollLock），长弹窗打开时背景可滚`,
      })
    }
    if (!ariaModal.present && hasTrap && role === 'dialog') {
      issues.push({
        rule: 'dialog-trap-without-aria-modal',
        severity: 'P2',
        file: rel,
        line: tag.line,
        message: `有焦点陷阱但缺 aria-modal：要么补上（真模态），要么改用 role="region"（非模态）`,
      })
    }
  }
}

function auditControls(rel, tags, templateContent, scriptSource) {
  // 模板里出现过的 `:for` 表达式：与控件的 `:id` 相同即已建立关联
  // （`<label :for="inputId">` + `<input :id="inputId">` 是动态绑定，静态 for 检查抓不到）。
  const boundForExprs = new Set([...templateContent.matchAll(/:for\s*=\s*"([^"]+)"/g)].map((match) => match[1].trim()))
  // `:for` 常写成 `:for="nativeLabelFor || undefined"`，而真正的 id 藏在
  // `const nativeLabelFor = computed(() => props.inputId)` 里。仅凭模板无法求值，
  // 退一步：文件里存在 `:for` 绑定、且控件的 `:id` 标识符在脚本中出现过 —— 视为已关联。
  const hasBoundFor = boundForExprs.size > 0

  for (const tag of tags) {
    if (!NEEDS_NAME.has(tag.name)) continue
    const type = attrValue(tag.attrs, 'type').value
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') continue
    // 被显式标成装饰/不可达的控件（如由按钮触发的隐藏 file input）不需要名字
    if (attrValue(tag.attrs, 'aria-hidden').value === 'true') continue
    if (hasAttr(tag.attrs, 'aria-label') || hasAttr(tag.attrs, 'aria-labelledby')) continue
    if (hasAttr(tag.attrs, 'title')) continue
    if (insideLabel(templateContent, tag.index)) continue
    // 有 id 且同文件存在 `for="该 id"` 的 label 也算有关联
    const id = attrValue(tag.attrs, 'id').value
    if (id && new RegExp(`for\\s*=\\s*["']${id}["']`).test(templateContent)) continue
    // 动态绑定：`:id="x"` 且存在 `:for="…x…"`；或文件有 `:for` 且脚本里出现过 x。
    if (
      id &&
      (boundForExprs.has(id) ||
        [...boundForExprs].some((expr) => new RegExp(`\\b${escapeRegExp(id)}\\b`).test(expr)) ||
        (hasBoundFor && new RegExp(`\\b${escapeRegExp(id)}\\b`).test(scriptSource)))
    )
      continue
    issues.push({
      rule: 'control-missing-accessible-name',
      severity: 'P1',
      file: rel,
      line: tag.line,
      message: `<${tag.name}> 既无 label 包裹，也无 aria-label / aria-labelledby / title`,
    })
  }
}

function auditLists(rel, tags) {
  for (const tag of tags) {
    const vFor = attrValue(tag.attrs, 'v-for')
    if (!vFor.present) continue
    const key = attrValue(tag.attrs, 'key')
    if (!key.present) {
      issues.push({
        rule: 'v-for-missing-key',
        severity: 'P1',
        file: rel,
        line: tag.line,
        message: `v-for="…${vFor.value.slice(0, 40)}" 缺 :key`,
      })
      continue
    }
    // `v-for="i in list"` 里 i 是**条目**，不是下标；只有 `(item, index) in list`
    // 的第二个别名才是下标。把两者混为一谈会诬告「key 用下标」。
    const aliasMatch = /^\(([^)]*)\)\s*(?:in|of)\s+([\s\S]+)$/.exec(vFor.value.trim())
    if (!aliasMatch) continue
    const aliases = aliasMatch[1].split(',').map((part) => part.trim())
    const indexAlias = aliases[1]
    if (!indexAlias) continue
    const keyName = key.value.trim()
    if (keyName !== indexAlias && !/^\d+$/.test(keyName)) continue
    const source = aliasMatch[2].trim()
    if (!MUTABLE_LIST_HINT.test(source)) continue
    issues.push({
      rule: 'v-for-index-key-on-mutable-list',
      severity: 'P1',
      file: rel,
      line: tag.line,
      message: `v-for="…${vFor.value.slice(0, 40)}" 用下标当 key，中段增删会整段重渲染`,
    })
  }
}

function auditImages(rel, tags) {
  for (const tag of tags) {
    if (tag.name !== 'img') continue
    if (hasAttr(tag.attrs, 'alt')) continue
    // 明确声明为装饰图（`role="presentation"`）也可接受
    if (attrValue(tag.attrs, 'role').value === 'presentation') continue
    issues.push({
      rule: 'img-missing-alt',
      severity: 'P1',
      file: rel,
      line: tag.line,
      message: '<img> 缺 alt（装饰图请显式写 alt="" 或 role="presentation"）',
    })
  }
}

function auditDeadLinks(rel, tags) {
  for (const tag of tags) {
    if (tag.name !== 'a') continue
    const href = attrValue(tag.attrs, 'href')
    if (href.present && (href.value === '#' || href.value === '' || href.value === 'javascript:void(0)')) {
      issues.push({
        rule: 'dead-link',
        severity: 'P1',
        file: rel,
        line: tag.line,
        message: `链接指向 ${href.value || '空'}：应改 <button> 或补真实目标`,
      })
    }
  }
}

function auditNonSemanticClicks(rel, tags) {
  const interactive = new Set(['div', 'span', 'li', 'img', 'section', 'article'])
  for (const tag of tags) {
    if (!interactive.has(tag.name)) continue
    const click = eventValue(tag.attrs, 'click')
    if (!click.present) continue
    // 遮罩层：aria-hidden + 点击关闭，属正确写法
    if (attrValue(tag.attrs, 'aria-hidden').value === 'true') continue
    if (hasAttr(tag.attrs, 'role') || hasAttr(tag.attrs, 'tabindex')) continue
    // `@click.self` / `@click.stop` 是遮罩层与事件拦截的惯用写法，不承载交互语义
    if (click.modifiers.includes('self') || click.modifiers.includes('stop')) continue
    // 只带空处理器（`@click=""`）也不报
    const handler = click.value.trim()
    if (!handler) continue
    issues.push({
      rule: 'non-semantic-click',
      severity: 'P2',
      file: rel,
      line: tag.line,
      message: `<${tag.name} @click> 无 role / tabindex，键盘与读屏不可达`,
    })
  }
}

/** 取事件绑定值：`@click="x"` / `v-on:click="x"` / `@click.stop.self="x"`。 */ function eventValue(attrs, event) {
  const escaped = event.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(?:^|\\s)(?:@|v-on:)${escaped}((?:\\.[\\w.]+)*)\\s*=\\s*"([^"]*)"`)
  const match = pattern.exec(attrs)
  if (match) {
    return { present: true, modifiers: match[1] ? match[1].split('.').filter(Boolean) : [], value: match[2] }
  }
  const bare = new RegExp(`(?:^|\\s)(?:@|v-on:)${escaped}((?:\\.[\\w.]+)*)(?=\\s|$)`)
  const bareMatch = bare.exec(attrs)
  if (bareMatch) {
    return { present: true, modifiers: bareMatch[1] ? bareMatch[1].split('.').filter(Boolean) : [], value: '' }
  }
  return { present: false, modifiers: [], value: '' }
}

function auditPageStates(rel, whole) {
  if (!/(^|\/)features\//.test(rel)) return
  if (!/Page\.vue$/.test(rel)) return
  // 纯装配型页面（如设置页把各分组面板拼起来）不自己取数，三态由面板各自负责，
  // 在页面层要求它画骨架是错的。
  if (!OWNS_DATA_FETCH.test(whole)) return
  if (STATE_WORDS.test(whole)) return
  issues.push({
    rule: 'page-missing-state-branches',
    severity: 'P2',
    file: rel,
    message: '页面没有 loading / empty / error 任一分支的证据，慢网或失败时会停在空白',
  })
}

/**
 * 判定「async 入口是否已有 in-flight 守卫」。
 *
 * 只认字面 `submitting` 会误伤大部分代码：本仓库常见的写法是
 * `savingCreate.value = true` / `creating.value = true` / `releaseSubmitting.value = true`
 * 配合 `finally` 复位，或开头 `if (x.submitting) return`。
 * 因此判定放宽为「函数体前半段里既把某个状态位设为 true，又有 finally 复位它」，
 * 或者「开头存在 if (<状态位>) return」。
 */
function hasInFlightGuard(body) {
  const head = body.slice(0, 600)
  // 条件里可能还有嵌套括号（`if (pending.value || !canRun(x)) return`），
  // 所以只要求 if(… 里出现过状态位，不强求它紧贴右括号。
  // 状态位命名很自由（issuing / patching / unbinding / applying…），这里按「动名词或已知忙态词」
  // 统一识别，而不是维护一张永远不全的名字表。
  if (/if\s*\([^;]{0,200}(\w+ing|busy|pending|locked|inFlight|inflight)/i.test(head)) return true
  for (const match of body.matchAll(/([\w.]+)\s*=\s*true/g)) {
    const flag = match[1]
    if (!IN_FLIGHT_WORDS.test(flag)) continue
    // 同一函数里必须有把它复位的 finally（否则守卫不会解除，属于另一种 bug）
    if (new RegExp(`finally[\\s\\S]{0,200}${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*false`).test(body))
      return true
  }
  return false
}

function auditAsyncEntries(rel, script) {
  // 只关心「用户点一下就会发请求」的入口：函数名像提交动作、是 async、且函数体里
  // 没有任何 in-flight 证据。纯读取（refresh*）与剪贴板（copy*）不算 —— 重复执行
  // 既不改状态也不扣款，报出来只会稀释真正需要修的项。
  for (const match of script.matchAll(/async function (\w+)\s*\(/g)) {
    const name = match[1]
    if (
      !/^(onSubmit|submit[A-Z]\w*|submit|save[A-Z]\w*|confirmUnbind|applyDraft|runAction|runTest|runProposal|runNow)$/.test(
        name,
      )
    )
      continue
    const body = script.slice(match.index, match.index + 2400)
    if (hasInFlightGuard(body)) continue
    issues.push({
      rule: 'async-entry-missing-pending-guard',
      severity: 'P2',
      file: rel,
      message: `${name}() 是 async 提交入口但没有 in-flight 守卫，连点会叠加请求`,
    })
  }
}

function auditVHtml(rel, templateContent) {
  if (VERIFIED_V_HTML.has(rel)) return
  const lines = templateContent.split('\n')
  lines.forEach((line, index) => {
    if (!/v-html\s*=/.test(line)) return
    issues.push({
      rule: 'v-html',
      severity: 'P2',
      file: rel,
      line: index + 1,
      message: '使用 v-html：确认注入内容不含任何用户输入',
    })
  })
}

const code = finish('layout-audit', issues, { scannedVueFiles: files.length }, { failOn: ['P0', 'P1'] })
process.exit(code)

/** 正则转义：把 id 表达式原样嵌进 `\\b...\\b` 之前必须转义。 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
