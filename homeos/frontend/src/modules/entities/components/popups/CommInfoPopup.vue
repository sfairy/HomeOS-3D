<script setup lang="ts">
/** 通信账户信息弹窗：展示余额、月费、欠费及套餐配额（电信/联通）。 */
import AnchoredPopupShell from '@/modules/entities/components/popups/AnchoredPopupShell.vue'

import InfoHeader from '@/modules/entities/components/popups-comm-info/InfoHeader.vue'

import CommInfoBalance from '@/modules/entities/components/popups-comm-info/CommInfoBalance.vue'

import QuotaSection from '@/modules/entities/components/popups-comm-info/QuotaSection.vue'

import FlowBreakdown from '@/modules/entities/components/popups-comm-info/FlowBreakdown.vue'

import { useCommInfoPopup } from '@/modules/energy/composables/use-comm-info-popup'

import '@/modules/entities/styles/popups-comm-info-popup.css'

const props = defineProps({
  entityId: { type: String, default: '' },

  title: { type: String, default: '' },

  xPct: { type: [Number, String], default: 50 },

  yPct: { type: [Number, String], default: 50 },

  anchorX: { type: Number, default: null },

  anchorY: { type: Number, default: null },
})

defineEmits(['close'])

const {
  activeEntityId,

  commBrand,

  commBrandLabel,

  commBrandBadge,

  accountOptions,

  accountLabel,

  balance,

  monthlyFee,

  arrear,

  creditLimit,

  points,

  refreshTime,

  relLabel,

  relClass,

  quotaCards,

  flowBreakdown,
} = useCommInfoPopup(props)
</script>



<template>

  <AnchoredPopupShell

    :x-pct="xPct"

    :y-pct="yPct"

    :anchor-x="anchorX"

    :anchor-y="anchorY"

    :width="400"

    :height="flowBreakdown.length ? 440 : 360"

    :margin="16"

    class="comm-popup"

    :class="`comm-popup--${commBrand}`"

    inner-class="comm-popup__inner"

    close-class="comm-popup__close"

    @close="$emit('close')"

  >

    <InfoHeader

      v-model:active-entity-id="activeEntityId"

      :comm-brand="commBrand"

      :comm-brand-label="commBrandLabel"

      :comm-brand-badge="commBrandBadge"

      :account-options="accountOptions"

      :account-label="accountLabel"

    />

    <CommInfoBalance

      :balance="balance"

      :monthly-fee="monthlyFee"

      :arrear="arrear"

      :credit-limit="creditLimit"

      :points="points"

      :refresh-time="refreshTime"

      :rel-label="relLabel"

      :rel-class="relClass"

    />

    <QuotaSection :quota-cards="quotaCards" />

    <FlowBreakdown :rows="flowBreakdown" />

  </AnchoredPopupShell>

</template>

