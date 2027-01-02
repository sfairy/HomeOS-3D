<!-- 智能管家消息通道区段。 -->
<template>
  <section class="settings-hub-section">
    <SettingsCard static extra-class="agent-channel-workspace">
      <FlowBand
        :steps="channelFlowSteps"
        class="agent-channel-flow-band"
        band-class="agent-channel-flow-band__shell"
        collapsible
        default-collapsed
        toggle-label="流程概览"
        :collapsed-summary="channelFlowSummary"
      >
        <template #stats>
          <button
            v-for="tab in channelTabItems"
            :key="`stat-${tab.id}`"
            type="button"
            class="agent-channel-stat"
            :class="{ 'agent-channel-stat--active': channelTab === tab.id }"
            :title="`切换到 ${tab.label}`"
            @click="channelTab = tab.id"
          >
            <FlowStat
              :label="tab.label"
              :value="tab.status"
              :tone="tab.statTone"
              :val-tone="tab.statTone"
            />
          </button>
        </template>
      </FlowBand>

      <p v-if="(pending ?? 0) > 0" class="agent-band-hint">
        表单有未保存修改。通道状态仍反映上次已保存配置，请先保存后再刷新。
      </p>

      <div class="agent-channel-dock-row">
        <div class="bind-energy-dock agent-channel-dock">
          <OrchTabs v-model="channelTab" :tabs="channelOrchTabs" plain />
        </div>
        <button
          type="button"
          class="settings-btn-ghost wk-shrink-0"
          :disabled="statusLoading"
          @click="$emit('refresh-status')"
        >
          {{ statusLoading ? '刷新中…' : '刷新状态' }}
        </button>
      </div>

      <div v-show="channelTab === 'email'" class="agent-channel-panel wk-mt-2.5 wk-space-y-4">
        <FeatureMaster
          :icon="Mail"
          tone="sky"
          :active="channelDraft.email.enabled"
          title="启用 Email 通道"
          hint="SMTP 出站通知；告警规则勾选 email 后生效"
        >
          <template #actions>
            <label class="alert-switch agent-channel-master-switch">
              <input
                v-model="channelDraft.email.enabled"
                type="checkbox"
                class="settings-checkbox"
              />
              <span>{{ channelDraft.email.enabled ? '已启用' : '已关闭' }}</span>
            </label>
          </template>
        </FeatureMaster>

        <div :class="{ 'agent-channel-fields--dim': !channelDraft.email.enabled }">
          <div class="settings-form-grid settings-form-grid--2">
            <div>
              <label class="settings-form-label wk-mb-1.5">SMTP 主机</label>
              <input aria-label="SMTP 主机" v-model="channelDraft.email.smtpHost" class="settings-field" type="text" />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">端口</label>
              <input aria-label="端口"
                :value="channelDraft.email.smtpPort"
                class="settings-field"
                type="number"
                @input="channelDraft.email.smtpPort = numberFromInput($event, channelDraft.email.smtpPort)"
              />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">用户名</label>
              <input aria-label="用户名" v-model="channelDraft.email.smtpUser" class="settings-field" type="text" />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">发件人</label>
              <input aria-label="发件人"
                v-model="channelDraft.email.fromAddress"
                class="settings-field"
                type="email"
              />
            </div>
            <div class="settings-form-grid__span-2">
              <label class="settings-form-label wk-mb-1.5">收件人（逗号分隔）</label>
              <input aria-label="收件人（逗号分隔）" v-model="channelDraft.email.toAddresses" class="settings-field" type="text" />
            </div>
          </div>

          <div class="agent-cred-panel">
            <header class="agent-cred-panel__head">
              <div class="agent-cred-panel__icon">
                <KeyRound class="wk-w-16 wk-h-16" />
              </div>
              <div class="wk-min-w-0">
                <h4 class="agent-cred-panel__title">SMTP 密码</h4>
                <p class="agent-cred-panel__desc">邮箱授权码或 SMTP 密码，保存后热重载</p>
              </div>
            </header>
            <div class="agent-secret-field">
              <input aria-label="••••••••"
                v-model="channelDraft.email.smtpPassword"
                class="settings-field agent-cred-input"
                :type="showSecrets.email ? 'text' : 'password'"
                autocomplete="off"
                placeholder="••••••••"
              />
              <button
                type="button"
                class="agent-secret-field__toggle"
                :aria-label="showSecrets.email ? '隐藏密码' : '显示密码'"
                :aria-pressed="showSecrets.email"
                @click="showSecrets.email = !showSecrets.email"
              >
                <Eye v-if="!showSecrets.email" class="wk-w-16 wk-h-16" />
                <EyeOff v-else class="wk-w-16 wk-h-16" />
              </button>
            </div>
          </div>

          <label class="settings-check-row agent-channel-enable">
            <input
              v-model="channelDraft.email.tlsEnabled"
              type="checkbox"
              class="settings-checkbox"
            />
            <span>启用 TLS</span>
          </label>

          <div class="settings-inline-hints">
            <div class="settings-inline-hint settings-inline-hint--indigo">
              <Bell class="settings-inline-hint__icon" />
              <span>
                在
                <RouterLink class="agent-link" :to="alertsHref">告警规则</RouterLink>
                编辑页勾选 Email 渠道后，触发会同步发信。
              </span>
            </div>
          </div>
          <div class="wk-mt-2 wk-flex wk-items-center wk-gap-2">
            <button
              type="button"
              class="settings-btn-ghost wk-text-xs"
              :disabled="testingChannel === 'email'"
              @click="sendTest('email')"
            >
              {{ testingChannel === 'email' ? '发送中…' : '发送测试邮件' }}
            </button>
            <span class="agent-field-hint">走与告警相同的出站路径；未启用 / 未配置会提示「已跳过」</span>
          </div>
        </div>
      </div>

      <div v-show="channelTab === 'webpush'" class="agent-channel-panel wk-mt-2.5 wk-space-y-4">
        <FeatureMaster
          :icon="Smartphone"
          tone="emerald"
          :active="channelDraft.webpush.enabled"
          title="启用 WebPush 通道"
          hint="浏览器 / PWA 推送；需配置 VAPID，可在下方「订阅本机」"
        >
          <template #actions>
            <label class="alert-switch agent-channel-master-switch">
              <input
                v-model="channelDraft.webpush.enabled"
                type="checkbox"
                class="settings-checkbox"
              />
              <span>{{ channelDraft.webpush.enabled ? '已启用' : '已关闭' }}</span>
            </label>
          </template>
        </FeatureMaster>

        <div :class="{ 'agent-channel-fields--dim': !channelDraft.webpush.enabled }">
          <div class="settings-form-grid settings-form-grid--2">
            <div class="settings-form-grid__span-2">
              <label class="settings-form-label wk-mb-1.5">VAPID 公钥</label>
              <input aria-label="VAPID 公钥"
                v-model="channelDraft.webpush.vapidPublicKey"
                class="settings-field"
                type="text"
              />
            </div>
            <div class="settings-form-grid__span-2">
              <label class="settings-form-label wk-mb-1.5">主题</label>
              <input aria-label="主题"
                v-model="channelDraft.webpush.subject"
                class="settings-field"
                type="text"
                placeholder="mailto:admin@example.com"
              />
            </div>
          </div>

          <div class="agent-cred-panel">
            <header class="agent-cred-panel__head">
              <div class="agent-cred-panel__icon">
                <KeyRound class="wk-w-16 wk-h-16" />
              </div>
              <div class="wk-min-w-0">
                <h4 class="agent-cred-panel__title">VAPID 私钥</h4>
                <p class="agent-cred-panel__desc">
                  可用 <code>npx web-push generate-vapid-keys</code> 生成
                </p>
              </div>
            </header>
            <div class="agent-secret-field">
              <input aria-label="••••••••"
                v-model="channelDraft.webpush.vapidPrivateKey"
                class="settings-field agent-cred-input"
                :type="showSecrets.webpush ? 'text' : 'password'"
                autocomplete="off"
                placeholder="••••••••"
              />
              <button
                type="button"
                class="agent-secret-field__toggle"
                :aria-label="showSecrets.webpush ? '隐藏密钥' : '显示密钥'"
                :aria-pressed="showSecrets.webpush"
                @click="showSecrets.webpush = !showSecrets.webpush"
              >
                <Eye v-if="!showSecrets.webpush" class="wk-w-16 wk-h-16" />
                <EyeOff v-else class="wk-w-16 wk-h-16" />
              </button>
            </div>
          </div>

          <div class="settings-inline-hints">
            <div class="settings-inline-hint settings-inline-hint--indigo">
              <Smartphone class="settings-inline-hint__icon" />
              <span>点击下方「订阅本机」授权浏览器通知后，本机即可接收 WebPush 推送。</span>
            </div>
          </div>

          <div class="agent-cred-panel">
            <header class="agent-cred-panel__head">
              <div class="agent-cred-panel__icon">
                <Smartphone class="wk-w-16 wk-h-16" />
              </div>
              <div class="wk-min-w-0 wk-flex-1">
                <h4 class="agent-cred-panel__title">已订阅设备</h4>
                <p class="agent-cred-panel__desc">管理本站 WebPush 订阅；可单设备测推或删除</p>
              </div>
              <button
                type="button"
                class="settings-btn-accent wk-shrink-0 wk-text-xs"
                :disabled="pushBusy"
                @click="subscribeLocalPush"
              >
                {{ pushBusy ? '订阅中…' : '订阅本机' }}
              </button>
              <button
                type="button"
                class="settings-btn-ghost wk-shrink-0 wk-text-xs"
                :disabled="pushSubsLoading"
                @click="loadPushSubscriptions"
              >
                {{ pushSubsLoading ? '刷新中…' : '刷新' }}
              </button>
            </header>
            <p v-if="pushSubsError" class="agent-field-hint" style="color: var(--hos-color-danger-text)">
              {{ pushSubsError }}
            </p>
            <p v-else-if="!pushSubs.length && !pushSubsLoading" class="agent-field-hint">
              暂无订阅。点击上方「订阅本机」授权浏览器通知后即可添加。
            </p>
            <ul v-else class="agent-push-subs">
              <li v-for="sub in pushSubs" :key="sub.endpoint" class="agent-push-subs__row">
                <div class="wk-min-w-0">
                  <p class="agent-push-subs__label">{{ sub.label || '未命名设备' }}</p>
                  <p class="agent-push-subs__meta">
                    {{ shortenEndpoint(sub.endpoint) }}
                    <template v-if="sub.createdAt"> · {{ formatSubTime(sub.createdAt) }}</template>
                  </p>
                </div>
                <div class="agent-push-subs__actions">
                  <button
                    type="button"
                    class="settings-btn-ghost wk-text-xs"
                    :disabled="pushActionBusy === sub.endpoint"
                    @click="testPushDevice(sub.endpoint)"
                  >
                    测推
                  </button>
                  <button
                    type="button"
                    class="settings-btn-ghost wk-text-xs"
                    :disabled="pushActionBusy === sub.endpoint"
                    @click="removePushDevice(sub.endpoint)"
                  >
                    删除
                  </button>
                </div>
              </li>
            </ul>
            <div class="wk-mt-3">
              <button
                type="button"
                class="settings-btn-ghost wk-text-xs"
                :disabled="!!pushActionBusy || !pushSubs.length"
                @click="testPushDevice()"
              >
                向全部设备测推
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-show="channelTab === 'wecom'" class="agent-channel-panel wk-mt-2.5 wk-space-y-4">
        <FeatureMaster
          :icon="MessagesSquare"
          tone="amber"
          :active="channelDraft.wecom.enabled"
          title="启用企业微信通道"
          hint="应用消息回调 → 智能管家；支持热重载"
        >
          <template #actions>
            <label class="alert-switch agent-channel-master-switch">
              <input
                v-model="channelDraft.wecom.enabled"
                type="checkbox"
                class="settings-checkbox"
              />
              <span>{{ channelDraft.wecom.enabled ? '已启用' : '已关闭' }}</span>
            </label>
          </template>
        </FeatureMaster>

        <div :class="{ 'agent-channel-fields--dim': !channelDraft.wecom.enabled }">
          <div class="settings-form-grid settings-form-grid--2">
            <div>
              <label class="settings-form-label wk-mb-1.5">企业 ID</label>
              <input aria-label="企业 ID" v-model="channelDraft.wecom.corpId" class="settings-field" type="text" />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">应用 ID</label>
              <input aria-label="应用 ID" v-model="channelDraft.wecom.agentId" class="settings-field" type="text" />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">API 代理（可选）</label>
              <input aria-label="API 代理（可选）"
                v-model="channelDraft.wecom.apiProxy"
                class="settings-field"
                type="url"
                placeholder="https://proxy.example.com"
              />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">用户 ID 白名单</label>
              <input aria-label="用户 ID 白名单"
                v-model="channelDraft.wecom.allowedUsers"
                class="settings-field"
                type="text"
                placeholder="zhangsan,lisi（空=不限制）"
              />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">绑定 HomeOS 用户 ID</label>
              <input aria-label="绑定 HomeOS 用户 ID"
                v-model="channelDraft.wecom.boundHomeOsUserId"
                class="settings-field"
                type="text"
                placeholder="未绑定则仅允许查询，禁止控制设备"
              />
              <p class="settings-form-hint wk-mt-1">
                企微消息将以该用户的角色与设备白名单执行控制；留空时控制类指令会被拒绝。
              </p>
            </div>
          </div>

          <div class="agent-cred-panel">
            <header class="agent-cred-panel__head">
              <div class="agent-cred-panel__icon">
                <KeyRound class="wk-w-16 wk-h-16" />
              </div>
              <div class="wk-min-w-0">
                <h4 class="agent-cred-panel__title">应用密钥</h4>
                <p class="agent-cred-panel__desc">企业微信应用密钥</p>
              </div>
            </header>
            <div class="agent-secret-field">
              <input aria-label="••••••••"
                v-model="channelDraft.wecom.corpSecret"
                class="settings-field agent-cred-input"
                :type="showSecrets.wecomSecret ? 'text' : 'password'"
                autocomplete="off"
                placeholder="••••••••"
              />
              <button
                type="button"
                class="agent-secret-field__toggle"
                :aria-label="showSecrets.wecomSecret ? '隐藏密钥' : '显示密钥'"
                :aria-pressed="showSecrets.wecomSecret"
                @click="showSecrets.wecomSecret = !showSecrets.wecomSecret"
              >
                <Eye v-if="!showSecrets.wecomSecret" class="wk-w-16 wk-h-16" />
                <EyeOff v-else class="wk-w-16 wk-h-16" />
              </button>
            </div>
          </div>

          <div class="agent-cred-panel agent-cred-panel--prompt">
            <header class="agent-cred-panel__head">
              <div class="agent-cred-panel__icon">
                <Shield class="wk-w-16 wk-h-16" />
              </div>
              <div class="wk-min-w-0">
                <h4 class="agent-cred-panel__title">回调校验</h4>
                <p class="agent-cred-panel__desc">回调 Token 与 EncodingAESKey（应用接收消息配置）</p>
              </div>
            </header>
            <div class="settings-form-grid settings-form-grid--2">
              <div class="agent-secret-field">
                <input aria-label="回调 Token"
                  v-model="channelDraft.wecom.callbackToken"
                  class="settings-field agent-cred-input"
                  :type="showSecrets.wecomToken ? 'text' : 'password'"
                  autocomplete="off"
                  placeholder="回调 Token"
                />
                <button
                  type="button"
                  class="agent-secret-field__toggle"
                  :aria-label="showSecrets.wecomToken ? '隐藏回调 Token' : '显示回调 Token'"
                  :aria-pressed="showSecrets.wecomToken"
                  @click="showSecrets.wecomToken = !showSecrets.wecomToken"
                >
                  <Eye v-if="!showSecrets.wecomToken" class="wk-w-16 wk-h-16" />
                  <EyeOff v-else class="wk-w-16 wk-h-16" />
                </button>
              </div>
              <div class="agent-secret-field">
                <input aria-label="EncodingAESKey"
                  v-model="channelDraft.wecom.callbackAesKey"
                  class="settings-field agent-cred-input"
                  :type="showSecrets.wecomAes ? 'text' : 'password'"
                  autocomplete="off"
                  placeholder="EncodingAESKey"
                />
                <button
                  type="button"
                  class="agent-secret-field__toggle"
                  :aria-label="showSecrets.wecomAes ? '隐藏 EncodingAESKey' : '显示 EncodingAESKey'"
                  :aria-pressed="showSecrets.wecomAes"
                  @click="showSecrets.wecomAes = !showSecrets.wecomAes"
                >
                  <Eye v-if="!showSecrets.wecomAes" class="wk-w-16 wk-h-16" />
                  <EyeOff v-else class="wk-w-16 wk-h-16" />
                </button>
              </div>
            </div>
          </div>

          <div class="settings-inline-hints">
            <div class="settings-inline-hint settings-inline-hint--amber">
              <MessagesSquare class="settings-inline-hint__icon" />
              <span>
                回调地址：
                <code class="agent-channel-code">/api/v1/channels/wecom/callback</code>
                ；告警出站按 UserId 白名单推送，白名单为空则发
                <code class="agent-channel-code">@all</code>。
              </span>
            </div>
          </div>
          <div class="wk-mt-2 wk-flex wk-items-center wk-gap-2">
            <button
              type="button"
              class="settings-btn-ghost wk-text-xs"
              :disabled="testingChannel === 'wecom'"
              @click="sendTest('wecom')"
            >
              {{ testingChannel === 'wecom' ? '发送中…' : '发送测试消息' }}
            </button>
            <span class="agent-field-hint">按 UserId 白名单推送；未配置凭据会提示「已跳过」</span>
          </div>
        </div>
      </div>

      <div v-show="channelTab === 'mcp'" class="agent-channel-panel wk-mt-2.5 wk-space-y-4">
        <SectionHead
          title="MCP 开放网关"
          eyebrow="二次开发"
          description="小智 ESP32 / 第三方 Agent：POST /api/v1/mcp，头 x-homeos-mcp-key"
          bordered
          :icon="KeyRound"
          icon-class="agent-icon--channel"
          orb-class="agent-orb--channel"
        />
        <div class="agent-cred-panel">
          <header class="agent-cred-panel__head">
            <div class="agent-cred-panel__icon">
              <KeyRound class="wk-w-16 wk-h-16" />
            </div>
            <div class="wk-min-w-0">
              <h4 class="agent-cred-panel__title">MCP 网关密钥</h4>
              <p class="agent-cred-panel__desc">
                也可使用环境变量 MCP_GATEWAY_SECRET（优先于本字段）
              </p>
            </div>
          </header>
          <div class="agent-secret-field">
            <input aria-label="••••••••"
              v-model="agentDraft.mcpGatewaySecret"
              class="settings-field agent-cred-input"
              :type="showSecrets.mcp ? 'text' : 'password'"
              autocomplete="off"
              placeholder="••••••••"
            />
            <button
              type="button"
              class="agent-secret-field__toggle"
              :aria-label="showSecrets.mcp ? '隐藏密钥' : '显示密钥'"
              :aria-pressed="showSecrets.mcp"
              @click="showSecrets.mcp = !showSecrets.mcp"
            >
              <Eye v-if="!showSecrets.mcp" class="wk-w-16 wk-h-16" />
              <EyeOff v-else class="wk-w-16 wk-h-16" />
            </button>
          </div>
          <div class="wk-mt-4">
            <label class="settings-form-label wk-mb-1.5">绑定 HomeOS 用户 ID</label>
            <input aria-label="绑定 HomeOS 用户 ID"
              v-model="agentDraft.mcpActorUserId"
              class="settings-field"
              type="text"
              placeholder="未绑定则仅允许查询，禁止控制设备"
            />
            <p class="settings-form-hint wk-mt-1">
              MCP 工具调用将以该用户的角色与设备白名单执行；留空时控制类指令会被拒绝。
            </p>
          </div>
        </div>
      </div>
    </SettingsCard>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Bell, Eye, EyeOff, KeyRound, Mail, MessagesSquare, Route, Send, Shield, Smartphone } from '@lucide/vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import SectionHead from '@/core/ui/shared-layout/SectionHead.vue'
