<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <section class="series-dialog">
      <div class="stage-heading">
        <div><p class="eyebrow">SERIES BATCH</p><h2>{{ isMain ? '主线批处理' : '活动系列批处理' }}</h2></div>
        <button class="ghost" @click="emit('close')">关闭</button>
      </div>
      <p class="stage-description">按剧情顺序完成共享准备。默认一键采用 LLM 结果、把待确认身份设为 NPC、保留已有默认分支并只为未选择页面补第一个选项，一直执行到录制与完整性验收结束；也可以只推进到人工审核。</p>

      <div class="batch-source-settings">
        <label>默认数据源
          <select v-model="defaultSourceMode" :disabled="loadingDefaults || savingDefaults" aria-label="默认数据源">
            <option value="global">国际服</option><option value="jp">日服</option>
          </select>
        </label>
        <button class="ghost small" :disabled="loadingDefaults || savingDefaults" @click="saveDefaults">{{ savingDefaults ? '保存中…' : '保存默认数据源' }}</button>
        <small>当前已保存：{{ sourceLabel(savedDefaultSourceMode) }}。没有前序选择时使用；服务端保存，主线和活动批次共用。</small>
      </div>

      <form class="series-search" @submit.prevent="resolveSeries">
        <label>{{ isMain ? 'all 或 StoryId 数字前缀' : '活动 ID、任一 GroupId 或活动名称' }}
          <input v-model.trim="query" :placeholder="isMain ? '例如 all、31 或 31010' : '例如 803 或 10002005'" required />
        </label>
        <button class="primary" :disabled="loading">{{ loading ? '正在读取…' : '获取完整系列' }}</button>
      </form>

      <div v-if="error" class="notice error"><b>操作失败</b><span>{{ error }}</span><button @click="error=''">×</button></div>

      <template v-if="series">
        <div class="series-summary">
          <div><small>{{ isMain ? '主线范围' : '活动' }} {{ series.id }}</small><h3>{{ text(series.title) }}</h3></div>
          <b>{{ series.chapters.length }} 章</b>
        </div>
        <div class="batch-selection">
          <label><input v-model="selectionMode" type="radio" value="first" /> 前
            <input v-model.number="firstCount" class="count-input" type="number" min="1" :max="series.chapters.length" /> 章
          </label>
          <label><input v-model="selectionMode" type="radio" value="all" /> 全部章节</label>
          <label><input v-model="selectionMode" type="radio" value="custom" /> 自选章节</label>
          <span>将处理 {{ selectedChapters.length }} 章</span>
          <button class="ghost" :disabled="!selectedChapters.length || running || creatingVersions" @click="createVersions">
            {{ creatingVersions ? '正在新增…' : '批量新增版本' }}
          </button>
          <button class="primary" :disabled="!selectedChapters.length || running" @click="startBatch('complete')">一键完成（默认选择）</button>
          <button class="ghost" :disabled="!selectedChapters.length || running" @click="startBatch('review')">一键推进到人工审核</button>
        </div>
        <label class="batch-model-config">未开始章节数据源
          <select v-model="sourceMode" aria-label="批次未开始章节数据源">
            <option value="inherit">沿用前面已选数据源</option><option value="jp">日服</option><option value="global">国际服</option>
          </select>
          <small>沿用剧情顺序上最近一次明确选择；没有前序选择时使用上方默认数据源。可在各章节单独指定。</small>
        </label>
        <label class="batch-model-config">简中字幕模型
          <input v-model.trim="cnModel" placeholder="gemini-4-argon" @change="rememberModels" />
          <small>用于两轮简中字幕校对。</small>
        </label>
        <label class="batch-model-config">语音情感模型
          <input v-model.trim="voiceModel" placeholder="gemini-3.7-flash" @change="rememberModels" />
          <small>用于日语配音稿的情感标注。</small>
        </label>
        <div class="batch-model-config"><div class="tts-provider-selection"><b>生成配音</b><label><input v-model="ttsProviders" type="checkbox" value="zerotts" /> ZeroTTS</label><label><input v-model="ttsProviders" type="checkbox" value="gufo" /> GUFO</label><small>双选时 TTS 与上传并发，录制串行输出两份</small></div>
          <template v-if="ttsProviders.includes('gufo')">
            <label>GUFO API 地址<input v-model.trim="gufoUrl" placeholder="http://192.168.0.121:8080/v1" /></label>
            <label>GUFO 模型<input v-model.trim="gufoModel" placeholder="fish-drama-3" /></label>
          </template>
