<template>
  <section class="story-catalog-panel stage-card">
    <div class="stage-heading">
      <div>
        <p class="eyebrow">STORY ID &lt;-&gt; EVENT / MAIN STORY LOOKUP &amp; SERIES RESOURCE CHECK</p>
        <h2>剧情 ID 映射检索与全流程资源检查</h2>
      </div>
      <div class="catalog-top-actions">
        <button
          class="primary small"
          :disabled="maintenance?.syncGameData?.status === 'running'"
          @click="triggerSyncGameData"
        >
          {{
            maintenance?.syncGameData?.status === "running"
              ? "⏳ 正在拉取日服 + 国际服资源…"
              : "🔄 拉取新游戏资源（同步日服 + 国际服剧情表）"
          }}
        </button>
        <button
          class="primary small"
          :disabled="maintenance?.aggregateLexicon?.status === 'running'"
          @click="triggerAggregateLexicon"
        >
          {{
            maintenance?.aggregateLexicon?.status === "running"
              ? "⏳ 正在聚合词条与同步 R2…"
              : "📚 聚合角色与专有名词词条"
          }}
        </button>
        <button class="ghost small" :disabled="loading" @click="loadCatalog(true)">
          {{ loading ? "刷新中…" : "↻ 刷新目录" }}
        </button>
      </div>
    </div>
    <p class="stage-description">
      支持按 GroupId（如 <code>10055005</code>、<code>211010</code>）、EventContentId（如 <code>860</code>、<code>862</code>）、目录 ID（如 <code>10055</code>）或日文/中文标题检索；可针对任意<strong>整个活动或主线章节（Series）</strong>执行全流程资源检查（剧本源、说话人译名与参考音、配置表、背景/BGM/音效/Spine 底库资源），并一键解包补齐缺失资源到 R2。
    </p>

    <div
      v-if="
        maintenance?.syncGameData?.status !== 'idle' ||
        maintenance?.aggregateLexicon?.status !== 'idle'
      "
      class="maintenance-panel"
    >
      <article v-if="maintenance?.syncGameData?.status !== 'idle'" class="maintenance-card">
        <header>
          <div>
            <strong>🔄 拉取新游戏资源（容器解包最新日服 JP + 国际服 GL ExcelDB 与剧情表）</strong>
            <span :class="['badge', statusBadgeClass(maintenance.syncGameData.status)]">
              {{ statusText(maintenance.syncGameData.status) }}
            </span>
          </div>
          <small v-if="maintenance.syncGameData.startedAt">
            启动于 {{ formatTime(maintenance.syncGameData.startedAt) }}
          </small>
        </header>
        <p v-if="maintenance.syncGameData.error" class="error-copy">
          {{ maintenance.syncGameData.error }}
        </p>
        <p v-else-if="maintenance.syncGameData.summary" class="ok-copy">
          已完成日服 + 国际服同步：当前共 {{ maintenance.syncGameData.summary.catalogSummary?.totalEvents }} 个活动（国际服已实装 {{
            maintenance.syncGameData.summary.catalogSummary?.globalEvents ?? 0
          }} 个，仅日服 {{
            maintenance.syncGameData.summary.catalogSummary?.jpOnlyEvents ?? 0
          }} 个）、{{
            maintenance.syncGameData.summary.catalogSummary?.totalMainChapters
          }}
          个主线章节（{{ maintenance.syncGameData.summary.catalogSummary?.totalMainEpisodes }} 话）。
        </p>
        <details v-if="maintenance.syncGameData.log">
          <summary>查看容器解包日志</summary>
          <pre>{{ maintenance.syncGameData.log }}</pre>
        </details>
      </article>

      <article v-if="maintenance?.aggregateLexicon?.status !== 'idle'" class="maintenance-card">
        <header>
          <div>
            <strong>📚 角色与专有名词多源词条聚合（GameKee + 汉化组字典 + 解包表 -> 本地 &amp; R2）</strong>
            <span :class="['badge', statusBadgeClass(maintenance.aggregateLexicon.status)]">
              {{ statusText(maintenance.aggregateLexicon.status) }}
            </span>
          </div>
          <small v-if="maintenance.aggregateLexicon.startedAt">
            启动于 {{ formatTime(maintenance.aggregateLexicon.startedAt) }}
          </small>
        </header>
        <p v-if="maintenance.aggregateLexicon.error" class="error-copy">
          {{ maintenance.aggregateLexicon.error }}
        </p>
        <div v-else-if="maintenance.aggregateLexicon.summary" class="lexicon-summary">
          <span>角色总表：<b>{{ maintenance.aggregateLexicon.summary.totalCharacterRows }}</b> 行</span>
          <span>
            具名/有立绘角色简中覆盖：<b>{{ maintenance.aggregateLexicon.summary.resolvedCnVisualRows }}/{{
              maintenance.aggregateLexicon.summary.visualCharacterRows
            }}</b>
          </span>
          <span>GameKee 词条：<b>{{ maintenance.aggregateLexicon.summary.gamekeeCharacterCount }}</b></span>
          <span>繁→简专名映射：<b>{{ maintenance.aggregateLexicon.summary.twToCnMapSize }}</b> 条</span>
          <span>日→简专名映射：<b>{{ maintenance.aggregateLexicon.summary.jpToCnMapSize }}</b> 条</span>
          <span>R2 配置表已同步：<b>{{ maintenance.aggregateLexicon.summary.r2SyncedTables }}</b> 张</span>
        </div>
        <details v-if="maintenance.aggregateLexicon.log">
          <summary>查看聚合日志</summary>
          <pre>{{ maintenance.aggregateLexicon.log }}</pre>
        </details>
      </article>
    </div>

    <div class="catalog-toolbar">
      <input
        v-model.trim="searchQuery"
        class="catalog-search"
        placeholder="输入 GroupId / 活动 ID / 目录 ID / 日文或中文名称检索…"
      />
      <div class="catalog-tabs">
        <button :class="['ghost', 'small', { active: activeTab === 'all' }]" @click="activeTab = 'all'">
          全部
        </button>
        <button :class="['ghost', 'small', { active: activeTab === 'custom' }]" @click="activeTab = 'custom'">
          自定义剧情 ({{ catalog?.summary?.totalCustomEpisodes || 0 }})
        </button>
        <button :class="['ghost', 'small', { active: activeTab === 'event' }]" @click="activeTab = 'event'">
          活动剧情 ({{ catalog?.summary?.totalEvents || 0 }})
        </button>
        <button :class="['ghost', 'small', { active: activeTab === 'main' }]" @click="activeTab = 'main'">
          主线剧情 ({{ catalog?.summary?.totalMainChapters || 0 }} 章 / {{ catalog?.summary?.totalMainEpisodes || 0 }} 话)
        </button>
      </div>
      <label class="catalog-check">
        <input v-model="unpublishedOnly" type="checkbox" /> 仅看含未发布话数
      </label>
      <label v-if="activeTab === 'all' || activeTab === 'event'" class="catalog-check">
        <input v-model="hideReruns" type="checkbox" /> 隐藏复刻 (Rerun)
      </label>
    </div>

    <div v-if="loading && !catalog" class="muted">正在加载剧情映射目录…</div>

    <template v-else-if="catalog">
      <section v-if="activeTab === 'all' || activeTab === 'custom'" class="catalog-section">
        <div class="custom-section-head">
          <h3>自定义剧情 ({{ filteredCustomProjects.length }} 个合集 / {{ filteredCustomEpisodeCount }} 话)</h3>
          <button class="primary small" @click="showCustomImport = !showCustomImport">
            {{ showCustomImport ? "收起导入面板" : "＋ 导入自定义剧情 JSON" }}
          </button>
        </div>

        <form v-if="showCustomImport" class="catalog-card custom-import-box" @submit.prevent="submitCustomImport">
          <div class="custom-import-grid">
            <label>
              <span>选择剧本 JSON 文件</span>
              <input type="file" accept=".json,application/json" @change="onCustomImportFile" />
            </label>
            <label>
              <span>工作区标识 (StoryId，仅支持字母/数字/._-)</span>
              <input v-model.trim="customImportForm.storyId" placeholder="例如 part3_story_v1" required />
            </label>
            <label>
              <span>显示标题（可选，默认自动提取）</span>
              <input v-model.trim="customImportForm.title" placeholder="例如 Second Story 尾声 IF · 第2话" />
            </label>
            <label>
              <span>自定义素材目录（可选，relative 或应用内路径）</span>
              <input v-model.trim="customImportForm.customAssetsDir" placeholder=".local-files/custom-stories/.../custom-assets" />
            </label>
          </div>
          <div class="custom-import-actions">
            <small v-if="customImportForm.story" class="ok-copy">
              已载入 JSON：{{ customImportForm.story.content?.length || 0 }} 行
            </small>
            <small v-else class="muted">请先选择自定义剧情 JSON 文件，将创建 <code>other</code> 工作区并自动识别说话人与参考音。</small>
            <button class="primary small" :disabled="!customImportForm.story || !customImportForm.storyId || importingCustom">
              {{ importingCustom ? "导入准备中…" : "导入并打开工作区" }}
            </button>
          </div>
        </form>

        <div v-if="!filteredCustomProjects.length" class="muted">
          当前筛选下没有匹配的自定义剧情（可点击上方“＋ 导入自定义剧情 JSON”添加）。
        </div>
        <div v-else class="catalog-list">
          <article v-for="proj in filteredCustomProjects" :key="proj.projectSlug" class="catalog-card">
            <header class="catalog-card-head">
              <div>
                <span class="badge ready">{{ proj.kind === "standalone" ? "独立工作区" : "自定义合集" }}</span>
                <span class="badge">{{ proj.projectSlug }}</span>
                <span v-if="proj.hasCustomAssets" class="badge completed">含自定义素材 (custom-assets)</span>
                <strong>{{ proj.title }}</strong>
              </div>
              <div class="catalog-card-actions">
                <small>主线话数 {{ proj.episodeCount }} · 总文件 {{ proj.totalEpisodeFiles }}</small>
              </div>
            </header>

            <div class="catalog-episodes">
              <div
                v-for="ep in primaryCustomEpisodes(proj)"
                :key="`${proj.projectSlug}:${ep.storyId}`"
                :class="['catalog-ep-row', { published: ep.published }]"
              >
                <code class="ep-id">{{ ep.storyId }}</code>
                <span v-if="ep.groupId" class="badge">Group {{ ep.groupId }}</span>
                <span class="ep-title">{{ ep.titleCn }}</span>
                <span v-if="ep.titleJp" class="ep-title-cn" lang="ja">{{ ep.titleJp }}</span>
                <small class="muted">
                  {{ ep.rowCount }} 行 · {{ ep.voicedCount }} 配音<template v-if="ep.renderName"> · 4K {{ ep.renderName }}</template>
                </small>
                <span :class="['badge', ep.published ? 'completed' : ep.workspaceId ? 'completed' : 'ready']">
                  {{
                    ep.published
                      ? "已发布"
                      : ep.workspaceId
                        ? (ep.hasProduction ? `已接入 (${ep.ttsCompleted}/${ep.ttsTotal || ep.voicedCount})` : "工作区已建")
                        : "未导入工作区"
                  }}
                </span>
                <button
                  class="primary small"
                  :disabled="importingEpisodeKey === `${proj.projectSlug}:${ep.storyId}`"
                  @click="openCustomEpisode(proj, ep)"
                >
                  {{
                    importingEpisodeKey === `${proj.projectSlug}:${ep.storyId}`
                      ? "导入准备中…"
                      : ep.workspaceId && ep.hasProduction
                        ? "打开工作区"
                        : "导入并打开"
                  }}
                </button>
              </div>
            </div>

            <details v-if="legacyCustomEpisodes(proj).length" class="custom-legacy-details">
              <summary>查看早期版本 / 草稿（{{ legacyCustomEpisodes(proj).length }}）</summary>
              <div class="catalog-episodes" style="margin-top: 8px;">
                <div
                  v-for="ep in legacyCustomEpisodes(proj)"
                  :key="`${proj.projectSlug}:legacy:${ep.storyId}`"
                  class="catalog-ep-row"
                >
                  <code class="ep-id">{{ ep.storyId }}</code>
                  <span class="badge">旧版草稿</span>
                  <span class="ep-title">{{ ep.titleCn }}</span>
                  <small class="muted">{{ ep.rowCount }} 行 · {{ ep.voicedCount }} 配音</small>
                  <button
                    class="ghost small"
                    :disabled="importingEpisodeKey === `${proj.projectSlug}:${ep.storyId}`"
                    @click="openCustomEpisode(proj, ep)"
                  >
                    {{ ep.workspaceId && ep.hasProduction ? "打开工作区" : "导入并打开" }}
                  </button>
                </div>
              </div>
            </details>
          </article>
        </div>
      </section>

      <section v-if="activeTab === 'all' || activeTab === 'event'" class="catalog-section">
        <h3>活动剧情 ({{ filteredEvents.length }})</h3>
        <div class="catalog-list">
          <article v-for="ev in filteredEvents" :key="ev.eventId" class="catalog-card">
            <header class="catalog-card-head">
              <div>
                <span class="badge ready">Event {{ ev.eventId }}</span>
                <span v-if="ev.isReturn" class="badge">复刻 (原 {{ ev.originalEventId }})</span>
                <span class="badge">目录 {{ ev.directoryId }}</span>
                <span
                  :class="['badge', ev.globalStatus === 'full' ? 'completed' : ev.globalStatus === 'partial' ? 'ready' : '']"
                  :title="ev.inGlobalEventTable ? `国际服官方活动表已实装${ev.globalOpenTime ? ' (' + ev.globalOpenTime.slice(0, 10) + ')' : ''}` : '国际服官方活动表暂未实装'"
                >
                  {{
                    ev.globalStatus === "full"
                      ? `🌐 国际服已实装 (${ev.globalAvailableCount}/${ev.episodeCount}话)`
                      : ev.globalStatus === "partial"
                        ? `🌐 国际服部分可用 (${ev.globalAvailableCount}/${ev.episodeCount}话)`
                        : "🇯🇵 仅日服"
                  }}
                </span>
                <strong lang="ja">{{ ev.nameJp }}</strong>
                <span v-if="ev.nameCn" class="catalog-cn-title">· {{ ev.nameCn }}</span>
              </div>
              <div class="catalog-card-actions">
                <small>{{ ev.openTime ? ev.openTime.slice(0, 10) : "" }} · 已发布 {{ ev.publishedCount }}/{{ ev.episodeCount }}</small>
                <button
                  class="ghost small"
                  :disabled="isSeriesRunning(`event:${ev.eventId}`)"
                  @click="inspectSeries('event', ev.eventId, false)"
                >
                  {{
                    isSeriesRunning(`event:${ev.eventId}`)
                      ? "⏳ 检查中…"
                      : getSeriesTask(`event:${ev.eventId}`)?.report
                        ? "↻ 重新检查全流程资源"
                        : "🔍 全流程资源检查"
                  }}
                </button>
              </div>
            </header>

            <div
              v-if="getSeriesTask(`event:${ev.eventId}`)"
              class="series-inspection-box"
            >
              <SeriesReportView
                :task="getSeriesTask(`event:${ev.eventId}`)"
                :syncing="isSeriesRunning(`event:${ev.eventId}`)"
                @sync-r2="inspectSeries('event', ev.eventId, true)"
              />
            </div>

            <div class="catalog-episodes">
              <div
                v-for="ep in ev.episodes"
                :key="ep.groupId"
                :class="['catalog-ep-row', { published: ep.published }]"
              >
                <code class="ep-id">{{ ep.groupId }}</code>
                <span class="ep-title" lang="ja">{{ ep.titleJp }}</span>
                <span v-if="ep.titleCn" class="ep-title-cn">{{ ep.titleCn }}</span>
                <span :class="['badge', ep.published ? 'completed' : 'ready']">
                  {{ ep.published ? "已发布" : ep.workspaceId ? "制作中" : "未制作" }}
                </span>
                <button
                  class="primary small"
                  @click="emit('open-episode', { type: 'event', storyId: ep.groupId, directoryId: ep.directoryId })"
                >
                  {{ ep.workspaceId ? "打开工作区" : "新建并打开" }}
                </button>
                <div v-if="ep.workspaceId" class="catalog-reimport">
                  <select v-model="reimportSources[ep.workspaceId]" :disabled="Boolean(reimporting)" aria-label="重新导入数据源">
                    <option :value="undefined" disabled>重新选择数据源</option>
                    <option value="jp">日服原稿</option><option value="global">国际服文本</option>
                  </select>
                  <button class="ghost small" :disabled="Boolean(reimporting) || !reimportSources[ep.workspaceId]" @click="reimportEpisode(ep, 'event')">
                    {{ reimporting === ep.workspaceId ? '正在重新导入…' : '清空并重新导入' }}
                  </button>
                  <small>旧版本保留，新版本从头制作</small>
                </div>
              </div>
            </div>
          </article>
        </div>
      </section>

      <section v-if="activeTab === 'all' || activeTab === 'main'" class="catalog-section">
        <h3>主线剧情 ({{ filteredMainChapters.length }} 章)</h3>
        <div class="catalog-list">
          <article v-for="ch in filteredMainChapters" :key="ch.chapterKey" class="catalog-card">
            <header class="catalog-card-head">
              <div>
                <span class="badge ready">{{ ch.subType }}</span>
                <span
                  :class="['badge', ch.globalStatus === 'full' ? 'completed' : ch.globalStatus === 'partial' ? 'ready' : '']"
                >
                  {{
                    ch.globalStatus === "full"
                      ? `🌐 国际服已实装 (${ch.globalAvailableCount}/${ch.episodeCount}话)`
                      : ch.globalStatus === "partial"
                        ? `🌐 国际服 (${ch.globalAvailableCount}/${ch.episodeCount}话)`
                        : "🇯🇵 仅日服"
                  }}
                </span>
                <strong>{{ ch.label }}</strong>
              </div>
              <div class="catalog-card-actions">
                <small>已发布 {{ ch.publishedCount }}/{{ ch.episodeCount }}</small>
                <button
                  class="ghost small"
                  :disabled="isSeriesRunning(`main:${ch.chapterKey}`)"
                  @click="inspectSeries('main', ch.chapterKey, false)"
                >
                  {{
                    isSeriesRunning(`main:${ch.chapterKey}`)
                      ? "⏳ 检查中…"
                      : getSeriesTask(`main:${ch.chapterKey}`)?.report
                        ? "↻ 重新检查全流程资源"
                        : "🔍 全流程资源检查"
                  }}
                </button>
              </div>
            </header>

            <div
              v-if="getSeriesTask(`main:${ch.chapterKey}`)"
              class="series-inspection-box"
            >
              <SeriesReportView
                :task="getSeriesTask(`main:${ch.chapterKey}`)"
                :syncing="isSeriesRunning(`main:${ch.chapterKey}`)"
                @sync-r2="inspectSeries('main', ch.chapterKey, true)"
              />
            </div>

            <div class="catalog-episodes">
              <div
                v-for="ep in ch.episodes"
                :key="ep.groupId"
                :class="['catalog-ep-row', { published: ep.published }]"
              >
                <code class="ep-id">{{ ep.groupId }}</code>
                <small v-if="ep.groupIds.length > 1" class="muted">({{ ep.groupIds.join("+") }})</small>
                <span class="ep-title" lang="ja">{{ ep.titleJp }}</span>
                <span v-if="ep.titleCn" class="ep-title-cn">{{ ep.titleCn }}</span>
                <span :class="['badge', ep.published ? 'completed' : 'ready']">
                  {{ ep.published ? "已发布" : ep.workspaceId ? "制作中" : "未制作" }}
                </span>
                <button
                  class="primary small"
                  @click="emit('open-episode', { type: 'main', storyId: ep.groupId, directoryId: '' })"
                >
                  {{ ep.workspaceId ? "打开工作区" : "新建并打开" }}
                </button>
                <div v-if="ep.workspaceId" class="catalog-reimport">
                  <select v-model="reimportSources[ep.workspaceId]" :disabled="Boolean(reimporting)" aria-label="重新导入数据源">
                    <option :value="undefined" disabled>重新选择数据源</option>
                    <option value="jp">日服原稿</option><option value="global">国际服文本</option>
                  </select>
                  <button class="ghost small" :disabled="Boolean(reimporting) || !reimportSources[ep.workspaceId]" @click="reimportEpisode(ep, 'main')">
                    {{ reimporting === ep.workspaceId ? '正在重新导入…' : '清空并重新导入' }}
                  </button>
                  <small>旧版本保留，新版本从头制作</small>
                </div>
              </div>
            </div>
          </article>
        </div>
      </section>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";

