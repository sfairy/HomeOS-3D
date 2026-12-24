<!-- 智能管家面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="agent"
    icon-key="sparkles"
    accent="var(--hos-color-accent)"
    page-class="agent-hub"
    body-class="agent-hub__body"
    layout="single"
  >
    <template #actions>
      <PendingSaveAction
        :pending="pending"
        :saving="saving"
        pending-label="智能管家配置未保存"
        save-text="保存配置"
        saving-text="保存中…"
        @save="saveConfig"
        @cancel="resetDraft"
      />
    </template>

    <template #subnav>
      <HubSubnav
        v-model="section"
        :sections="subnavSections"
        nav-class="agent-hub-subnav"
        aria-label="智能管家设置分区"
        scrollable
      />
    </template>

    <p
      v-if="saveTip"
      :class="['agent-save-tip', saveTipOk ? 'agent-save-tip--ok' : 'agent-save-tip--err']"
    >
      {{ saveTip }}
    </p>

    <div
      v-if="isMockProvider"
      class="agent-mock-banner"
      role="status"
    >
      <AlertTriangle class="agent-mock-banner__icon" />
      <div class="agent-mock-banner__body">
        <p class="agent-mock-banner__title">{{ '未配置接口密钥，当前为演示模式' }}</p>
        <p class="agent-mock-banner__text">{{
          '演示模式已禁用对话，避免误以为模拟回复即真实控家。请在「模型配置」填写有效接口密钥并保存，再点「检测状态」确认就绪。'
        }}</p>
        <button type="button" class="settings-btn-accent wk-mt-3" @click="goConfigureApiKey">
          {{ '去配置接口密钥' }}
        </button>
      </div>
    </div>

    <section v-show="section === 'model'" class="settings-hub-section">
      <SettingsCard static extra-class="agent-workspace">
        <div class="agent-model-head">
          <CardIntro
            :icon="Sparkles"
            icon-class="agent-icon--model"
            orb-class="agent-orb--model"
            eyebrow="连接"
            title="大模型接口"
            :description="'配置 OpenAI 兼容接口（DeepSeek / 豆包 / 通义等）。未填接口密钥时使用演示模式，仅验证快路径与工具流程。'"
          />
        </div>

        <div class="agent-model-body">
          <div class="agent-workbench">
            <div class="agent-workbench__main">
              <SectionHead
                title="接口参数"
                eyebrow="端点"
                description="选择提供商预设并填写 OpenAI 兼容端点"
                bordered
              />

          <div class="settings-form-grid settings-form-grid--2 agent-form-block">
            <div>
              <label class="settings-form-label wk-mb-1.5">提供商预设</label>
              <HosSelect
                v-model="agentDraft.provider"
                variant="settings"
                block
                :searchable="false"
                @change="applyPreset"
              >
                <option v-for="p in providerPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
              </HosSelect>
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">语言</label>
              <HosSelect v-model="agentDraft.language" variant="settings" block :searchable="false">
                <option value="zh">中文</option>
                <option value="en">English</option>
              </HosSelect>
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">接口地址</label>
              <input aria-label="接口地址"
                v-model="agentDraft.apiBase"
                class="settings-field"
                type="url"
                placeholder="https://api.deepseek.com"
              />
            </div>
            <div>
              <label class="settings-form-label wk-mb-1.5">模型</label>
              <input aria-label="模型"
                v-model="agentDraft.model"
                class="settings-field"
                type="text"
                placeholder="deepseek-v4-flash"
              />
            </div>
          </div>

          <div class="agent-model-test">
            <button
              type="button"
              class="agent-rail-cta"
              :disabled="testingModel"
              @click="testModelConnection"
            >
              <RefreshCw class="wk-w-14 wk-h-14" :class="{ 'agent-rail-cta__spin': testingModel }" />
              <span>{{ testingModel ? '测试中…' : '测试连接' }}</span>
            </button>
            <span
              v-if="modelTestTip"
              class="agent-model-test__tip"
              :class="modelTestStatus === 'success' ? 'is-ok' : 'is-fail'"
            >
              {{ modelTestTip }}
            </span>
            <span v-else class="agent-model-test__tip">
              先测后存：用当前填写的地址 / 模型 / 密钥探测一次，不保存
            </span>
          </div>

          <SectionHead
            title="凭据与提示"
            eyebrow="高级"
            description="接口密钥留空时回退到环境变量或演示模式"
            bordered
            class="agent-section-gap"
          />

          <div class="agent-cred-grid">
            <div id="agent-api-key" class="agent-cred-panel">
              <header class="agent-cred-panel__head">
                <div class="agent-cred-panel__icon">
                  <KeyRound class="wk-w-16 wk-h-16" />
                </div>
                <div class="wk-min-w-0">
                  <h4 class="agent-cred-panel__title">接口密钥</h4>
                  <p class="agent-cred-panel__desc">访问令牌，保存后立即生效；刷新后不回显明文</p>
                </div>
              </header>
              <div v-if="apiKeyLocked" class="agent-secret-secure">
                <div class="agent-secret-secure__shield">
                  <ShieldCheck class="wk-w-16 wk-h-16" />
                </div>
                <div class="agent-secret-secure__body">
                  <div class="agent-secret-secure__row">
                    <span class="agent-secret-secure__label">密钥已加密存储</span>
                    <span class="agent-secret-secure__badge">已就绪</span>
                  </div>
                  <p class="agent-secret-secure__hint">
                    接口不会回传明文；保存与调用时自动使用，无需再次粘贴
                  </p>
                </div>
                <button type="button" class="agent-secret-secure__edit" @click="beginEditApiKey">
                  <Pencil class="wk-w-14 wk-h-14" />
                  <span>更换</span>
                </button>
              </div>
              <div v-else class="agent-secret-field">
                <input aria-label="留空则沿用已保存的密钥（更换请粘贴新密钥）"
                  v-model="agentDraft.apiKey"
                  class="settings-field agent-cred-input"
                  :type="showApiKey ? 'text' : 'password'"
                  autocomplete="off"
                  placeholder="留空则沿用已保存的密钥（更换请粘贴新密钥）"
                />
                <button
                  type="button"
                  class="agent-secret-field__toggle"
                  :aria-label="showApiKey ? '隐藏接口密钥' : '显示接口密钥'"
                  :aria-pressed="showApiKey"
                  @click="showApiKey = !showApiKey"
                >
                  <Eye v-if="!showApiKey" class="wk-w-16 wk-h-16" />
                  <EyeOff v-else class="wk-w-16 wk-h-16" />
                </button>
              </div>
            </div>

            <div class="agent-cred-panel agent-cred-panel--prompt">
              <header class="agent-cred-panel__head">
                <div class="agent-cred-panel__icon">
                  <FileText class="wk-w-16 wk-h-16" />
                </div>
                <div class="wk-min-w-0">
                  <h4 class="agent-cred-panel__title">自定义系统提示</h4>
                  <p class="agent-cred-panel__desc">追加到内置管家规则之后</p>
                </div>
              </header>
              <textarea aria-label="回复时带上当前家庭模式提醒（可选）"
                v-model="agentDraft.systemPrompt"
                class="settings-field agent-textarea agent-cred-textarea"
                rows="3"
                placeholder="回复时带上当前家庭模式提醒（可选）"
              />
            </div>
          </div>

          <label
            class="agent-scene-toggle agent-section-gap"
            :class="{ 'agent-scene-toggle--on': webSearchEnabled }"
          >
            <input v-model="webSearchEnabled" type="checkbox" class="settings-checkbox" />
            <div>
              <span class="agent-scene-toggle__title">{{ '允许联网搜索' }}</span>
              <span class="agent-scene-toggle__desc">{{
                '实时天气、新闻、常识问答可检索公开网页；关闭后搜索工具直接拒绝，仍可回答本地知识。仅访问 Https 白名单域名，内网地址一律拒绝。'
              }}</span>
            </div>
          </label>

          <div class="agent-section-gap wk-flex wk-flex-wrap wk-items-center wk-gap-2">
            <div class="wk-min-w-0 wk-flex-1">
              <span class="agent-scene-toggle__title">{{ '意图门（规则型表达保护）' }}</span>
              <span class="agent-scene-toggle__desc">{{
                '识别「每天十点关灯」「如果温度超过 30 度」这类规则型表达，避免被当成一次性指令立刻执行。默认只记录不拦截；确认样本无误后再切「拦截执行」。'
              }}</span>
            </div>
            <HosSelect variant="settings" class="wk-w-176" v-model="intentGateMode">
              <option value="off">{{ 'off · 关闭' }}</option>
              <option value="shadow">{{ 'shadow · 只记录' }}</option>
              <option value="enforce">{{ 'enforce · 拦截执行' }}</option>
            </HosSelect>
          </div>
            </div>

            <aside class="agent-workbench__rail">
              <div class="agent-rail-card">
                <header class="agent-rail-card__head">
                  <span class="agent-rail-card__icon">
                    <Gauge />
                  </span>
                  <span class="agent-rail-card__eyebrow">连接状态</span>
                  <span
                    class="agent-rail-chip"
                    :class="`agent-rail-chip--${toneFromAgentClass(modelStatReadyClass)}`"
                  >
                    {{ modelStatReadyLabel }}
                  </span>
                </header>
                <p class="agent-rail-card__title">{{ modelStatProvider }}</p>

                <dl class="agent-rail-kv">
                  <div class="agent-rail-kv__row">
                    <dt>模型</dt>
                    <dd>{{ agentDraft.model || '—' }}</dd>
                  </div>
                  <div class="agent-rail-kv__row">
                    <dt>接口</dt>
                    <dd class="agent-rail-kv__ellipsis" :title="agentDraft.apiBase">
                      {{ agentDraft.apiBase || '—' }}
                    </dd>
                  </div>
                  <div class="agent-rail-kv__row">
                    <dt>今日</dt>
                    <dd>{{ usageTodayLabel || '暂无调用' }}</dd>
                  </div>
                </dl>

                <div v-if="modelUsagePercent !== null" class="agent-rail-meter">
                  <div class="agent-rail-meter__track">
                    <span class="agent-rail-meter__fill" :style="{ width: `${modelUsagePercent}%` }" />
                  </div>
                  <span class="agent-rail-meter__label">额度 {{ modelUsagePercent }}%</span>
                </div>

                <p v-if="pending > 0" class="agent-rail-note agent-rail-note--warn">
                  有未保存修改，「当前生效」仍是上次已保存配置。
                </p>
                <p v-else-if="modelStatDetail" class="agent-rail-note">{{ modelStatDetail }}</p>

                <button type="button" class="agent-rail-cta" :disabled="pinging" @click="refreshPing">
                  <RefreshCw class="wk-w-14 wk-h-14" :class="{ 'agent-rail-cta__spin': pinging }" />
                  <span>{{ pinging ? '检测中…' : '检测状态' }}</span>
                </button>
              </div>

              <div class="agent-rail-card">
                <p class="agent-rail-card__eyebrow">流程概览</p>
                <ol class="agent-rail-steps">
                  <li v-for="(step, index) in modelFlowSteps" :key="step.label">
                    <span class="agent-rail-steps__dot">{{ index + 1 }}</span>
                    <span class="agent-rail-steps__body">
                      <span class="agent-rail-steps__label">{{ step.label }}</span>
                      <span class="agent-rail-steps__meta">{{ step.meta }}</span>
                    </span>
                  </li>
                </ol>
              </div>

              <div class="agent-rail-card">
                <p class="agent-rail-card__eyebrow">联动</p>
                <p class="agent-rail-text">
                  房间温湿度快查询会回退到「环境与健康」传感器映射。请先绑定实体，并确保 HA 区域已关联。
                </p>
                <RouterLink class="agent-rail-link" :to="envHealthHref">
                  打开环境与健康
                  <ArrowUpRight class="wk-w-14 wk-h-14" />
                </RouterLink>
              </div>
            </aside>
          </div>
        </div>
      </SettingsCard>
    </section>

    <AgentSceneSection
      v-show="section === 'scene-voice'"
      v-model:scene-voice-enabled="sceneVoiceEnabled"
      v-model:scene-voice-allow="sceneVoiceAllow"
      :scene-voice-allow-count="sceneVoiceAllowCount"
    />

    <section v-show="section === 'device-scope'" class="settings-hub-section">
      <SettingsCard static extra-class="agent-scene-voice-workspace">
        <CardIntro
          :icon="ShieldCheck"
          icon-class="agent-icon--model"
          orb-class="agent-orb--model"
          eyebrow="最小权限"
          title="Agent 设备白名单"
          :description="'限制智能管家能读取与控制的设备；留空表示不额外限制（仍受登录用户自身 ACL 约束）。'"
        />

        <div class="agent-model-body">
          <div class="agent-workbench">
            <div class="agent-workbench__main">
              <SectionHead
                title="允许管家访问的设备"
                eyebrow="白名单"
                description="与登录用户 ACL 取交集：只会缩小权限，绝不会放大"
                bordered
              />

              <div class="agent-field-block agent-form-block">
                <EntityMultiSelect
                  v-model="deviceAllowlist"
                  :allowed-domains="[]"
                  placeholder="搜索并勾选设备；留空 = 不额外限制"
                  :max-selection="200"
                />
                <p class="agent-band-hint">
                  {{
                    deviceAllowlistCount
                      ? '清单外的实体在工具读取与控制时都会被拒绝。'
                      : '当前不额外限制，管家可访问登录用户全部可见设备。'
                  }}
                </p>
              </div>
            </div>

            <aside class="agent-workbench__rail">
              <div class="agent-rail-card">
                <header class="agent-rail-card__head">
                  <span class="agent-rail-card__icon">
                    <ShieldCheck />
                  </span>
                  <span class="agent-rail-card__eyebrow">当前范围</span>
                </header>
                <p class="agent-rail-metric">
                  {{ deviceAllowlistCount }}<span>台设备</span>
                </p>
                <p class="agent-rail-text">
                  {{
                    deviceAllowlistCount
                      ? '清单外的设备不会被写入系统提示，也无法被对话、计划任务或自动关停控制。'
                      : '未设限：管家与登录用户可见范围一致。'
                  }}
                </p>
              </div>

              <div class="agent-rail-card">
                <p class="agent-rail-card__eyebrow">规则</p>
                <ul class="agent-rail-list">
                  <li>与 ACL 取交集，只会更小，不会更大</li>
                  <li>清单同时约束「读取」与「控制」</li>
                  <li>计划任务与无人自动关停同样受清单约束</li>
                  <li>改动需保存配置后生效</li>
                </ul>
              </div>
            </aside>
          </div>
        </div>
      </SettingsCard>
    </section>

    <AgentCompanionSection
      v-show="section === 'companion'"
      v-model:agent-draft="agentDraft"
      v-model:companion-enabled="companionEnabled"
      v-model:companion-x-percent="companionXPercent"
      v-model:companion-y-percent="companionYPercent"
      :companion-position-customized="companionPositionCustomized"
      @reset-position="resetCompanionPosition"
    />

    <AgentProactiveSection
      v-show="section === 'proactive'"
      :proactive="proactive"
      :proactive-running="proactiveRunning"
      :pending="pending"
      :proactive-tip="proactiveTip"
      :quiet-time-label="quietTimeLabel"
      @set-minutes="setProactiveMinutes"
      @set-percent="setProactivePercent"
      @set-quiet-time="setQuietTime"
      @run="runProactive"
    />

    <PoliciesSection
      v-if="activatedSections.has('policies')"
      v-show="section === 'policies'"
    />

    <SchedulesSection
      v-if="activatedSections.has('schedules')"
      v-show="section === 'schedules'"
    />

    <DiagnosticsSection
      v-if="activatedSections.has('diagnostics')"
      v-show="section === 'diagnostics'"
    />

    <MemorySection
      v-if="activatedSections.has('memory')"
      v-show="section === 'memory'"
    />

    <LearningSection
      v-if="activatedSections.has('learning')"
      v-show="section === 'learning'"
    />

    <ChannelsSection
      v-show="section === 'channels'"
      v-model:channel-draft="channelDraft"
      v-model:agent-draft="agentDraft"
      :channel-status="channelStatus"
      :status-loading="statusLoading"
      :pending="pending"
      @refresh-status="refreshChannelStatus"
    />

    <section v-show="section === 'chat'" class="settings-hub-section">
      <SettingsCard static extra-class="agent-chat-workspace">
        <div class="agent-chat-head">
          <CardIntro
            :icon="MessageCircle"
            icon-class="agent-icon--chat"
            orb-class="agent-orb--chat"
            eyebrow="对话"
            :description="'完整链路：命令缓存 → 温湿度快查询 → 快路径 → LLM → 工具执行。仪表板与智能管家悬浮层也可直接对话。'"
          >
            <template #actions>
              <button
                v-if="chatLog.length"
                type="button"
                class="settings-btn-ghost wk-shrink-0"
                @click="clearChatLog"
              >
                清空记录
              </button>
            </template>
          </CardIntro>
        </div>

        <FlowBand
          :steps="chatFlowSteps"
          class="agent-chat-band"
          collapsible
          default-collapsed
          toggle-label="流程概览"
          :collapsed-summary="chatFlowSummary"
        >
          <template #stats>
            <FlowStat
              label="模型状态"
              :value="chatStatReadyLabel"
              :tone="toneFromAgentClass(chatStatReadyClass)"
              :val-tone="toneFromAgentClass(chatStatReadyValClass)"
            />
            <FlowStat
              label="对话轮次"
              :value="chatStatRoundLabel"
              tone="violet"
              val-tone="violet"
            />
          </template>
        </FlowBand>

        <div class="agent-chat-body">
          <SectionHead
            title="管家对话"
            eyebrow="调试"
            description="支持连续追问，验证多轮上下文与工具调用。仪表板与智能管家悬浮层也可直接对话。"
            bordered
          />

          <div :ref="bindChatLog" class="agent-chat-log agent-form-block" aria-live="polite">
            <ChatBubble
              v-for="(m, i) in chatLog"
              :key="i"
              :message="m"
              :busy="chatting"
              @copy="copyChat(m)"
              @regenerate="regenerateChat"
              @confirm="(accepted) => answerChatConfirmation(m, accepted)"
            />

            <article v-if="showChatTyping" class="agent-chat-bubble agent-chat-bubble--assistant agent-chat-bubble--typing">
              <div class="agent-chat-bubble__avatar agent-chat-bubble__avatar--bot">
                <Sparkles class="wk-w-14 wk-h-14" />
              </div>
              <div class="agent-chat-bubble__main">
                <header class="agent-chat-bubble__head">
                  <span class="agent-chat-bubble__name">管家</span>
                </header>
                <div class="agent-chat-typing" aria-label="思考中">
                  <span /><span /><span />
                </div>
              </div>
            </article>

            <div v-if="!chatLog.length && !chatting" class="agent-chat-empty">
              <div class="agent-chat-empty__icon">
                <MessageCircle class="wk-w-24 wk-h-24" />
              </div>
              <template v-if="isMockProvider">
                <p class="agent-chat-empty__title">演示模式不可对话</p>
                <p class="agent-chat-empty__desc">
                  请先配置并保存有效接口密钥，确认「连接状态」就绪后再试对话。
                </p>
                <button type="button" class="settings-btn-accent wk-mt-3" @click="goConfigureApiKey">
                  {{ '去配置接口密钥' }}
                </button>
              </template>
              <template v-else>
                <p class="agent-chat-empty__title">开始对话</p>
                <p class="agent-chat-empty__desc">{{ chatEmptyHint }}</p>
                <div v-if="chatQuickPrompts.length" class="agent-chat-quick">
                  <button
                    v-for="prompt in chatQuickPrompts"
                    :key="prompt.prompt"
                    type="button"
                    class="agent-chat-quick__chip"
                    :title="`${prompt.hint}｜发送「${prompt.prompt}」`"
                    @click="sendQuickPrompt(prompt.prompt)"
                  >
                    {{ prompt.label }}
                  </button>
                </div>
              </template>
            </div>
          </div>

          <div
            v-if="chatLog.length && !isMockProvider && chatQuickPrompts.length"
            class="agent-chat-quick agent-chat-quick--inline agent-form-block"
          >
            <span class="agent-chat-quick__label">快捷指令</span>
            <button
              v-for="prompt in chatQuickPrompts"
              :key="`inline-${prompt.prompt}`"
              type="button"
              class="agent-chat-quick__chip"
              :disabled="chatting"
              :title="`${prompt.hint}｜发送「${prompt.prompt}」`"
              @click="sendQuickPrompt(prompt.prompt)"
            >
              {{ prompt.label }}
            </button>
          </div>

          <div class="agent-chat-composer">
            <div class="agent-chat-composer__field">
              <MessageSquare class="agent-chat-composer__icon" />
              <input aria-label="chatPlaceholder"
                v-model="chatInput"
                class="settings-field agent-chat-composer__input"
                type="text"
                :maxlength="AGENT_CHAT_MAX_LENGTH"
                :placeholder="chatPlaceholder"
                :disabled="chatting || isMockProvider"
                @keydown.enter.prevent="sendChat"
              />
            </div>
            <button
              type="button"
              class="agent-chat-composer__mic"
              :class="{ 'agent-chat-composer__mic--on': voiceListening || voiceTranscribing }"
              :disabled="chatting || isMockProvider"
              :aria-label="voiceListening || voiceTranscribing ? '停止语音输入' : '语音输入'"
              :title="voiceListening || voiceTranscribing ? '停止语音输入' : '点按说话，再说完点一次结束'"
              @click="toggleVoiceListen"
            >
              <Mic class="wk-w-16 wk-h-16" :class="{ 'agent-chat-composer__mic-pulse': voiceListening }" />
            </button>
            <button
              type="button"
              class="agent-chat-composer__send"
              :class="{ 'agent-chat-composer__send--stop': chatting }"
              :disabled="!chatting && (isMockProvider || !chatInput.trim())"
              @click="chatting ? stopChat() : sendChat()"
            >
              <Square v-if="chatting" class="wk-w-16 wk-h-16" />
              <Send v-else class="wk-w-16 wk-h-16" />
              <span>{{ chatting ? '停止' : '发送' }}</span>
            </button>
          </div>
          <p v-if="voiceError" class="agent-chat-voice-err">{{ voiceError }}</p>
        </div>
      </SettingsCard>
      <QuickPromptsSection />
    </section>
  </PageShell>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { RouterLink } from 'vue-router'
