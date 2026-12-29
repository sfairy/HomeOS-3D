<!-- 语音终端接入区段：配对码 → 已终端列表（唤醒词权限 / 默认推送接收人 / 吊销）。权限与接收人都是**逐台**终端的：可以一个有加词权限、一个没有。 -->
<template>
  <div class="settings-hub-section voice-speakers">
    <SettingsCard static>
      <SectionHead
        title="语音终端接入"
        description="给能主动访问本机的语音终端（ESP32 / 自研网关 / 树莓派）发配对码。小米、天猫等成品音箱不在此列 —— 它们只连厂商云，请改用「播报输出」当喇叭。"
      />

      <div class="vs-actions">
        <label v-if="pairingMembers.length" class="vs-field">
          <span class="vs-field__label">归属成员</span>
          <select v-model="pairingMemberId" class="vs-select" :disabled="pairing">
            <option v-for="member in pairingMembers" :key="member.id" :value="member.id">
              {{ member.displayName || member.username }}
            </option>
          </select>
        </label>
        <button
          type="button"
          class="vs-btn vs-btn--primary"
          :disabled="pairing || !pairingMembers.length"
          @click="createCode"
        >
          {{ pairing ? '生成中…' : pendingCode ? '重新生成配对码' : '生成配对码' }}
        </button>
        <button v-if="devices.length" type="button" class="vs-btn" :disabled="loading" @click="load">
          刷新
        </button>
      </div>
      <p v-if="!pairingMembers.length && !loading" class="vs-hint">
        语音终端必须归属一位已启用的普通成员。请先到「设置 → 访问控制 → 家庭成员管理」新增并启用成员。
      </p>

      <div v-if="pendingCode" class="vs-code">
        <div class="vs-code__head">
          <span class="vs-code__label">一次性配对码</span>
          <span class="vs-code__badge" :class="{ 'vs-code__badge--expired': codeExpired }">
            {{ codeExpired ? '已失效，请重新生成' : expiryText }}
          </span>
        </div>

        <div class="vs-code__value-row">
          <code class="vs-code__value">{{ pendingCode.pairingCode }}</code>
          <button
            type="button"
            class="vs-btn vs-code__copy"
            :disabled="codeExpired"
            @click="copyCode"
          >
            {{ copyLabel }}
          </button>
        </div>

        <ol class="vs-steps">
          <li>把这个码填到语音终端（ESP32 / 网关）的配置里。</li>
          <li>终端调 <code>POST /agent/voice-devices/pair</code> 换设备凭证。</li>
          <li>配对成功后本列表会自动出现这台终端。</li>
        </ol>

        <div class="vs-code__foot">
          <button
            type="button"
            class="vs-btn vs-btn--ghost"
            :disabled="simulating || codeExpired"
            @click="simulatePairing"
          >
            {{ simulating ? '模拟中…' : '没有硬件？本机模拟配对' }}
          </button>
          <span class="vs-hint">仅调试用：会创建一条真实授权，测完点「吊销」清掉。</span>
        </div>
        <p v-if="simulateTip" class="vs-note vs-note--ok">{{ simulateTip }}</p>
      </div>

      <p v-if="error" class="vs-error">{{ error }}</p>

      <div v-if="!devices.length && !loading" class="vs-empty">暂无已接入的语音终端。</div>

      <ul v-else class="vs-list">
        <li v-for="device in devices" :key="device.id" class="vs-item">
          <div class="vs-item__head">
            <div>
              <div class="vs-item__title">
                {{ device.voiceDeviceId || '未命名终端' }}
              </div>
              <div class="vs-item__meta">
                网关 {{ device.voiceGatewayId || '—' }} · 成员 {{ device.memberName || '—' }}
                <span v-if="device.lastUsedAt"> · 最近使用 {{ formatTime(device.lastUsedAt) }}</span>
              </div>
              <div class="vs-badges">
                <span v-if="device.isSharedDevice" class="vs-badge">公共音箱</span>
                <span v-if="device.allowSpeakerIntercom" class="vs-badge vs-badge--ok">可发起传话</span>
                <span v-if="device.allowReceiveIntercom" class="vs-badge vs-badge--ok">可接收传话</span>
                <span v-if="device.quietHoursMuted" class="vs-badge vs-badge--muted">夜间静音</span>
              </div>
            </div>
            <button type="button" class="vs-btn vs-btn--danger" @click="revoke(device)">吊销</button>
          </div>

          <label class="vs-field" :class="{ 'vs-field--muted': wakeSource !== 'gateway' }">
            <input
              type="checkbox"
              :checked="device.allowVoiceWakeWordAdd"
              :disabled="wakeSource !== 'gateway'"
              @change="toggleWakeWord(device, ($event.target as HTMLInputElement).checked)"
            />
            <span>允许这台终端通过语音添加唤醒词</span>
          </label>
          <p v-if="wakeSource !== 'gateway'" class="vs-hint">
            需要先配置语音网关：语音加词要以网关返回的词表为准，否则确认后也无法落地。
          </p>

          <div class="vs-subsection">
            <div class="vs-subsection__title">房间位置与归属</div>
            <div class="vs-grid">
              <label class="vs-field vs-field--stack">
                <span class="vs-field__label">所属区域</span>
                <select
                  class="vs-select"
                  :value="placementDrafts[device.id]?.areaId ?? ''"
                  @change="updateDraft(device.id, 'areaId', ($event.target as HTMLSelectElement).value || null)"
                >
                  <option value="">未指定区域</option>
                  <option v-for="area in areas" :key="area.id" :value="area.id">{{ area.name }}</option>
                </select>
              </label>
              <label class="vs-field vs-field--stack">
                <span class="vs-field__label">自定义房间名</span>
                <input
                  type="text"
                  class="vs-input"
                  maxlength="32"
                  placeholder="如：主卧、书房"
                  :value="placementDrafts[device.id]?.roomLabel ?? ''"
                  @input="updateDraft(device.id, 'roomLabel', ($event.target as HTMLInputElement).value || null)"
                />
              </label>
            </div>
            <label class="vs-field">
              <input
                type="checkbox"
                :checked="Boolean(placementDrafts[device.id]?.isSharedDevice)"
                @change="updateDraft(device.id, 'isSharedDevice', ($event.target as HTMLInputElement).checked)"
              />
              <span>共享公共音箱（不归属某位成员，传话按房间广播，不向个人手机降级）</span>
            </label>
            <div class="vs-actions">
              <button
                type="button"
                class="vs-btn vs-btn--primary"
                :disabled="placementSaving === device.id"
                @click="savePlacement(device)"
              >
                {{ placementSaving === device.id ? '保存中…' : '保存位置' }}
              </button>
            </div>
          </div>

          <div class="vs-subsection">
            <div class="vs-subsection__title">跨房传话权限</div>
            <label class="vs-field">
              <input
                type="checkbox"
                :checked="device.allowSpeakerIntercom"
                @change="toggleIntercom(device, 'allowSpeakerIntercom', ($event.target as HTMLInputElement).checked)"
              />
              <span>允许这台音箱发起跨房传话</span>
            </label>
            <label class="vs-field">
              <input
                type="checkbox"
                :checked="device.allowReceiveIntercom"
                @change="toggleIntercom(device, 'allowReceiveIntercom', ($event.target as HTMLInputElement).checked)"
              />
              <span>允许这台音箱接收其他音箱的传话</span>
            </label>
            <label class="vs-field">
              <input
                type="checkbox"
                :checked="device.quietHoursMuted"
                @change="toggleIntercom(device, 'quietHoursMuted', ($event.target as HTMLInputElement).checked)"
              />
              <span>夜间免打扰时段（23:30–07:00）静音</span>
            </label>
          </div>

          <p class="vs-hint">
            本机为单用户登录授权：手机推送统一发到管理员登录的设备；成员档案用于音箱归属与语音点名传话。
          </p>
        </li>
      </ul>
    </SettingsCard>

    <!-- 唤醒词：真源在语音网关，本机只是镜像。网关未配置（503）时不显示编辑框 —— 在这里写只会改到镜像、和网关越走越远，此时唤醒词仍然在「语音交互 → 唤醒词」里编辑（那是本机保存路径）。 -->
    <SettingsCard static class="vs-wake">
      <SectionHead
        title="唤醒词"
        description="词表由语音网关识别，这里修改会直接同步到网关。"
      />
      <template v-if="wakeSource === 'gateway'">
        <p class="vs-hint">
          已使用 {{ wakeWords.length }} / 10 个唤醒词 · 版本 {{ wakeVersion }}
        </p>
        <textarea aria-label="用逗号或空格分隔，每个最多 20 个字符"
          v-model="wakeText"
          class="vs-textarea"
          rows="2"
          placeholder="用逗号或空格分隔，每个最多 20 个字符"
        />
        <div class="vs-actions">
          <button type="button" class="vs-btn vs-btn--primary" :disabled="wakeSaving" @click="saveWakeWords">
            {{ wakeSaving ? '保存中…' : '保存到网关' }}
          </button>
          <button type="button" class="vs-btn" :disabled="wakeSaving" @click="reloadWakeWords">
            重新读取
          </button>
          <span v-if="wakeTip" class="vs-hint">{{ wakeTip }}</span>
        </div>
        <p v-if="wakeError" class="vs-error">{{ wakeError }}</p>

        <div v-if="wakeDevices.length" class="vs-board">
          <p class="vs-hint">
            按设备词表：每台语音板的本地唤醒词独立保存（1-5 个，每个 2-8 个汉字）。
          </p>
          <ul class="vs-board__list">
            <li v-for="device in wakeDevices" :key="device.voiceDeviceId" class="vs-board__item">
              <div class="vs-board__head">
                <span class="vs-board__label">{{ device.label || device.voiceDeviceId }}</span>
                <span class="vs-board__meta">
                  {{ device.online ? '在线' : '离线' }} ·
                  {{ device.words.length ? device.words.join('，') : '未配置' }}
                </span>
              </div>
              <div v-if="device.editable" class="vs-board__edit">
                <input
                  v-model="boardDrafts[device.voiceDeviceId]"
                  type="text"
                  class="settings-field"
                  :aria-label="`${device.label || device.voiceDeviceId} 的板端唤醒词`"
                  placeholder="用逗号或空格分隔，每个 2-8 个汉字"
                />
                <button
                  type="button"
                  class="vs-btn"
                  :disabled="boardSaving === device.voiceDeviceId"
                  @click="saveBoard(device)"
                >
                  {{ boardSaving === device.voiceDeviceId ? '保存中…' : '保存' }}
                </button>
              </div>
              <p v-else class="vs-hint">{{ boardReadonlyHint(device) }}</p>
            </li>
          </ul>
        </div>
      </template>
      <p v-else class="vs-hint">
        语音网关未配置，当前词表只保存在本机。请在「语音交互」把交互方式设为「唤醒词」后，
        在同页「唤醒词」里编辑；配好网关后这块会改为直接写网关。
      </p>
    </SettingsCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import SectionHead from '@/core/ui/shared-layout/SectionHead.vue'
