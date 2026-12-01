#!/usr/bin/env node
/**
 * `scene-depth` 兜底副本与真源的**判据漂移**守卫。
 *
 * ## 为什么需要它
 *
 * `/static/auth/scene/scene-depth.js` 必须在首帧前同步跑完，因此是 `public/` 下的
 * **未打包**阻塞脚本 —— 它不能 `import`，只能把 `@homeos/shared/scene/touch-profile`
 * 的判据手抄一份 IIFE。两份文件的注释都写着「改判据必须同步这里」，
 * 但「必须人肉同步」这类约定没有执行者就一定漂移：判据一漂，同一台设备在
 * 开发态（手抄件）与线上（构建产物）会落到不同动效档位，表现为入户页闪烁。
 *
 * 本检查只比对**判据信号面**（媒体查询串 / 平板宽度阈值 / 档位名与次序 /
 * 多触点判定 / class 与属性名），不比对实现细节 —— 两份文件本来就该一个用
 * ESM、一个用 IIFE。
 *
 * 不一致 → 退出码 1 并打印两处路径与差异项；一致 → 退出码 0。
 *
 * 用法：`bun run check:scene-depth-drift`
 */
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

const SOURCE = 'packages/shared/src/scene/touch-profile.ts'
const FALLBACK = 'homeos/frontend/public/static/auth/scene/scene-depth.js'

/** 判据信号面：从文本里抽出的可比对事实。 */
function extractSignals(rawText) {
  // 阈值在真源里是模板串插值、在兜底件里是字符串拼接：先归一到同一个记号再比对，
  // 否则「写法不同」会被误报成「判据漂移」。
  const text = rawText
    .replace(/\$\{TABLET_MIN_WIDTH\}/g, 'TABLET_MIN_WIDTH')
    .replace(/'\s*\+\s*TABLET_MIN_WIDTH\s*\+\s*'/g, 'TABLET_MIN_WIDTH')

  const queries = new Set()
  for (const match of text.matchAll(/['"`(]\(((?:pointer|hover|prefers-reduced-motion|min-width)[^)'"`]*)\)/g)) {
    queries.add(`(${match[1]})`)
  }
  // 阈值：两侧都写成 `TABLET_MIN_WIDTH = 768`。
  const width = text.match(/TABLET_MIN_WIDTH\s*=\s*(\d+)/)?.[1] ?? null
  // 档位名与次序。
  const tiers = [...text.matchAll(/\b(frozen|ambient|full)\s*[:=]\s*(\d)/g)].map((m) => `${m[1]}=${m[2]}`)
  const tierSet = new Set(tiers)
  return {
    queries: [...queries].sort(),
    width,
    tiers: [...tierSet].sort(),
    multiTouch: /maxTouchPoints\s*\|\|\s*0\)\s*>\s*1/.test(text) || /maxTouchPoints[^;]{0,40}>\s*1/.test(text),
    touchClass: text.includes('hos-touch'),
    motionAttr: text.includes('data-hos-motion') || text.includes('hosMotion'),
  }
}

function main() {
  const sourcePath = path.join(REPO_ROOT, SOURCE)
  const fallbackPath = path.join(REPO_ROOT, FALLBACK)
  for (const file of [sourcePath, fallbackPath]) {
    if (!fs.existsSync(file)) {
      console.error(`scene-depth 漂移守卫：缺少文件 ${path.relative(REPO_ROOT, file)}`)
      process.exit(1)
    }
  }

  const source = extractSignals(fs.readFileSync(sourcePath, 'utf8'))
  const fallback = extractSignals(fs.readFileSync(fallbackPath, 'utf8'))

  const diffs = []
  const compare = (key, label) => {
    const a = JSON.stringify(source[key])
    const b = JSON.stringify(fallback[key])
    if (a !== b) diffs.push(`${label}\n    真源 ${SOURCE}: ${a}\n    兜底 ${FALLBACK}: ${b}`)
  }
  compare('queries', '媒体查询串')
  compare('width', '平板下限宽度 TABLET_MIN_WIDTH')
  compare('tiers', '档位名与次序')
  compare('multiTouch', '多触点判定（maxTouchPoints > 1）')
  compare('touchClass', '手持档标记 class（hos-touch）')
  compare('motionAttr', '动效档位属性（data-hos-motion）')

  if (diffs.length) {
    console.error('scene-depth 判据漂移：两份文件的判据信号面不一致。')
    console.error('  兜底件不能 import，只能手抄；判据一漂，开发态与线上档位就会不同。')
    for (const diff of diffs) console.error(`  - ${diff}`)
    console.error(`\n请同步：${FALLBACK}\n    ← 真源 ${SOURCE}`)
    process.exit(1)
  }

  console.log(`scene-depth 判据一致（媒体查询 ${source.queries.length} 条、阈值 ${source.width}px）。`)
}

main()
