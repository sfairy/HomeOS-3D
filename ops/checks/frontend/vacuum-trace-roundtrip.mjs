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

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../')
const SRC = path.join(REPO_ROOT, 'homeos/frontend/src/studio')
const VACUUM_SRC = path.join(SRC, 'runtime/vacuum')

const { parseVacuumMapSvg, dreameTracePaths, ecovacsTraceSvg, parseSvgPathData } = await import(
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

function allInUnitRange(frame) {
  return frame.polylines.every((polyline) =>
    polyline.every((p) => p.x >= -1e-6 && p.x <= 1 + 1e-6 && p.y >= -1e-6 && p.y <= 1 + 1e-6),
  )
}

// --- 1. viewBox 零原点（基线，必须继续成立） ---------------------------------
{
  const frame = parseVacuumMapSvg('<svg viewBox="0 0 400 300"><path d="M 0 0 L 400 300"/></svg>')
  check('零原点：解析成功', !!frame)
  check('零原点：首点(0,0)', near(frame.polylines[0][0].x, 0) && near(frame.polylines[0][0].y, 0))
  check('零原点：末点(1,1)', near(frame.polylines[0][1].x, 1) && near(frame.polylines[0][1].y, 1))
  check('零原点：size 等于 viewBox 宽高', frame.size.width === 400 && frame.size.height === 300)
}

// --- 2. viewBox 非零原点（回归：这条以前是错的） ------------------------------
{
  const frame = parseVacuumMapSvg('<svg viewBox="100 200 400 300"><path d="M 100 200 L 500 500"/></svg>')
  check('非零原点：解析成功', !!frame)
  check(
    '非零原点：首点应归一化到(0,0)',
    near(frame.polylines[0][0].x, 0) && near(frame.polylines[0][0].y, 0),
    `实得(${frame?.polylines[0][0].x}, ${frame?.polylines[0][0].y})`,
  )
  check(
    '非零原点：末点应归一化到(1,1)',
    near(frame.polylines[0][1].x, 1) && near(frame.polylines[0][1].y, 1),
    `实得(${frame?.polylines[0][1].x}, ${frame?.polylines[0][1].y})`,
  )
  check('非零原点：所有点在 [0,1] 内', allInUnitRange(frame), '越界说明原点没减')
}

// --- 3. polyline 形式也要减原点 ----------------------------------------------
{
  const frame = parseVacuumMapSvg('<svg viewBox="50 60 100 100"><polyline points="50,60 150,160"/></svg>')
  check('polyline：解析成功', !!frame)
  check(
    'polyline：首点(0,0) 末点(1,1)',
    near(frame.polylines[0][0].x, 0) && near(frame.polylines[0][1].x, 1) && near(frame.polylines[0][1].y, 1),
  )
}

// --- 4. 只有 width/height 属性、无 viewBox：原点按 0 -------------------------
{
  const frame = parseVacuumMapSvg('<svg width="200" height="100"><path d="M 0 0 L 200 100"/></svg>')
  check('仅宽高属性：解析成功', !!frame)
  check('仅宽高属性：末点(1,1)', near(frame.polylines[0][1].x, 1) && near(frame.polylines[0][1].y, 1))
}

// --- 5. JSON 轨迹三种形状 ----------------------------------------------------
{
  const shapes = [
    {
      trace: [
        [0, 0],
        [1000, 1000],
      ],
    },
    {
      path: [
        { x: 0, y: 0 },
        { x: 1000, y: 1000 },
      ],
    },
    {
      points: [
        { x: 0, y: 0 },
        { x: 1000, y: 1000 },
      ],
    },
  ]
  for (const [index, payload] of shapes.entries()) {
    const frame = dreameTracePaths(payload)
    check(`JSON 形状#${index + 1}：解析成功`, !!frame)
    check(`JSON 形状#${index + 1}：末点(1,1)`, near(frame?.polylines[0][1].x, 1) && near(frame?.polylines[0][1].y, 1))
  }
}

// --- 6. 科沃斯 SVG 复用通用解析 ----------------------------------------------
{
  const frame = ecovacsTraceSvg('<svg viewBox="10 10 90 90"><path d="M 10 10 L 100 100"/></svg>')
  check('科沃斯：解析成功', !!frame)
  check('科沃斯：末点(1,1)', near(frame?.polylines[0][1].x, 1) && near(frame?.polylines[0][1].y, 1))
}

// --- 7. 相对坐标多子路径 ----------------------------------------------------
{
  const polylines = parseSvgPathData('M 0 0 l 10 0 m 10 10 l 10 0')
  check('相对坐标：至少两条子路径', polylines.length >= 2, `实得 ${polylines.length}`)
}

// --- 8. 贴片 uv 与顶点顺序契约 ----------------------------------------------
{
  const vacuumSource = readFileSync(path.join(VACUUM_SRC, 'vacuum.ts'), 'utf8')
  check(
    '贴片 uv 数组未被改动',
    vacuumSource.includes('[0, 1, 1, 1, 1, 0, 0, 0]') || vacuumSource.includes('[0,1,1,1,1,0,0,0]'),
    'uv 与 mapCorners 的四角顺序必须一一对应',
  )
  check('位图路径显式 flipY', /texture\.flipY = true/.test(vacuumSource), '依赖 three 默认值会在换版本时只坏一条路径')
  check('轨迹路径显式 flipY', /traceTexture\.flipY = true/.test(vacuumSource))
  check(
    '轨迹按贴片比例绘制',
    /aspect:/.test(vacuumSource) && /map\.width/.test(vacuumSource),
    'canvas 用轨迹自身比例会在地图非等比时拉伸',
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