const emit = defineEmits(["open-episode", "error"]);
const catalog = ref<any>(null);
const maintenance = ref<any>({
  syncGameData: { status: "idle" },
  aggregateLexicon: { status: "idle" },
  seriesInspections: {},
});
const loading = ref(false);
const reimportSources = ref<Record<string, string>>({});
const reimporting = ref("");
async function reimportEpisode(ep: any, type: string) {
  const sourceMode = reimportSources.value[ep.workspaceId];
  if (!sourceMode || reimporting.value) return;
  const source = sourceMode === "jp" ? "日服" : "国际服";
  if (!window.confirm(`重新导入 ${ep.groupId}：将清空当前制作状态，改从${source}导入，不继承旧字幕、配音稿和生成语音。旧版本保留，可切换查看。确认继续？`)) return;
  reimporting.value = ep.workspaceId;
  try {
    const response = await fetch(`/api/workspaces/${encodeURIComponent(ep.workspaceId)}/reimport`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceMode, confirmed: true }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.message || payload.error || "重新导入失败");
    await loadCatalog(true);
    emit("open-episode", { type, storyId: ep.groupId, directoryId: ep.directoryId || "" });
  } catch (error) { emit("error", error); }
  finally { reimporting.value = ""; }
}
const searchQuery = ref("");
const activeTab = ref<"all" | "custom" | "event" | "main">("all");
const unpublishedOnly = ref(false);
const hideReruns = ref(true);
const showCustomImport = ref(false);
const importingCustom = ref(false);
const importingEpisodeKey = ref("");
const customImportForm = ref<{
  storyId: string;
  title: string;
  customAssetsDir: string;
  story: any;
}>({ storyId: "", title: "", customAssetsDir: "", story: null });
let pollTimer: number | undefined;

