<script setup lang="ts">
import type { ReceiptStats, ServicesVue3 } from '../contracts';

defineProps<{ stats?: ReceiptStats; t: ServicesVue3['t'] }>();
</script>

<template>
  <span v-if="stats" class="f-receipt-stats" :title="t('仅统计新申请。对方确认收到你寄出的卡片后，你的被确认签收数增加。')">
    {{ t('被确认签收数 / 确认交换数') }} <b>{{ stats.received }} / {{ stats.confirmed }}</b>
  </span>
</template>

<style scoped>
.f-receipt-stats { color: var(--ink-2); font-size: 12px; line-height: 1.6; }
.f-receipt-stats b { color: var(--brand-deep); white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
