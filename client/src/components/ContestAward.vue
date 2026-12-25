<script setup lang="ts">
import type { ServicesVue3 } from '../contracts';
defineProps<{ rank: 1 | 2 | 3; t: ServicesVue3['t'] }>();
</script>

<template>
  <span class="g-award" :data-rank="rank">
    <svg width="22" height="27" viewBox="0 0 24 30" fill="none" aria-hidden="true">
      <path d="M7 17 4 28l8-4 8 4-3-11" fill="currentColor" opacity=".26"/>
      <path d="M7 17 4 28l8-4 8 4-3-11" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
      <circle cx="12" cy="11" r="9" fill="white" stroke="currentColor" stroke-width="2"/>
      <path d="m12 5 1.8 3.8 4.2.6-3 3 .7 4.1-3.7-2-3.7 2 .7-4.1-3-3 4.2-.6Z" fill="currentColor"/>
    </svg>
    <span>{{ t('第一届QSLink杯QSL卡片设计大赛') }}<b>{{ t(['', '冠军', '亚军', '季军'][rank]) }}</b></span>
  </span>
</template>

<style scoped>
.g-award { display: inline-flex; align-items: center; gap: 7px; width: fit-content; max-width: 100%; box-sizing: border-box; margin: 5px 0; padding: 6px 10px; border: 1px solid var(--edge); border-radius: 10px; background: linear-gradient(115deg,#fff,var(--tint)); color: var(--tone); font: 600 12px/1.55 var(--font-sans); text-align: left; white-space: normal; text-wrap: balance; overflow-wrap: anywhere; }
.g-award[data-rank="1"] { --tone: #8b5305; --edge: #e9cb82; --tint: #fff1c4; }
.g-award[data-rank="2"] { --tone: #415a76; --edge: #b8cbdc; --tint: #e2edf8; }
.g-award[data-rank="3"] { --tone: #8f4625; --edge: #e2b495; --tint: #ffe4d2; }
.g-award svg { flex: none; }
.g-award b { margin-inline-start: .55em; font-size: 1.1em; font-weight: 850; }
</style>