async function onCustomImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) { customImportForm.value.story = null; return; }
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || !Array.isArray(parsed.content) || !parsed.content.length) {
      throw new Error("自定义剧情 JSON 必须包含非空 content[] 数组");
    }
    customImportForm.value.story = parsed;
    if (!customImportForm.value.storyId) {
      customImportForm.value.storyId = file.name.replace(/\.json$/iu, "").replace(/[^A-Za-z0-9._-]+/gu, "-");
    }
    const titleRow = parsed.content.find((u: any) => /^#title;/iu.test(String(u?.ScriptKr ?? "")));
    if (!customImportForm.value.title && titleRow?.TextCn) {
      customImportForm.value.title = String(titleRow.TextCn).split(";").map((s: string) => s.trim()).filter(Boolean).join(" · ");
    }
  } catch (cause) {
    customImportForm.value.story = null;
    emit("error", cause);
  }
}

async function submitCustomImport() {
  if (!customImportForm.value.story || !customImportForm.value.storyId) return;
  importingCustom.value = true;
  try {
    const res = await fetch("/api/workspaces/custom/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(customImportForm.value),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error || "导入失败");
    const importedId = payload.workspace?.identity?.storyId || customImportForm.value.storyId;
    customImportForm.value = { storyId: "", title: "", customAssetsDir: "", story: null };
    showCustomImport.value = false;
    await loadCatalog(true);
    emit("open-episode", { type: "other", storyId: importedId, directoryId: "" });
  } catch (cause) {
    emit("error", cause);
  } finally {
    importingCustom.value = false;
  }
}

async function openCustomEpisode(proj: any, ep: any) {
  const key = `${proj.projectSlug}:${ep.storyId}`;
  if (ep.workspaceId && ep.hasProduction) {
    emit("open-episode", { type: "other", storyId: ep.storyId, directoryId: "" });
    return;
  }
  importingEpisodeKey.value = key;
  try {
    const res = await fetch("/api/workspaces/custom/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storyId: ep.storyId,
        customStoryPath: ep.filePath || undefined,
        customAssetsDir: ep.customAssetsDir || undefined,
        title: ep.titleCn || ep.storyId,
      }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error || "导入自定义剧情失败");
    await loadCatalog(true);
    emit("open-episode", { type: "other", storyId: ep.storyId, directoryId: "" });
  } catch (cause) {
    emit("error", cause);
  } finally {
    importingEpisodeKey.value = "";
  }
}