import {
  AlertTriangle,
  ArrowUpRight,
  Eye,
  EyeOff,
  FileText,
  Gauge,
  KeyRound,
  MessageCircle,
  MessageSquare,
  Mic,
  Pencil,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
} from '@lucide/vue'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import EntityMultiSelect from '@/modules/entities/components/entity-multi-select/EntityMultiSelect.vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import CardIntro from '@/modules/settings/components/shell/CardIntro.vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import HubSubnav from '@/modules/settings/components/shared-layout/HubSubnav.vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import { useSettingsAgentPanel } from '@/modules/agent/composables/panels/use-agent-panel'
import { runAgentProactive } from '@/modules/agent/api/agent'
import { getApiErrorMessage } from '@/core/base/error-message'
import ChannelsSection from './ChannelsSection.vue'
import PoliciesSection from './PoliciesSection.vue'
import SchedulesSection from './SchedulesSection.vue'
import DiagnosticsSection from './DiagnosticsSection.vue'
import ChatBubble from './ChatBubble.vue'
import MemorySection from './MemorySection.vue'
import LearningSection from './LearningSection.vue'
import QuickPromptsSection from './QuickPromptsSection.vue'
import AgentCompanionSection from './AgentCompanionSection.vue'
import AgentProactiveSection from './AgentProactiveSection.vue'
import AgentSceneSection from './AgentSceneSection.vue'

