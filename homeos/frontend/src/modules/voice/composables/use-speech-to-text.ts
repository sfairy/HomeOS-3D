/** 按设置 voice.sttMode 走浏览器 Web Speech、HA STT 或自动回退； */
import { computed, onUnmounted, ref } from 'vue'
import { transcribeVoice } from '@/core/http/system-api'
import { getConfigSection, onConfigChange } from '@/core/config/frontend-config.store.ts'
import { isEmbeddedBrowser, openAudioInputStream, probeMicrophone } from '@/modules/voice/composables/use-audio-devices'
import { getApiErrorMessage } from '@/core/base/error-message'
import { logger } from '@/core/base/logger'

type SttMode = 'browser' | 'ha' | 'auto'

function resolveSttMode(raw: unknown): SttMode {
  if (raw === 'ha' || raw === 'auto') return raw
  return 'browser'
}

function isSecureMicContext() {
  return typeof window !== 'undefined' && window.isSecureContext
}

/** 非安全上下文下麦克风必被浏览器拦截。必须给出**可照做的地址**：本项目的镜像内置了 https 入口（8803 → 8801），内网直连时把 `http://<IP>:8801` 换成 `https://<同一IP>:8803` 即可（自签证书首次点「继续前往」）。 */
function insecureMicMessage() {
  return (
    '当前不是安全连接（需 HTTPS 或 localhost），浏览器会拦截麦克风。' +
    '请把地址换成面板内置的 https 入口再试（例如 http://192.168.1.20:8801 → https://192.168.1.20:8803）'
  )
}

async function explainOpenMicFailure(openError: unknown) {
  if (!isSecureMicContext()) return insecureMicMessage()
  const name = openError instanceof DOMException ? openError.name : String((openError as { name?: string })?.name || '')
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return '麦克风权限被拒绝。请点击地址栏左侧锁图标，将「麦克风」改为允许，然后刷新再试'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风被其他应用占用，请关闭后重试'
  }
  const probe = await probeMicrophone(openError)
  if (
    probe.inputCount === 0 ||
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    const where = isEmbeddedBrowser()
      ? '当前像是编辑器内置预览，请改用 Chrome 或 Edge 打开本站。'
      : `当前页面 ${probe.host || ''}。`
    return `浏览器看不到麦克风（Windows 不会出现授权记录）。请到「设置 → 系统 → 声音」确认输入设备已接入并启用，不是隐私页。${where}`
  }
  return '无法打开麦克风，请检查浏览器权限后重试'
}

function mapBrowserError(code: string, micGranted: boolean) {
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    if (!isSecureMicContext()) return insecureMicMessage()
    if (micGranted) return '浏览器在线识别不可用，正在改用 HA 识别…'
    return '麦克风权限被拒绝。请点击地址栏左侧锁图标，将「麦克风」改为允许后重试'
  }
  if (code === 'audio-capture') {
    return micGranted ? '浏览器识别无法采集音频，正在改用 HA 识别…' : '浏览器无法采集麦克风，正在改用本地录音…'
  }
  if (code === 'network') return '浏览器在线识别网络异常，正在改用 HA 识别…'
  if (code === 'no-speech') return '未听到语音，请靠近麦克风再试'
  if (code === 'aborted') return ''
  return '识别失败，请重试'
}

function blobToBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null
  return window.SpeechRecognition || window.webkitSpeechRecognition || null
}

