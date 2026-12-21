/**
 * 启动期错误监听（同步经典脚本，必须在入口 module 之前执行）。
 *
 * 这里只做最小工作：记录最早的首帧错误，并把资源/模块加载失败事件交给
 * `boot-guard-runtime.js`（defer）处理。覆盖层、自愈重载、诊断轮询逻辑放在
 * 延迟脚本里，避免大脚本阻塞 HTML 解析与入口 module 发现。
 */
(function () {
  'use strict'

  var BOOT_ERRORS_KEY = '__hosBootErrors'
  var BOOT_ERROR_LIMIT = 12
  window[BOOT_ERRORS_KEY] = window[BOOT_ERRORS_KEY] || []
  var pending = window.__hosBootGuardPending || (window.__hosBootGuardPending = [])

  function recordBootError(kind, detail, extra) {
    try {
      var list = window[BOOT_ERRORS_KEY]
      if (!list || list.length >= BOOT_ERROR_LIMIT) return
      list.push({
        kind: kind,
        detail: String(detail == null ? '' : detail).slice(0, 300),
        extra: String(extra == null ? '' : extra).slice(0, 160),
      })
    } catch (_error) {
      // 记录器自身绝不能成为新的故障点。
    }
  }

  /** 运行时就绪则直接派发；尚未加载（defer 尚未执行）则入队等待其接管。 */
  function forward(type, payload) {
    var runtime = window.__hosBootGuardRuntime
    if (runtime && typeof runtime[type] === 'function') {
      try {
        runtime[type](payload)
      } catch (_error) {
        // 自愈逻辑失败不能影响错误记录。
      }
      return
    }
    if (pending.length < 64) pending.push({ type: type, payload: payload })
  }

  window.addEventListener(
    'error',
    function (event) {
      var target = event && event.target
      if (target && target !== window && (target.src || target.href)) {
        var url = target.src || target.href
        recordBootError('resource', url, target.tagName)
        forward('resourceError', { url: url, tagName: target.tagName })
        return
      }
      var message = (event && event.message) || 'error'
      recordBootError(
        'error',
        message,
        ((event && event.filename) || '') + ':' + ((event && event.lineno) || 0),
      )
      forward('scriptError', { message })
    },
    true,
  )
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason
    var detail = (reason && (reason.message || reason)) || 'unknown'
    recordBootError('rejection', detail)
    forward('rejection', { message: String(detail) })
  })
})()
