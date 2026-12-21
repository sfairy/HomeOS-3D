<script setup lang="ts">
/** 事件日志视图：数据分析 + 事件流双栏布局，展示 HA 实体状态变化时间线。 */
import EventsViewAnalytics from '../components/ViewAnalytics.vue'
import EventsViewHero from '../components/ViewHero.vue'
import EventsViewStream from '../components/ViewStream.vue'
import EventsViewToolbar from '../components/ViewToolbar.vue'
import { useEventsView } from '../composables/use-events-view'
import '@/core/styles/ui-list-page-dual-pane.css'
import '@/modules/events/styles/premium.css'

const {
  hours,
  entityFilter,
  domainFilter,
  page,
  events,
  total,
  totalPages,
  stats,
  loading,
  clearing,
  error,
  entitySelectOptions,
  entityOptionsLoading,
  hourOptions,
  domainFilterOptions,
  domainStatsPreview,
  topEntitiesPreview,
  pageHint,
  summaryMetrics,
  resultSummary,
  formatHourOption,
  formatCount,
  entityDisplayName,
  hasFriendlyName,
  reload,
  goPage,
  onEntitySelectOpen,
  onEntitySelectSearch,
  onEntitySelect,
  filterByEntity,
  filterByDomain,
  onDomainFilterChange,
  clearAllFilters,
  clearAllRecords,
} = useEventsView()
</script>

<template>
  <div
    class="list-page events-view"
  >
    <EventsViewHero
      :page-hint="pageHint"
      :stats="stats"
      :summary-metrics="summaryMetrics"
      :loading="loading"
      @reload="reload"
    />

    <div class="events-view__toolbar">
      <EventsViewToolbar
        :hours="hours"
        :hour-options="hourOptions"
        :entity-filter="entityFilter"
        :domain-filter="domainFilter"
        :domain-filter-options="domainFilterOptions"
        :domain-stats-preview="domainStatsPreview"
        :top-entities-preview="topEntitiesPreview"
        :entity-select-options="entitySelectOptions"
        :entity-options-loading="entityOptionsLoading"
        :loading="loading"
        :format-hour-option="formatHourOption"
        :format-count="formatCount"
        :entity-display-name="entityDisplayName"
        @update:hours="hours = $event"
        @update:domain-filter="onDomainFilterChange"
        @reload="reload"
        @entity-select-open="onEntitySelectOpen"
        @entity-select-search="onEntitySelectSearch"
        @entity-select="onEntitySelect"
        @filter-by-entity="filterByEntity"
      />
    </div>

    <section class="events-view__content" v-scroll-region="'事件分析区'">
      <div class="events-view__layout">
        <section class="events-view__analytics">
          <EventsViewAnalytics
            :stats="stats"
            :hours="hours"
            :entity-filter="entityFilter"
            :domain-filter="domainFilter"
            :entity-display-name="entityDisplayName"
            :format-count="formatCount"
            @filter-by-domain="filterByDomain"
            @filter-by-entity="filterByEntity"
          />
        </section>

        <EventsViewStream
          :loading="loading"
          :clearing="clearing"
          :error="error"
          :events="events"
          :entity-filter="entityFilter"
          :domain-filter="domainFilter"
          :result-summary="resultSummary"
          :page="page"
          :total-pages="totalPages"
          :total="total"
          :entity-display-name="entityDisplayName"
          :has-friendly-name="hasFriendlyName"
          :format-count="formatCount"
          @clear-all="clearAllRecords"
          @retry="reload"
          @clear-filter="clearAllFilters"
          @go-page="goPage"
        />
      </div>
    </section>
  </div>
</template>