import {
  createVoicePairing,
  fetchHouseholdMembers,
  fetchVoiceDevices,
  fetchWakeWords,
  pairVoiceDevice,
  replaceWakeWords,
  revokeVoiceDevice,
  setVoiceIntercomPermissions,
  setVoicePlacement,
  setVoiceWakeWordPermission,
  updateBoardWakeWords,
  type HouseholdMember,
  type VoiceDeviceGrant,
  type VoicePairingCode,
  type WakeWordDevice,
} from '@/modules/voice/api/voice-devices'
import { getApiErrorMessage } from '@/core/base/error-message'
import { logger } from '@/core/base/logger'
import { createVisibilityInterval, type VisibilityTimerHandle } from '@/core/base/visibility-timer'
import { copyTextToClipboard } from '@homeos/shared/utils/clipboard'
import { useAreaOptions } from '@/modules/entities/composables/use-area-options'
import '@/modules/voice/styles/panels-voice-speakers-section.css'

/** 「本机模拟配对」用的假终端 id：固定值便于在列表里一眼认出并吊销。 */
const SIMULATE_GATEWAY_ID = 'gw-local-test'
const SIMULATE_DEVICE_ID = 'spk-local-test'

const devices = ref<VoiceDeviceGrant[]>([])
const members = ref<HouseholdMember[]>([])
const pairingMembers = computed(() =>
  members.value.filter((item) => item.isActive !== false && String(item.role || '').toUpperCase() === 'MEMBER'),
)
const pairingMemberId = ref('')
const { resolvedAreas: areas } = useAreaOptions()
interface PlacementDraft {
  areaId: string | null
  roomLabel: string | null
  isSharedDevice: boolean
}
const placementDrafts = ref<Record<string, PlacementDraft>>({})
const placementSaving = ref('')
const pendingCode = ref<VoicePairingCode | null>(null)
const loading = ref(false)
const pairing = ref(false)
const error = ref('')
const simulating = ref(false)
const simulateTip = ref('')
/** 每秒推进一次：配对码的剩余时间要真的在走，否则「10 分钟后失效」是句死文案。 */
const now = ref(Date.now())
let clockTimer: VisibilityTimerHandle | null = null
/** 生成配对码后轮询设备列表的定时器（配对成功即停）。 */
let pairPollTimer: VisibilityTimerHandle | null = null