</div>
        <div class="series-chapters">
          <div
            v-for="chapter in series.chapters"
            :key="chapter.storyId"
            :class="['series-chapter', { selected: selectedIds.has(chapter.storyId) }]"
          >
            <input type="checkbox" :checked="selectedIds.has(chapter.storyId)" @change="toggleChapter(chapter.storyId)" />
            <b>{{ String(chapter.order).padStart(2, '0') }}</b>
            <div><strong>{{ text(chapter.title) }}</strong><small>{{ chapter.storyId }}<template v-if="chapter.sourceGroupIds?.length > 1"> · 合并 {{ chapter.sourceGroupIds.join(' + ') }}</template></small></div>
            <span :class="['badge', chapter.progress.code]">{{ chapter.progress.label }}</span>
            <label class="chapter-source">数据源
              <select v-if="!chapter.source?.prepared" :aria-label="`${chapter.storyId} 数据源`" :value="chapterSourceModes[chapter.storyId] || 'follow'" @change="chapterSourceModes[chapter.storyId] = $event.target.value">
                <option value="follow">沿用批次设置</option><option value="inherit">沿用前面已选数据源</option><option value="jp">日服</option><option value="global">国际服</option>
              </select>
              <small v-else>已确定：{{ sourceLabel(chapter.source.sourceMode) }}</small>
            </label>
          </div>
        </div>
      </template>

      <section v-if="currentBatch" class="batch-progress">
        <div class="section-title">
          <div><h3>批次进度</h3><small>第 {{ currentBatch.runCount }} 次推进 · {{ batchMode(currentBatch.mode) }} · {{ batchStatus(currentBatch.status) }}</small></div>
          <div class="batch-resume-actions">
            <button v-if="currentBatch.canStop" class="ghost small task-stop" @click="emit('stop', currentBatch)">强制停止</button>
            <span v-else-if="currentBatch.stopping" class="badge running">正在停止</span>
            <button class="primary" :disabled="running" @click="resumeBatch('complete')">继续完成到录制结束</button>
            <button class="ghost" :disabled="running" @click="resumeBatch('review')">再次推进到下一人工节点</button>
          </div>
        </div>
        <div class="batch-source-settings">
          <label>未开始章节默认数据源 <select v-model="batchSourceMode" aria-label="现有批次未开始章节数据源"><option value="inherit">沿用前面已选数据源</option><option value="jp">日服</option><option value="global">国际服</option></select></label>
          <button class="ghost small" :disabled="savingSources" @click="saveBatchSources">{{ savingSources ? '保存中…' : '保存未开始章节设置' }}</button>
          <small>运行中也可保存，下一章开始前读取。沿用时优先取最近明确选择，无前序时使用默认数据源。</small>
        </div>
        <div class="batch-items">
          <article v-for="item in currentBatch.items" :key="item.storyId">
            <b>{{ String(item.order).padStart(2, '0') }}</b>
            <div><strong>{{ text(item.title) }}</strong><small>{{ item.storyId }}<template v-if="item.lastAction"> · 最近执行 {{ item.lastAction }}</template></small></div>
            <span :class="['batch-item-state', item.status]">{{ item.error || item.gateLabel || itemStatus(item.status) }}</span>
            <button v-if="humanGate(item.gate)" class="ghost small" @click="openItem(item)">打开处理</button>
            <label class="chapter-source">数据源
              <select v-if="!item.sourceLocked" :aria-label="`批次 ${item.storyId} 数据源`" :value="batchChapterSources[item.storyId] || 'follow'" @change="batchChapterSources[item.storyId] = $event.target.value">
                <option value="follow">沿用批次设置</option><option value="inherit">沿用前面已选数据源</option><option value="jp">日服</option><option value="global">国际服</option>
              </select>
              <small>{{ item.sourceLocked ? '已确定' : '预计' }}：{{ sourceLabel(item.effectiveSourceMode) }}</small>
            </label>
          </article>
        </div>
        <details v-if="currentBatch.log"><summary>批处理日志</summary><pre>{{ currentBatch.log }}</pre></details>
      </section>

      <div v-if="batches.length" class="previous-batches">
        <b>最近批次</b>
        <button v-for="batch in batches.slice(0, 5)" :key="batch.id" @click="currentBatch = batch">
          <span>{{ text(batch.series.title) }}</span><small>{{ batch.items.length }} 章 · {{ batchStatus(batch.status) }}</small>
        </button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { initialTtsProviders, rememberTtsProviders } from "../../lib/tts-provider-defaults.mjs";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps({
  initialQuery: { type: String, default: "" },
  seriesType: { type: String, default: "event" },
});
const emit = defineEmits(["close", "open-workspace", "error", "changed", "stop"]);
const query = ref(props.initialQuery);
const series = ref(null);
const batches = ref([]);
const currentBatch = ref(null);
const loading = ref(false);
const creatingVersions = ref(false);
const error = ref("");
const selectionMode = ref("first");
const firstCount = ref(3);
const customIds = ref(new Set());
const defaultSourceMode = ref("global");
const savedDefaultSourceMode = ref("global");
const loadingDefaults = ref(true);
const savingDefaults = ref(false);
async function loadDefaults() {
  try {
    const { settings } = await api("/api/settings/source-defaults");
    defaultSourceMode.value = settings.defaultSourceMode;
    savedDefaultSourceMode.value = settings.defaultSourceMode;
  } catch (cause) { error.value = cause.message; }
  finally { loadingDefaults.value = false; }
}
async function saveDefaults() {
  savingDefaults.value = true; error.value = "";
  try {
    const { settings } = await api("/api/settings/source-defaults", { method: "PATCH", body: JSON.stringify({ defaultSourceMode: defaultSourceMode.value }) });
    savedDefaultSourceMode.value = settings.defaultSourceMode;
    if (currentBatch.value) await refreshBatch();
  } catch (cause) { error.value = cause.message; }
  finally { savingDefaults.value = false; }
}
const sourceMode = ref("inherit");
const chapterSourceModes = ref({});
const batchSourceMode = ref("inherit");
const batchChapterSources = ref({});
const savingSources = ref(false);
function sourceLabel(mode) { return ({ jp: "日服", global: "国际服", auto: "首次自动检测" })[mode] || "尚未确定"; }
function syncBatchSources() { batchSourceMode.value = currentBatch.value?.params?.sourceMode || "inherit"; batchChapterSources.value = { ...(currentBatch.value?.params?.chapterSourceModes || {}) }; }
watch(() => currentBatch.value?.id, syncBatchSources);
function batchSourcePatch() { return { sourceMode: batchSourceMode.value, chapterSourceModes: Object.fromEntries((currentBatch.value?.items || []).filter(item => !item.sourceLocked).map(item => [item.storyId, batchChapterSources.value[item.storyId] || "follow"])) }; }
async function saveBatchSources() {
  savingSources.value = true; error.value = "";
  try { currentBatch.value = (await api(`/api/batches/${encodeURIComponent(currentBatch.value.id)}`, { method: "PATCH", body: JSON.stringify(batchSourcePatch()) })).batch; syncBatchSources(); }
  catch (cause) { error.value = cause.message; await refreshBatch(); }
  finally { savingSources.value = false; }
}
const ttsProviders = ref<string[]>(initialTtsProviders(localStorage));
const gufoUrl = ref(localStorage.getItem("story-workbench-gufo-url") || "http://192.168.0.121:8080/v1");
const gufoModel = ref(localStorage.getItem("story-workbench-gufo-model") || "fish-drama-3");
function ttsOptions() {
  if (!ttsProviders.value.length) throw new Error("至少选择一种配音服务");
  rememberTtsProviders(localStorage, [...ttsProviders.value]);
  localStorage.setItem("story-workbench-gufo-url", gufoUrl.value);
  localStorage.setItem("story-workbench-gufo-model", gufoModel.value);
  return { ttsProviders: [...ttsProviders.value], gufoUrl: gufoUrl.value, gufoModel: gufoModel.value };
}
const cnModel = ref((localStorage.getItem("story-workbench-cn-llm-model") === "gemini-3.1-pro-preview" ? "gemini-4-argon" : localStorage.getItem("story-workbench-cn-llm-model")) || "gemini-4-argon");
const voiceModel = ref(localStorage.getItem("story-workbench-voice-script-llm-model") ||
  localStorage.getItem("story-workbench-llm-model") || "gemini-3.7-flash");