import FlowBand from '@/core/ui/shared-layout/FlowBand.vue'
import FlowStat, { type FlowStatTone } from '@/core/ui/shared-layout/FlowStat.vue'
import FeatureMaster from '@/core/ui/shared-layout/FeatureMaster.vue'
import OrchTabs from '@/core/ui/shell/OrchTabs.vue'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import type { AgentConfig, ChannelConfig } from '@/modules/layout/layout-config'
import type { ChannelsStatusResult } from '@/modules/agent/api/agent'
import { testMessageChannel } from '@/modules/agent/api/agent'
import { fetchWebPushSubscriptions, testWebPush, unsubscribeWebPush } from '@/modules/notifications/api/notifications'
import { notifyError } from '@/core/ui/toast'
import { useChromeStore } from '../../../../core/state/chrome-store'
import { useWebPushSubscribe } from '@/modules/notifications/composables/use-web-push-subscribe'
import { formatShortDateTime } from '@/core/format/text'

type ChannelTabId = 'email' | 'webpush' | 'wecom' | 'mcp'

type ChannelDraft = ChannelConfig & {
  email: NonNullable<ChannelConfig['email']>
  webpush: NonNullable<ChannelConfig['webpush']>
  wecom: NonNullable<ChannelConfig['wecom']>
}

