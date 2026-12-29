/** 语音终端 API（配对授权 + 唤醒词）。 */
import type { AxiosRequestConfig } from 'axios'
import { apiDelete, apiGet, apiPost, apiPut } from '../../../core/http/index'

/** 已配对的音箱（管理端视图，不含任何凭据）。 */
export interface VoiceDeviceGrant {
  id: string
  memberId: string
  memberName: string
  voiceGatewayId: string | null
  voiceDeviceId: string | null
  allowVoiceWakeWordAdd: boolean
  notifyMemberIds: string[]
  areaId: string | null
  roomLabel: string | null
  isSharedDevice: boolean
  allowSpeakerIntercom: boolean
  allowReceiveIntercom: boolean
  quietHoursMuted: boolean
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string | null
}

/** 生成配对码的返回：`pairingCode` 只出现这一次。 */
export interface VoicePairingCode {
  id: string
  pairingCode: string
  expiresAt: string
}

/** 按设备（语音板）的唤醒词条目：网关按设备保存，`editable=false` 时只读。 */
export interface WakeWordDevice {
  voiceDeviceId: string
  label: string
  source: string
  online: boolean
  words: string[]
  editable: boolean
  pendingWord?: string
}

/** 唤醒词快照；`source=local` 表示网关未配置、读的是本机镜像。 */
interface WakeWordSnapshot {
  words: string[]
  version: number
  source?: 'local' | 'gateway'
  /** 管理网关 id：与页面上的 expectedGatewayId 不一致时服务端回 409。 */
  gatewayId?: string
  /** 按设备词表（网关支持时返回）。 */
  devices?: WakeWordDevice[]
}

/** 成员摘要（`GET /auth/users`，仅管理员可调）。 */
export interface HouseholdMember {
  id: string
  username: string
  displayName?: string | null
  aliases?: string[]
  allowAppIntercom?: boolean
  role?: string
  isActive?: boolean
  /** 头像预设（sun / moon / leaf / mountain / house / cat / custom） */
  avatarPreset?: string | null
  /** 是否有自定义头像图（列表不下发图片本身，避免成员数 × 128KB） */
  hasAvatarImage?: boolean
}

/** 生成一次性配对码（10 分钟有效）。 */
export function createVoicePairing(memberId?: string, config?: AxiosRequestConfig) {
  return apiPost<VoicePairingCode>('/agent/voice-devices/pairing', memberId ? { memberId } : {}, config)
}

/** 用配对码换设备凭证（设备侧调用；管理端只在「本机模拟配对」调试时用）。这个端点不需要登录 Cookie（设备凭证鉴权），所以在 CSRF 豁免表里。 */
export function pairVoiceDevice(
  pairingCode: string,
  voiceGatewayId: string,
  voiceDeviceId: string,
  config?: AxiosRequestConfig,
) {
  return apiPost<{ deviceCredential: string; voiceGatewayId: string; voiceDeviceId: string }>(
    '/agent/voice-devices/pair',
    { pairingCode, voiceGatewayId, voiceDeviceId },
    config,
  )
}

/** 列出已配对的音箱。 */
export function fetchVoiceDevices(config?: AxiosRequestConfig) {
  return apiGet<VoiceDeviceGrant[]>('/agent/voice-devices', config)
}

/** 开关「允许这台音箱通过语音添加唤醒词」。 */
export function setVoiceWakeWordPermission(grantId: string, allowed: boolean, config?: AxiosRequestConfig) {
  return apiPut<{ allowVoiceWakeWordAdd: boolean }>(
    `/agent/voice-devices/${encodeURIComponent(grantId)}/wake-word-permission`,
    { allowVoiceWakeWordAdd: allowed },
    config,
  )
}

/** 设置语音终端的房间位置与共享归属。 */
export interface VoicePlacementInput {
  areaId?: string | null
  roomLabel?: string | null
  isSharedDevice?: boolean
}

export interface VoicePlacementResult {
  areaId: string | null
  roomLabel: string | null
  isSharedDevice: boolean
}

export function setVoicePlacement(grantId: string, payload: VoicePlacementInput, config?: AxiosRequestConfig) {
  return apiPut<VoicePlacementResult>(`/agent/voice-devices/${encodeURIComponent(grantId)}/placement`, payload, config)
}

/** 设置语音终端的跨房传话权限。 */
export interface VoiceIntercomPermissionsInput {
  allowSpeakerIntercom?: boolean
  allowReceiveIntercom?: boolean
  quietHoursMuted?: boolean
}

export interface VoiceIntercomPermissionsResult {
  allowSpeakerIntercom: boolean
  allowReceiveIntercom: boolean
  quietHoursMuted: boolean
}

export function setVoiceIntercomPermissions(
  grantId: string,
  payload: VoiceIntercomPermissionsInput,
  config?: AxiosRequestConfig,
) {
  return apiPut<VoiceIntercomPermissionsResult>(
    `/agent/voice-devices/${encodeURIComponent(grantId)}/intercom-permissions`,
    payload,
    config,
  )
}

/** 设置「发到手机」未点名时的默认接收人。 */
export function setVoiceNotifyMembers(grantId: string, memberIds: string[], config?: AxiosRequestConfig) {
  return apiPut<{ notifyMemberIds: string[] }>(
    `/agent/voice-devices/${encodeURIComponent(grantId)}/notify-members`,
    { memberIds },
    config,
  )
}

/** 吊销一台音箱的授权（设备凭证与访问令牌立即失效）。 */
export function revokeVoiceDevice(grantId: string, config?: AxiosRequestConfig) {
  return apiDelete<{ ok: boolean }>(`/agent/voice-devices/${encodeURIComponent(grantId)}`, config)
}

/** 读唤醒词：网关可用则直读，未配置时返回本机镜像并带 `source=local`。 */
export function fetchWakeWords(config?: AxiosRequestConfig) {
  return apiGet<WakeWordSnapshot>('/agent/wake-words', config)
}

/** 整表替换唤醒词（带版本 CAS）。 */
export function replaceWakeWords(
  words: string[],
  expectedVersion: number,
  expectedGatewayId?: string,
  config?: AxiosRequestConfig,
) {
  return apiPut<WakeWordSnapshot>(
    '/agent/wake-words',
    { words, expectedVersion, ...(expectedGatewayId ? { expectedGatewayId } : {}) },
    config,
  )
}

/** 写入单台语音板的本地唤醒词（1-5 个，每个 2-8 个汉字）。 */
export function updateBoardWakeWords(voiceDeviceId: string, words: string[], config?: AxiosRequestConfig) {
  return apiPut<{ words: string[]; version?: number }>(
    `/agent/wake-words/${encodeURIComponent(voiceDeviceId)}`,
    { words },
    config,
  )
}

/** 家庭成员（仅管理员）：给「默认推送接收人」选择器供数据。 */
export function fetchHouseholdMembers(config?: AxiosRequestConfig) {
  return apiGet<HouseholdMember[]>('/auth/users', config)
}