let pollTimer;

const selectedChapters = computed(() => {
  if (!series.value) return [];
  if (selectionMode.value === "all") return series.value.chapters;
  if (selectionMode.value === "custom") {
    return series.value.chapters.filter(chapter => customIds.value.has(chapter.storyId));
  }
  return series.value.chapters.slice(0, Math.max(1, Math.min(firstCount.value || 1, series.value.chapters.length)));
});
const selectedIds = computed(() => new Set(selectedChapters.value.map(chapter => chapter.storyId)));
const running = computed(() => currentBatch.value?.status === "running");
const isMain = computed(() => props.seriesType === "main");

async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message || payload.error);
  return payload;
}
function text(value) { return value?.TextCn || value?.TextJp || value?.TextTw || value?.fallback || "（未命名）"; }
function batchStatus(value) { return ({ queued: "排队中", running: "执行中", waiting: "等待人工处理", completed: "已完成", failed: "部分失败", stopped: "已强制停止", interrupted: "已中断" })[value] || value; }
function itemStatus(value) { return ({ queued: "排队中", running: "执行中", waiting: "等待人工处理", completed: "录制完成", failed: "执行失败", stopped: "已停止" })[value] || value; }
function batchMode(value) { return value === "complete" ? "一键完成" : "推进到人工审核"; }
function humanGate(gate) { return gate === "production-human" || gate === "production-prerequisites-complete"; }