const codeExpired = computed(() => {
  const expiresAt = pendingCode.value?.expiresAt
  if (!expiresAt) return false
  const ts = new Date(expiresAt).getTime()
  return Number.isFinite(ts) && ts <= now.value
})

const expiryText = computed(() => {
  const expiresAt = pendingCode.value?.expiresAt
  if (!expiresAt) return '10 分钟内'
  const ts = new Date(expiresAt).getTime()
  if (!Number.isFinite(ts)) return '10 分钟内'
  const left = Math.floor((ts - now.value) / 1000)
  if (left <= 0) return '已过期'
  const minutes = Math.floor(left / 60)
  const seconds = left % 60
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒后失效` : `${seconds} 秒后失效`
})

function stopPairPolling() {
  if (pairPollTimer !== null) {
    pairPollTimer.dispose()
    pairPollTimer = null
  }
}

/** 生成配对码后开始轮询。配对发生在**终端侧**，本页收不到任何事件；不轮询的话用户配完盯着「暂无已接入的终端」会以为失败了，只能自己刷新页面。 */
function startPairPolling() {
  stopPairPolling()
  pairPollTimer = createVisibilityInterval(async () => {
    const code = pendingCode.value
    if (!code) {
      stopPairPolling()
      return
    }
    if (codeExpired.value) {
      stopPairPolling()
      return
    }
    try {
      const res = await fetchVoiceDevices()
      const list: VoiceDeviceGrant[] = Array.isArray(res.data) ? res.data : []
      if (list.some((item) => item.id === code.id)) {
        devices.value = list
        pendingCode.value = null
        stopPairPolling()
      }
    } catch {
      // 轮询失败不打扰用户：下一轮再试，真正的错误留给「刷新」按钮暴露。
    }
  }, 4000)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [deviceRes, memberRes] = await Promise.all([fetchVoiceDevices(), fetchHouseholdMembers()])
    devices.value = Array.isArray(deviceRes.data) ? deviceRes.data : []
    syncPlacementDrafts(devices.value)
    members.value = Array.isArray(memberRes.data)
      ? memberRes.data.filter((item: HouseholdMember) => item.isActive !== false)
      : []
    if (!pairingMembers.value.some((item) => item.id === pairingMemberId.value)) {
      pairingMemberId.value = pairingMembers.value[0]?.id || ''
    }
    await reloadWakeWords()
  } catch (err) {
    error.value = getApiErrorMessage(err, '语音终端列表加载失败')
    logger.warn('语音终端列表加载失败', err)
  } finally {
    loading.value = false
  }
}

async function createCode() {
  pairing.value = true
  simulateTip.value = ''
  error.value = ''
  try {
    const res = await createVoicePairing(pairingMemberId.value || undefined)
    pendingCode.value = res.data
    startPairPolling()
  } catch (err) {
    error.value = getApiErrorMessage(err, '配对码生成失败')
  } finally {
    pairing.value = false
  }
}

/** 复制按钮的临时文案：显示 1.5 秒后回到「复制」，避免在布局里多塞一行提示。 */
const copyLabel = ref('复制')
let copyTimer: ReturnType<typeof setTimeout> | null = null

function flashCopyLabel(text: string) {
  copyLabel.value = text
  if (copyTimer !== null) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copyLabel.value = '复制'
    copyTimer = null
  }, 1500)
}

async function copyCode() {
  const code = pendingCode.value?.pairingCode
  if (!code) return
  // 剪贴板在非安全上下文不可用：让用户手动选中即可，不当作错误（码本身设了 `user-select: all`，点一下就整段选中）。
  flashCopyLabel((await copyTextToClipboard(code)) ? '已复制' : '请手动复制')
}

/** 本机模拟配对：用当前配对码当场兑换一次，验证「发码 → 换凭证 → 列表出现」整条链路。 */
async function simulatePairing() {
  const code = pendingCode.value?.pairingCode
  if (!code || codeExpired.value) return
  simulating.value = true
  simulateTip.value = ''
  error.value = ''
  try {
    await pairVoiceDevice(code, SIMULATE_GATEWAY_ID, SIMULATE_DEVICE_ID)
    simulateTip.value = '兑换成功，已创建一条真实授权。列表刷新后可在下方看到并吊销。'
    pendingCode.value = null
    stopPairPolling()
    await load()
  } catch (err) {
    error.value = getApiErrorMessage(err, '模拟配对失败')
  } finally {
    simulating.value = false
  }
}

function syncPlacementDrafts(list: VoiceDeviceGrant[]) {
  placementDrafts.value = Object.fromEntries(
    list.map((device) => [
      device.id,
      {
        areaId: device.areaId ?? null,
        roomLabel: device.roomLabel ?? null,
        isSharedDevice: Boolean(device.isSharedDevice),
      },
    ]),
  )
}

function updateDraft(deviceId: string, key: keyof PlacementDraft, value: string | boolean | null) {
  const current = placementDrafts.value[deviceId] || {
    areaId: null,
    roomLabel: null,
    isSharedDevice: false,
  }
  placementDrafts.value = {
    ...placementDrafts.value,
    [deviceId]: { ...current, [key]: value },
  }
}

async function savePlacement(device: VoiceDeviceGrant) {
  const draft = placementDrafts.value[device.id] || {
    areaId: device.areaId ?? null,
    roomLabel: device.roomLabel ?? null,
    isSharedDevice: Boolean(device.isSharedDevice),
  }
  placementSaving.value = device.id
  error.value = ''
  try {
    const res = await setVoicePlacement(device.id, {
      areaId: draft.areaId || null,
      roomLabel: draft.roomLabel?.trim() || null,
      isSharedDevice: Boolean(draft.isSharedDevice),
    })
    device.areaId = res.data.areaId
    device.roomLabel = res.data.roomLabel
    device.isSharedDevice = res.data.isSharedDevice
    syncPlacementDrafts(devices.value)
  } catch (err) {
    error.value = getApiErrorMessage(err, '位置保存失败')
  } finally {
    placementSaving.value = ''
  }
}

async function toggleIntercom(
  device: VoiceDeviceGrant,
  key: 'allowSpeakerIntercom' | 'allowReceiveIntercom' | 'quietHoursMuted',
  checked: boolean,
) {
  const previous = device[key]
  device[key] = checked
  try {
    const res = await setVoiceIntercomPermissions(device.id, { [key]: checked })
    device.allowSpeakerIntercom = res.data.allowSpeakerIntercom
    device.allowReceiveIntercom = res.data.allowReceiveIntercom
    device.quietHoursMuted = res.data.quietHoursMuted
  } catch (err) {
    device[key] = previous
    error.value = getApiErrorMessage(err, '传话权限保存失败')
  }
}

async function toggleWakeWord(device: VoiceDeviceGrant, allowed: boolean) {
  try {
    await setVoiceWakeWordPermission(device.id, allowed)
    device.allowVoiceWakeWordAdd = allowed
  } catch (err) {
    error.value = getApiErrorMessage(err, '权限保存失败')
    await load()
  }
}

async function revoke(device: VoiceDeviceGrant) {
  try {
    await revokeVoiceDevice(device.id)
    devices.value = devices.value.filter((item) => item.id !== device.id)
  } catch (err) {
    error.value = getApiErrorMessage(err, '吊销失败')
  }
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

onMounted(() => {
  now.value = Date.now()
  clockTimer = createVisibilityInterval(() => {
    now.value = Date.now()
  }, 1000)
  void load()
})

onUnmounted(() => {
  if (clockTimer !== null) {
    clockTimer.dispose()
    clockTimer = null
  }
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
  stopPairPolling()
})

// ── 唤醒词（网关为真源）
const wakeWords = ref<string[]>([])
const wakeVersion = ref(0)
/** 管理网关 id：整表替换时回传，网关被换掉时服务端回 409。 */
const wakeGatewayId = ref('')
/** 按设备（语音板）词表：网关支持时返回。 */
const wakeDevices = ref<WakeWordDevice[]>([])
/** 每台语音板的编辑草稿（key = voiceDeviceId）。 */
const boardDrafts = ref<Record<string, string>>({})
const boardSaving = ref('')
/** `gateway` = 直读网关；`local` = 网关未配置，只有本机镜像。 */
const wakeSource = ref<'local' | 'gateway'>('local')
const wakeText = ref('')
const wakeSaving = ref(false)
const wakeError = ref('')
const wakeTip = ref('')

function splitWords(text: string): string[] {
  return text
    .split(/[,，、\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

async function reloadWakeWords() {
  wakeError.value = ''
  wakeTip.value = ''
  try {
    const res = await fetchWakeWords()
    wakeWords.value = res.data.words || []
    wakeVersion.value = res.data.version || 0
    wakeGatewayId.value = res.data.gatewayId || ''
    wakeDevices.value = Array.isArray(res.data.devices) ? res.data.devices : []
    boardDrafts.value = Object.fromEntries(wakeDevices.value.map((item) => [item.voiceDeviceId, item.words.join('，')]))
    wakeSource.value = res.data.source === 'local' ? 'local' : 'gateway'
    wakeText.value = wakeWords.value.join('，')
  } catch (err) {
    wakeError.value = getApiErrorMessage(err, '唤醒词读取失败')
  }
}

/** 不可编辑时给出具体原因：离线 / 待确认 / 网关不支持，三种处理方式不同。 */
function boardReadonlyHint(device: WakeWordDevice): string {
  if (!device.online) return '这台语音板当前离线，接通后再改。'
  if (device.pendingWord) return `有待确认的新词「${device.pendingWord}」，需要在音箱上确认。`
  return '这台语音板不支持网页端修改词表。'
}

async function saveBoard(device: WakeWordDevice) {
  const words = splitWords(boardDrafts.value[device.voiceDeviceId] || '')
  if (words.length < 1 || words.length > 5) {
    wakeError.value = '每台语音板需要 1-5 个唤醒词。'
    return
  }
  boardSaving.value = device.voiceDeviceId
  wakeError.value = ''
  wakeTip.value = ''
  try {
    await updateBoardWakeWords(device.voiceDeviceId, words)
    wakeTip.value = `${device.label || device.voiceDeviceId} 的板端唤醒词已更新`
    await reloadWakeWords()
  } catch (err) {
    wakeError.value = getApiErrorMessage(err, '板端唤醒词保存失败')
  } finally {
    boardSaving.value = ''
  }
}

async function saveWakeWords() {
  const words = splitWords(wakeText.value)
  if (!words.length) {
    wakeError.value = '至少保留一个唤醒词。'
    return
  }
  wakeSaving.value = true
  wakeError.value = ''
  wakeTip.value = ''
  try {
    // 带 expectedVersion：期间别处改过词表时服务端返回 409，提示刷新而不是覆盖。
    const res = await replaceWakeWords(words, wakeVersion.value, wakeGatewayId.value || undefined)
    wakeWords.value = res.data.words || []
    wakeVersion.value = res.data.version || 0
    wakeGatewayId.value = res.data.gatewayId || wakeGatewayId.value
    wakeText.value = wakeWords.value.join('，')
    wakeTip.value = '已保存到网关'
  } catch (err) {
    wakeError.value = getApiErrorMessage(err, '唤醒词保存失败')
    // 409 = 词表已被别处修改：重新读一次，让用户看到最新版本再决定。
    if (String((err as { apiErrorCode?: string })?.apiErrorCode || '').includes('CONFLICT')) {
      await reloadWakeWords()
    }
  } finally {
    wakeSaving.value = false
  }
}
</script>