const props = defineProps({ activeTab: { type: String, default: 'agent' } })

const {
  showApiKey,
  apiKeyLocked,
  beginEditApiKey,
  section,
  subnavSections,
  providerPresets,
  chatQuickPrompts,
  chatEmptyHint,
  agentDraft,
  channelDraft,
  channelStatus,
  statusLoading,
  refreshChannelStatus,
  pending,
  saving,
  saveTip,
  saveTipOk,
  pinging,
  testingModel,
  modelTestStatus,
  modelTestTip,
  testModelConnection,
  chatInput,
  chatting,
  AGENT_CHAT_MAX_LENGTH,
  chatLog,
  bindChatLog,
  envHealthHref,
  isMockProvider,
  sceneVoiceEnabled,
  companionEnabled,
  companionXPercent,
  companionYPercent,
  companionPositionCustomized,
  resetCompanionPosition,
  sceneVoiceAllow,
  sceneVoiceAllowCount,
  deviceAllowlist,
  deviceAllowlistCount,
  webSearchEnabled,
  intentGateMode,
  proactive,
  setProactiveMinutes,
  setProactivePercent,
  quietTimeLabel,
  setQuietTime,
  toneFromAgentClass,
  modelFlowSteps,
  chatFlowSteps,
  modelStatProvider,
  modelStatReadyLabel,
  modelStatReadyClass,
  modelStatDetail,
  usageTodayLabel,
  modelUsagePercent,
  chatStatReadyLabel,
  chatStatReadyClass,
  chatStatReadyValClass,
  chatStatRoundLabel,
  sendQuickPrompt,
  applyPreset,
  resetDraft,
  saveConfig,
  refreshPing,
  sendChat,
  stopChat,
  clearChatLog,
  copyChat,
  regenerateChat,
  answerChatConfirmation,
  voiceListening,
  voiceTranscribing,
  voiceError,
  toggleVoiceListen,
  chatPlaceholder,
} = useSettingsAgentPanel(props)

