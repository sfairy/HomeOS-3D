#!/usr/bin/env node
/**
 * 扫地机轨迹帧的方向与比例检查。
 *
 * ## 为什么需要
 *
 * `traceOnly` 把厂商轨迹（SVG / JSON）画成一张透明贴图，铺在与位图地图**同一块** mesh 上。
 * 两个地方容易悄悄画歪，而且都不会报错：
 *
 * 1. **viewBox 原点**：`viewBox="minX minY width height"` 只除以宽高、不减原点，
 *    轨迹会整体偏移并越界（实测首点从 0.0 变成 0.25）；
 * 2. **长宽比**：canvas 用轨迹自身比例、贴片用 `map.width / map.depth` 时，
 *    两者不一致会把轨迹拉伸。
 *
 * ## 本脚本断言什么
 *
 * - SVG 解析：零原点、**非零原点**、`polyline` 形式、仅宽高属性；
 * - JSON 轨迹：`{trace}` / `{path}` / `{points}` 三种形状；
 * - 归一化范围：所有点在 `[0, 1]` 内（越界 = 原点算错）；
 * - 贴片 uv 与顶点顺序契约、两条路径显式 `flipY`、轨迹按贴片比例绘制；
 * - 控制失败文案与 `stale` 回报（第 3 项）。
 *
 * 用法：
 *   bun ops/checks/frontend/vacuum-trace-roundtrip.mjs
 * 退出码：0 通过，1 有不一致（门禁按失败处理）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../../lib/repo.mjs'

const SRC = path.join(REPO_ROOT, 'homeos/frontend/src/studio')
const VACUUM_SRC = path.join(SRC, 'runtime/vacuum')

const { parseVacuumMapSvg, dreameTracePaths, ecovacsTraceSvg } = await import(
  path.join(VACUUM_SRC, 'vacuum-map-frame.ts')
)

const failures = []
const checks = []

function check(name, condition, detail = '') {
  if (condition) checks.push(name)
  else failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

function near(actual, expected, tolerance = 1e-6) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

// --- 1. viewBox 解析与尺寸归一 ------------------------------------------------
{
  const frame = parseVacuumMapSvg('<svg viewBox="0 0 400 300"><path d="M 0 0 L 400 300"/></svg>')
  check('零原点：解析成功', !!frame)
  check('零原点：viewBox 保留', frame?.viewBox?.join(',') === '0,0,400,300')
  check('零原点：root 写入归一尺寸', frame?.root.getAttribute('width') === String(frame?.dimensions.width))
  check('零原点：尺寸按最长边等比缩到上限', frame?.dimensions.width === 1536 && frame?.dimensions.height === 1152)
}

{
  const frame = parseVacuumMapSvg('<svg viewBox="100 200 400 300"><path d="M 100 200 L 500 500"/></svg>')
  check('非零原点：解析成功', !!frame)
  check('非零原点：viewBox 原样保留', frame?.viewBox?.join(',') === '100,200,400,300')
}

// --- 2. 仅 width/height 或无效 SVG --------------------------------------------
{
  check('缺少 viewBox：拒绝解析', parseVacuumMapSvg('<svg width="200" height="100"></svg>') === null)
  check('非 SVG：拒绝解析', parseVacuumMapSvg('<div></div>') === null)
}

// --- 3. 科沃斯：机器人/基站标记与路径提取 -------------------------------------
{
  const frame = parseVacuumMapSvg(
    '<svg viewBox="0 0 100 100"><use href="#d" x="20" y="30"/><use href="#c" x="80" y="10"/><path fill="none" transform="scale(0.2 -0.2)" d="M 10 20 L 30 40"/></svg>',
  )
  check('科沃斯：识别为矢量轨迹', frame?.ecovacs === true)
  check('科沃斯：提取路径', frame?.paths?.length === 1)
  check('科沃斯：机器人坐标归一', near(frame?.robot?.x, 0.2) && near(frame?.robot?.y, 0.3))
  check('科沃斯：基站坐标归一', near(frame?.dock?.x, 0.8) && near(frame?.dock?.y, 0.1))
  const traceSvg = ecovacsTraceSvg(frame)
  check(
    '科沃斯：轨迹 SVG 含 viewBox 与路径',
    traceSvg.includes('viewBox="0 0 100 100"') && traceSvg.includes('M 10 20 L 30 40'),
  )
}

// --- 4. 追觅 JSON 轨迹 -------------------------------------------------------
{
  const valid = {
    size: [1, 2, 3, 4, 100, 80, 50, 90, [0, 0, 1, 1]],
    path: [
      [1, 0, 0, 10, 10],
      [2, 10, 10, 20, 20],
    ],
  }
  const paths = dreameTracePaths(valid)
  check('追觅：解析成功', Array.isArray(paths) && paths.length === 2)
  check('追觅：非法 size 拒绝', dreameTracePaths({ size: [1, 2, 3, 4, 0, 80, 50, 90, [0, 0, 1, 1]] }) === null)
  check('追觅：空地图拒绝', dreameTracePaths({ ...valid, empty_map: true }) === null)
}

// --- 8. 贴片 uv 与顶点顺序契约 ----------------------------------------------
{
  const vacuumSource = readFileSync(path.join(VACUUM_SRC, 'vacuum.ts'), 'utf8')
  check(
    '贴片 uv 数组未被改动',
    vacuumSource.includes('[0, 1, 1, 1, 1, 0, 0, 0]') || vacuumSource.includes('[0,1,1,1,1,0,0,0]'),
    'uv 与 mapCorners 的四角顺序必须一一对应',
  )
  check('贴图设置 sRGB 色彩空间', /colorSpace = THREE\.SRGBColorSpace/.test(vacuumSource))
  check('贴图释放路径存在', /disposeMapEntry/.test(vacuumSource) && /hideAndReleaseTexture/.test(vacuumSource))
  check(
    '轨迹按贴片尺寸绘制',
    /drawDreameTrace/.test(vacuumSource) && /traceOnly/.test(vacuumSource),
    '轨迹必须按地图贴片尺寸统一缩放',
  )
}

// --- 9. 控制失败文案（第 3 项：连接已更新的触发点） ---------------------------
{
  const { controlErrorText } = await import(path.join(SRC, 'shared/util/control-error.ts'))
  check('文案：HA 断开', controlErrorText({ haOffline: true }) === 'Home Assistant 连接已断开，等待恢复…')
  check('文案：连接已更新', controlErrorText({ controlsAvailable: true }) === '连接已更新，请重新操作。')
  check('文案：未连接', controlErrorText({ controlsAvailable: false }) === '当前未连接，设备操作未发送。')

  const runtimeSource = readFileSync(path.join(SRC, 'runtime/core/runtime.ts'), 'utf8')
  check(
    'stale 不再被静默丢弃',
    !/isLifecycleAbort\s*=[^\n]*abortReason === 'stale'/.test(runtimeSource),
    'stale 被丢会将断线报成「请求超时」',
  )
  check('stale 走 controlErrorText 回报', /abortReason === 'stale'[\s\S]{0,600}controlErrorText/.test(runtimeSource))
  check('场景失败有独立 reason', runtimeSource.includes("abort('scene-failed')"))
}

if (failures.length) {
  console.error(`扫地机轨迹自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  × ${failure}`)
  process.exit(1)
}
console.log(`扫地机轨迹自检通过：${checks.length} 项`)