interface PushSubRow {
  endpoint: string
  label?: string
  userAgent?: string
  createdAt?: string
}

const channelDraft = defineModel<ChannelDraft>('channelDraft', { required: true })
const agentDraft = defineModel<AgentConfig>('agentDraft', { required: true })

function numberFromInput(event: Event, fallback: number): number {
  const raw = (event.target as HTMLInputElement).value.trim()
  if (!raw) return fallback
  const next = Number(raw)
  return Number.isFinite(next) ? next : fallback
}

const props = defineProps<{
  channelStatus: ChannelsStatusResult | null
  statusLoading: boolean
  pending?: number
}>()

defineEmits<{ 'refresh-status': [] }>()

const chrome = useChromeStore()
const channelTab = ref<ChannelTabId>('email')

const showSecrets = reactive({
  email: false,
  webpush: false,
  wecomSecret: false,
  wecomToken: false,
  wecomAes: false,
  mcp: false,
})

const pushSubs = ref<PushSubRow[]>([])
const pushSubsLoading = ref(false)
const pushSubsError = ref('')
const pushActionBusy = ref('')
/** 通道测试发送：同一时间只发一条，避免连点把测试消息刷成告警 */
const testingChannel = ref<'' | 'email' | 'webpush' | 'wecom'>('')

