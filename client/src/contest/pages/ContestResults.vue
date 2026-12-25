<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import ResponsiveImage from '../../components/ResponsiveImage.vue';
import { useContestScopeVue3 } from '../../composables/use-contest-scope';
import { contestApiVue3, contestPathVue3, type ContestServicesVue3 } from '../contracts';
import { formats, type Format } from '../certificate';

interface Result {
  username: string; callSign: string; title: string; userRank: number; number: number; total: number;
  id: string; frontImage: string; workRank: number; best: boolean; mine: boolean;
  ai: number; judges: number; votes: number;
}
const props = defineProps<{ services: ContestServicesVue3 }>();
const t = props.services.t;
const board = ref<{ published: boolean; items: Result[] }>();
const users = ref(true), mine = ref(false), query = ref(''), error = ref(''), saving = ref(false);
const scope = useContestScopeVue3(props.services, () => { mine.value = false; void load(); });
const works = computed(() => board.value?.items || []);
const best = computed(() => works.value.filter(r => r.best).sort((a,b) => a.userRank - b.userRank || a.number - b.number));
const podium = computed(() => best.value.filter(r => r.userRank <= 3));
const own = computed(() => works.value.some(r => r.mine));
const winner = computed(() => best.value.find(r => r.mine && r.userRank <= 10));
const visible = computed(() => {
  const q = query.value.trim().toLowerCase().replace(/^#/, '');
  return (users.value ? best.value : works.value).filter(row =>
    (!mine.value || row.mine) && (!q || row.number === Number(q) ||
    [row.title, row.callSign, row.username].some(s => s.toLowerCase().includes(q))));
});
const metrics = [
  ['ai', 'AI 总分', 30], ['judges', '评委总分', 50], ['votes', '投票总分', 20], ['total', '综合评分', 100],
] as const;
const link = (row: Result) => contestPathVue3 + '/works/' + encodeURIComponent(row.id);
const number = (row: Result) => '#' + String(row.number).padStart(3, '0');
const author = (row: Result) => [row.callSign, row.username].filter((s,i,a) => s && a.indexOf(s) === i).join(' · ');

async function load() {
  const task = scope.renew();
  release();
  board.value = undefined; error.value = ''; saving.value = false;
  try {
    const data = await props.services.get<{ published: boolean; items: Result[] }>(contestApiVue3 + '/results', task.signal);
    if (scope.valid(task.id)) board.value = data;
  } catch (err) {
    if (scope.valid(task.id)) error.value = (err as Error).message || t('加载失败');
  }
}
const format = ref<Format>('a4');
let url = '';
function release() {
  if (url) URL.revokeObjectURL(url);
  url = '';
}
onBeforeUnmount(release);
async function download() {
  if (saving.value || !winner.value) return;
  const rank = String(winner.value.userRank).padStart(2, '0');
  const key = format.value;
  const task = scope.renew();
  saving.value = true;
  try {
    const blob = await props.services.certificate(key, formats[key].mime, task.signal);
    if (!scope.valid(task.id)) return;
    release();
    url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'QSLink-CUP-2026-' + rank + '-' + key + '.' + formats[key].ext;
    link.click();
  } catch (err) {
    if (scope.valid(task.id)) props.services.toast((err as Error).message || t('奖状下载失败，请刷新后重试'), 'error');
  } finally {
    if (scope.valid(task.id)) saving.value = false;
  }
}
void load();
</script>

<template>
  <div class="container g-results">
    <header>
      <div>
        <p class="eyebrow">QSL DESIGN CONTEST · 2026.12.25</p>
        <h1>{{ t('成绩公示') }}</h1>
        <a :href="contestPathVue3" data-link>{{ t('第一届QSLink杯QSL卡片设计大赛') }} ↗</a>
      </div>
      <div v-if="winner" class="tools">
        <select v-model="format" class="select" :aria-label="t('奖状格式')" :disabled="saving">
          <option v-for="(item, key) in formats" :key="key" :value="key">{{ t(item.label) }}</option>
        </select>
        <button class="btn btn-primary" :disabled="saving" @click="download">
          {{ saving ? t('下载中…') : t('下载电子奖状') }} ↓
        </button>
      </div>
    </header>
    <div v-if="error" class="g-error-panel" role="alert">
      <p>{{ error }}</p><button class="btn btn-soft" @click="load">{{ t('重新加载') }}</button>
    </div>
    <p v-else-if="!board" role="status">{{ t('加载中…') }}</p>
    <section v-else-if="!board.published" class="g-panel waiting">
      <img :src='"/assets/contest-trophy.webp"' alt="" width="135">
      <h2>{{ t('成绩尚未公示') }}</h2>
      <p>{{ t('公示日期：2026 年 12 月 25 日（北京时间）') }}</p>
      <button class="btn btn-soft" @click="load">{{ t('重新加载') }}</button>
    </section>
    <template v-else>
      <section v-if="podium.length" class="podium" :aria-label="t('前三名')">
        <a v-for="r in podium" :key="r.id" :href="link(r)" data-link :data-place="r.userRank">
          <div class="place">
            <span>{{ t(['', '冠军', '亚军', '季军'][r.userRank]) }}</span>
            <strong>{{ r.total.toFixed(2) }}</strong>
          </div>
          <div class="art"><ResponsiveImage :src="r.frontImage" :services="services" alt="" /></div>
          <div class="caption"><h2>{{ r.title }}</h2><p>{{ number(r) }} · {{ author(r) }}</p></div>
        </a>
      </section>

      <section class="board g-panel">
        <div class="tools">
          <div class="switch">
            <button :aria-pressed="users" @click="users = true">{{ t('用户榜') }} · {{ best.length }}</button>
            <button :aria-pressed="!users" @click="users = false">{{ t('作品榜') }} · {{ works.length }}</button>
          </div>
          <button v-if="own" class="btn btn-soft btn-sm" :aria-pressed="mine" @click="mine = !mine; users = false; query = ''">{{ t('只看我的') }}</button>
          <input v-model="query" type="search" class="input" :aria-label="t('搜索呼号、账号、作品名或编号')" :placeholder="t('搜索呼号、账号、作品名或编号')">
        </div>
        <p class="note">{{ t('用户榜只列每个账号的最高分作品，同分并列。前十名可登录获奖账号下载电子奖状。') }}</p>
        <div class="line labels" aria-hidden="true">
          <span>{{ t('用户排名') }}</span><span>{{ t('作品排名') }}</span><span>{{ t('参赛作品') }}</span>
          <span v-for="[key,label,max] in metrics" :key="key">{{ t(label) }} / {{ max }}</span>
        </div>
        <a v-for="r in visible" :key="r.id" :href="link(r)" data-link class="line entry" :class="{ own: r.mine }">
          <span :class="{ lead: users }"><small>{{ t('用户排名') }}</small>{{ r.userRank }}</span>
          <span :class="{ lead: !users }"><small>{{ t('作品排名') }}</small>{{ r.workRank }}</span>
          <span class="entry-title">
            <b>{{ r.title }}</b><span>{{ number(r) }} · {{ author(r) }}</span>
          </span>
          <span v-for="[key,label] in metrics" :key="key"><small>{{ t(label) }}</small>{{ r[key].toFixed(2) }}</span>
        </a>
        <div v-if="!visible.length" class="waiting" role="status">
          <p>{{ t('没有匹配的参赛作品') }}</p>
          <button v-if="users && query" class="btn btn-soft" @click="users = false">{{ t('在作品榜中搜索') }}</button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.g-results { padding-block: 46px 80px; font-variant-numeric: tabular-nums; }
header,.tools,.place,.switch { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
header,.place { justify-content:space-between; }
header { margin-bottom:26px; }
h1 { margin:4px 0; font-size:clamp(32px,4vw,48px); letter-spacing:-.04em; }
header a,.note,.caption p,.entry-title span { color:var(--ink-2); font-size:14px; }
.waiting { text-align:center; padding:40px 12px; }
.waiting p { margin:10px 0 18px; }
.podium { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:18px; margin-bottom:26px; }
[data-place] { border-radius:22px; padding:18px 22px; background:linear-gradient(150deg,var(--tint),white 82%); border:1px solid var(--edge); }
[data-place="1"] { --edge:#ecd28d; --tint:#fff1c9; --tone:#875311; }
[data-place="2"] { --edge:#c4d6e4; --tint:#e2effc; --tone:#405c78; }
[data-place="3"] { --edge:#f0c4a9; --tint:#ffe6d6; --tone:#88411d; }
.place { color:var(--tone); font-size:24px; font-weight:800; }
.place span { font-size:16px; border:1px solid var(--edge); background:#ffffffa8; padding:3px 14px; border-radius:30px; }
.art { height:clamp(120px,14vw,180px); margin:16px 0 18px; }
.art img { display:block; margin:auto; max-width:100%; width:100%; height:100%; object-fit:contain; filter:drop-shadow(0 5px 6px #1c38352b); }
.caption h2 { margin:0; font-size:19px; overflow-wrap:anywhere; }
.caption p { margin-top:3px; overflow-wrap:anywhere; }
.board { background:var(--surface-solid); padding:24px; }
.switch { background:#edf5f4; gap:4px; padding:4px; border-radius:14px; }
.switch button { padding:8px 14px; font-weight:700; border-radius:11px; color:var(--ink-2); cursor:pointer; }
.tools [aria-pressed=true] { color:white; background:#087765; }
.tools select { width:auto; max-width:100%; }
.tools input { width:min(100%,300px); margin-left:auto; }
.note { margin:14px 0 20px; line-height:1.7; }
.line { display:grid; grid-template-columns:1fr 1fr 3fr repeat(4,1.25fr); align-items:center; text-align:center; padding:14px 6px; gap:8px; overflow-wrap:anywhere; }
.line > :nth-child(3) { text-align:left; padding-left:12px; }
.labels { background:#f1f7f7; border-radius:10px; color:var(--ink-2); font-size:13px; }
.entry { border-bottom:1px solid var(--line); font-size:16px; }
.entry:hover,.entry.own { background:#effbf7; }
.entry-title b,.entry-title span { display:block; }
.entry-title span { font-size:12px; margin-top:4px; }
.entry > :last-child,.lead { color:#087765; font-size:19px; font-weight:800; }
@media(min-width:901px) {
  small { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
}
@media(max-width:900px) {
  .board { padding:16px; }
  .labels { display:none; }
  .entry { grid-template-columns:repeat(4,minmax(0,1fr)); padding:16px 0; gap:12px 4px; border-top:1px solid var(--line); border-bottom:none; }
  .entry .entry-title { grid-column:1/3; grid-row:1; padding:0; }
  small { display:block; font-size:12px; color:var(--ink-2); font-weight:400; }
}
@media(max-width:720px) {
  .g-results { padding-top:26px; }
  .podium { grid-template-columns:100%; gap:10px; }
  [data-place] { display:grid; grid-template-columns:34% 1fr; gap:5px 14px; padding:14px; border-radius:16px; }
  .place { font-size:20px; gap:5px; }
  .place span { font-size:13px; padding:2px 8px; }
  .art { grid-row:1/3; height:85px; margin:auto 0; min-width:0; }
  .caption h2 { font-size:16px; }
  .caption p { font-size:12px; }
  .tools input { width:100%; }
  .switch button { padding:8px; font-size:14px; }
  .note { font-size:13px; }
  .entry { font-size:14px; }
}
</style>
