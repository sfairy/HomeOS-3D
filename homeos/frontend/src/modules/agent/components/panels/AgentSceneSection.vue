<!-- 智能管家场景语音白名单区段。 -->
<template>
  <section class="settings-hub-section">
    <SettingsCard static extra-class="agent-scene-voice-workspace">
      <CardIntro
        :icon="ShieldAlert"
        icon-class="agent-icon--model"
        orb-class="agent-orb--model"
        eyebrow="安全"
        title="场景语音控制"
        :description="'Home Assistant 的场景 / 脚本内部动作无法静态审计，默认一律拒绝语音触发；仅在此显式放行。'"
      />

      <div class="agent-model-body">
        <div class="agent-workbench">
          <div class="agent-workbench__main">
            <SectionHead
              title="语音可执行清单"
              eyebrow="放行范围"
              description="未勾选的场景 / 脚本仍会被拦截，语音触发时直接拒绝并提示"
              bordered
            />

            <label
              class="agent-scene-toggle"
              :class="{ 'agent-scene-toggle--on': sceneVoiceEnabled }"
            >
              <input v-model="sceneVoiceEnabled" type="checkbox" class="settings-checkbox" />
              <div>
                <span class="agent-scene-toggle__title">{{ '启用场景语音控制' }}</span>
                <span class="agent-scene-toggle__desc">{{
                  '关闭时所有场景 / 脚本均不可通过语音或管家触发'
                }}</span>
              </div>
            </label>

            <div class="agent-field-block agent-form-block">
              <label class="settings-form-label">允许语音触发的场景 / 脚本</label>
              <EntityMultiSelect
                v-model="sceneVoiceAllow"
                :allowed-domains="['scene', 'script']"
                :placeholder="sceneVoiceEnabled ? '搜索并勾选场景或脚本…' : '请先启用左侧开关'"
                :max-selection="50"
              />
              <p class="agent-band-hint">清单内走快路径直接执行（约 300ms），二次指令走缓存更快。</p>
            </div>
          </div>

          <aside class="agent-workbench__rail">
            <div class="agent-rail-card">
              <header class="agent-rail-card__head">
                <span class="agent-rail-card__icon agent-rail-card__icon--warn">
                  <ShieldAlert />
                </span>
                <span class="agent-rail-card__eyebrow">为什么默认全禁</span>
              </header>
              <p class="agent-rail-text">
                scene.* / script.* 内部可能包含撤防、开阀、开门等危险联动，无法静态审计，因此只有清单内的才会放行。
              </p>
            </div>

            <div class="agent-rail-card">
              <p class="agent-rail-card__eyebrow">当前清单</p>
              <p class="agent-rail-metric">
                {{ sceneVoiceAllowCount }}<span>个场景 / 脚本</span>
              </p>
              <p class="agent-rail-text">
                {{
                  sceneVoiceEnabled
                    ? '已启用；清单外的触发会被直接拒绝并提示。'
                    : '总开关关闭中；即使清单里有条目也不会执行。'
                }}
              </p>
            </div>
          </aside>
        </div>
      </div>
    </SettingsCard>
  </section>
</template>

<script setup lang="ts">
import { ShieldAlert } from '@lucide/vue'
import EntityMultiSelect from '@/modules/entities/components/entity-multi-select/EntityMultiSelect.vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import CardIntro from '@/modules/settings/components/shell/CardIntro.vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'

const sceneVoiceEnabled = defineModel<boolean>('sceneVoiceEnabled', { required: true })
const sceneVoiceAllow = defineModel<string[]>('sceneVoiceAllow', { required: true })

defineProps<{ sceneVoiceAllowCount: number }>()
</script>