async function resolveSeries() {
  loading.value = true;
  error.value = "";
  try {
    const payload = await api(`/api/series/${encodeURIComponent(props.seriesType)}?query=${encodeURIComponent(query.value)}`);
    series.value = payload.series;
    firstCount.value = Math.min(3, series.value.chapters.length);
    customIds.value = new Set();
    chapterSourceModes.value = {};
  } catch (cause) { error.value = cause.message; }
  finally { loading.value = false; }
}
async function loadBatches() {
  try {
    const payload = await api("/api/batches");
    batches.value = payload.batches.filter(batch =>
      Number(batch.schemaVersion) >= 2 && batch.series?.type === props.seriesType);
    if (!currentBatch.value && batches.value.length) currentBatch.value = batches.value[0];
  } catch (cause) { error.value = cause.message; }
}
function toggleChapter(storyId) {
  const next = selectionMode.value === "custom" ? new Set(customIds.value) : new Set(selectedIds.value);
  if (next.has(storyId)) next.delete(storyId);
  else next.add(storyId);
  customIds.value = next;
  selectionMode.value = "custom";
}
async function createVersions() {
  const ids = selectedChapters.value.map(chapter => chapter.storyId);
  if (!ids.length) return;
  if (!window.confirm(`将为 ${ids.length} 章新增干净的生产版本并切换为当前版本：${ids.join('、')}。旧版本保留且可切回，确认继续？`)) return;
  creatingVersions.value = true;
  error.value = "";
  try {
    const payload = await api("/api/series/versions", {
      method: "POST",
      body: JSON.stringify({ query: series.value.id, seriesType: props.seriesType, storyIds: ids, confirmed: true }),
    });
    series.value = payload.series;
    const initialized = payload.created.filter(item => item.initialized).length;
    window.alert(`已处理 ${payload.created.length} 章：新增版本 ${payload.created.length - initialized} 章，首次建立版本 ${initialized} 章。现在可以直接点击一键完成。`);
    emit("changed", { storyIds: ids });
  } catch (cause) { error.value = cause.message; }
  finally { creatingVersions.value = false; }
}
async function refreshBatch() {
  if (!currentBatch.value) return;
  try {
    currentBatch.value = (await api(`/api/batches/${encodeURIComponent(currentBatch.value.id)}`)).batch;
    await loadBatches();
  } catch (cause) { error.value = cause.message; }
}
async function startBatch(mode) {
  const prompt = mode === "complete"
    ? `将串行完成 ${selectedChapters.value.length} 章，自动采用 LLM 结果、将待确认身份设为 NPC、保留已有默认分支并为未选择页面补第一个选项，同时调用 TTS、R2 和录制。确认继续？`
    : `将串行处理 ${selectedChapters.value.length} 章，并调用远端 LLM。每章会在下一个人工节点停止，确认继续？`;
  if (!window.confirm(prompt)) return;
  try {
    const payload = await api("/api/batches", {
      method: "POST",
      body: JSON.stringify({
        query: series.value.id,
        seriesType: props.seriesType,
        mode,
        storyIds: selectedChapters.value.map(item => item.storyId),
        params: { sourceMode: sourceMode.value, chapterSourceModes: Object.fromEntries(Object.entries(chapterSourceModes.value).filter(([id, mode]) => selectedIds.value.has(id) && mode !== "follow")), llm: { model: cnModel.value }, voiceDraft: { model: voiceModel.value }, tts: ttsOptions() },
        confirmed: true,
      }),
    });
    currentBatch.value = payload.batch;
    await loadBatches();
  } catch (cause) { error.value = cause.message; }
}
function rememberModels() {
  if (!cnModel.value) cnModel.value = "gemini-4-argon";
  if (!voiceModel.value) voiceModel.value = "gemini-3.7-flash";
  localStorage.setItem("story-workbench-cn-llm-model", cnModel.value);
  localStorage.setItem("story-workbench-voice-script-llm-model", voiceModel.value);
}
async function resumeBatch(mode) {
  const prompt = mode === "complete"
    ? "将从每章当前进度继续，自动接受待审核结果并执行参考音、TTS、默认分支和录制。确认继续？"
    : "将重新检测每章的两条独立线路，并继续执行尚未完成的自动任务；每章仍会停在自己的人工节点。确认继续？";
  if (!window.confirm(prompt)) return;
  try {
    currentBatch.value = (await api(`/api/batches/${encodeURIComponent(currentBatch.value.id)}/resume`, {
      method: "POST", body: JSON.stringify({ confirmed: true, mode, ...batchSourcePatch() }),
    })).batch;
  } catch (cause) { error.value = cause.message; }
}
function openItem(item) {
  emit("open-workspace", {
    id: currentBatch.value.series.type === "main"
      ? `main:_:${item.storyId}`
      : `event:${item.directoryId}:${item.storyId}`,
    stage: "production-overview",
  });
}

onMounted(async () => {
  await loadDefaults();
  await loadBatches();
  if (query.value) await resolveSeries();
  pollTimer = window.setInterval(() => { if (running.value) refreshBatch(); }, 1500);
});
onBeforeUnmount(() => window.clearInterval(pollTimer));
</script>