function primaryCustomEpisodes(proj: any) {
  return (proj.episodes || []).filter((ep: any) => !ep.isLegacyDraft);
}
function legacyCustomEpisodes(proj: any) {
  return (proj.episodes || []).filter((ep: any) => ep.isLegacyDraft);
}

function getSeriesTask(key: string) {
  return maintenance.value?.seriesInspections?.[key] || null;
}

function isSeriesRunning(key: string) {
  return getSeriesTask(key)?.status === "running";
}

const SeriesReportView = defineComponent({
  props: {
    task: { type: Object, required: true },
    syncing: { type: Boolean, default: false },
  },
  emits: ["sync-r2"],
  setup(props, { emit: innerEmit }) {
    return () => {
      const t = props.task;
      const r = t?.report;
      const children: any[] = [];

      if (t?.status === "running") {
        children.push(
          h("div", { class: "report-banner" }, [
            h("span", { class: ["badge", "running"] }, `⏳ ${t.stepText || "正在执行检查…"}`),
            h("small", `启动于 ${formatTime(t.startedAt)}`),
          ]),
        );
      } else if (t?.status === "failed") {
        children.push(
          h("div", { class: "report-banner" }, [
            h("span", { class: ["badge", "failed"] }, `❌ 检查失败：${t.error || "未知错误"}`),
            h("small", `结束于 ${formatTime(t.finishedAt)}`),
          ]),
        );
      }

      if (r) {
        const overallMap: Record<string, { label: string; cls: string }> = {
          ready: { label: "✅ 全流程资源齐备（可直接制作与录制）", cls: "completed" },
          "ready-with-speaker-review": {
            label: "✅ 核心资源齐备（含未知/团体说话人，在工作台指定即可）",
            cls: "completed",
          },
          "needs-r2-sync": {
            label: `⚠️ 存在 ${r.baseAssets?.unresolvedCount || 0} 项主站缺失底库资源（可一键容器解包补齐到 R2）`,
            cls: "ready",
          },
          "needs-npc-voice-fallback": {
            label: `⚠️ 含 ${r.speakersAndVoices?.missingVoiceSpeakers?.length || 0} 名无日配语音的未实装 NPC（需使用预制 NPC 音色）`,
            cls: "ready",
          },
          "missing-table-or-speaker": {
            label: "❌ 存在未解析的配置表或说话人条目（请先点击上方聚合词条或拉取新资源）",
            cls: "failed",
          },
        };
        const badge = overallMap[r.overallStatus] || { label: r.overallStatus, cls: "ready" };
        const srcModeText =
          r.scriptAndSource?.recommendedSourceMode === "global"
            ? "国际服可用（OpenCC 繁转简 + LLM 二校）"
            : r.scriptAndSource?.recommendedSourceMode === "jp"
              ? "仅日服可用（自动使用 LLM 日译简 + 二校）"
              : "部分话数国际服可用";

        if (t?.status !== "running") {
          children.push(
            h("div", { class: "report-banner" }, [
              h("span", { class: ["badge", badge.cls] }, badge.label),
              h("small", `检查时间：${formatTime(r.checkedAt)}`),
            ]),
          );
        }

        children.push(
          h("div", { class: "report-columns" }, [
            // 1. 剧本与数据源
            h("div", { class: "report-col" }, [
              h("h4", "① 剧本与多语言文本源"),
              h("p", `共 ${r.scriptAndSource?.totalEpisodes} 话 · ${r.scriptAndSource?.totalRows} 行原始剧本`),
              r.kind === "event"
                ? h(
                    "p",
                    r.scriptAndSource?.inGlobalEventTable
                      ? "✅ 国际服官方活动表：已收录"
                      : "⚠️ 国际服官方活动表：未收录（仅日服）",
                  )
                : null,
              h(
                "p",
                `国际服繁中覆盖：${r.scriptAndSource?.globalAvailableEpisodes}/${r.scriptAndSource?.totalEpisodes} 话` +
                  (r.scriptAndSource?.globalTableAvailableEpisodes !== undefined
                    ? `（GL 解包表 ${r.scriptAndSource.globalTableAvailableEpisodes} 话）`
                    : ""),
              ),
              h("p", `推荐文本管线：${srcModeText}`),
            ]),
            // 2. 说话人与 TTS 参考语音
            h("div", { class: "report-col" }, [
              h("h4", `② 说话人与参考语音（共 ${r.speakersAndVoices?.totalSpeakers || 0} 人）`),
              h(
                "p",
                `✅ 日配齐备：${r.speakersAndVoices?.readySpeakers?.length || 0} 人` +
                  (r.speakersAndVoices?.readySpeakers?.length
                    ? `（${r.speakersAndVoices.readySpeakers
                        .map((s: any) => `${s.nameCn}[${s.voiceCount}条${s.localReady ? "·本地" : ""}]`)
                        .join("、")}）`
                    : ""),
              ),
              r.speakersAndVoices?.humanReviewSpeakers?.length
                ? h(
                    "p",
                    { class: "warn-copy" },
                    `⚠️ 未知/团体说话人（${r.speakersAndVoices.humanReviewSpeakers.length}）：` +
                      r.speakersAndVoices.humanReviewSpeakers
                        .map((s: any) => `${s.speakerKr}(${s.lineCount}行)`)
                        .join("、"),
                  )
                : null,
              r.speakersAndVoices?.missingVoiceSpeakers?.length
                ? h(
                    "p",
                    { class: "error-copy" },
                    `❌ 无日配语音 NPC（${r.speakersAndVoices.missingVoiceSpeakers.length}）：` +
                      r.speakersAndVoices.missingVoiceSpeakers
                        .map((s: any) => `${s.nameCn || s.speakerKr}[${s.speakerKr}, ${s.lineCount}行]`)
                        .join("、"),
                  )
                : null,
              r.speakersAndVoices?.unresolvedSpeakers?.length
                ? h(
                    "p",
                    { class: "error-copy" },
                    `❌ 角色表未解析（${r.speakersAndVoices.unresolvedSpeakers.length}）：` +
                      r.speakersAndVoices.unresolvedSpeakers.map((s: any) => s.speakerKr).join("、"),
                  )
                : null,
            ]),
            // 3. 底库视觉与音频资源
            h("div", { class: "report-col" }, [
              h("h4", `③ 录制底库资源（共 ${r.baseAssets?.totalAssets || 0} 项）`),
              h(
                "p",
                `主站 CDN 就绪：${r.baseAssets?.primaryOkCount || 0} 项 · R2 兜底池就绪：${
                  r.baseAssets?.r2FallbackCount || 0
                } 项 · 缺失待解包：${r.baseAssets?.unresolvedCount || 0} 项`,
              ),
              r.baseAssets?.missingTableEntries?.length
                ? h(
                    "p",
                    { class: "error-copy" },
                    `❌ 配置表缺失条目：${r.baseAssets.missingTableEntries.length} 项`,
                  )
                : h("p", "✅ 播放器 Excel 配置表条目 100% 齐备"),
              r.baseAssets?.r2FallbackAssets?.length
                ? h(
                    "p",
                    { class: "ok-copy" },
                    `☁️ R2 兜底池已接管（${r.baseAssets.r2FallbackAssets.length}）：` +
                      r.baseAssets.r2FallbackAssets.map((a: any) => a.label).join("、"),
                  )
                : null,
              r.baseAssets?.unresolvedAssets?.length
                ? h("div", { class: "unresolved-assets-box" }, [
                    h(
                      "p",
                      { class: "error-copy" },
                      `待容器解包上传 R2（${r.baseAssets.unresolvedAssets.length} 项）：` +
                        r.baseAssets.unresolvedAssets.map((a: any) => `${a.kind}:${a.label}`).join("、"),
                    ),
                    h(
                      "button",
                      {
                        class: "primary small",
                        disabled: props.syncing,
                        onClick: () => innerEmit("sync-r2"),
                      },
                      props.syncing
                        ? "⏳ 正在容器解包并上传 R2…"
                        : `📦 一键容器解包并补齐到 R2 (${r.baseAssets.unresolvedAssets.length} 项)`,
                    ),
                  ])
                : null,
            ]),
          ]),
        );
      }

      if (t?.log) {
        children.push(
          h(
            "details",
            {
              class: "series-log-details",
              open: t.status === "running" || t.status === "failed",
            },
            [
              h(
                "summary",
                t.status === "running"
                  ? `实时检查进度日志（${t.stepText || "运行中"}）`
                  : "查看全流程检查与解包日志",
              ),
              h("pre", { class: "series-log-pre" }, t.log),
            ],
          ),
        );
      }

      return h("div", { class: "report-grid" }, children);
    };
  },
});