/** 已打开过的区段：家规 / 计划任务挂载即请求接口，未访问过就不挂载，避免每次进入智能管家都白打两个请求；打开后保持挂载以留住表单草稿。 */
const activatedSections = ref<Set<string>>(new Set(['model']))

// 主动巡检手动触发：只用于保存后立刻验证通知链路（免打扰 / 冷却中会跳过）
const proactiveRunning = ref(false)
const proactiveTip = ref('')
const PROACTIVE_SKIP_LABELS: Record<string, string> = {
  disabled: '主动管家未启用',
  quiet_hours: '处于免打扰时段',
  dnd: '通知中心免打扰已开启',
  cooldown: '距上次提醒不足最小间隔',
}

async function runProactive() {
  proactiveRunning.value = true
  proactiveTip.value = ''
  try {
    const result = await runAgentProactive()
    if (result.skipped) {
      proactiveTip.value = `已跳过：${PROACTIVE_SKIP_LABELS[result.skipped] || result.skipped}`
      return
    }
    const signals = result.signals ?? []
    if (!signals.length) {
      proactiveTip.value = '巡检完成：没有需要提醒的异常'
      return
    }
    const summary = signals.join('；')
    proactiveTip.value = result.sent ? `已发送简报：${summary}` : `发现异常，但通道未送达：${summary}`
  } catch (error) {
    proactiveTip.value = getApiErrorMessage(error, '主动巡检失败')
  } finally {
    proactiveRunning.value = false
  }
}

