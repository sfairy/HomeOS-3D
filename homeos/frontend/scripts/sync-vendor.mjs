#!/usr/bin/env node
/**
 * 第三方运行时副本同步器：three / hls.js 从 node_modules 单向生成到 public/static/vendor/。
 *
 * 用法：
 * - `node scripts/sync-vendor.mjs [three|hls|all]` 生成副本并同步版本字面量
 * - `node scripts/sync-vendor.mjs --check` 只校验（CI 用）
 * - `--prune` 仅作用于 hls：生成后删除其它版本的旧副本
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
/** 前端根（homeos/frontend）。 */
const frontendRoot = path.resolve(__dirname, '..')
/** 工作区根。 */
const repoRoot = path.resolve(frontendRoot, '../..')

const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const prune = args.includes('--prune')
const help = args.includes('--help') || args.includes('-h')
const KNOWN_ARGS = new Set(['--check', '--prune', '--help', '-h', 'three', 'hls', 'all'])

function printUsage() {
  console.log('用法：node scripts/sync-vendor.mjs [three|hls|all] [--check] [--prune]')
  console.log('  --check  只校验 vendor 副本与源码版本常量，不写盘（CI 用）')
  console.log('  --prune  hls 生成后删除其它版本的旧副本（默认保留）')
}

for (const arg of args) {
  if (!KNOWN_ARGS.has(arg)) {
    console.error(`[vendor] 未知参数：${arg}`)
    printUsage()
    process.exit(2)
  }
}
if (help) {
  printUsage()
  process.exit(0)
}
if (checkOnly && prune) {
  console.error('[vendor] --prune 不能与 --check 同时使用（校验模式不写盘）。')
  process.exit(1)
}

/* ───────────────────────────── three ───────────────────────────── */

const threeRoot = path.join(repoRoot, 'node_modules', 'three')
const threeVendorRoot = path.join(frontendRoot, 'public', 'static', 'vendor', 'three')
/** 版本字面量出现在这些形态里：`/static/vendor/three/<版本>/`；codemod 只认这个前缀。 */
const THREE_VENDOR_URL_PREFIX = '/static/vendor/three/'

/** addon 清单：`[产物名, 源相对 examples/jsm 的路径]`。与 tsconfig 的 `paths`、`vendor-three-addons.ts` 的声明面一一对应；新增 addon 时三处一起改（本脚本只负责落盘，不碰类型声明）。 */
const THREE_ADDONS = [
  ['OrbitControls.js', 'controls/OrbitControls.js'],
  ['RoundedBoxGeometry.js', 'geometries/RoundedBoxGeometry.js'],
  ['BufferGeometryUtils.js', 'utils/BufferGeometryUtils.js'],
  // GLTFLoader 内部 `import ... from '../utils/SkeletonUtils.js'`，必须一起带上。
  ['SkeletonUtils.js', 'utils/SkeletonUtils.js'],
  ['GLTFLoader.js', 'loaders/GLTFLoader.js'],
  ['DRACOLoader.js', 'loaders/DRACOLoader.js'],
  ['GLTFExporter.js', 'exporters/GLTFExporter.js'],
  // 面光（灯带）的 LTC 查找表；UniformsLib 依赖同目录的 TexturesLib。
  ['RectAreaLightTexturesLib.js', 'lights/RectAreaLightTexturesLib.js'],
  ['RectAreaLightUniformsLib.js', 'lights/RectAreaLightUniformsLib.js'],
]

function failThree(message) {
  console.error(`[three-vendor] ${message}`)
  process.exit(1)
}

function readThreeVersion() {
  const manifest = path.join(threeRoot, 'package.json')
  if (!fs.existsSync(manifest)) {
    failThree(`找不到 ${path.relative(repoRoot, manifest)}：请先在仓库根执行 bun install。`)
  }
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  if (typeof version !== 'string' || !version.trim()) {
    failThree(`${path.relative(repoRoot, manifest)} 缺少 version 字段。`)
  }
  return version.trim()
}

