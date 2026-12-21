/** 封装通过 Home Assistant WebRTC 信令拉取摄像头实时画面的能力， */
import { apiGet, apiPost } from '@/core/http/index'
import { sendWebRtcCandidate, closeWebRtcSession } from '@/modules/home-assistant/api/ha'
import { logger } from '@/core/base/logger'

/** WebRTC 停止函数类型：调用后释放连接与资源 */
type WebRtcStopFn = () => void

/** 远端 ICE 候选类型（兼容 RTCPeerConnection.addIceCandidate 入参） */
type RemoteIceCandidate = Parameters<RTCPeerConnection['addIceCandidate']>[0]
/** ICE 服务器配置 */
type IceServerConfig = { credential?: string; username?: string; urls: string | string[] }

/** 默认 ICE 服务器（Google 公共 STUN） */
const DEFAULT_ICE: IceServerConfig[] = [{ urls: 'stun:stun.l.google.com:19302' }]
/** WebRTC 协商超时（毫秒） */
const NEGOTIATE_TIMEOUT_MS = 35_000
/** WebRTC 连接建立超时（毫秒） */
const CONNECT_TIMEOUT_MS = 20_000
/** ICE 服务器缓存（进程级），避免重复请求 */
let cachedIceServers: IceServerConfig[] | null = null
/** ICE 服务器拉取 Promise（用于并发去重） */
let iceFetchPromise: Promise<IceServerConfig[]> | null = null

/**
 * 解析 ICE 服务器列表：优先使用缓存，否则从后端拉取并缓存
 * @returns ICE 服务器配置数组；拉取失败回退到 DEFAULT_ICE
 */
async function resolveIceServers(): Promise<IceServerConfig[]> {
  if (cachedIceServers) return cachedIceServers
  if (!iceFetchPromise) {
    iceFetchPromise = apiGet<{ iceServers?: IceServerConfig[] }>('/ha/webrtc/ice-servers')
      .then((res) => {
        const servers = res.data?.iceServers
        cachedIceServers = servers?.length ? servers : DEFAULT_ICE
        return cachedIceServers
      })
      .catch((error) => {
        logger.debug('[WebRTC] 拉取 ICE 服务器失败,使用默认 STUN', error)
        return DEFAULT_ICE
      })
  }
  return iceFetchPromise
}

/**
 * 将 MediaStream 绑定到 video 元素并尝试自动播放
 * @param videoEl video 元素
 * @param stream 媒体流
 */
function attachStream(videoEl: HTMLVideoElement, stream: MediaStream) {
  videoEl.srcObject = stream
  void videoEl.play().catch((error) => logger.debug('[WebRTC] 自动播放被拦截', error))
}

/**
 * 配置收发器：仅接收音视频（recvonly）
 * @param peerConnection RTCPeerConnection 实例
 */
function setupRecvTransceivers(peerConnection: RTCPeerConnection) {
  peerConnection.addTransceiver('video', { direction: 'recvonly' })
  peerConnection.addTransceiver('audio', { direction: 'recvonly' })
}

/**
 * 批量添加远端 ICE 候选
 * @param peerConnection RTCPeerConnection 实例
 * @param candidates 远端候选列表
 * @sideEffect 单条失败仅 debug 日志，不中断整体流程
 */
async function addRemoteCandidates(peerConnection: RTCPeerConnection, candidates: Record<string, unknown>[]) {
  for (const raw of candidates) {
    try {
      await peerConnection.addIceCandidate(raw as RemoteIceCandidate)
    } catch (error) {
      logger.debug('[WebRTC] 添加 ICE 候选已跳过', error)
    }
  }
}

/**
 * 等待 WebRTC 连接建立（track 到达或 connectionState 变为 connected）
 * @param peerConnection RTCPeerConnection 实例
 * @param onTrack track 事件回调
 * @returns 连接成功时 resolve；超时或失败时 reject
 */
function waitForConnection(peerConnection: RTCPeerConnection, onTrack?: (ev: RTCTrackEvent) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('WebRTC 连接超时'))
    }, CONNECT_TIMEOUT_MS)

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve()
    }
    const fail = (msg: string) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(new Error(msg))
    }

    // 收到 track 即视为连接成功
    peerConnection.addEventListener(
      'track',
      (ev) => {
        onTrack?.(ev)
        finish()
      },
      { once: true },
    )

    // 同时监听连接状态变化
    // pc 上的监听属于本次 RTCPeerConnection：清理时 pc.close() 会把连接与监听一起丢弃，
    // 每次重连都是新 pc 对象，不跨连接累积。
    peerConnection.addEventListener('connectionstatechange', () => {
      if (peerConnection.connectionState === 'connected') finish()
      if (peerConnection.connectionState === 'failed') fail('WebRTC 连接失败')
    })
  })
}

