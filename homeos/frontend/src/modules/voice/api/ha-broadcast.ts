/** Home Assistant 媒体音箱广播配置 API（`/agent/ha-broadcast-speakers`）。 */
import type { AxiosRequestConfig } from 'axios'
import { apiGet, apiPost, apiPut } from '../../../core/http/index'

export interface HaBroadcastSpeaker {
  entityId: string
  enabled: boolean
  areaId: string | null
  roomLabel: string | null
  dayVolume: number
  nightVolume: number
  quietHoursMuted: boolean
  restoreAfterPlay: boolean
  friendlyName: string
  state: string
  areaName: string | null
  volumeLevel: number | null
  available: boolean
  isMusicAssistant: boolean
}

export interface HaBroadcastConfig {
  lanBaseUrl: string | null
  resolvedLanBaseUrl: string | null
  lanBaseUrlSource: string
  lanBaseUrlNeedsAttention: boolean
  ttsEngine: string
  ttsVoice: string
  speakers: HaBroadcastSpeaker[]
}

export interface HaBroadcastSettingsResult {
  lanBaseUrl: string | null
  resolvedLanBaseUrl: string | null
  lanBaseUrlSource: string
  lanBaseUrlNeedsAttention: boolean
}

export interface HaBroadcastSpeakerPatch {
  enabled?: boolean
  areaId?: string | null
  roomLabel?: string | null
  dayVolume?: number
  nightVolume?: number
  quietHoursMuted?: boolean
  restoreAfterPlay?: boolean
}

export interface HaBroadcastTestResult {
  ok: boolean
  status: 'delivered' | 'offline' | 'failed' | string
  audioUrl?: string | null
  estimatedDurationMs?: number
  error?: string | null
}

export function fetchHaBroadcastSpeakers(config?: AxiosRequestConfig) {
  return apiGet<HaBroadcastConfig>('/agent/ha-broadcast-speakers', config)
}

export function updateHaBroadcastSettings(lanBaseUrl: string | null, config?: AxiosRequestConfig) {
  return apiPut<HaBroadcastSettingsResult>('/agent/ha-broadcast-speakers/settings', { lanBaseUrl }, config)
}

export function updateHaBroadcastSpeaker(
  entityId: string,
  patch: HaBroadcastSpeakerPatch,
  config?: AxiosRequestConfig,
) {
  return apiPut<Partial<HaBroadcastSpeaker>>(
    `/agent/ha-broadcast-speakers/${encodeURIComponent(entityId)}`,
    patch,
    config,
  )
}

export function testHaBroadcastSpeaker(entityId: string, text?: string, config?: AxiosRequestConfig) {
  return apiPost<HaBroadcastTestResult>(
    `/agent/ha-broadcast-speakers/${encodeURIComponent(entityId)}/test`,
    text ? { text } : {},
    config,
  )
}
