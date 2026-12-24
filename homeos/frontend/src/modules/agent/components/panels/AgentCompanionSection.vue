<!-- 智能管家悬浮伴侣区段。 -->
<template>
  <section class="settings-hub-section">
    <SettingsCard static extra-class="agent-scene-voice-workspace">
      <CardIntro
        :icon="Bot"
        icon-class="agent-icon--model"
        orb-class="agent-orb--model"
        eyebrow="仪表盘入口"
        title="悬浮伴侣"
        :description="'机甲小管家入口：单击换灵感指令、长按直接说话、双击开对话视窗，按住可拖到画面任意位置。关闭只是收起入口，不影响巡检与家规。'"
      />

      <div class="agent-model-body">
        <div class="agent-workbench">
          <div class="agent-workbench__main">
            <SectionHead
              title="显示与位置"
              eyebrow="停靠"
              description="改动需保存配置；在仪表盘上拖动会自动保存"
              bordered
            />

            <label
              class="agent-scene-toggle"
              :class="{ 'agent-scene-toggle--on': agentDraft.companion?.enabled !== false }"
            >
              <input v-model="companionEnabled" type="checkbox" class="settings-checkbox" />
              <div>
                <span class="agent-scene-toggle__title">{{ '启用悬浮伴侣' }}</span>
                <span class="agent-scene-toggle__desc">{{
                  '只在仪表盘显示；对话面板打开时自动收起'
                }}</span>
              </div>
            </label>

            <div class="settings-form-grid settings-form-grid--2 agent-form-block">
              <div>
                <label class="settings-form-label">
                  水平位置（{{ companionXPercent }}%）
                </label>
                <input aria-label="水平位置（百分比）"
                  v-model.number="companionXPercent"
                  class="agent-range"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :disabled="agentDraft.companion?.enabled === false"
                />
                <p class="agent-band-hint">0% 贴左、100% 贴右</p>
              </div>
              <div>
                <label class="settings-form-label">
                  垂直位置（{{ companionYPercent }}%）
                </label>
                <input aria-label="垂直位置（百分比）"
                  v-model.number="companionYPercent"
                  class="agent-range"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :disabled="agentDraft.companion?.enabled === false"
                />
                <p class="agent-band-hint">0% 贴顶、100% 贴底</p>
              </div>
            </div>

            <div class="agent-companion-position-actions">
              <p class="agent-band-hint">
                {{
                  companionPositionCustomized
                    ? '当前为自定义摆放位置；在仪表盘上按住图标拖动可继续调整。'
                    : '也可以直接在仪表盘上按住图标拖到任意位置，松手自动保存。'
                }}
              </p>
              <button
                type="button"
                class="settings-btn-ghost wk-shrink-0"
                :disabled="
                  agentDraft.companion?.enabled === false || !companionPositionCustomized
                "
                @click="$emit('reset-position')"
              >
                恢复默认停靠
              </button>
            </div>
          </div>

          <aside class="agent-workbench__rail">
            <div
              class="agent-rail-card agent-dock-preview"
              :class="{ 'agent-dock-preview--off': agentDraft.companion?.enabled === false }"
              aria-hidden="true"
            >
              <header class="agent-dock-preview__head">
                <span class="agent-rail-card__eyebrow">位置预览</span>
                <span class="agent-dock-preview__meta">
                  {{ companionXPercent }}% · {{ companionYPercent }}%
                </span>
              </header>
              <div class="agent-dock-preview__screen">
                <span class="agent-dock-preview__stage">仪表盘</span>
                <span
                  class="agent-dock-preview__avatar"
                  :style="{
                    '--dock-x': companionXPercent,
                    '--dock-y': companionYPercent,
                  }"
                >
                  <AgentMechaAvatar mode="sleep" :is-active="false" />
                </span>
              </div>
              <p class="agent-dock-preview__hint">
                {{
                  agentDraft.companion?.enabled === false
                    ? '已收起：仪表盘不会出现入口'
                    : companionPositionCustomized
                      ? '松手即保存；窗口缩放后按百分比保持相对位置'
                      : '默认停靠；也可以拖到画面任意位置'
                }}
              </p>
            </div>

            <div class="agent-rail-card">
              <p class="agent-rail-card__eyebrow">手势</p>
              <ul class="agent-rail-list">
                <li>短按：打开管家对话面板</li>
                <li>按住拖动：摆放位置，松手即保存</li>
                <li>按住不动约 0.35 秒：进入语音输入</li>
                <li>语音走「设置 → 语音」的识别引擎</li>
              </ul>
            </div>
          </aside>
        </div>
      </div>
    </SettingsCard>
  </section>
</template>

<script setup lang="ts">
import { Bot } from '@lucide/vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import CardIntro from '@/modules/settings/components/shell/CardIntro.vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'
import type { AgentConfig } from '@/modules/dashboard/model/layout-config'
import { AgentMechaAvatar } from '@/modules/agent/index'

const agentDraft = defineModel<AgentConfig>('agentDraft', { required: true })
const companionEnabled = defineModel<boolean>('companionEnabled', { required: true })
const companionXPercent = defineModel<number>('companionXPercent', { required: true })
const companionYPercent = defineModel<number>('companionYPercent', { required: true })

defineProps<{ companionPositionCustomized: boolean }>()

defineEmits<{ 'reset-position': [] }>()
</script>