/** 发送一条通道测试消息；按 skipped / failed / ok 给出不同提示。 */
async function sendTest(channel: 'email' | 'webpush' | 'wecom') {
  if (testingChannel.value) return
  testingChannel.value = channel
  try {
    const result = await testMessageChannel(channel)
    if (result.state === 'ok') {
      chrome.notify('测试消息已送达', 'success')
    } else if (result.state === 'skipped') {
      chrome.notify('通道未启用或未配置，本次没有发送', 'warning')
    } else {
      chrome.notify('测试消息发送失败，请检查凭据与网络', 'error')
    }
  } catch (e: unknown) {
    notifyError(e, '测试消息')
  } finally {
    testingChannel.value = ''
  }
}

const alertsHref = SETTINGS_ROUTES.alerts()

const { busy: pushBusy, subscribe: subscribeDevicePush } = useWebPushSubscribe()

/** 订阅本机浏览器并刷新订阅列表。 */
async function subscribeLocalPush() {
  const ok = await subscribeDevicePush()
  if (ok) await loadPushSubscriptions()
}

async function loadPushSubscriptions() {
  pushSubsLoading.value = true
  pushSubsError.value = ''
  try {
    const { data } = await fetchWebPushSubscriptions<{ items?: PushSubRow[] }>()
    pushSubs.value = Array.isArray(data?.items) ? data.items : []
  } catch (e: unknown) {
    pushSubsError.value = '加载订阅列表失败'
    notifyError(e, '加载 WebPush 订阅')
    pushSubs.value = []
  } finally {
    pushSubsLoading.value = false
  }
}