const route = useRoute()
const router = useRouter()
const sectionIds = new Set(subnavSections.map((item) => item.id))
/** 深链 / 刷新恢复：?tab=agent&section=companion 直接落在对应子页 */
const querySection = typeof route.query.section === 'string' ? route.query.section : ''
if (sectionIds.has(querySection)) {
  section.value = querySection
  // 惰性挂载的区段（家规 / 计划任务 / 诊断 / 长期记忆 / 学习 / 消息通道）也要跟着深链一起挂载
  activatedSections.value = new Set([...activatedSections.value, querySection])
}

/** 子导航固定在滚动区外：切区段时把内容拉回顶部，避免停在上一段的滚动位置 */
function resetSectionScroll() {
  const scroller = document.querySelector('.agent-hub .settings-page-inset--scroll')
  if (scroller instanceof HTMLElement) {
    scroller.scrollTo({ top: 0, behavior: 'auto' })
  }
}

watch(section, (value) => {
  if (!activatedSections.value.has(value)) {
    activatedSections.value = new Set(activatedSections.value).add(value)
  }
  void nextTick(resetSectionScroll)
  if (route.query.section !== value) {
    void router.replace({ query: { ...route.query, section: value } })
  }
})

/** 反向同步：`?section=` 变化时切到对应子页。面板由 `SettingsPage` 以 `:key="resolvedTab"` + `keep-alive` 渲染，**已经在场时不会重挂**，所以从别处点「消息通道」深链过来只有 query 变、上面的初始化块不会重跑 —— 子导航会停在旧区段，浏览器前进/后退也一样被忽略。 */
watch(
  () => route.query.section,
  (value) => {
    const next = typeof value === 'string' ? value : ''
    if (!next || !sectionIds.has(next) || next === section.value) return
    section.value = next
  },
)

const chatFlowSummary = computed(() => `${chatStatReadyLabel.value} · ${chatStatRoundLabel.value}`)

/** 等首 token 的阶段才显示「思考中」气泡；已开始逐字输出后由流式气泡本身承载 */
const showChatTyping = computed(() => chatting.value && !chatLog.value.some((m) => m.streaming && m.text.trim()))

function goConfigureApiKey() {
  section.value = 'model'
  requestAnimationFrame(() => {
    const el = document.getElementById('agent-api-key')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  })
}
</script>
<style src="@/modules/agent/styles/panels-agent-panel.css">
/* 家规 / 计划任务区段共用的操作区对齐（子组件 scoped 样式无法穿透，由宿主统一归属）。 */
:deep(.agent-sched-actions) {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--wk-space-3);
}
</style>
