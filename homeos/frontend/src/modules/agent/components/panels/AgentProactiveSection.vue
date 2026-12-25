<!-- 智能管家主动管家区段。 -->
<template>
  <section class="settings-hub-section">
    <SettingsCard static extra-class="agent-scene-voice-workspace">
      <CardIntro
        :icon="BellRing"
        icon-class="agent-icon--model"
        orb-class="agent-orb--model"
        eyebrow="主动管家"
        :description="'按周期巡检设备离线、能耗异常、离家未关门窗 / 未上锁与即将降雨，通过通知中心（含 WebPush / 企微）发送简报。默认关闭；只读取状态，不执行任何控制动作。'"
      >
        <template #actions>
          <button
            type="button"
            class="settings-btn-ghost wk-shrink-0"
            :disabled="proactiveRunning || pending > 0"
            :title="
              pending > 0
                ? '有未保存修改，请先保存配置再巡检'
                : '立刻跑一次巡检；免打扰 / 冷却中会跳过，不会强行推送'
            "
            @click="$emit('run')"
          >
            {{ proactiveRunning ? '巡检中…' : '立即巡检' }}
          </button>
        </template>
      </CardIntro>

      <p v-if="proactiveTip" class="agent-band-hint">{{ proactiveTip }}</p>

      <div class="agent-model-body">
        <div class="agent-split">
          <div class="agent-split__main">
            <SectionHead
              title="巡检与频控"
              eyebrow="通知"
              description="免打扰时段内不发送；同一设备 / 同一异常不会反复提醒"
              bordered
            />

            <label
              class="agent-scene-toggle"
              :class="{ 'agent-scene-toggle--on': proactive.enabled }"
            >
              <input v-model="proactive.enabled" type="checkbox" class="settings-checkbox" />
              <div>
                <span class="agent-scene-toggle__title">{{ '启用主动管家提醒' }}</span>
                <span class="agent-scene-toggle__desc">{{
                  '关闭时后台仍登记任务，但不会读取数据或推送通知'
                }}</span>
              </div>
            </label>

            <div class="settings-form-grid settings-form-grid--2 agent-form-block">
              <div>
                <label class="settings-form-label wk-mb-1.5">巡检周期（分钟）</label>
                <input aria-label="巡检周期（分钟）"
                  :value="Math.round(proactive.intervalSeconds / 60)"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="!proactive.enabled"
                  @input="emit('set-minutes', 'intervalSeconds', $event)"
                />
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">最小提醒间隔（分钟）</label>
                <input aria-label="最小提醒间隔（分钟）"
                  :value="Math.round(proactive.cooldownSeconds / 60)"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="!proactive.enabled"
                  @input="emit('set-minutes', 'cooldownSeconds', $event)"
                />
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">免打扰开始</label>
                <input aria-label="免打扰开始"
                  :value="quietTimeLabel('start')"
                  class="settings-field"
                  type="time"
                  :disabled="!proactive.enabled"
                  @input="emit('set-quiet-time', 'start', $event)"
                />
                <p class="agent-band-hint wk-mt-2">按家庭时区（系统设置 → 时区）判定</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">免打扰结束</label>
                <input aria-label="免打扰结束"
                  :value="quietTimeLabel('end')"
                  class="settings-field"
                  type="time"
                  :disabled="!proactive.enabled"
                  @input="emit('set-quiet-time', 'end', $event)"
                />
                <p class="agent-band-hint wk-mt-2">早于开始时间表示跨夜，如 23:30 → 07:00</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">用电异常倍数</label>
                <input aria-label="用电异常倍数"
                  :value="proactive.energyMultiplier"
                  class="settings-field"
                  type="number"
                  min="1"
                  step="0.1"
                  :disabled="!proactive.enabled"
                  @input="proactive.energyMultiplier = numberFromInput($event, proactive.energyMultiplier)"
                />
                <p class="agent-band-hint wk-mt-2">今日用电超过前几日均值的该倍数时提醒</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">提醒的最低用电量（kWh）</label>
                <input aria-label="提醒的最低用电量（kWh）"
                  :value="proactive.minEnergyKwh"
                  class="settings-field"
                  type="number"
                  min="0"
                  step="0.1"
                  :disabled="!proactive.enabled"
                  @input="proactive.minEnergyKwh = numberFromInput($event, proactive.minEnergyKwh)"
                />
                <p class="agent-band-hint wk-mt-2">低于该值时即使翻倍也不提醒，避免小基数误报</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">降雨提醒阈值（%）</label>
                <input aria-label="降雨提醒阈值（%）"
                  :value="Math.round(proactive.forecastPopThreshold * 100)"
                  class="settings-field"
                  type="number"
                  min="0"
                  max="100"
                  :disabled="!proactive.enabled"
                  @input="emit('set-percent', $event)"
                />
                <p class="agent-band-hint wk-mt-2">预报时段降水概率超过该值时提醒带伞</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">预报检查时段数</label>
                <input aria-label="预报检查时段数"
                  :value="proactive.forecastSlots"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="12"
                  :disabled="!proactive.enabled"
                  @input="proactive.forecastSlots = numberFromInput($event, proactive.forecastSlots)"
                />
                <p class="agent-band-hint wk-mt-2">每个时段约 3 小时；4 个时段即未来 12 小时</p>
              </div>
            </div>

          </div>

          <div class="agent-split__side">
            <SectionHead
              title="无人空转看门狗"
              eyebrow="节能"
              description="房间持续无人、设备却一直开着时提醒；默认只提醒不动设备"
              bordered
              class="agent-section-gap"
            />

            <label
              class="agent-scene-toggle"
              :class="{ 'agent-scene-toggle--on': proactive.watchdogEnabled }"
            >
              <input v-model="proactive.watchdogEnabled" type="checkbox" class="settings-checkbox" />
              <div>
                <span class="agent-scene-toggle__title">{{ '启用无人空转巡检' }}</span>
                <span class="agent-scene-toggle__desc">{{
                  '优先用毫米波人体存在判断房间是否有人；没有人体存在传感器时回退到运动传感器'
                }}</span>
              </div>
            </label>

            <div class="settings-form-grid settings-form-grid--2 agent-form-block">
              <div>
                <label class="settings-form-label wk-mb-1.5">无人多少分钟后算离开</label>
                <input aria-label="无人多少分钟后算离开"
                  :value="proactive.motionIdleMinutes"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="!proactive.watchdogEnabled"
                  @input="proactive.motionIdleMinutes = numberFromInput($event, proactive.motionIdleMinutes)"
                />
                <p class="agent-band-hint wk-mt-2">太短会误判（人坐着不动也会没触发）</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">设备空转阈值（分钟）</label>
                <input aria-label="设备空转阈值（分钟）"
                  :value="proactive.idleDeviceMinutes"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="!proactive.watchdogEnabled"
                  @input="proactive.idleDeviceMinutes = numberFromInput($event, proactive.idleDeviceMinutes)"
                />
                <p class="agent-band-hint wk-mt-2">灯 / 风扇 / 空调开启超过该时长视为浪费</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">开关类常开阈值（分钟）</label>
                <input aria-label="开关类常开阈值（分钟）"
                  :value="proactive.idleSwitchMinutes"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="!proactive.watchdogEnabled"
                  @input="proactive.idleSwitchMinutes = numberFromInput($event, proactive.idleSwitchMinutes)"
                />
                <p class="agent-band-hint wk-mt-2">开关类不像灯那样显眼，阈值建议更长</p>
              </div>
              <div>
                <label class="settings-form-label wk-mb-1.5">单次最多自动关停</label>
                <input aria-label="单次最多自动关停"
                  :value="proactive.maxAutoCloseDevices"
                  class="settings-field"
                  type="number"
                  min="1"
                  max="20"
                  :disabled="!proactive.watchdogEnabled || !proactive.autoCloseEnabled"
                  @input="proactive.maxAutoCloseDevices = numberFromInput($event, proactive.maxAutoCloseDevices)"
                />
                <p class="agent-band-hint wk-mt-2">只关低危设备域，门锁 / 安防 / 燃气 / 窗帘永不自动操作</p>
              </div>
            </div>

            <label
              class="agent-scene-toggle"
              :class="{ 'agent-scene-toggle--on': proactive.autoCloseEnabled }"
            >
              <input
                v-model="proactive.autoCloseEnabled"
                type="checkbox"
                class="settings-checkbox"
                :disabled="!proactive.watchdogEnabled"
              />
              <div>
                <span class="agent-scene-toggle__title">{{ '命中家规时自动关停' }}</span>
                <span class="agent-scene-toggle__desc">{{
                  '还需在「家规」里勾选该规则自动关停；默认关闭，只发送提醒'
                }}</span>
              </div>
            </label>
          </div>
        </div>
      </div>
    </SettingsCard>
  </section>
</template>

<script setup lang="ts">
import { BellRing } from '@lucide/vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import CardIntro from '@/core/ui/shell/CardIntro.vue'
import SectionHead from '@/core/ui/shared-layout/SectionHead.vue'
import type { AgentProactiveConfig } from '@/modules/layout/layout-config'

const proactive = defineModel<AgentProactiveConfig>('proactive', {
  required: true,
  default: () => ({}) as AgentProactiveConfig,
})

defineProps<{
  proactiveRunning: boolean
  pending: number
  proactiveTip: string
  quietTimeLabel: (kind: 'start' | 'end') => string
}>()

const emit = defineEmits<{
  'set-minutes': [field: 'intervalSeconds' | 'cooldownSeconds', event: Event]
  'set-percent': [event: Event]
  'set-quiet-time': [kind: 'start' | 'end', event: Event]
  run: []
}>()

function numberFromInput(event: Event, fallback: number): number {
  const raw = (event.target as HTMLInputElement).value.trim()
  if (!raw) return fallback
  const next = Number(raw)
  return Number.isFinite(next) ? next : fallback
}
</script>