function shortenEndpoint(endpoint: string): string {
  if (!endpoint) return ''
  if (endpoint.length <= 48) return endpoint
  return `${endpoint.slice(0, 28)}…${endpoint.slice(-14)}`
}

function formatSubTime(iso: string): string {
  return formatShortDateTime(iso)
}

async function testPushDevice(endpoint?: string) {
  pushActionBusy.value = endpoint || '__all__'
  try {
    const { data } = await testWebPush<{ sent?: number; delivered?: number }>(endpoint ? { endpoint } : {})
    // 后端 fail-closed 会抛错；这里再读 delivered，避免 2xx + 0 送达仍冒充成功。
    const delivered = Number(data?.delivered ?? data?.sent ?? 0)
    if (delivered > 0) {
      chrome.notify(endpoint ? '已向该设备发送测试推送' : '已向全部设备发送测试推送', 'success')
    } else {
      chrome.notify('测试推送未送达（通道未启用、未配置或无可用订阅）', 'warning')
    }
  } catch (e: unknown) {
    notifyError(e, '测试推送')
  } finally {
    pushActionBusy.value = ''
  }
}

async function removePushDevice(endpoint: string) {
  const ok = await chrome.confirm('删除该 WebPush 订阅？', '删除订阅', {
    type: 'danger',
    confirmText: '删除',
  })
  if (!ok) return
  pushActionBusy.value = endpoint
  try {
    await unsubscribeWebPush(endpoint)
    chrome.notify('已删除订阅', 'success')
    await loadPushSubscriptions()
  } catch (e: unknown) {
    notifyError(e, '删除订阅')
  } finally {
    pushActionBusy.value = ''
  }
}