/** 不参与扫描的目录：构建产物、依赖、图谱缓存与本地 venv。 */
const THREE_SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  '.graphflow',
  '.venv',
  '.venv-store',
  '.pnpm-store',
  'build',
  // `docs/` 是本地迁移记录（`docs/` 本身在 .gitignore 里），引用的是**历史版本**，不参与出货；扫它只会让「本机生成过迁移文档」变成一条假的版本不一致。
  'docs',
  'backups',
])
/** 只扫这些后缀：版本字面量只可能出现在源码 / 配置 / 构建脚本里。 */
const THREE_SCAN_SUFFIXES = new Set(['.ts', '.tsx', '.vue', '.js', '.mjs', '.json', '.sh', '.css', '.html'])

function* walkThreeFiles(root) {
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (!THREE_SKIP_DIR_NAMES.has(entry.name)) stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      if (!THREE_SCAN_SUFFIXES.has(path.extname(entry.name))) continue
      yield full
    }
  }
}

/** `/static/vendor/three/<版本>/` 的匹配式。版本段限定成「数字.数字.数字 + 可选后缀」而不是任意非斜杠字符：脚本文档与注释里写着`/static/vendor/three/<版本>/` 这种占位写法，若不限定就会把占位符当成真版本号改掉。 */
const THREE_VENDOR_URL_PATTERN = `${THREE_VENDOR_URL_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+\\.\\d+\\.\\d+[^/"'\`]*)`

function syncThreeVersionLiterals(version) {
  const pattern = new RegExp(THREE_VENDOR_URL_PATTERN, 'g')
  const changed = []
  for (const file of walkThreeFiles(repoRoot)) {
    // 生成目标本身不参与（它是本次要覆盖的产物，且位于 threeVendorRoot 下）。
    if (file.startsWith(threeVendorRoot + path.sep)) continue
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!text.includes(THREE_VENDOR_URL_PREFIX)) continue
    let hits = 0
    const next = text.replace(pattern, (match, segment) => {
      if (segment === version) return match
      hits += 1
      return match.replace(segment, version)
    })
    if (hits === 0) continue
    changed.push([path.relative(repoRoot, file), hits])
    if (!checkOnly) fs.writeFileSync(file, next, 'utf8')
  }
  return changed
}

/** 代码库里是否仍存在指向**其他**版本的 `/static/vendor/three/<别的版本>/` 引用。 */
function staleThreeVersionLiterals(version) {
  const pattern = new RegExp(THREE_VENDOR_URL_PATTERN, 'g')
  const stale = new Map()
  for (const file of walkThreeFiles(repoRoot)) {
    if (file.startsWith(threeVendorRoot + path.sep)) continue
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const match of text.matchAll(pattern)) {
      if (match[1] === version) continue
      const relPath = path.relative(repoRoot, file)
      stale.set(relPath, (stale.get(relPath) ?? 0) + 1)
    }
  }
  return stale
}

/** 用 esbuild 压一个 three 的 build 产物，返回文本（不写盘，由调用方决定写还是比对）。 */
async function minifyThreeBuild(source) {
  const entry = path.join(threeRoot, 'build', source)
  if (!fs.existsSync(entry)) failThree(`缺少 ${path.relative(repoRoot, entry)}。`)
  const result = await build({
    entryPoints: [entry],
    bundle: false,
    write: false,
    minify: true,
    format: 'esm',
    // esnext：不做降级转换，语义与上游逐字一致（只去空白/注释、缩短局部名）。
    target: 'esnext',
  })
  if (result.errors.length > 0) failThree(`${source} 压缩失败：${result.errors[0]?.text ?? '未知错误'}`)
  return result.outputFiles[0].text
}

/** 校验或写入单个产物文件；`checkOnly` 时只比对而不落盘。 */
function emitThree(targetDir, name, text) {
  const target = path.join(targetDir, name)
  if (checkOnly) {
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    if (current !== text) {
      failThree(`${name} 与 node_modules/three 不一致：请重跑 bun run --cwd homeos/frontend sync:vendor。`)
    }
    return
  }
  fs.writeFileSync(target, text, 'utf8')
}