function formatTime(value: string) {
  return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "";
}

function statusBadgeClass(status: string) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "running") return "running";
  return "ready";
}

function statusText(status: string) {
  return (
    {
      idle: "未运行",
      running: "运行中",
      completed: "已完成",
      failed: "失败",
    }[status] || status
  );
}

async function loadCatalog(refresh = false) {
  loading.value = true;
  try {
    const response = await fetch(`/api/story-catalog${refresh ? "?refresh=1" : ""}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.message || payload.error || "Failed to load story catalog");
    catalog.value = payload.catalog;
    if (payload.maintenance) maintenance.value = payload.maintenance;
  } catch (cause) {
    emit("error", cause);
  } finally {
    loading.value = false;
  }
}

function hasAnyRunningMaintenance(m: any) {
  if (!m) return false;
  if (m.syncGameData?.status === "running" || m.aggregateLexicon?.status === "running") {
    return true;
  }
  return Object.values(m.seriesInspections || {}).some((t: any) => t?.status === "running");
}

async function pollMaintenance() {
  const isRunning = hasAnyRunningMaintenance(maintenance.value);
  if (!isRunning) return;
  try {
    const res = await fetch("/api/story-catalog/tasks");
    const payload = await res.json();
    if (res.ok && payload.maintenance) {
      const wasGlobalRunning =
        maintenance.value?.syncGameData?.status === "running" ||
        maintenance.value?.aggregateLexicon?.status === "running";
      maintenance.value = payload.maintenance;
      const nowGlobalRunning =
        maintenance.value?.syncGameData?.status === "running" ||
        maintenance.value?.aggregateLexicon?.status === "running";
      if (wasGlobalRunning && !nowGlobalRunning) {
        await loadCatalog(true);
      }
    }
  } catch {}
}

async function triggerSyncGameData() {
  if (
    !window.confirm(
      "将在容器内依次连接日服 (JP) 与国际服 (GL) 官方目录，检查/下载最新 APK 与 ExcelDB.db，解包 12 张剧情与配置表并确认各活动国际服数据。确认继续？",
    )
  ) {
    return;
  }
  try {
    const res = await fetch("/api/story-catalog/sync-game-data", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skipDownload: false }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error);
    maintenance.value = payload.maintenance;
  } catch (cause) {
    emit("error", cause);
  }
}

async function triggerAggregateLexicon() {
  try {
    const res = await fetch("/api/story-catalog/aggregate-lexicon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error);
    maintenance.value = payload.maintenance;
  } catch (cause) {
    emit("error", cause);
  }
}

async function inspectSeries(kind: "event" | "main", id: string | number, syncMissingBaseAssets = false) {
  try {
    const res = await fetch("/api/story-catalog/inspect-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, id: String(id), syncMissingBaseAssets, async: true }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error);
    if (payload.maintenance) {
      maintenance.value = payload.maintenance;
    }
  } catch (cause) {
    emit("error", cause);
  }
}

const filteredCustomProjects = computed(() => {
  const list = catalog.value?.customProjects || [];
  const q = searchQuery.value.toLowerCase();
  return list
    .map((proj: any) => {
      const episodes = (proj.episodes || []).filter((ep: any) => {
        if (unpublishedOnly.value && ep.published) return false;
        if (!q) return true;
        return (
          String(proj.projectSlug || "").toLowerCase().includes(q) ||
          String(proj.title || "").toLowerCase().includes(q) ||
          String(ep.storyId || "").toLowerCase().includes(q) ||
          String(ep.groupId || "").includes(q) ||
          String(ep.titleCn || "").toLowerCase().includes(q) ||
          String(ep.titleJp || "").toLowerCase().includes(q)
        );
      });
      return { ...proj, episodes };
    })
    .filter((proj: any) => proj.episodes.length > 0);
});

const filteredCustomEpisodeCount = computed(() =>
  filteredCustomProjects.value.reduce(
    (sum: number, proj: any) => sum + primaryCustomEpisodes(proj).length,
    0,
  ),
);

const filteredEvents = computed(() => {
  const list = catalog.value?.events || [];
  const q = searchQuery.value.toLowerCase();
  return list.filter((ev: any) => {
    if (hideReruns.value && ev.isReturn && !q) return false;
    if (unpublishedOnly.value && ev.publishedCount >= ev.episodeCount) return false;
    if (!q) return true;
    if (
      String(ev.eventId).includes(q) ||
      String(ev.originalEventId).includes(q) ||
      String(ev.directoryId).includes(q) ||
      String(ev.nameJp || "").toLowerCase().includes(q) ||
      String(ev.nameCn || "").toLowerCase().includes(q) ||
      String(ev.nameTw || "").toLowerCase().includes(q)
    ) {
      return true;
    }
    return (ev.episodes || []).some(
      (ep: any) =>
        String(ep.groupId).includes(q) ||
        String(ep.titleJp || "").toLowerCase().includes(q) ||
        String(ep.titleCn || "").toLowerCase().includes(q),
    );
  });
});

const filteredMainChapters = computed(() => {
  const list = catalog.value?.mainChapters || [];
  const q = searchQuery.value.toLowerCase();
  return list.filter((ch: any) => {
    if (unpublishedOnly.value && ch.publishedCount >= ch.episodeCount) return false;
    if (!q) return true;
    if (
      String(ch.label || "").toLowerCase().includes(q) ||
      String(ch.subType || "").toLowerCase().includes(q)
    ) {
      return true;
    }
    return (ch.episodes || []).some(
      (ep: any) =>
        String(ep.groupId).includes(q) ||
        (ep.groupIds || []).some((gid: string) => String(gid).includes(q)) ||
        String(ep.titleJp || "").toLowerCase().includes(q) ||
        String(ep.titleCn || "").toLowerCase().includes(q),
    );
  });
});

onMounted(() => {
  loadCatalog(false);
  pollTimer = window.setInterval(pollMaintenance, 1000);
});

onBeforeUnmount(() => {
  window.clearInterval(pollTimer);
});
</script>

<style scoped>
.catalog-top-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.maintenance-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 16px;
}
.maintenance-card {
  border: 1px solid rgba(14, 116, 144, 0.28);
  background: rgba(240, 249, 255, 0.75);
  border-radius: 10px;
  padding: 10px 14px;
}
.maintenance-card header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.maintenance-card header > div {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.lexicon-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 8px;
  font-size: 13px;
}
.maintenance-card pre {
  max-height: 220px;
  overflow: auto;
  background: #0f172a;
  color: #e2e8f0;
  padding: 10px;
  border-radius: 6px;
  font-size: 12px;
  margin-top: 8px;
}
.catalog-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 16px;
}
.catalog-search {
  flex: 1 1 280px;
  min-width: 240px;
}
.catalog-tabs {
  display: flex;
  gap: 6px;
}
.catalog-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.catalog-section {
  margin-top: 16px;
}
.catalog-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.catalog-card {
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 10px;
  padding: 12px 14px;
  background: rgba(255, 255, 255, 0.6);
}
.catalog-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.catalog-card-head > div {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.catalog-card-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.catalog-cn-title {
  color: #475569;
  font-weight: 600;
}
.series-inspection-box {
  margin: 10px 0 12px;
  padding: 12px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.95);
  border: 1px solid rgba(100, 116, 139, 0.25);
}
.report-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  flex-wrap: wrap;
  gap: 8px;
}
.report-columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}
.report-col {
  background: #ffffff;
  border: 1px solid rgba(226, 232, 240, 0.9);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 13px;
}
.report-col h4 {
  margin: 0 0 6px;
  font-size: 13px;
  color: #1e293b;
}
.report-col p {
  margin: 4px 0;
  line-height: 1.45;
}
.unresolved-assets-box {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}
.series-log-details {
  margin-top: 10px;
}
.series-log-details summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: #334155;
}
.series-log-pre {
  max-height: 220px;
  overflow: auto;
  background: #0f172a;
  color: #e2e8f0;
  padding: 10px;
  border-radius: 6px;
  font-size: 12px;
  margin-top: 6px;
  white-space: pre-wrap;
  word-break: break-all;
}
.ok-copy {
  color: #0f766e;
}
.warn-copy {
  color: #b45309;
}
.error-copy {
  color: #b91c1c;
}
.catalog-episodes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 8px;
}
.catalog-ep-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(241, 245, 249, 0.75);
  font-size: 13px;
}
.catalog-reimport { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-basis: 100%; padding-top: 6px; border-top: 1px solid #e2e8f0; }
.catalog-reimport select { width: auto; max-width: 190px; }
.catalog-reimport small { color: #64748b; }
.ep-id {
  font-weight: 700;
}
.ep-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-title-cn {
  color: #0f766e;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.custom-section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.custom-import-box {
  margin: 10px 0 14px;
  border-color: rgba(14, 116, 144, 0.35);
  background: rgba(240, 249, 255, 0.85);
}
.custom-import-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.custom-import-grid label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.custom-import-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  flex-wrap: wrap;
}
.custom-legacy-details {
  margin-top: 10px;
}
.custom-legacy-details summary {
  cursor: pointer;
  font-size: 12px;
  color: #475569;
}
</style>