watch(
  channelTab,
  (tab) => {
    if (tab === 'webpush') void loadPushSubscriptions()
  },
  { immediate: false },
)
const channelFlowSteps = [
  { label: '事件触发', meta: '告警 / 管家', icon: Bell, tone: 'in' as const },
  { label: '通道路由', meta: 'Email · Push · 企微', icon: Route, tone: 'mid' as const },
  { label: '凭据校验', meta: 'SMTP / VAPID / 企微', icon: KeyRound, tone: 'amber' as const },
  { label: '用户触达', meta: '收件箱 / 设备', icon: Send, tone: 'out' as const },
]

const channelOrchTabs = [
  { id: 'email', label: 'Email', icon: Mail, accent: 'var(--hos-color-accent)' },
  { id: 'webpush', label: 'WebPush', icon: Smartphone, accent: 'var(--hos-color-accent)' },
  { id: 'wecom', label: '企业微信', icon: MessagesSquare, accent: 'var(--hos-color-accent)' },
  { id: 'mcp', label: 'MCP', icon: KeyRound, accent: 'var(--hos-color-accent)' },
]

function channelLabel(enabled?: boolean, configured?: boolean, extra = ''): string {
  if (!enabled) return '关闭'
  if (configured) return extra ? `就绪 · ${extra}` : '就绪'
  return '未配齐'
}

