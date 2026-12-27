/** 统一 FPS rAF 调度器：可选诊断采样（单 rAF 循环），诊断采样活跃期间持续出帧，停止后循环自行结束。 */

type DiagnosticsFpsTick = (ts: number) => void

let schedulerStarted = false
let schedulerPaused = false

let diagnosticsTick: DiagnosticsFpsTick | null = null
let diagnosticsActive = false

function tick(ts: number): void {
  if (schedulerPaused || !diagnosticsActive) {
    schedulerStarted = false
    return
  }
  if (diagnosticsActive && diagnosticsTick) {
    diagnosticsTick(ts)
  }
  requestAnimationFrame(tick)
}

function ensureSchedulerRunning() {
  if (schedulerStarted || schedulerPaused || typeof requestAnimationFrame !== 'function') return
  schedulerStarted = true
  requestAnimationFrame(tick)
}

export function registerDiagnosticsFpsTick(fn: DiagnosticsFpsTick): void {
  diagnosticsTick = fn
}

export function startDiagnosticsFpsSampling() {
  diagnosticsActive = true
  ensureSchedulerRunning()
}

export function stopDiagnosticsFpsSampling() {
  diagnosticsActive = false
}

export function isFpsSchedulerRunning() {
  return schedulerStarted
}

export function isDiagnosticsFpsSamplingActive() {
  return diagnosticsActive
}

export function pauseFpsScheduler(): void {
  schedulerPaused = true
}

export function resumeFpsScheduler(): void {
  schedulerPaused = false
  ensureSchedulerRunning()
}

export function unregisterDiagnosticsFpsTick() {
  diagnosticsTick = null
  diagnosticsActive = false
}
