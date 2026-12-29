<script setup lang="ts">
import { computed } from 'vue';
import type { ServicesVue3 } from '../contracts';
const props = defineProps<{ rank?: 1 | 2 | 3; t: ServicesVue3['t']; variant?: 'default' | 'explore' }>();
const place = computed(() => props.rank ? props.t(['', '冠军', '亚军', '季军'][props.rank]) : '');
const label = computed(() => props.t('第一届QSLink杯QSL卡片设计大赛') + ' · ' + place.value);
const frameless = computed(() => props.variant === 'explore' && (props.rank === 1 || props.rank === 3));
</script>

<template>
  <span v-if="rank" class="g-award" :class="{ 'g-award--frameless': frameless }" :data-rank="rank" role="img" :title="label" :aria-label="label">
    <svg width="15" height="18" viewBox="0 0 18 22" aria-hidden="true">
      <path d="M3 1h5l4 8H7zM15 1h-5L6 9h5z" fill="currentColor" opacity=".75" />
      <circle cx="9" cy="13" r="7.5" fill="var(--medal)" stroke="currentColor" />
      <text x="9" y="17" text-anchor="middle" font-size="11" font-weight="800" fill="currentColor">{{ rank }}</text>
    </svg>
    <span class="g-award__label">
      <span>{{ t('第一届QSLink杯') }}</span>
      <span>{{ t('QSL卡片设计大赛') }}<strong> · {{ place }}</strong></span>
    </span>
  </span>
</template>

<style scoped>
.g-award {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  align-self: center;
  flex: none;
  gap: 4px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--medal) 45%, white);
  font: 600 11px/1.2 var(--font-sans);
  letter-spacing: normal;
  text-align: left;
  white-space: normal;
}
.g-award[data-rank="1"] { color: #8b5305; --medal: #ffe190; }
.g-award[data-rank="2"] { color: #415a76; --medal: #dfebf6; }
.g-award[data-rank="3"] { color: #8f4625; --medal: #ffcba7; }
.g-award--frameless { background: transparent; }
.g-award svg { flex: none; }
.g-award__label { display: flex; flex-wrap: wrap; column-gap: 3px; }
.g-award__label strong { font-weight: 800; white-space: nowrap; }
@container (max-width: 410px) {
  .g-award { font-size: 10.5px; }
  .g-award__label { flex-direction: column; }
}
</style>