/**
 * 上报本地 ICE 候选到后端（供对端收集）
 * @param entityId 摄像头 entity_id
 * @param sessionId WebRTC 会话 id
 * @param candidate 本地 ICE 候选
 * @sideEffect 失败仅 debug 日志
 */
function postLocalCandidate(entityId: string, sessionId: string, candidate: RTCIceCandidate) {
  void sendWebRtcCandidate({
    entity_id: entityId,
    session_id: sessionId,
    candidate: candidate.toJSON(),
  }).catch((error) => logger.debug('[WebRTC] 上报候选失败', error))
}
/**
 * HA camera/webrtc/* 信令（经 HomeOS REST 转发）
 * @param entityId 摄像头 entity_id
 * @param videoEl 用于播放的 video 元素
 * @returns 停止函数，调用后关闭连接并通知后端释放会话
 * @throws 连接超时或信令失败时抛出错误
 */
async function startHaNativeWebRtc(entityId: string, videoEl: HTMLVideoElement): Promise<WebRtcStopFn> {
  let iceServers = await resolveIceServers()
  try {
    const configRes = await apiGet<{ configuration?: { iceServers?: IceServerConfig[] } }>(
      `/ha/webrtc/client-config?entity_id=${encodeURIComponent(entityId)}`,
    )
    const fromHa = configRes.data?.configuration?.iceServers
    if (fromHa?.length) iceServers = fromHa
  } catch (error) {
    logger.debug('[WebRTC] client-config 不可用，中止 WebRTC 以降级到 HLS/MJPEG', error)
    throw error instanceof Error ? error : new Error('WebRTC client-config 不可用')
  }

  const peerConnection = new RTCPeerConnection({ iceServers })
  setupRecvTransceivers(peerConnection)

  const remoteStream = new MediaStream()
  attachStream(videoEl, remoteStream)

  let sessionId = ''
  let stopped = false
  // 在 sessionId 就绪前缓存的本地候选
  const pendingLocalCandidates: RTCIceCandidate[] = []

  peerConnection.onicecandidate = (ev) => {
    if (!ev.candidate || stopped) return
    // sessionId 未就绪时先缓存，就绪后统一上报
    if (!sessionId) {
      pendingLocalCandidates.push(ev.candidate)
      return
    }
    postLocalCandidate(entityId, sessionId, ev.candidate)
  }

  const offer = await peerConnection.createOffer()
  await peerConnection.setLocalDescription(offer)

  try {
    // 提交 offer 进行协商，获取 answer 与远端候选
    const negotiatedRes = await apiPost<{
      session_id: string
      answer: string
      candidates: Record<string, unknown>[]
      subscription_id: number
    }>('/ha/webrtc/negotiate', { entity_id: entityId, offer: offer.sdp }, { timeout: NEGOTIATE_TIMEOUT_MS })

    const negotiated = negotiatedRes.data
    sessionId = negotiated.session_id
    const subscriptionId = negotiated.subscription_id

    // 补报协商前缓存的本地候选
    for (const candidate of pendingLocalCandidates) postLocalCandidate(entityId, sessionId, candidate)
    pendingLocalCandidates.length = 0

    await peerConnection.setRemoteDescription({ type: 'answer', sdp: negotiated.answer })
    await addRemoteCandidates(peerConnection, negotiated.candidates ?? [])

    await waitForConnection(peerConnection, (ev) => {
      if (ev.track) remoteStream.addTrack(ev.track)
    })

    // 返回停止函数：关闭连接、清理资源、通知后端释放会话
    return () => {
      stopped = true
      remoteStream.getTracks().forEach((track) => track.stop())
      peerConnection.close()
      if (videoEl.srcObject === remoteStream) videoEl.srcObject = null
      if (subscriptionId != null) {
        void closeWebRtcSession({
          entity_id: entityId,
          subscription_id: subscriptionId,
        }).catch((error) => logger.debug('[WebRTC] 关闭会话失败', error))
      }
    }
  } catch (error) {
    // 失败必须自己收尾：调用方会立刻在同一 <video> 上降级到 HLS/MJPEG。
    // `srcObject` 还挂着一个空的 MediaStream 时，`video.src = blob:` 会被忽略 ——
    // 用户看到的是黑屏而不是 HLS，同时每重试一次就泄漏一条 RTCPeerConnection / 后端订阅。
    stopped = true
    remoteStream.getTracks().forEach((track) => track.stop())
    peerConnection.close()
    if (videoEl.srcObject === remoteStream) videoEl.srcObject = null
    if (sessionId) {
      void closeWebRtcSession({ entity_id: entityId, subscription_id: sessionId }).catch((err) =>
        logger.debug('[WebRTC] 清理失败会话失败', err),
      )
    }
    throw error
  }
}