/** 压缩 `node_modules/three/build/*.js` 到目标目录，并改写 core 的说明符。 */
async function writeMinifiedThreeBundles(targetDir) {
  emitThree(targetDir, 'three.core.min.js', await minifyThreeBuild('three.core.js'))

  // three.module.js 引用的是 `./three.core.js`，而副本里那个文件叫 `three.core.min.js`：不改这一行浏览器就 404，且报错出现在运行时而不是构建期。
  const rewritten = (await minifyThreeBuild('three.module.js')).replace(
    /(["'])\.\/three\.core\.js\1/g,
    '$1./three.core.min.js$1',
  )
  if (!rewritten.includes('./three.core.min.js')) {
    failThree('three.module.min.js 里没有出现 ./three.core.min.js：上游的 import 形态变了，请检查本脚本的改写规则。')
  }
  emitThree(targetDir, 'three.module.min.js', rewritten)
}

/** addon 的说明符改写：裸包名 → 同级相对路径；跨目录 utils → 拍平到同级。 */
function rewriteThreeAddonSpecifiers(source) {
  return source
    .replace(/(["'])three\1/g, '"./three.module.min.js"')
    .replace(/(["'])\.\.\/utils\/([A-Za-z0-9_]+\.js)\1/g, '"./$2"')
    .replace(/(["'])\.\.\/geometries\/([A-Za-z0-9_]+\.js)\1/g, '"./$2"')
    .replace(/(["'])\.\.\/controls\/([A-Za-z0-9_]+\.js)\1/g, '"./$2"')
}

function writeThreeAddons(targetDir) {
  for (const [output, relative] of THREE_ADDONS) {
    const source = path.join(threeRoot, 'examples', 'jsm', relative)
    if (!fs.existsSync(source)) failThree(`缺少 addon：${path.relative(repoRoot, source)}。`)
    const rewritten = rewriteThreeAddonSpecifiers(fs.readFileSync(source, 'utf8'))
    const target = path.join(targetDir, output)
    if (checkOnly) {
      const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
      if (current !== rewritten) {
        failThree(`${output} 与 node_modules/three 不一致：请重跑 bun run --cwd homeos/frontend sync:vendor。`)
      }
      continue
    }
    fs.writeFileSync(target, rewritten, 'utf8')
  }
}

/** draco 解码器：三份二进制取自 `libs/draco/gltf/`（体积更小的 glTF 专用版），许可证随仓库。 */
function writeThreeDraco(targetDir) {
  const dracoTarget = path.join(targetDir, 'draco')
  const gltfDir = path.join(threeRoot, 'examples', 'jsm', 'libs', 'draco', 'gltf')
  const files = ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']
  const license = path.join(__dirname, 'three-vendor', 'draco-LICENSE.txt')
  if (!fs.existsSync(license)) failThree(`缺少 ${path.relative(repoRoot, license)}。`)
  const results = []
  if (!checkOnly) fs.mkdirSync(dracoTarget, { recursive: true })
  for (const name of files) {
    const source = path.join(gltfDir, name)
    if (!fs.existsSync(source)) failThree(`缺少 ${path.relative(repoRoot, source)}。`)
    results.push([name, fs.readFileSync(source)])
  }
  results.push(['LICENSE', fs.readFileSync(license)])
  for (const [name, content] of results) {
    const target = path.join(dracoTarget, name)
    if (checkOnly) {
      const current = fs.existsSync(target) ? fs.readFileSync(target) : null
      if (current === null || !current.equals(content)) {
        failThree(`draco/${name} 与上游不一致：请重跑 bun run --cwd homeos/frontend sync:vendor。`)
      }
      continue
    }
    fs.writeFileSync(target, content)
  }
}

function writeThreeLicense(targetDir) {
  const source = path.join(threeRoot, 'LICENSE')
  if (!fs.existsSync(source)) failThree(`缺少 ${path.relative(repoRoot, source)}。`)
  const content = fs.readFileSync(source)
  const target = path.join(targetDir, 'LICENSE')
  if (checkOnly) {
    const current = fs.existsSync(target) ? fs.readFileSync(target) : null
    if (current === null || !current.equals(content)) {
      failThree('LICENSE 与 node_modules/three 不一致：请重跑 bun run --cwd homeos/frontend sync:vendor。')
    }
    return
  }
  fs.writeFileSync(target, content)
}

async function syncThree() {
  const version = readThreeVersion()
  const targetDir = path.join(threeVendorRoot, version)
  console.log(`[three-vendor] three 版本真源：node_modules/three@${version}`)

  if (checkOnly) {
    if (!fs.existsSync(targetDir)) {
      failThree(
        `缺少运行时副本 ${path.relative(repoRoot, targetDir)}：请执行 bun run --cwd homeos/frontend sync:vendor。`,
      )
    }
    const stale = staleThreeVersionLiterals(version)
    if (stale.size > 0) {
      const detail = [...stale].map(([file, count]) => `    ${file}（${count} 处）`).join('\n')
      failThree(
        `以下文件仍引用 /static/vendor/three/ 下的其他版本（当前应为 ${version}）：\n${detail}\n` +
          '  请执行 bun run --cwd homeos/frontend sync:vendor 统一。',
      )
    }
  } else {
    fs.rmSync(threeVendorRoot, { recursive: true, force: true })
    fs.mkdirSync(targetDir, { recursive: true })
  }

  const changed = syncThreeVersionLiterals(version)
  if (changed.length > 0) {
    console.log(
      checkOnly
        ? `[three-vendor] 以下文件需要同步版本字面量（${changed.length} 个）`
        : `[three-vendor] 版本字面量已同步（${changed.length} 个文件）`,
    )
    for (const [file, count] of changed) console.log(`    ${file}（${count} 处）`)
    if (checkOnly) failThree('版本字面量未统一：请重跑 bun run --cwd homeos/frontend sync:vendor。')
  }

  await writeMinifiedThreeBundles(targetDir)
  writeThreeAddons(targetDir)
  writeThreeDraco(targetDir)
  writeThreeLicense(targetDir)
  console.log(
    checkOnly
      ? `[three-vendor] 校验通过：副本与 node_modules/three@${version} 一致。`
      : `[three-vendor] 已生成 ${path.relative(repoRoot, targetDir)}`,
  )
}

/* ───────────────────────────── hls.js ───────────────────────────── */

const hlsPkgDir = path.join(repoRoot, 'node_modules', 'hls.js')
const frontendPkgPath = path.join(frontendRoot, 'package.json')
const hlsVendorRoot = path.join(frontendRoot, 'public', 'static', 'vendor', 'hls.js')
/** 版本字面量只出现在这些形态里；codemod / 校验都只认这些前缀。 */
const HLS_VENDOR_URL_PREFIX = '/static/vendor/hls.js/'
const HLS_SRC_SCAN_DIR = path.join(frontendRoot, 'src')
const HLS_SRC_SCAN_SUFFIXES = ['.ts', '.tsx', '.js', '.mjs', '.vue']

/** hls.js 包内要出货的两个文件（顺序无关）。 */
const HLS_ARTIFACTS = [
  { name: 'hls.light.min.js', from: path.join(hlsPkgDir, 'dist', 'hls.light.min.js'), to: 'hls.light.min.js' },
  { name: 'LICENSE', from: path.join(hlsPkgDir, 'LICENSE'), to: 'LICENSE' },
]

function failHls(message) {
  console.error(`[hls-vendor] ${message}`)
  process.exit(1)
}

function hlsInfo(message) {
  console.log(`[hls-vendor] ${message}`)
}

function hlsWarn(message) {
  console.warn(`[hls-vendor] 警告：${message}`)
}

function isHlsVersion(text) {
  const parts = text.split('.')
  if (parts.length !== 3) return false
  return parts.every((part) => {
    if (part.length === 0) return false
    for (const ch of part) {
      if (ch < '0' || ch > '9') return false
    }
    return true
  })
}

function readHlsPackageJson(file, label) {
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    failHls(`读不到 ${label}：${file}（${error.message}）`)
  }
  return parsed
}

function hlsFileBytesEqual(a, b) {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false
  return fs.readFileSync(a).equals(fs.readFileSync(b))
}

function walkHlsSourceFiles(dir) {
  if (!fs.existsSync(dir)) return []
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      found.push(...walkHlsSourceFiles(full))
      continue
    }
    if (HLS_SRC_SCAN_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) found.push(full)
  }
  return found
}

/** 收集源码里的版本引用：URL 字面量与 HLS_SCRIPT_VERSION 常量必须同时指向 node_modules 版本。 */
function collectHlsSourceRefs() {
  const refs = []
  for (const file of walkHlsSourceFiles(HLS_SRC_SCAN_DIR)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      const urlAt = line.indexOf(HLS_VENDOR_URL_PREFIX)
      if (urlAt >= 0) {
        const rest = line.slice(urlAt + HLS_VENDOR_URL_PREFIX.length)
        const version = rest.split('/')[0]
        if (isHlsVersion(version)) {
          refs.push({ file, line: index + 1, kind: 'URL', version, text: line.trim() })
        }
      }
      if (line.indexOf('HLS_SCRIPT_VERSION') >= 0) {
        const eqAt = line.indexOf('=')
        if (eqAt >= 0) {
          const afterEq = line.slice(eqAt + 1)
          const firstQuote = afterEq.indexOf("'")
          const secondQuote = afterEq.indexOf("'", firstQuote + 1)
          if (firstQuote >= 0 && secondQuote > firstQuote) {
            const version = afterEq.slice(firstQuote + 1, secondQuote)
            if (isHlsVersion(version)) {
              refs.push({ file, line: index + 1, kind: '常量', version, text: line.trim() })
            }
          }
        }
      }
    }
  }
  return refs
}

function listHlsVendorVersions() {
  if (!fs.existsSync(hlsVendorRoot)) return []
  return fs
    .readdirSync(hlsVendorRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isHlsVersion(entry.name))
    .map((entry) => entry.name)
    .sort()
}

function hlsRelative(file) {
  return path.relative(repoRoot, file)
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/** package.json 的依赖声明与 node_modules 版本是否同一线：只告警，不阻断（由 lock 负责精确解析）。 */
function checkHlsDependencySpec(version) {
  if (!fs.existsSync(frontendPkgPath)) return
  const frontendPkg = readHlsPackageJson(frontendPkgPath, 'homeos/frontend/package.json')
  const spec = frontendPkg.dependencies?.['hls.js'] ?? frontendPkg.devDependencies?.['hls.js']
  if (!spec) {
    hlsWarn('homeos/frontend/package.json 里没有 hls.js 依赖声明。')
    return
  }
  if (String(spec).indexOf(version) < 0) {
    hlsWarn(`homeos/frontend/package.json 的 hls.js 声明是 ${spec}，与 node_modules 的 ${version} 不一致。`)
  }
}

function verifyHlsVendorCopy(targetDir) {
  const problems = []
  if (!fs.existsSync(targetDir)) {
    problems.push(`缺少 vendor 目录：${hlsRelative(targetDir)}`)
    return problems
  }
  for (const artifact of HLS_ARTIFACTS) {
    const target = path.join(targetDir, artifact.to)
    if (!fs.existsSync(target)) problems.push(`缺少文件：${hlsRelative(target)}`)
    else if (!hlsFileBytesEqual(artifact.from, target)) {
      problems.push(`内容与 node_modules 不一致：${hlsRelative(target)}`)
    }
  }
  return problems
}

function verifyHlsSourceRefs(refs, version) {
  const problems = []
  if (refs.length === 0) {
    problems.push(`源码里找不到任何 hls.js vendor 版本引用（${hlsRelative(HLS_SRC_SCAN_DIR)}）—— 约定被改坏了？`)
    return problems
  }
  for (const ref of refs) {
    if (ref.version !== version) {
      problems.push(
        `${hlsRelative(ref.file)}:${ref.line} 引用 ${ref.version}，但 node_modules 是 ${version}（${ref.kind}：${ref.text}）`,
      )
    }
  }
  return problems
}

function syncHls(pruneOldVersions) {
  if (!fs.existsSync(hlsPkgDir)) failHls('找不到 node_modules/hls.js —— 先在仓库根跑 bun install。')
  const hlsPkg = readHlsPackageJson(path.join(hlsPkgDir, 'package.json'), 'hls.js package.json')
  const version = hlsPkg.version
  if (!isHlsVersion(version)) failHls(`node_modules/hls.js 的 version 不是 x.y.z：${String(version)}`)
  const targetDir = path.join(hlsVendorRoot, version)

  for (const artifact of HLS_ARTIFACTS) {
    if (!fs.existsSync(artifact.from)) {
      failHls(`hls.js@${version} 包内缺少 ${artifact.name}：${artifact.from}`)
    }
  }

  const sourceRefs = collectHlsSourceRefs()
  const staleVendorVersions = listHlsVendorVersions().filter((item) => item !== version)
  const referencedVersions = new Set(sourceRefs.map((ref) => ref.version))

  checkHlsDependencySpec(version)

  if (checkOnly) {
    const problems = verifyHlsVendorCopy(targetDir).concat(verifyHlsSourceRefs(sourceRefs, version))
    if (problems.length > 0) {
      console.error(`[hls-vendor] 检查未通过（${problems.length} 项）：`)
      for (const problem of problems) console.error(`  - ${problem}`)
      console.error(
        '[hls-vendor] 修复：node homeos/frontend/scripts/sync-vendor.mjs hls 生成 vendor，' +
          `再把 hls-loader.ts 的 URL 与 HLS_SCRIPT_VERSION 改成 ${version}。`,
      )
      process.exit(1)
    }
    for (const stale of staleVendorVersions) {
      if (!referencedVersions.has(stale)) {
        hlsWarn(`vendor 里还有无人引用的旧版本 ${stale}，可跑 --prune 清掉（不影响校验）。`)
      }
    }
    hlsInfo(`检查通过：vendor ${version} 与源码版本常量一致。`)
    return
  }

  // ── 写模式
  fs.mkdirSync(targetDir, { recursive: true })
  const written = []
  for (const artifact of HLS_ARTIFACTS) {
    const target = path.join(targetDir, artifact.to)
    const data = fs.readFileSync(artifact.from)
    if (hlsFileBytesEqual(artifact.from, target)) {
      hlsInfo(`已最新：${hlsRelative(target)}`)
      continue
    }
    const tmp = `${target}.tmp-${process.pid}`
    try {
      fs.writeFileSync(tmp, data)
      fs.chmodSync(tmp, 0o644)
      fs.renameSync(tmp, target)
    } catch (error) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* 临时文件可能没建成，忽略 */
      }
      failHls(`写 ${hlsRelative(target)} 失败：${error.message}`)
    }
    written.push({ target, bytes: data.length })
  }

  for (const item of written) {
    hlsInfo(`已写入：${hlsRelative(item.target)}（${formatBytes(item.bytes)}）`)
  }
  if (written.length === 0) hlsInfo('vendor 副本无变化。')
  hlsInfo(`vendor 版本：${version} → ${hlsRelative(targetDir)}`)

  if (pruneOldVersions) {
    for (const stale of staleVendorVersions) {
      fs.rmSync(path.join(hlsVendorRoot, stale), { recursive: true, force: true })
      hlsInfo(`已删除旧版本：${stale}`)
    }
  } else if (staleVendorVersions.length > 0) {
    hlsInfo(`保留旧版本：${staleVendorVersions.join('、')}（改完源码常量后跑 --prune 清理）`)
  }

  const remainingProblems = verifyHlsVendorCopy(targetDir)
  if (remainingProblems.length > 0) {
    console.error('[hls-vendor] 写盘后校验失败：')
    for (const problem of remainingProblems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  const sourceProblems = verifyHlsSourceRefs(sourceRefs, version)
  if (sourceProblems.length > 0) {
    hlsWarn(`vendor 已生成，但源码版本常量还没跟进（需要把 hls-loader.ts 两处改成 ${version}）：`)
    for (const problem of sourceProblems) hlsWarn(`  - ${problem}`)
    hlsWarn('改完后再跑 --check 应通过；这一步刻意不自动改源码（源码归前端模块所有）。')
  } else {
    hlsInfo('源码版本常量已与 vendor 一致。')
  }
}

/* ───────────────────────────── 入口 ───────────────────────────── */

const targets = args.filter((arg) => !arg.startsWith('-'))
const selected = targets.length ? (targets.includes('all') ? ['three', 'hls'] : targets) : ['three', 'hls']
for (const target of selected) {
  if (target !== 'three' && target !== 'hls') {
    console.error(`[vendor] 未知目标：${target}`)
    printUsage()
    process.exit(2)
  }
}

if (selected.includes('three')) {
  await syncThree()
}
if (selected.includes('hls')) {
  syncHls(prune)
}