export function useSpeechToText(
  options: {
    onInterim?: (text: string) => void
    onFinal?: (text: string) => void
    /** 默认 true：先本地录音走 HA STT，浏览器在线识别仅作回退 */
    preferHa?: boolean
  } = {},
) {
  const listening = ref(false)
  const transcribing = ref(false)
  const transcript = ref('')
  const error = ref('')
  const sttMode = ref<SttMode>(resolveSttMode(getConfigSection('voice')?.sttMode))
  const sttFallbackActive = ref(false)
  const forceHa = ref(false)

  let recognition: SpeechRecognition | null = null
  let mediaRecorder: MediaRecorder | null = null
  let audioChunks: Blob[] = []
  let destroyed = false
  let offConfig: (() => void) | null = null
  let micGranted = false
  let browserToHaTried = false

  const usesHaStt = computed(
    () => forceHa.value || ((sttMode.value === 'ha' || sttMode.value === 'auto') && !sttFallbackActive.value),
  )

  const status = computed(() => {
    if (transcribing.value) return '识别中…'
    if (listening.value && usesHaStt.value) return '录音中，再点一次结束'
    if (listening.value) return '正在聆听…'
    return ''
  })

  function syncConfig() {
    sttMode.value = resolveSttMode(getConfigSection('voice')?.sttMode)
    sttFallbackActive.value = false
    forceHa.value = false
  }

  offConfig = onConfigChange((sections) => {
    if (!sections || sections.includes('voice')) syncConfig()
  })

  function setError(msg: string) {
    error.value = msg
  }

  function emitInterim(text: string) {
    transcript.value = text
    options.onInterim?.(text)
  }

  function emitFinal(text: string) {
    const trimmed = text.trim()
    transcript.value = trimmed
    if (trimmed) options.onFinal?.(trimmed)
    else setError('未识别到语音')
  }

  function ensureRecognition() {
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) return null
    if (!recognition) {
      recognition = new Ctor()
      recognition.interimResults = true
      // 连续对话开关（设置 → 语音 → 连续对话）；必须真正消费 `voice.continuousConversation`。
      recognition.continuous = getConfigSection('voice')?.continuousConversation === true
      recognition.onerror = (ev: Event) => {
        listening.value = false
        const code = String((ev as Event & { error?: string })?.error || '')
        if (
          code === 'not-allowed' ||
          code === 'service-not-allowed' ||
          code === 'network' ||
          code === 'audio-capture'
        ) {
          void fallbackBrowserToHa(code)
          return
        }
        const msg = mapBrowserError(code, micGranted)
        if (msg) setError(msg)
      }
      recognition.onend = () => {
        if (destroyed) return
        listening.value = false
      }
    }
    recognition.lang = String(getConfigSection('voice')?.language || 'zh-CN')
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      const text = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join('')
      emitInterim(text)
      const last = event.results[event.results.length - 1]
      if (last?.isFinal) {
        listening.value = false
        emitFinal(text)
      }
    }
    return recognition
  }

  async function fallbackBrowserToHa(code: string) {
    if (browserToHaTried) {
      setError(
        mapBrowserError(code, micGranted) || '浏览器识别不可用。请在设置 → 语音中将识别引擎改为 HA，并配置 STT 实体',
      )
      return
    }
    browserToHaTried = true
    forceHa.value = true
    sttFallbackActive.value = false
    setError(mapBrowserError(code, true))
    await startHaRecording()
  }

  async function startBrowserListen() {
    if (!isSecureMicContext()) {
      setError(insecureMicMessage())
      return
    }
    const rec = ensureRecognition()
    if (!rec) {
      forceHa.value = true
      await startHaRecording()
      return
    }
    error.value = ''
    transcript.value = ''
    listening.value = true
    try {
      rec.start()
    } catch (caughtError) {
      logger.debug('语音识别 start 失败', caughtError)
      listening.value = false
      await fallbackBrowserToHa('audio-capture')
    }
  }

  async function startHaRecording() {
    if (!isSecureMicContext()) {
      setError(insecureMicMessage())
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      if (sttMode.value === 'auto' && !forceHa.value) {
        sttFallbackActive.value = true
        await startBrowserListen()
        return
      }
      setError('无法访问麦克风')
      return
    }
    try {
      const stream = await openAudioInputStream()
      if (destroyed) {
        stream.getTracks?.().forEach((track) => track.stop())
        return
      }
      micGranted = true
      audioChunks = []
      mediaRecorder = new MediaRecorder(stream)
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunks.push(event.data)
      }
      mediaRecorder.onstop = () => {
        if (destroyed) {
          audioChunks = []
          return
        }
        void uploadHaAudio()
      }
      mediaRecorder.start()
      error.value = browserToHaTried ? '浏览器识别不可用，请再说一次，说完再点麦克风' : ''
      transcript.value = ''
      listening.value = true
    } catch (caughtError) {
      if (sttMode.value === 'auto' && !forceHa.value) {
        sttFallbackActive.value = true
        await startBrowserListen()
        return
      }
      setError(await explainOpenMicFailure(caughtError))
      listening.value = false
    }
  }

  function stopHaRecording() {
    const recorder = mediaRecorder
    if (recorder) {
      if (recorder.state === 'recording' || recorder.state === 'paused') {
        try {
          recorder.stop()
        } catch {
          /* 已停止 */
        }
      }
      // 无论录音是否处于 recording 状态，都必须释放麦克风轨道。
      recorder.stream?.getTracks?.().forEach((track) => track.stop())
      mediaRecorder = null
    }
    if (destroyed) audioChunks = []
    listening.value = false
  }

  async function uploadHaAudio() {
    if (!audioChunks.length) {
      if (sttMode.value === 'auto' && !forceHa.value) {
        tryBrowserFallback()
        return
      }
      setError('未识别到语音')
      return
    }
    transcribing.value = true
    try {
      const blob = new Blob(audioChunks, { type: 'audio/webm' })
      const base64 = await blobToBase64(blob)
      const { data } = await transcribeVoice({ audio: base64, format: 'webm' })
      const text = String(data?.text || '').trim()
      if (text) {
        error.value = ''
        emitFinal(text)
      } else setError('未识别到语音')
    } catch (caughtError) {
      if (sttMode.value === 'auto' && !forceHa.value) {
        tryBrowserFallback()
        return
      }
      setError(getApiErrorMessage(caughtError, 'HA 识别失败。请在设置 → 语音中配置 STT 实体'))
    } finally {
      transcribing.value = false
      audioChunks = []
    }
  }

  function tryBrowserFallback() {
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      setError('HA 识别失败，且浏览器不支持语音识别')
      return
    }
    sttFallbackActive.value = true
    forceHa.value = false
    void startBrowserListen()
  }

  function startListen() {
    if (destroyed || listening.value || transcribing.value) return
    error.value = ''
    micGranted = false
    browserToHaTried = false
    forceHa.value = options.preferHa !== false
    if (sttMode.value === 'auto') sttFallbackActive.value = false
    if (usesHaStt.value || options.preferHa !== false) {
      void startHaRecording()
      return
    }
    void startBrowserListen()
  }

  function stopListen() {
    if (usesHaStt.value) {
      stopHaRecording()
      return
    }
    if (recognition) {
      try {
        recognition.stop()
      } catch (caughtError) {
        logger.debug('语音识别 stop 失败', caughtError)
      }
    }
    listening.value = false
  }

  function toggleListen() {
    if (listening.value || transcribing.value) stopListen()
    else startListen()
  }

  onUnmounted(() => {
    destroyed = true
    offConfig?.()
    offConfig = null
    stopListen()
    if (recognition) {
      try {
        recognition.abort()
      } catch {
        /* 忽略卸载时的识别器状态错误 */
      }
      recognition = null
    }
    if (mediaRecorder?.stream) {
      mediaRecorder.stream.getTracks?.().forEach((track) => track.stop())
    }
    mediaRecorder = null
    audioChunks = []
  })

  return {
    listening,
    transcribing,
    transcript,
    error,
    status,
    sttMode,
    usesHaStt,
    startListen,
    stopListen,
    toggleListen,
  }
}
