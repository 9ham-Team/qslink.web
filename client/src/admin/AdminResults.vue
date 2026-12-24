<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { ApplicationContext } from '../contracts';
import { CONTEST_API, message } from './contracts';
import { formats, type Format } from '../contest/certificate';
import { useAdmin } from './use-admin';

const props = defineProps<{ platform: ApplicationContext }>();
const t = props.platform.t;
const api = useAdmin(props.platform);
const endpoint = CONTEST_API + '/results';
type Status = { count: number; published: boolean };
const status = ref<Status>(), error = ref(''), busy = ref(false), file = ref<File>();

async function update(upload?: File) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (upload && upload.size > 100_000) throw Error('请选择成绩 JSON 文件');
    status.value = upload
      ? await api.put<Status>(endpoint, JSON.parse(await upload.text()))
      : await api.get<Status>(endpoint);
  } catch (err) {
    if (api.live()) error.value = t(err instanceof SyntaxError ? '请选择成绩 JSON 文件' : message(err));
  } finally {
    if (api.live()) busy.value = false;
  }
}
type Missing = { rank: number; format: Format };
const archive = ref<File>(), missing = ref<Missing[]>(), uploading = ref(false), uploadError = ref('');
const certificates = CONTEST_API + '/certificates';
async function syncCertificates(zip?: File) {
  if (uploading.value) return;
  uploading.value = true;
  uploadError.value = '';
  try {
    const data = await api.get<{ missing: Missing[] }>(certificates);
    missing.value = data.missing;
    if (!zip || !missing.value.length) return;
    if (zip.size > 210 * 1024 * 1024) throw Error('请选择本届前十名奖状 ZIP 原包');
    const { default: JSZip } = await import('jszip');
    const files = (await JSZip.loadAsync(zip)).files;
    while (missing.value.length && api.live()) {
      const { rank, format } = missing.value[0];
      const folder = '/' + String(rank).padStart(2, '0') + '_';
      const matches = Object.values(files).filter(f =>
        f.name.includes(folder) && f.name.endsWith('_' + formats[format].suffix));
      if (matches.length !== 1) throw Error('请选择本届前十名奖状 ZIP 原包');
      const content = await matches[0].async('base64');
      await api.put(certificates, { rank, format, content });
      missing.value.shift();
    }
  } catch (err) {
    if (api.live()) uploadError.value = t(message(err));
  } finally {
    if (api.live()) uploading.value = false;
  }
}
onMounted(() => { void update(); void syncCertificates(); });
</script>

<template>
  <section class="a-contest-section">
    <h2>{{ t('成绩公示') }}</h2>
    <p class="muted">{{ t('北京时间 2026 年 12 月 25 日 00:00 开放公示。此后导入将立即公开。') }}</p>
    <p v-if="status?.count" role="status">
      {{ t('已导入 {n} 件作品', { n: status.count }) }} · {{ t(status.published ? '已公示' : '待公示') }}
    </p>
    <form v-else-if="status" class="a-announcement-actions" @submit.prevent="update(file)">
      <input type="file" accept=".json" :aria-label="t('请选择成绩 JSON 文件')" :disabled="busy"
        @change="file = ($event.target as HTMLInputElement).files?.[0]">
      <button class="btn btn-primary" :disabled="busy || !file">{{ t('导入成绩') }}</button>
    </form>
    <p v-if="missing" role="status">{{ t('电子奖状原件：已上传 {n} / 50', { n: 50 - missing.length }) }}</p>
    <form v-if="missing?.length" class="a-announcement-actions" @submit.prevent="syncCertificates(archive)">
      <input type="file" accept=".zip" :aria-label="t('请选择本届前十名奖状 ZIP 原包')" :disabled="uploading"
        @change="archive = ($event.target as HTMLInputElement).files?.[0]">
      <button class="btn btn-soft" :disabled="uploading || !archive">{{ t('导入奖状 ZIP') }}</button>
    </form>
    <p v-if="uploadError" class="a-hint-error" role="alert">{{ uploadError }}</p>
    <button v-if="!missing && uploadError" class="btn btn-soft" @click="syncCertificates()">{{ t('重新加载') }}</button>
    <p v-if="error" class="a-hint-error" role="alert">{{ error }}</p>
    <button v-if="!status && error" class="btn btn-soft" @click="update()">{{ t('重新加载') }}</button>
  </section>
</template>
