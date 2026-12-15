#!/usr/bin/env node
/**
 * ops 共用端口探测。之前三处各写一遍且实现不一致，抽成共用函数：连上算在监听，超时或报错算不在，差异由参数表达。
 */
import net from 'node:net'

/**
 * 探测本机 `port` 是否已有服务在监听（单次，不重试）。
 * @param {number|string} port 端口
 * @param {{host?: string, timeoutMs?: number}} [options] 超时默认 500ms
 * @returns {Promise<boolean>} 是否可连
 */
export function isPortListening(port, options = {}) {
  const { host = '127.0.0.1', timeoutMs = 500 } = options
  return new Promise((resolve) => {
    let settled = false
    const socket = net.connect({ host, port: Number(port) })
    // connect / timeout / error 三者只认第一个：settle 后统一摘监听再销毁，避免二次 resolve。
    const finish = (value) => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/**
 * 轮询 `port` 直到可连或超时（服务刚拉起时用）。
 * @param {number|string} port 端口
 * @param {{timeoutMs?: number, intervalMs?: number, host?: string, shouldStop?: () => boolean}} [options] 默认 15s 超时、100ms 间隔
 * @returns {Promise<boolean>} 超时或 `shouldStop()` 为真返回 false
 */
export async function waitForPort(port, options = {}) {
  const { timeoutMs = 15_000, intervalMs = 100, host = '127.0.0.1', shouldStop } = options
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // 单次探测的超时不能小于轮询间隔，否则一次连接抖动就吃掉一整轮。
    if (await isPortListening(port, { host, timeoutMs: Math.max(intervalMs, 200) })) return true
    if (shouldStop?.()) return false
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
