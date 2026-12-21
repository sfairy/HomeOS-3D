<template>
  <div :class="`${prefix}-expand`">
    <div :class="`${prefix}-expand-tabs`" role="tablist" aria-label="用量统计视图">
      <button type="button" role="tab" :aria-selected="expTab === 'day'"
        :class="[`${prefix}-expand-tab`, expTab === 'day' && `${prefix}-expand-tab--active`]"
        @click.stop="$emit('switchTab', 'day')"
      >
        {{ '日' }}
      </button>
      <button type="button" role="tab" :aria-selected="expTab === 'month'"
        :class="[`${prefix}-expand-tab`, expTab === 'month' && `${prefix}-expand-tab--active`]"
        @click.stop="$emit('switchTab', 'month')"
      >
        {{ '月' }}
      </button>
      <button type="button" role="tab" :aria-selected="expTab === 'year'"
        :class="[`${prefix}-expand-tab`, expTab === 'year' && `${prefix}-expand-tab--active`]"
        @click.stop="$emit('switchTab', 'year')"
      >
        {{ '年' }}
      </button>
      <button type="button" role="tab" :aria-selected="expTab === 'calendar'"
        :class="[`${prefix}-expand-tab`, expTab === 'calendar' && `${prefix}-expand-tab--active`]"
        @click.stop="$emit('switchTab', 'calendar')"
      >
        {{ '日历' }}
      </button>
      <button
        type="button"
        :class="`${prefix}-expand-close`"
        :aria-label="'关闭'"
        @click.stop="$emit('closeExpand')"
      >
        <X class="w-3 h-3" />
      </button>
    </div>

    <div v-if="expTab !== 'calendar'" :class="`${prefix}-expand-summary`">
      <span>{{ summaryLabel }} </span>
      <span class="green">{{ sumUsage }}</span>
      <span :class="`${prefix}-sum-u`"> {{ unitLabel }}</span>
      <span :class="`${prefix}-sum-sep`">|</span>
      <span class="yellow">{{ sumCost }}</span>
      <span :class="`${prefix}-sum-u`"> {{ '元' }}</span>
    </div>

    <div v-if="expTab === 'day'" :ref="setDayChartRef" :class="`${prefix}-chart-container`" />
    <!-- 分回路排行只在日视图展示一次：周/月/年视图已经在对比总量，再列一遍回路会挤掉图表 -->
    <CircuitUsageSection v-if="expTab === 'day'" range="M" />
    <div v-if="expTab === 'month'" :ref="setMonthChartRef" :class="`${prefix}-chart-container`" />
    <div v-if="expTab === 'year'" :ref="setYearChartRef" :class="`${prefix}-chart-container`" />

    <div v-if="expTab === 'calendar'" :class="`${prefix}-calendar`">
      <div :class="`${prefix}-calendar-header`">
        <button type="button" :class="`${prefix}-cal-nav`" aria-label="上个月" title="上个月"
          @click.stop="$emit('calPrev')">&lt;</button>
        <span :class="`${prefix}-cal-title`">{{ `${calYear}年${calMonth}月` }}</span>
        <button type="button" :class="`${prefix}-cal-nav`" aria-label="下个月" title="下个月"
          @click.stop="$emit('calNext')">&gt;</button>
        <button type="button" :class="`${prefix}-cal-today`" @click.stop="$emit('calToday')">{{ '本月' }}</button>
      </div>
      <div :class="`${prefix}-cal-grid`">
        <div :class="`${prefix}-cal-dow`" v-for="d in calDayNames" :key="d">{{ d }}</div>
        <div
          v-for="(cell, idx) in calCells"
          :key="idx"
          :class="[`${prefix}-cal-cell`, cell.cls]"
          :role="cell._data ? 'button' : undefined"
          :tabindex="cell._data ? 0 : undefined"
          :aria-label="cell._data ? `${cell.day} 日用量 ${cell._usage} ${cell._cost}` : undefined"
          @click.stop="cell._data && $emit('openDayTab', cell)"
          @keydown.enter.prevent="cell._data && $emit('openDayTab', cell)"
          @keydown.space.prevent="cell._data && $emit('openDayTab', cell)"
        >
          <span :class="`${prefix}-cal-date`">{{ cell.day }}</span>
          <span v-if="cell._data" :class="`${prefix}-cal-val`">{{ cell._usage }}</span>
          <span v-if="cell._data" :class="`${prefix}-cal-cost`">{{ cell._cost }}</span>
        </div>
      </div>
      <div :class="`${prefix}-cal-stats`">
        <span
          >{{ '月用量:' }} <b class="green">{{ calMonthUsage }}</b
          >{{ unitLabel }}</span
        >
        <span
          >{{ '月费用:' }} <b class="yellow">{{ calMonthCost }}</b
          >{{ '元' }}</span
        >
      </div>
    </div>

    <div v-if="expTab !== 'calendar'" :class="`${prefix}-list`">
      <div :class="`${prefix}-list-hd`">
        <span>{{ '日期' }}</span>
        <span>{{ `用量(${unitLabel})` }}</span>
        <span>{{ '费用(元)' }}</span>
      </div>
      <div :class="`${prefix}-list-body`">
        <div
          v-for="(d, i) in curList"
          :key="d._time ?? i"
          :class="[
            `${prefix}-list-row`,
            { [`${prefix}-list-row--max`]: d._isMax, [`${prefix}-list-row--min`]: d._isMin },
          ]"
        >
          <span :class="`${prefix}-list-day`">{{ d._label || d._time || '--' }}</span>
          <span :class="`${prefix}-list-val green`">{{ d._usage || '--' }}</span>
          <span :class="`${prefix}-list-val yellow`">{{ d._cost || '--' }}</span>
        </div>
        <div v-if="!curList.length" :class="`${prefix}-list-empty`">{{ '暂无数据' }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
/** 仪表弹窗展开视图：按日/月/年 Tab 切换用量与费用图表。 */
import { X } from '@lucide/vue'
import CircuitUsageSection from '@/modules/entities/components/popups/CircuitUsageSection.vue'
defineProps({
  prefix: { type: String, required: true },
  expTab: { type: String, default: 'day' },
  summaryLabel: { type: String, default: '' },
  sumUsage: { type: [String, Number], default: '--' },
  sumCost: { type: [String, Number], default: '--' },
  unitLabel: { type: String, default: '' },
  curList: { type: Array, default: () => [] },
  calYear: { type: Number, default: 0 },
  calMonth: { type: Number, default: 0 },
  calDayNames: { type: Array, default: () => [] },
  calCells: { type: Array, default: () => [] },
  calMonthUsage: { type: [String, Number], default: '--' },
  calMonthCost: { type: [String, Number], default: '--' },
  setDayChartRef: { type: Function, default: null },
  setMonthChartRef: { type: Function, default: null },
  setYearChartRef: { type: Function, default: null },
})

defineEmits(['switchTab', 'closeExpand', 'calPrev', 'calNext', 'calToday', 'openDayTab'])
</script>