/**
 * go2rtc / HA /api/webrtc/ws 信令
 * @param wsUrl WebSocket 信令地址
 * @param videoEl 用于播放的 video 元素
 * @returns 停止函数，调用后关闭 WS 与连接
 * @throws WebSocket 连接超时或失败时抛出错误
 */
async function startGo2RtcWebRtc(wsUrl: string, videoEl: HTMLVideoElement): Promise<WebRtcStopFn> {
  const iceServers = await resolveIceServers()
  const peerConnection = new RTCPeerConnection({ iceServers })
  setupRecvTransceivers(peerConnection)

  const remoteStream = new MediaStream()
  attachStream(videoEl, remoteStream)

  let ws: WebSocket | null = null
  let stopped = false

  const disposeConnection = () => {
    stopped = true
    remoteStream.getTracks().forEach((track) => track.stop())
    ws?.close()
    ws = null
    peerConnection.close()
    if (videoEl.srcObject === remoteStream) videoEl.srcObject = null
  }

  try {
    // 建立 WebSocket 连接（带超时）
    await new Promise<void>((resolve, reject) => {
      ws = new WebSocket(wsUrl)
      const timeoutId = setTimeout(() => {
        ws?.close()
        reject(new Error('WebRTC WebSocket 连接超时'))
      }, CONNECT_TIMEOUT_MS)
      ws.onopen = () => {
        clearTimeout(timeoutId)
        resolve()
      }
      ws.onerror = () => {
        clearTimeout(timeoutId)
        reject(new Error('WebRTC WebSocket 连接失败'))
      }
    })

    // 本地候选通过 WS 上报
    peerConnection.onicecandidate = (ev) => {
      if (!ev.candidate || stopped || !ws || ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ type: 'webrtc/candidate', value: ev.candidate.candidate }))
    }

    // 处理 WS 信令消息：answer / candidate / error
    ws!.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(String(ev.data))
        if (msg.type === 'webrtc/answer' && msg.value) {
          await peerConnection.setRemoteDescription({ type: 'answer', sdp: msg.value })
        }
        if (msg.type === 'webrtc/candidate' && msg.value) {
          await peerConnection.addIceCandidate({ candidate: msg.value, sdpMid: '0', sdpMLineIndex: 0 })
        }
        if (msg.type === 'error') {
          logger.warn('[WebRTC] go2rtc 错误', msg.value)
        }
      } catch (error) {
        logger.debug('[WebRTC] WS 消息解析失败', error)
      }
    }

    const offer = await peerConnection.createOffer()
    await peerConnection.setLocalDescription(offer)
    ws!.send(JSON.stringify({ type: 'webrtc/offer', value: offer.sdp }))

    await waitForConnection(peerConnection, (ev) => {
      if (ev.track) remoteStream.addTrack(ev.track)
    })

    // 返回停止函数：关闭 WS 与连接、清理资源
    return disposeConnection
  } catch (error) {
    // 失败必须自己收尾，否则 <video> 会残留 srcObject，调用方立刻降级到 HLS/MJPEG 时被忽略而黑屏。
    disposeConnection()
    throw error
  }
}

/**
 * 摄像头 WebRTC 播放入口：根据 display 配置自动选择信令路径
 * @param display 包含 webrtcSignal / url / entityId 的显示配置
 * @param videoEl 用于播放的 video 元素
 * @returns 停止函数
 * @throws 配置不完整时抛出错误
 */
export async function startCameraWebRtc(
  display: { webrtcSignal?: string; url?: string; entityId?: string },
  videoEl: HTMLVideoElement,
): Promise<WebRtcStopFn> {
  // go2rtc 信令：需要 ws url
  if (display.webrtcSignal === 'go2rtc' && display.url) {
    return startGo2RtcWebRtc(display.url, videoEl)
  }
  // HA 原生信令：需要 entityId
  if (display.entityId) {
    return startHaNativeWebRtc(display.entityId, videoEl)
  }
  throw new Error('WebRTC 配置不完整')
}
