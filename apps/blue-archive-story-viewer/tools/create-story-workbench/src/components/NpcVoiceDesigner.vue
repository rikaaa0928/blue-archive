<template>
  <section v-if="voices.length || loading" class="npc-voice-designer">
    <div class="section-title"><div><h3>NPC 音色设计</h3><small>音色分析沿用配音稿模型：{{ analysisModel || '配音稿默认模型' }}。Drama3 生成参考音。</small></div><button class="ghost small" :disabled="Boolean(working)" @click="load">刷新</button></div>
    <p class="muted">默认按原始角色名跨章节复用，包括学生 A、部員 A 等泛称。若不合适，可切换为本章节独立音色。修改共享方案会影响后续使用该音色的生成，已有配音不会自动重做。</p>
    <details v-if="voices[0]"><summary>统一日语参考稿（所有 NPC 相同，8–30 秒）</summary><p class="npc-script">{{ voices[0].referenceScript }}</p><small>局部情绪标签只用于生成；克隆时使用不带标签的准确转写。</small></details>
    <article v-for="voice in voices" :key="voice.stableKey" class="npc-voice-card">
      <div class="section-title"><div><b>{{ voice.characterName }}</b><small>{{ voice.sourceSpeaker }}</small></div><select :value="voice.scope" :disabled="Boolean(working) || busy" aria-label="NPC 音色复用范围" @change="act(voice, 'scope', { scope: ($event.target as HTMLSelectElement).value })"><option value="shared">同名角色共享</option><option value="story">本章节独立生成</option></select></div>
      <p v-if="voice.analysis" class="muted">{{ voice.analysis }}</p>
      <label>音色方案<textarea v-model="voice.draft" rows="3" maxlength="1500" :disabled="Boolean(working) || busy" placeholder="可用英文描述性别、年龄感、音高、音质、咬字和语速；也可先让 LLM 分析。" /></label>
      <label>音色调整建议（可选）<textarea v-model.trim="voice.guidance" rows="2" maxlength="1500" :disabled="Boolean(working) || busy" placeholder="例如：音高稍低、语速放慢，保留清晰的咬字。" /></label>
      <div class="npc-actions"><button class="ghost small" :disabled="Boolean(working) || busy" @click="act(voice, 'analyze')">{{ working === `${voice.stableKey}:analyze` ? '正在分析…' : voice.description ? '重新分析方案' : 'LLM 分析音色' }}</button><button class="ghost small" :disabled="Boolean(working) || busy || !voice.draft.trim()" @click="act(voice, 'save')">保存方案</button><button class="primary small" :disabled="Boolean(working) || busy" @click="generate(voice)">{{ working === `${voice.stableKey}:generate` ? '正在生成参考音…' : voice.audioReady ? '重新生成参考音' : '生成参考音' }}</button></div>
      <small v-if="voice.draft !== voice.description">方案有未保存修改。</small>
      <small v-else-if="voice.outdated">方案已更新，下面仍是上一版参考音；重新生成后应用新音色。</small>
      <div v-if="voice.audioUrl" class="npc-audition"><audio :key="voice.audioUrl" controls preload="none" :src="voice.audioUrl" :aria-label="`${voice.characterName} 完整参考音试听`" /><small>{{ Number(voice.reference.duration).toFixed(1) }} 秒 · {{ voice.scope === 'shared' ? '共享音色' : '章节独立音色' }}</small></div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
const props = defineProps<{ workspaceId: string; speakers: any[]; analysisModel?: string; busy?: boolean }>();
const emit = defineEmits(['error']);
const voices = ref<any[]>([]); const loading = ref(false); const working = ref('');
async function api(key = '', body?: any) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(props.workspaceId)}/production/npc-voices${key ? '/' + encodeURIComponent(key) : ''}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message || payload.error);
  return payload;
}
async function load() {
  if (working.value) return;
  const workspaceId = props.workspaceId;
  loading.value = true;
  try {
    const payload = await api();
    if (props.workspaceId === workspaceId) voices.value = payload.voices.map(voice => ({ ...voice, draft: voice.description, guidance: '' }));
  }
  catch (cause) { emit('error', cause); }
  finally { loading.value = false; }
}
async function perform(voice: any, action: string, extra: any = {}) {
  const result = (await api(voice.stableKey, {
    action,
    ...(action === 'analyze' ? { model: props.analysisModel, guidance: voice.guidance } : {}),
    ...(action === 'save' ? { description: voice.draft } : {}),
    ...extra,
  })).voice;
  Object.assign(voice, result, { draft: result.description });
}
async function act(voice: any, action: string, extra: any = {}) {
  working.value = `${voice.stableKey}:${action}`;
  try { await perform(voice, action, extra); }
  catch (cause) { emit('error', cause); }
  finally { working.value = ''; }
}
async function generate(voice: any) {
  working.value = `${voice.stableKey}:generate`;
  try {
    if (!voice.draft.trim()) await perform(voice, 'analyze');
    else if (voice.draft !== voice.description) await perform(voice, 'save');
    await perform(voice, 'generate');
  } catch (cause) { emit('error', cause); }
  finally { working.value = ''; }
}
watch([() => props.workspaceId, () => JSON.stringify(props.speakers.map(item => [
  item.stableKey, item.resolution, item.aliasTarget, item.available, item.reason,
]))], load, { immediate: true });
</script>

<style scoped>
.npc-voice-designer{margin-top:20px;padding:18px;border:1px solid var(--border,#344454);border-radius:12px}.npc-voice-card{margin-top:14px;padding:14px;background:rgba(128,150,170,.07);border-radius:8px}.npc-voice-card label{display:block;margin:10px 0}.npc-voice-card textarea{display:block;width:100%;box-sizing:border-box;margin-top:6px;resize:vertical}.npc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}.npc-audition{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin-top:12px}.npc-audition audio{max-width:100%}.npc-script{white-space:pre-wrap;line-height:1.8}.npc-voice-card small{display:block}.section-title{gap:12px;flex-wrap:wrap}
</style>