function channelStatTone(enabled?: boolean, configured?: boolean): FlowStatTone {
  if (!enabled) return 'secondary'
  if (configured) return 'emerald'
  return 'amber'
}

const channelTabItems = computed(() => {
  const email = props.channelStatus?.email
  const webpush = props.channelStatus?.webpush
  const wecom = props.channelStatus?.wecom
  const mcpKey = String(agentDraft.value.mcpGatewaySecret || '').trim()
  // 非空即视为已配置：GET 只会对「库里确有真值」的密钥下发占位符，无真值的占位符在保存时会被后端清成空串（layout_secrets._scrub_unresolved_masks）。
  const mcpConfigured = Boolean(mcpKey)
  const webpushExtra = webpush?.enabled && webpush?.configured ? `${webpush.subscriptionCount ?? 0} 设备` : ''

  return [
    {
      id: 'email' as const,
      label: 'Email',
      status: channelLabel(email?.enabled, email?.configured),
      statTone: channelStatTone(email?.enabled, email?.configured),
    },
    {
      id: 'webpush' as const,
      label: 'WebPush',
      status: channelLabel(webpush?.enabled, webpush?.configured, webpushExtra),
      statTone: channelStatTone(webpush?.enabled, webpush?.configured),
    },
    {
      id: 'wecom' as const,
      label: '企业微信',
      status: channelLabel(wecom?.enabled, wecom?.configured),
      statTone: channelStatTone(wecom?.enabled, wecom?.configured),
    },
    {
      id: 'mcp' as const,
      label: 'MCP',
      status: mcpConfigured ? '已配置' : '未配置',
      statTone: (mcpConfigured ? 'sky' : 'secondary') as FlowStatTone,
    },
  ]
})

const channelFlowSummary = computed(() => {
  const ready = channelTabItems.value.filter((t) => t.status.startsWith('就绪') || t.status === '已配置')
  return `${ready.length}/${channelTabItems.value.length} 通道就绪`
})
</script>
