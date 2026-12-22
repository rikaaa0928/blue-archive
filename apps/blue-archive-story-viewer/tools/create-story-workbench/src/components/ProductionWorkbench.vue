<template>
  <section class="production-workbench">
    <div v-if="loading && !loaded" class="stage-card">正在读取新版制作产物…</div>

    <section v-else-if="!exists" class="stage-card production-empty">
      <p class="eyebrow">INDEPENDENT TRACKS</p>
      <template v-if="isOtherStory">
        <h2>导入并准备自定义剧情</h2>
        <p class="stage-description">
          当前工作区属于自定义剧情（<code>other / {{ status?.workspace?.identity?.storyId }}</code>），不依赖官方 <code>ScenarioScriptDB</code>。可直接上传 JSON 文件或指定应用内 JSON 路径；未填路径且工作区已有 <code>custom-base-story.json</code> 时也可直接准备。
        </p>
        <div class="production-toolbar" style="margin: 12px 0; text-align: left;">
          <label>
            上传自定义剧情 JSON
            <input type="file" accept=".json,application/json" :disabled="busy || importingCustomBase" @change="onWorkbenchCustomFile" />
          </label>
          <label class="wide">
            或指定本地剧本路径
            <input v-model.trim="customBaseForm.customStoryPath" :disabled="busy || importingCustomBase" placeholder="如 .local-files/custom-stories/.../part1_story_v2.json" />
          </label>
          <label>
            自定义素材目录（可选）
            <input v-model.trim="customBaseForm.customAssetsDir" :disabled="busy || importingCustomBase" placeholder="如 .local-files/custom-stories/.../custom-assets" />
          </label>
          <label>
            显示标题（可选）
            <input v-model.trim="customBaseForm.title" :disabled="busy || importingCustomBase" placeholder="自动识别或手动填写" />
          </label>
        </div>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button class="primary" :disabled="busy || importingCustomBase" @click="importWorkbenchCustomStory">
            {{ importingCustomBase ? '导入准备中…' : '导入并自动扫描说话人 / 参考音' }}
          </button>
          <button v-if="status?.workspace?.customStoryPath || customBaseForm.story || customBaseForm.customStoryPath" class="ghost" :disabled="busy || importingCustomBase" @click="run('production-prepare', { customStoryPath: customBaseForm.customStoryPath || undefined, customAssetsDir: customBaseForm.customAssetsDir || undefined, story: customBaseForm.story || undefined, title: customBaseForm.title || undefined })">
            仅执行基础准备 (production-prepare)
          </button>
        </div>
        <details style="margin-top:16px;text-align:left;">
          <summary>若此编号属于官方 ScenarioScriptDB 的 other 剧情（如 100~901），点此使用官方表导入</summary>
          <div class="production-toolbar" style="margin:10px 0;">
            <label>
              数据源选择
              <select v-model="selectedSourceMode" :disabled="busy">
                <option value="auto">自动检测</option>
                <option value="global">国际服数据源</option>
                <option value="jp">日服数据源</option>
              </select>
            </label>
            <button class="ghost" :disabled="busy" @click="run('production-prepare', { sourceMode: selectedSourceMode })">从官方剧情表导入</button>
          </div>
        </details>
      </template>
      <template v-else>
        <h2>为当前大版本建立干净的制作基线</h2>
        <p class="stage-description">
          自动导入原始剧情；若国际服数据源存在繁中文本，可选择国际服（繁转简+校对）或日服（LLM日译简+校对）；若国际服尚无此剧情，将自动使用日服数据源。
        </p>
        <div class="production-toolbar" style="margin: 12px 0; text-align: left;">
          <label>
            数据源选择
            <select v-model="selectedSourceMode" :disabled="busy">
              <option value="auto">
                自动检测（{{ sourceCheck ? (sourceCheck.globalAvailable ? (sourceCheck.stats?.nonDialogueGlobal ? '国际服可用，无需翻译对白' : '推荐：国际服 繁转简+校对') : '仅日服可用：LLM 日译简+校对') : '检测中…' }}）
              </option>
              <option value="global" :disabled="sourceCheck && !sourceCheck.globalAvailable">
                国际服数据源（OpenCC 繁转简 + LLM 二校）{{ sourceCheck && !sourceCheck.globalAvailable ? ' — 国际服暂无此剧情' : '' }}
              </option>
              <option value="jp">
                日服数据源（LLM 日译简翻译 + 二校）
              </option>
            </select>
          </label>
          <span v-if="sourceCheck" :class="['badge', sourceCheck.globalAvailable ? 'completed' : 'ready']">
            {{ sourceCheck.globalAvailable ? (sourceCheck.stats?.nonDialogueGlobal ? '国际服可用（无对白演出片段）' : `国际服可用（繁中 ${sourceCheck.stats?.twRows || 0} 行）`) : `仅日服可用（日文 ${sourceCheck.stats?.jpRows || '原稿'}）` }}
          </span>
        </div>
        <button class="primary" :disabled="busy" @click="run('production-prepare', { sourceMode: selectedSourceMode })">
          {{ busy ? '自动准备中…' : '自动准备当前片段' }}
        </button>
      </template>
    </section>

    <template v-else>
      <section v-if="section === 'production-overview'" class="production-grid">
        <article class="track-card shared">
          <p class="eyebrow">SHARED BASE</p><h2>自动准备</h2>
          <strong>{{ production.base.rows }} 行 · {{ shortDigest(production.base.digest) }}</strong>
          <span v-if="production.base.baseline?.adopted">已复用存量：{{ production.base.baseline.inherited.TextCn }} 行字幕 · {{ production.base.baseline.preservedVoiceIndices.length }} 条语音</span>
          <span v-else-if="production.base.sourceMode === 'custom'">自定义剧本已导入（{{ production.base.rows }} 行 · 无官方原表依赖）</span>
          <span v-else-if="production.base.sourceMode === 'jp'">日服原稿已导入（待 LLM 日译简 + 二校）</span>
          <span v-else>国际服原稿、繁转简、名称规范化已完成</span>
        </article>
        <article class="track-card cn">
          <p class="eyebrow">CN TRACK</p><h2>简中字幕</h2>
          <strong>{{ cnStateLabel }}</strong>
          <span>{{ production.cn.generationCount }} 次整体生成 · {{ production.cn.editCount }} 次人工微调</span>
          <button class="ghost small" @click="emit('navigate', 'production-cn')">进入字幕线</button>
        </article>
        <article class="track-card voice">
          <p class="eyebrow">VOICE TRACK</p><h2>克隆语音</h2>
          <strong>{{ voiceStateLabel }}</strong>
          <span>说话人、参考音和配音稿分别保存</span>
          <button class="ghost small" @click="emit('navigate', 'production-voice')">进入语音线</button>
        </article>
        <article class="track-card final">
          <p class="eyebrow">ASSEMBLY</p><h2>最终预览</h2>
          <strong>{{ production.assembly.current ? '装配产物为最新' : '等待装配或上游有改动' }}</strong>
          <span>结构、跳转、默认分支仅在这里检查</span>
          <button class="ghost small" @click="emit('navigate', 'production-final')">进入最终预览</button>
        </article>
      </section>

      <section v-else-if="section === 'production-cn'" class="stage-card">
        <div class="stage-heading">
          <div><p class="eyebrow">CN SUBTITLE TRACK</p><h2>简中字幕</h2></div>
          <div style="display:flex;gap:8px;align-items:center;">
            <span class="badge">{{ production.base.sourceMode === 'custom' ? '自定义剧本 · 简中基线' : production.base.sourceMode === 'jp' ? '日服源 · LLM 日译简+二校' : '国际服源 · 繁转简+二校' }}</span>
            <span :class="['badge', production.cn.ready ? 'completed' : 'ready']">{{ cnStateLabel }}</span>
          </div>
        </div>
        <p class="stage-description">
          {{ production.base.sourceMode === 'custom' ? '已采用自定义剧本中的简中字幕基线，可直接在下方人工微调，或按指导调用 LLM 进行整体润色校对。' : production.base.sourceMode === 'jp' ? '第 1 轮由 LLM 结合角色与专有名词表将日文原稿翻译为简中，第 2 轮进行整体校对；通过后人工微调区永久可编辑。' : '两轮 LLM 负责整体校对；整体通过后，人工微调区永久可编辑。微调只会使最终装配失效，不会影响语音线。' }}
        </p>

        <div class="production-toolbar">
          <label>简中校对模型<input v-model.trim="cnModel" placeholder="gemini-4-argon" /></label>
          <label class="wide">整体重做指导意见<textarea v-model="cnGuidance" rows="2" placeholder="不满意时补充方向，再重新生成全部字幕" /></label>
          <button class="primary" :disabled="busy" @click="generateCn">
            {{ production.cn.generationCount ? '按指导整体重新生成' : (production.base.sourceMode === 'jp' ? '运行日译简翻译 + LLM 校对' : '运行两轮 LLM 校对') }}
          </button>
        </div>

        <div v-if="production.base.source !== 'custom-story'" class="production-toolbar">
          <label>重新导入字幕数据源<select v-model="cnSourceMode" :disabled="busy">
            <option value="global">国际服 · 繁中转简中</option>
            <option value="jp">日服 · 日语翻译简中</option>
          </select></label>
          <button class="ghost" :disabled="busy" @click="reimportCnSource">换源并迁移配音</button>
          <small>新建版本重新导入，按日语原文匹配已有配音。无法匹配的台词另行处理。</small>
        </div>
        <p v-if="production.base.voiceMigration" class="stage-description">
          已迁移 {{ production.base.voiceMigration.matchedRows }} 行，
          {{ production.base.voiceMigration.unmatchedIndices.length }} 行待核对。
          <span v-if="production.base.voiceMigration.unmatchedIndices.length">行号 {{ production.base.voiceMigration.unmatchedIndices.map(index => '#' + index).join('、') }}</span>
        </p>

        <details v-if="production.cn.llmRuns?.length" class="history-box" open>
          <summary>LLM 生成记录（{{ production.cn.llmRuns.length }}）</summary>
          <nav class="run-selector" aria-label="简中字幕候选方案">
            <button v-for="run in [...production.cn.llmRuns].reverse()" :key="run.id" :class="{ active: selectedCnRunId === run.id }" @click="selectCnRun(run.id)">
              <b>方案 {{ cnRunNumber(run) }}</b>
              <small>{{ run.model || '默认模型' }} · {{ formatTime(run.generatedAt) }}</small>
              <span v-if="production.cn.approvedRunId === run.id">✓ 已确认</span>
            </button>
          </nav>
          <article v-if="selectedCnRun" class="cn-run-detail">
            <header><b>方案 {{ cnRunNumber(selectedCnRun) }} · {{ selectedCnRun.id }}</b><small>{{ selectedCnRun.model || '默认模型' }} · {{ formatTime(selectedCnRun.generatedAt) }}</small></header>
            <p v-if="selectedCnRun.guidance">指导：{{ selectedCnRun.guidance }}</p>
            <div class="history-change" v-for="change in selectedCnRun.result?.changes || []" :key="`${selectedCnRun.id}-${change.pass}-${change.index}`">
              <b>#{{ change.index }} · 第 {{ change.pass }} 轮</b>
              <div v-if="storyRow(change.index)" class="history-source-reference">
                <p><span>日文原文</span><em lang="ja">{{ storyRow(change.index).TextJp || '（无）' }}</em></p>
                <p><span>繁中原文</span><em>{{ storyRow(change.index).TextTw || '（无）' }}</em></p>
              </div>
              <del>{{ change.before }}</del><ins>{{ change.after }}</ins>
              <small>{{ (change.issueTypes || []).join(' / ') }}<template v-if="change.rationale"> · {{ change.rationale }}</template></small>
            </div>
          </article>
        </details>

        <div v-if="production.cn.ready || production.cn.generationCount" class="fine-tune-head">
          <div><h3>{{ production.cn.ready ? '人工微调' : '当前字幕整体审查 · 方案 ' + cnRunNumber(selectedCnRun) }}</h3><small>{{ production.cn.ready ? '随时可进入；只记录实际发生变化的行' : '逐行对照当前选中方案；确认后才进入人工微调' }}</small></div>
          <div class="cn-review-actions"><input v-model.trim="query" placeholder="筛选行号或文本" /><button v-if="!production.cn.ready" class="accept" :disabled="busy || cnRunLoading || !selectedCnRunId" @click="approveCn">确认采用此方案</button><button v-else-if="production.cn.lastRunId" class="reject" :disabled="busy" @click="revokeCnApproval">撤销确认并清除微调（{{ production.cn.editCount }}）</button><span v-else class="completed-copy">✓ 已采用现有 Viewer 字幕基线</span></div>
        </div>
        <div v-if="production.cn.ready || production.cn.generationCount" class="production-lines cn-comparison-lines">
          <article v-for="row in filteredCnRows" :key="row.index" :class="{ changed: production.cn.ready && cnDraft[row.index] !== row.TextCn }">
            <b>#{{ row.index }}</b>
            <div class="language-cell"><span>日文原文</span><p lang="ja">{{ row.TextJp || '（无）' }}</p></div>
            <div class="language-cell tw"><span>繁中原文</span><p>{{ row.TextTw || '（无）' }}</p></div>
            <div class="language-cell cn"><span>简中字幕</span><textarea v-if="production.cn.ready" v-model="cnDraft[row.index]" rows="2" /><p v-else>{{ row.TextCn || '（无）' }}</p></div>
          </article>
        </div>
        <div v-if="production.cn.ready" class="save-bar">
          <label>本次人工编辑说明<input v-model.trim="cnEditNote" placeholder="必填，例如：根据最终录制节奏缩短字幕" /></label>
          <button class="primary" :disabled="!cnChangedCount" @click="saveCn">保存 {{ cnChangedCount }} 处增量编辑</button>
        </div>
        <HistoryList title="人工字幕编辑记录" :records="production.cn.edits" />
      </section>

      <section v-else-if="section === 'production-voice'" class="voice-stack">
        <section class="stage-card">
          <div class="stage-heading"><div><p class="eyebrow">SPEAKERS & REFERENCES</p><h2>说话人与参考音</h2></div><span :class="['badge', production.voice.speakers.ready ? 'completed' : 'ready']">{{ speakerStateLabel }}</span></div>
          <p class="stage-description">角色信息库可唯一匹配且有日语语音时自动确认。默认显示需要检查或已手动调整的说话人。尚无声音素材的角色可选“暂不配音”，保留画面与字幕。</p>
          <label><input v-model="showAllSpeakers" type="checkbox" /> 显示已自动确认的角色</label>
          <button v-if="!production.voice.speakers.scannedAt" class="primary" :disabled="busy" @click="run('production-speaker-scan')">自动识别说话人</button>
          <button v-else class="ghost small" :disabled="busy" @click="rescanSpeakers">重新扫描说话人</button>
          <button class="ghost small" :disabled="busy" @click="run('production-base-assets')">检查并同步底库资源 (R2)</button>
          <div v-if="production.voice.speakers.scannedAt" class="speaker-review-layout">
            <div class="speaker-exceptions">
              <details class="story-character-reference" open>
                <summary>当前剧情角色名参考（{{ storyCharacterNameReferences.length }}）</summary>
                <p>输入中文名的一部分搜索并选择角色，也可手动填写稳定 key。可补充本篇未实名出场的角色。</p>
                <label>搜索角色<input v-model.trim="customCharacterQuery" placeholder="输入中文名，例如：会长、纺" :disabled="busy || addingCustomCharacter" /></label>
                <small v-if="customCharacterSearching">正在搜索…</small>
                <p v-else-if="customCharacterSearchError">{{ customCharacterSearchError }}</p>
                <div v-else-if="customCharacterMatches.length" class="production-toolbar">
                  <button v-for="character in customCharacterMatches" :key="character.stableKey" type="button" class="ghost small" :disabled="busy || addingCustomCharacter" @click="selectCustomCharacter(character)">{{ character.nameCn }} · {{ character.nameJp }} · {{ character.stableKey }}</button>
                </div>
                <small v-else-if="customCharacterQuery">没有匹配的角色，可换个名字或手动填写稳定 key。</small>
                <form class="production-toolbar" @submit.prevent="addCustomCharacter">
                  <label>角色韩文稳定 key<input v-model.trim="customCharacterKey" placeholder="例如 가짜 총학생회장" required :disabled="busy || addingCustomCharacter" /></label>
                  <label>中文显示名<input v-model.trim="customCharacterName" placeholder="可留空，使用角色库名称" :disabled="busy || addingCustomCharacter" /></label>
                  <button class="ghost small" :disabled="busy || addingCustomCharacter || !customCharacterKey">{{ addingCustomCharacter ? '添加中…' : '添加自定义角色' }}</button>
                </form>
                <div class="story-character-reference-table-wrap">
                  <table>
                    <thead><tr><th>中文名</th><th>日本語名</th><th>한국어名</th><th>韩文稳定 key</th></tr></thead>
                    <tbody>
                      <tr v-for="character in storyCharacterNameReferences" :key="character.stableKey">
                        <td>{{ character.nameCn || '—' }}<small v-if="character.custom"> · 自定义</small></td>
                        <td lang="ja">{{ character.nameJp || '—' }}</td>
                        <td lang="ko">{{ character.nameKr || '—' }}</td>
                        <td><button type="button" class="speaker-key-copy" :class="{ copied: copiedSpeakerKey === character.stableKey }" :title="`复制 ${character.stableKey}`" @click="copySpeakerKey(character.stableKey)"><code>{{ character.stableKey }}</code><span>{{ copiedSpeakerKey === character.stableKey ? '已复制' : '复制' }}</span></button></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
              <div class="speaker-batch-toolbar">
                <label class="speaker-batch-all"><input type="checkbox" :checked="allHumanSpeakersSelected" @change="toggleAllHumanSpeakers($event.target.checked)" /> 全选当前列表</label>
                <b>已选 {{ speakerBatchSelection.size }} 个说话人</b>
                <select v-model="speakerBatchDraft.type">
                  <option value="character">批量映射到角色</option>
                  <option value="npc">批量使用 NPC 音色</option>
                  <option value="silent">批量暂不配音</option>
                </select>
                <select v-if="speakerBatchDraft.type === 'character'" v-model="speakerBatchDraft.stableKey" @change="fillBatchSpeakerCharacterName">
                  <option value="">选择目标角色</option>
                  <option v-for="character in speakerCharacterOptions" :key="character.stableKey" :value="character.stableKey">{{ character.displayName || character.characterName }} · {{ character.stableKey }}</option>
                </select>
                <button class="primary small" :disabled="!speakerBatchSelection.size || speakerBatchSaving || speakerBatchDraft.type === 'character' && !speakerBatchDraft.stableKey" @click="saveSpeakerBatch">{{ speakerBatchSaving ? '正在保存…' : '应用批量映射' }}</button>
              </div>
              <article v-for="item in humanSpeakers" :key="item.stableKey" :class="{ active: activeSpeakerKey === item.stableKey }">
                <header class="speaker-exception-heading">
                  <label class="speaker-batch-select"><input type="checkbox" :checked="speakerBatchSelection.has(item.stableKey)" @change="toggleBatchSpeaker(item.stableKey, $event.target.checked)" /> 批量</label>
                  <div>
                    <b lang="ko">{{ item.sourceSpeaker || '???' }}</b>
                    <span v-if="speakerNameReference(item)" class="speaker-source-name-reference">
                      <em>中文：{{ speakerNameReference(item).nameCn || '—' }}</em>
                      <em lang="ja">日本語：{{ speakerNameReference(item).nameJp || '—' }}</em>
                    </span>
                    <small>{{ speakerIndices(item).length }} 处台词 · {{ item.reason }}</small>
                  </div>
                  <div class="speaker-occurrences">
                    <button v-for="index in speakerIndices(item)" :key="index" :class="['ghost', 'small', { active: activeSpeakerKey === item.stableKey && selectedSpeakerIndex(item) === index }]" @click="locateSpeaker(item, index)">▶ #{{ index }}</button>
                  </div>
                </header>
                <div class="speaker-context-lines">
                  <div v-for="row in speakerContextRows(item)" :key="row.index" :class="{ target: row.index === selectedSpeakerIndex(item) }">
                    <b>#{{ row.index }}</b>
                    <p lang="ja">{{ row.TextJp || '（无日文显示文本）' }}</p>
                    <p>{{ row.TextTw || '（无繁中显示文本）' }}</p>
                    <p>{{ row.TextCn || '（无简中显示文本）' }}</p>
                  </div>
                </div>
                <div v-if="item.inference && item.reason === 'collective-speaker'" class="speaker-inference">
                  <b>{{ item.resolution ? '成员推理 · 已有保存的判断' : item.inference.confidence === 'high' ? '高置信度 · 已预填成员，等待确认' : '成员建议 · 需要人工确认' }}</b>
                  <p>{{ item.inference.reason }}</p>
                  <p v-if="item.inference.members?.length">建议成员：{{ item.inference.members.map(speakerMemberLabel).join('、') }}</p>
                  <p v-else>可核对的场景角色：{{ item.inference.candidates?.map(speakerMemberLabel).join('、') || '暂无明确候选，请手动选择' }}</p>
                  <button v-if="item.inference.members?.length" class="ghost small" @click="useSpeakerSuggestion(item)">填入建议成员</button>
                  <small>{{ item.resolution ? '已有保存的判断；填入建议后仍需保存才生效。' : '保存判断后生效；一键完成采用高置信度团队，其余默认使用 NPC 音色。' }}</small>
                </div>
                <div class="speaker-resolution-fields">
                  <select v-model="speakerDraft[item.stableKey].type">
                    <option value="character">映射到角色</option><option value="npc">使用设计 NPC 音色</option><option value="silent">暂不配音（声音留空）</option><option v-if="item.reason === 'collective-speaker'" value="collective">团体发言成员</option>
                  </select>
                  <select v-if="speakerDraft[item.stableKey].type === 'character'" v-model="speakerDraft[item.stableKey].stableKey" @change="fillSpeakerCharacterName(item)">
                    <option value="">选择目标角色</option>
                    <option v-for="character in speakerCharacterOptions" :key="character.stableKey" :value="character.stableKey">{{ character.displayName || character.characterName }} · {{ character.stableKey }}</option>
                  </select>
                  <input v-if="speakerDraft[item.stableKey].type === 'character'" v-model.trim="speakerDraft[item.stableKey].characterName" placeholder="中文名" />
                  <select v-if="speakerDraft[item.stableKey].type === 'collective'" :value="''" @change="addCollectiveMember(item, $event.target.value); $event.target.value = ''">
                    <option value="">添加团队成员…</option>
                    <option v-for="character in speakerCharacterOptions" :key="character.stableKey" :value="character.stableKey">{{ character.displayName || character.characterName }} · {{ character.stableKey }}</option>
                  </select>
                  <input v-if="speakerDraft[item.stableKey].type === 'collective'" v-model.trim="speakerDraft[item.stableKey].membersText" placeholder="韩文稳定 key，逗号分隔" />
                  <small v-if="speakerDraft[item.stableKey].type === 'silent'">该角色相关台词不准备参考音、不生成语音；画面、字幕和配音稿保留，可随时恢复角色映射。</small>
                  <button class="primary small" @click="saveSpeaker(item)">保存判断</button>
                </div>
              </article>
              <p v-if="!humanSpeakers.length" class="completed-copy">✓ 所有说话人均已自动确认，无需逐条审批</p>
            </div>
            <aside v-if="humanSpeakers.length" class="speaker-context-player">
              <div class="section-title"><div><h3>剧情播放器定位</h3><small v-if="locatedSpeakerIndex !== null">播放器已定位 #{{ locatedSpeakerIndex }}，可前后播放确认出场角色</small><small v-else-if="activeSpeakerIndex !== null">当前查看 #{{ activeSpeakerIndex }}；点击行号后定位播放器</small></div><label class="player-mute-toggle"><input v-model="speakerPlayerMuted" type="checkbox" /> 静音</label></div>
              <StoryPlayer v-if="speakerContextStory" :key="speakerContextPlayerKey" :story="speakerContextStory" :change-index="speakerPlayerIndex" :width="640" :height="360" data-url="https://yuuka.cdn.diyigemt.com/image/ba-all-data" local-resource-url="/resources/" language="Cn" user-name="老师" :story-summary="{ chapterName: String(speakerContextStory.GroupId || ''), summary: '' }" :use-mp3="true" :muted="speakerPlayerMuted" :defer-playback="true" @initiated="handleSpeakerPlayerInitiated" @error="emit('error', $event)" />
              <div v-else class="player-placeholder">正在载入当前剧情播放器…</div>
              <p class="muted">点击左侧任意“▶ #行号”会在同一个播放器内定位，不会重新从剧情开头播放。</p>
            </aside>
          </div>
          <NpcVoiceDesigner v-if="production.voice.speakers.scannedAt" :workspace-id="workspaceId" :speakers="production.voice.speakers.items" :analysis-model="scriptModel" :busy="busy" @error="emit('error', $event)" />
          <div class="reference-summary">
            <div><b>参考音</b><small>{{ production.voice.references.ready ? '已有选择，可随时进入微调' : '等待一键自动准备' }}</small></div>
            <button class="primary" :disabled="!production.voice.speakers.ready || busy" @click="run('production-reference-prepare')">一键拉取并自动选择</button>
            <button class="ghost" :disabled="!production.voice.references.ready" @click="referenceOpen = !referenceOpen">{{ referenceOpen ? '收起微调' : '预览与修改' }}</button>
          </div>
          <div v-if="referenceOpen" class="reference-editor">
            <aside>
              <button v-for="speaker in referenceSpeakers" :key="speaker.stableKey" :class="['ghost', { active: activeReferenceSpeaker === speaker.stableKey }]" @click="loadReference(speaker.stableKey)">{{ speaker.characterName }}<small>{{ speaker.stableKey }}</small></button>
            </aside>
            <section v-if="referenceDetail">
              <div class="section-title">
                <div><h3>{{ referenceDetail.characterName }}</h3><small>已选 {{ referenceSelected.size }} 段 · 预计 {{ referenceSelectedDuration.toFixed(2) }} / {{ referenceDetail.maxDuration }} 秒（含间隔）</small></div>
                <button class="primary small" :disabled="!referenceCanSave || referenceSaving" @click="saveReference">保存选择</button>
              </div>
              <label v-if="referenceDetail.variants?.length">
                <input v-model="syncReferenceVariants" type="checkbox" :disabled="referenceSaving" />
                同步到本章同角色的其他版本（{{ referenceDetail.variants.length }} 个）
              </label>
              <p class="muted">同一服装版本的参考音在各章节共用。<template v-if="syncReferenceVariants">保存时也会覆盖 {{ referenceDetail.variants.join('、') }} 的选择。</template></p>
              <p v-if="referenceSelected.size && !referenceCanSave" role="status">请去掉超时或不可用的片段，再试听或保存。</p>
              <div v-if="referenceCanSave" class="reference-full-preview">
                <b>完整参考语音试听</b>
                <p class="muted">每两段间隔 {{ referenceDetail.gapSeconds }} 秒。试听无需保存。</p>
                <audio :key="referencePreviewUrl" controls preload="none" :src="referencePreviewUrl" aria-label="完整参考语音试听" />
              </div>
              <article v-for="clip in referenceDetail.clips" :key="clip.name">
                <label><input type="checkbox" :checked="referenceSelected.has(clip.name)" :disabled="!referenceSelected.has(clip.name) && !canAddReference(clip)" @change="toggleReference(clip.name, $event.target.checked)" /> {{ clip.name }} <small v-if="clip.duration">{{ clip.duration.toFixed(2) }} 秒</small></label>
                <p>{{ clip.text }}</p><audio controls preload="none" :src="clip.audioUrl" />
              </article>
            </section>
            <p v-else class="muted">选择一个角色查看自动选择结果。参考音改动只使该角色相关语音和最终装配失效。</p>
          </div>
        </section>

        <section class="stage-card">
          <div class="stage-heading"><div><p class="eyebrow">VOICE SCRIPT</p><h2>日语配音稿</h2></div><span :class="['badge', production.voice.script.ready ? 'completed' : 'ready']">{{ scriptStateLabel }}</span></div>
          <p class="stage-description">保留完整日语台词，合并排版换行，连续语气使用简短提示。Drama 3 可对局部词语添加配对表演标签；ZeroTTS 仅去掉这些标签、保留词语。整体通过后，人工文本与“无语音”标记增量保存。</p>
          <div class="production-toolbar">
            <label>配音稿模型<input v-model.trim="scriptModel" placeholder="gemini-3.7-flash" /></label>
            <label>配音稿规则<select v-model="scriptProfile" :disabled="busy"><option value="drama-3">Drama 3 · 支持词级表演</option><option value="standard">S2 Pro / Drama 3 · 情绪提示</option></select></label>
            <label class="wide">整体重做指导意见<textarea v-model="scriptGuidance" rows="2" /></label>
            <button class="primary" :disabled="busy" @click="generateScript">{{ production.voice.script.generationCount ? '按指导整体重新生成' : '生成日语配音稿' }}</button>
          </div>
          <details v-if="production.voice.script.llmRuns?.length" class="history-box" open>
            <summary>配音稿生成记录（{{ production.voice.script.llmRuns.length }}）</summary>
            <nav class="run-selector" aria-label="日语配音稿候选方案">
              <button v-for="run in [...production.voice.script.llmRuns].reverse()" :key="run.id" :class="{ active: selectedScriptRunId === run.id }" @click="selectScriptRun(run.id)">
                <b>方案 {{ scriptRunNumber(run) }}</b>
                <small>{{ run.model || '默认模型' }}<template v-if="run.voiceProfile"> · {{ run.voiceProfile === 'drama-3' ? 'Drama 3 词级表演' : '兼容情绪提示' }}</template> · {{ formatTime(run.generatedAt) }}</small>
                <span v-if="production.voice.script.approvedRunId === run.id">✓ 已确认</span>
              </button>
            </nav>
            <article v-if="selectedScriptRun" class="cn-run-detail">
              <header><b>方案 {{ scriptRunNumber(selectedScriptRun) }} · {{ selectedScriptRun.id }}</b><small>{{ selectedScriptRun.model || '默认模型' }} · {{ formatTime(selectedScriptRun.generatedAt) }}</small></header>
              <p v-if="selectedScriptRun.guidance">指导：{{ selectedScriptRun.guidance }}</p>
              <div class="history-change voice-history-change" v-for="change in selectedScriptRun.result?.changes || []" :key="`${selectedScriptRun.id}-${change.index}`">
                <b>#{{ change.index }}</b><del>{{ change.before }}</del><ins>{{ change.after }}</ins>
              </div>
            </article>
          </details>
          <div v-if="production.voice.script.ready || production.voice.script.generationCount" class="fine-tune-head">
            <div><h3>{{ production.voice.script.ready ? '配音稿人工微调' : '当前配音稿整体审查 · 方案 ' + scriptRunNumber(selectedScriptRun) }}</h3><small>{{ production.voice.script.ready ? '日文原文与中文仅供参考；保存时记录实际改动' : '逐行查看当前选中方案；确认后才进入人工微调' }}</small></div>
            <div class="cn-review-actions"><input v-model.trim="query" placeholder="筛选行号、日文、中文或配音稿" /><button v-if="!production.voice.script.ready" class="accept" :disabled="busy || scriptRunLoading || !selectedScriptRunId" @click="approveScript">确认采用此方案</button><button v-else-if="production.voice.script.lastRunId" class="reject" :disabled="busy" @click="revokeScriptApproval">撤销确认并清除微调（{{ production.voice.script.editCount }}）</button><span v-else class="completed-copy">✓ 已采用现有 Viewer 配音基线</span></div>
          </div>
          <div v-if="production.voice.script.ready || production.voice.script.generationCount" class="production-lines voice-lines">
            <article v-for="row in filteredRows" :key="row.index" :class="{ changed: production.voice.script.ready && scriptDraft[row.index] !== row.TextJpVoice }">
              <b>#{{ row.index }}</b><div class="source-languages"><p><span>日文原文</span><em lang="ja">{{ row.TextJp || '（无）' }}</em></p><p><span>中文参考</span><em>{{ row.TextCn || '（无）' }}</em></p></div>
              <textarea v-if="production.voice.script.ready" v-model="scriptDraft[row.index]" rows="2" lang="ja" />
              <div v-else class="voice-script-preview"><span>生成的配音稿</span><p lang="ja">{{ row.TextJpVoice || '（无配音稿）' }}</p></div>
              <label v-if="production.voice.script.ready" class="skip-control"><input type="checkbox" :checked="skippedSet.has(row.index)" :disabled="production.voice.script.speakerSkippedIndices.includes(row.index)" :title="production.voice.script.speakerSkippedIndices.includes(row.index) ? '该角色已设为暂不配音，请先恢复角色映射' : ''" @change="toggleSkip(row.index, $event.target.checked)" /> 不生成语音</label>
              <span v-else-if="skippedSet.has(row.index)" class="skip-pill">无语音</span>
            </article>
          </div>
          <div v-if="production.voice.script.ready" class="save-bar">
            <label>本次配音稿编辑说明<input v-model.trim="scriptEditNote" placeholder="必填" /></label>
            <button class="primary" :disabled="!scriptChangedCount" @click="saveScript">保存 {{ scriptChangedCount }} 处增量编辑</button>
          </div>
          <HistoryList title="人工配音稿编辑记录" :records="production.voice.script.edits" />
        </section>

        <section class="stage-card">
          <div class="stage-heading"><div><p class="eyebrow">TTS & R2</p><h2>生成、试听与上传</h2></div></div>
          <p class="stage-description">保存参考音选择后，点击下方按钮重新上传该角色的参考音并增量生成相关语音。ZeroTTS 会更新远端参考音；GUFO 直接使用已选择的参考音克隆，匿名 NPC 使用服务默认音色。未改角色的语音继续复用。</p>
          <div class="tts-provider-selection"><b>生成配音</b><label><input v-model="ttsProviders" type="checkbox" value="zerotts" :disabled="busy" /> ZeroTTS</label><label><input v-model="ttsProviders" type="checkbox" value="gufo" :disabled="busy" /> GUFO</label><small>可选一种或两种；TTS 与上传并发，录制串行输出两份。</small></div>
          <template v-if="ttsProviders.includes('gufo')">
            <label>GUFO API 地址<input v-model.trim="gufoUrl" placeholder="http://192.168.0.121:8080/v1" /></label>
            <label>GUFO 模型<input v-model.trim="gufoModel" placeholder="fish-drama-3" /></label>
          </template>
          <button class="ghost" :disabled="!ttsProviders.length || busy" @click="mutate('/voice-outputs', 'PATCH', { providers: ttsProviders })">应用配音选择</button>
          <button class="primary" :disabled="!ttsProviders.length || !voicePrerequisitesReady || busy" @click="run('production-tts', ttsOptions())">增量生成并上传所选配音</button>
          <div class="voice-output-status"><span v-for="(output, provider) in production.voice.outputs" :key="provider" :class="['badge', output.tts.voiceStoryReady ? 'completed' : 'ready']">{{ provider === 'gufo' ? 'GUFO' : 'ZeroTTS' }}：{{ output.tts.completed }}/{{ output.tts.total }} 条 · {{ output.tts.voiceStoryReady ? '已上传' : '待生成或已过期' }} · {{ output.recording.current ? '视频已生成' : '视频待生成' }}</span></div>
          <p v-if="ttsLines.length && !production.voice.tts.current" class="stage-description">
            ℹ️ 当前试听列表显示已保存/已导入的既有音频；由于说话人映射、参考音或配音稿已更新，确认无误后再点击上方「增量生成并上传所选配音」即可按改动增量重配。
          </p>
          <section v-if="volumeSpeakers.length" class="voice-volume-panel">
            <h3>当前视频 · 角色全局音量</h3>
            <p class="stage-description">保留自动计算的角色增益，再叠加角色微调与单句微调。调节后可直接试听；保存会更新播放和录制数据，无需重新合成或上传音频。恢复默认只清除手动微调。两种配音各自保存，团队合声独立调节整体音量。已生成的视频需要重新录制。</p>
            <div v-for="speaker in volumeSpeakers" :key="`${speaker.provider}:${speaker.key}`" class="voice-volume-row">
              <strong>{{ speaker.name }} <small>{{ speaker.provider === 'gufo' ? 'GUFO' : 'ZeroTTS' }}</small></strong>
              <span>自动 {{ speaker.calculated ? gainLabel(speaker.automaticGainDb) : "待计算" }}<small v-if="speaker.baked">（已写入旧音频）</small></span>
              <label>角色微调 <input v-model.number="speaker.gainDb" type="number" min="-24" max="24" step="0.5" :disabled="busy || volumeSaving" :aria-label="`${speaker.name} ${speaker.provider} 角色微调 dB`" /> dB</label>
              <button class="ghost small" :disabled="busy || volumeSaving" @click="saveVolume(speaker.provider, { scope: 'speaker', speakerKey: speaker.key, gainDb: speaker.gainDb })">保存</button>
              <button class="ghost small" :disabled="busy || volumeSaving" @click="saveVolume(speaker.provider, { scope: 'speaker', speakerKey: speaker.key, gainDb: 0 })">恢复默认</button>
            </div>
          </section>
          <div v-if="ttsLines.length" class="tts-audio-list production-audio-list">
            <article v-for="line in ttsLines" :key="line.index" :class="{ skipped: line.skipped, failed: line.outputs.some(output => output.status === 'FAILED') }">
              <b class="tts-line-index">#{{ line.index }}</b>
              <div class="tts-line-copy"><strong>{{ line.speaker }}</strong><p>{{ line.textCn }}</p><small>{{ line.ttsText }}</small></div>
              <div class="tts-line-outputs">
                <div v-for="output in line.outputs" :key="output.provider" class="tts-line-output">
                  <b>{{ output.provider === 'gufo' ? 'GUFO' : 'ZeroTTS' }}</b>
                  <span v-if="output.skipped" class="skip-pill">无语音</span>
                  <VoiceAudio v-else-if="output.audioReady" :src="output.audioUrl" :gain-db="previewGain(output)" :label="`${output.provider === 'gufo' ? 'GUFO' : 'ZeroTTS'} 第 ${line.index} 行试听`" />
                  <span v-else class="badge ready">{{ output.status }}</span>
                  <div v-if="output.audioReady" class="line-volume-controls">
                    <label>单句微调 <input v-model.number="output.lineGainDb" type="number" min="-24" max="24" step="0.5" :disabled="busy || volumeSaving" :aria-label="`${output.provider} 第 ${line.index} 行微调 dB`" /> dB</label>
                    <span>合计 {{ gainLabel(previewGain(output) + Number(output.bakedGainDb || 0)) }}<small v-if="output.bakedGainDb">（含旧音频内增益）</small></span>
                    <button class="ghost small" :disabled="busy || volumeSaving" @click="saveVolume(output.provider, { scope: 'line', index: line.index, gainDb: output.lineGainDb })">保存</button>
                    <button class="ghost small" :disabled="busy || volumeSaving" @click="saveVolume(output.provider, { scope: 'line', index: line.index, gainDb: 0 })">恢复</button>
                  </div>
                  <em v-if="output.error">{{ output.error }}</em>
                </div>
              </div>
            </article>
          </div>
        </section>
      </section>

      <section v-else class="stage-card">
        <div class="stage-heading"><div><p class="eyebrow">FINAL ASSEMBLY & PREVIEW</p><h2>装配与最终预览</h2></div><span :class="['badge', production.assembly.current ? 'completed' : 'ready']">{{ production.assembly.current ? '产物最新' : '需要重新装配' }}</span></div>
        <p class="stage-description">在这里检查剧情结构和完整播放。未设置的录制分支自动使用第一个有效选项，也可在下方更换默认分支。</p>
        <div class="final-readiness">
          <span :class="{ yes: production.cn.ready }">简中字幕</span><span :class="{ yes: production.voice.speakers.ready }">说话人</span><span :class="{ yes: production.voice.references.ready }">参考音</span><span :class="{ yes: production.voice.script.ready }">配音稿</span>
        </div>
        <label>预览配音<select :value="production.voiceOutput.provider" :disabled="busy" @change="selectVoiceOutput($event.target.value)"><option v-for="provider in production.voiceOutput.providers" :key="provider" :value="provider">{{ provider === 'gufo' ? 'GUFO' : 'ZeroTTS' }}</option></select></label>
        <button class="primary" :disabled="!assemblyReady" @click="assemble">装配所选配音产物</button>

        <section class="stage-card" style="margin-top: 14px; padding: 14px;">
          <div class="section-title">
            <div>
              <h3>在线播放器实时预览（StoryPlayer）</h3>
              <small>{{ production.assembly.current ? '正在预览：当前最新装配产物' : '正在预览：当前工作区剧情基线（含自定义 CG/背景/音频路由）' }}</small>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <label class="player-mute-toggle"><input v-model="finalPlayerMuted" type="checkbox" /> 静音</label>
              <button class="ghost small" @click="toggleFinalPlayer">{{ finalPlayerOpen ? '收起实时播放器' : '▶ 加载在线播放器预览' }}</button>
              <button v-if="finalPlayerOpen" class="ghost small" @click="loadFinalPreviewStory(true)">↻ 重新载入</button>
            </div>
          </div>
          <div v-if="finalPlayerOpen" style="margin-top: 12px;">
            <StoryPlayer
              v-if="finalPreviewStory"
              :key="finalPlayerKey"
              :story="finalPreviewStory"
              :width="720"
              :height="405"
              data-url="https://yuuka.cdn.diyigemt.com/image/ba-all-data"
              local-resource-url="/resources/"
              language="Cn"
              user-name="老师"
              :story-summary="{ chapterName: String(finalPreviewStory.GroupId || ''), summary: '' }"
              :use-mp3="true"
              :muted="finalPlayerMuted"
              :defer-playback="false"
              @error="emit('error', $event)"
            />
            <div v-else class="player-placeholder">正在载入实时预览剧情…</div>
          </div>
        </section>

        <section v-if="production.base.importedRecording?.available && !production.recording.current" class="stage-card" style="margin-top: 14px; padding: 14px;">
          <div class="section-title">
            <div>
              <h3>已归档基线成片视频（{{ production.base.importedRecording.name }}）</h3>
              <small>此视频为导入前既有的 4K 成片；已保留未覆盖。若重配了配音或修改字幕，重新装配并点击生成视频即可产出新版。</small>
            </div>
            <a class="ghost small" :href="importedVideoUrl" target="_blank" rel="noopener">新窗口打开</a>
          </div>
          <video style="width:100%;max-width:720px;border-radius:8px;margin-top:8px;" controls preload="metadata" :src="importedVideoUrl" />
        </section>

        <div v-if="production.assembly.current" class="final-review-grid">
          <section>
            <div v-if="production.assembly.inspection.errors.length" class="notice error"><b>结构检查失败</b><span>{{ production.assembly.inspection.errors.join('；') }}</span></div>
            <div v-else class="notice success"><b>结构扫描通过</b><span>未发现缺失的选择响应入口</span></div>
            <article v-for="choice in production.assembly.inspection.choices" :key="choice.index" class="choice-review">
              <b>选择页 #{{ choice.index }}</b>
              <label v-for="option in choice.options.filter(item => item.selectionGroup > 0)" :key="option.key">
                <span>{{ option.textCn || option.textJp }}<small>Group {{ option.selectionGroup }} → #{{ option.responseIndex }}</small></span>
                <input type="radio" :name="`default-${choice.index}`" :checked="Number(production.preview.branches.defaultSelectionGroups[choice.index]) === option.selectionGroup" @change="setDefaultBranch(choice.index, option.selectionGroup)" /> 默认录制
              </label>
            </article>
          </section>
          <section class="final-player-frame">
            <div class="section-title"><div><h3>最终预览视频</h3><small>按默认录制分支生成；支持拖动、暂停和反复查看</small></div><span v-if="production.recording.current" class="badge completed">完整性验收通过</span></div>
            <video v-if="production.recording.current" :key="recordingVideoUrl" controls preload="metadata" :src="recordingVideoUrl" />
            <div v-else class="player-placeholder">{{ finalRecordingReady ? '可以生成预览视频' : '请先完成装配并修复剧情结构问题' }}</div>
            <div v-if="production.recording.current" class="recording-output">
              <div><b>录制方式</b><span>{{ production.recording.recordingMode === 'canvas' ? `Canvas · ${production.recording.adaptiveFrames ? '4K · 可变帧率（最高60fps）' : '4K60'} · ${production.recording.videoCodec === 'av1' ? 'AV1' : 'H.265'}` : '历史录制' }}</span></div>
              <div v-if="production.recording.recordingMode === 'canvas'"><b>编码器</b><span>{{ production.recording.encoderBackend === 'svt-av1' ? 'SVT-AV1' : 'Chrome AV1' }}<template v-if="production.recording.encoderBackend !== 'svt-av1'"> · 缓冲 {{ production.recording.encoderQueue ?? 4 }} 帧</template></span></div>
              <div><b>当前版本视频</b><code>{{ production.recording.output }}</code></div>
              <div v-if="production.recording.sourceOutput"><b>录制脚本原始输出</b><code>{{ production.recording.sourceOutput }}</code></div>
              <a class="ghost small" :href="recordingVideoUrl" target="_blank" rel="noopener">打开视频</a>
              <button class="ghost small" @click="revealRecording">在 Finder 中显示</button>
            </div>
            <p class="muted">超分辨率离线录制 · 4K / 最高60fps / AV1</p>
            <label class="canvas-recording-toggle"><input v-model="adaptiveFrames" type="checkbox" :disabled="busy" /> 静态帧合并（推荐 · 动态画面最高60fps）</label>
            <label class="canvas-recording-toggle">AV1 编码器
              <select v-model="encoderBackend" :disabled="busy"><option value="webcodecs">Chrome AV1（默认）</option><option value="svt-av1">SVT-AV1（实验）</option></select>
            </label>
            <label v-if="encoderBackend === 'webcodecs'" class="canvas-recording-toggle">编码缓冲
              <select v-model.number="encoderQueue" :disabled="busy"><option :value="4">4 帧（原设置）</option><option :value="12">12 帧（默认）</option><option :value="24">24 帧（更多内存）</option></select>
            </label>
            <p v-if="encoderBackend === 'svt-av1'" class="muted">SVT-AV1 使用不同的画质策略，原始帧传输有额外开销；当前 Mac 短片实测较慢，长片建议先使用 Chrome AV1。仍输出 4K、最高60fps、8-bit AV1。</p>
            <p class="muted">确认静止时复用画面，存在动态资源或动画时逐帧生成。关闭静态帧合并可使用固定60fps。包含选择项、自动点击动画及弹出图片，素材超分后缓存。嵌入视频暂不支持，会在开始渲染前提示。</p>
            <div class="final-preview-actions">
              <button class="primary" :disabled="!finalRecordingReady || busy" @click="run('production-record', { subtitle: 'cn', recordingMode: 'canvas', adaptiveFrames, encoderBackend, encoderQueue, force: production.recording.allCurrent ?? production.recording.current })">{{ (production.recording.allCurrent ?? production.recording.current) ? '重新生成' : '生成' }}所选配音视频（{{ production.voiceOutput.providers.length }} 份）</button>
              <button v-if="production.recording.current && !production.preview.complete" class="accept" :disabled="busy" @click="completePreview">确认视频预览通过</button>
              <span v-if="production.preview.complete" class="completed-copy">✓ 当前视频已人工确认</span>
            </div>
            <p class="muted">发现问题时直接返回简中字幕、配音稿或参考音微调；重新装配后当前视频和确认状态会自动过期。</p>
          </section>
        </div>
        <div v-if="production.recording.current && production.preview.complete" class="publish-warning"><b>预览视频已确认</b><p>现在可以把同一份装配写入播放器使用的正式剧情目录；主线会同时更新页面索引，不会再次录制视频。</p><button class="primary" @click="materializeStory">生成正式剧情文件</button><span v-if="production.publicArtifact.current" class="completed-copy">✓ 正式文件与当前装配一致</span></div>
        <section v-if="production.recording.current && production.preview.complete && production.publicArtifact.current" class="post-production">
          <div class="section-title"><div><p class="eyebrow">POST PRODUCTION</p><h2>录制与收尾</h2></div><small>每一步都有独立产物判定</small></div>
          <article><b>01</b><div><strong>正式剧情 JSON</strong><small>当前装配已经写入 public/story</small></div><span class="badge completed">已完成</span></article>
          <article v-if="isEventStory"><b>02</b><div><strong>活动索引</strong><small>同一活动未完成全部章节时也可重复更新</small></div><span :class="['badge', production.eventIndex.current ? 'completed' : 'ready']">{{ production.eventIndex.current ? '已更新' : '待执行' }}</span><button class="ghost" :disabled="busy" @click="run('production-event-index')">更新活动索引</button></article>
          <article v-if="isMainStory"><b>02</b><div><strong>主线索引</strong><small>正式文件生成时已自动合并到页面增量索引</small></div><span class="badge completed">已更新</span></article>
          <article><b>03</b><div><strong>录制默认分支</strong><small>未设置时自动使用第一个有效选项；录制前再次校验</small></div><span class="badge completed">已设置</span></article>
          <article><b>04</b><div><strong>简中视频</strong><small>最终预览使用的视频即为正式录制产物</small></div><span class="badge completed">已录制并确认</span></article>
          <article><b>05</b><div><strong>视频产物验收</strong><small>ffprobe 元数据检查与 FFmpeg 全量解码</small><template v-if="production.recording.current"><code>{{ production.recording.output }}</code></template></div><span :class="['badge', production.recording.current ? 'completed' : 'locked']">{{ production.recording.current ? '验收通过' : '等待录制' }}</span></article>
          <article><b>06</b><div><strong>剧情封面</strong><small>录制完成后选择或上传当前片段的正式封面</small></div><span :class="['badge', status?.cover.complete ? 'completed' : 'ready']">{{ status?.cover.complete ? '已选择' : '待选择' }}</span></article>
          <p class="muted">流程在通过完整性验收的 MP4 和封面产物处结束，不包含视频发布步骤。</p>
        </section>
        <CoverPanel
          v-if="production.recording.current && production.preview.complete && production.publicArtifact.current"
          :workspace-id="workspaceId"
          @open-cover-studio="emit('open-cover-studio', status?.workspace.identity.storyId)"
          @error="emit('error', $event)"
        />
      </section>
    </template>
  </section>
</template>

<script setup lang="ts">
import { initialTtsProviders, rememberTtsProviders } from "../../lib/tts-provider-defaults.mjs";
import VoiceAudio from "./VoiceAudio.vue";
import NpcVoiceDesigner from './NpcVoiceDesigner.vue';
import { computed, defineComponent, h, nextTick, onMounted, ref, watch } from "vue";
import StoryPlayer from "ba-story-player";
import { parseCollectiveMemberKeys } from "../../lib/collective-members.mjs";
import CoverPanel from "./CoverPanel.vue";

const props = defineProps({ workspaceId: String, section: String, busy: Boolean, latestJob: Object, status: Object });
const emit = defineEmits(["run", "error", "navigate", "changed", "open-cover-studio"]);
const exists = ref(false); const production = ref(null); const loaded = ref(false); const loading = ref(false);
const sourceCheck = ref<any>(null); const selectedSourceMode = ref(props.status?.workspace?.versions?.find(version => version.active)?.sourceMode || "auto");
const legacyModel = localStorage.getItem("story-workbench-llm-model") || "gemini-3.7-flash";
const ttsProviders = ref<string[]>(initialTtsProviders(localStorage));
const gufoUrl = ref(localStorage.getItem("story-workbench-gufo-url") || "http://192.168.0.121:8080/v1");
const gufoModel = ref(localStorage.getItem("story-workbench-gufo-model") || "fish-drama-3");
function ttsOptions() {
  rememberTtsProviders(localStorage, [...ttsProviders.value]);
  localStorage.setItem("story-workbench-gufo-url", gufoUrl.value);
  localStorage.setItem("story-workbench-gufo-model", gufoModel.value);
  return { ttsProviders: [...ttsProviders.value], gufoUrl: gufoUrl.value, gufoModel: gufoModel.value };
}
const cnModel = ref((localStorage.getItem("story-workbench-cn-llm-model") === "gemini-3.1-pro-preview" ? "gemini-4-argon" : localStorage.getItem("story-workbench-cn-llm-model")) || "gemini-4-argon");
const scriptModel = ref(localStorage.getItem("story-workbench-voice-script-llm-model") || legacyModel);
const scriptProfile = ref(localStorage.getItem("story-workbench-voice-script-profile") === "standard" ? "standard" : "drama-3");
const cnSourceMode = ref("global");
const cnGuidance = ref(""); const scriptGuidance = ref(""); const query = ref("");
const cnDraft = ref({}); const scriptDraft = ref({}); const speakerDraft = ref({});
const selectedCnRunId = ref(""); const selectedCnRun = ref(null); const cnRunLoading = ref(false);
const selectedScriptRunId = ref(""); const selectedScriptRun = ref(null); const scriptRunLoading = ref(false);
const cnEditNote = ref(""); const scriptEditNote = ref(""); const referenceOpen = ref(false);
const ttsLines = ref([]);
const volumeSpeakers = ref([]);
const volumeSaving = ref(false);
const gainLabel = value => `${Number(value) > 0 ? '+' : ''}${Number(value || 0).toFixed(1)} dB`;
function previewGain(output) {
  const speaker = volumeSpeakers.value.find(item => item.provider === output.provider && item.key === output.speakerKey);
  return Number(output.automaticGainDb || 0) + Number(speaker?.gainDb || 0) + Number(output.lineGainDb || 0);
}
async function saveVolume(provider, patch) {
  const gainDb = Number(patch.gainDb);
  if (patch.gainDb === '' || !Number.isFinite(gainDb) || Math.abs(gainDb) > 24) { emit('error', new Error('音量微调范围为 -24 到 +24 dB')); return; }
  volumeSaving.value = true;
  try {
    await api(`/tts/volume?voiceOutput=${encodeURIComponent(provider)}`, { method: 'PATCH', body: JSON.stringify({ ...patch, gainDb }) });
    await load(); emit('changed');
  } catch (cause) { emit('error', cause); }
  finally { volumeSaving.value = false; }
}
const adaptiveFrames = ref(true);
const encoderBackend = ref('webcodecs');
const encoderQueue = ref(12);
const activeReferenceSpeaker = ref(""); const referenceDetail = ref(null); const referenceSelected = ref(new Set());
const syncReferenceVariants = ref(false);
const referenceSaving = ref(false);
const selectedReferenceClips = computed(() => (referenceDetail.value?.clips ?? []).filter(clip => referenceSelected.value.has(clip.name)));
const referenceSelectedDuration = computed(() => selectedReferenceClips.value.reduce((sum, clip) => sum + clip.duration, 0)
  + Math.max(0, referenceSelected.value.size - 1) * (referenceDetail.value?.gapSeconds ?? 0));
const referenceCanSave = computed(() => referenceSelected.value.size > 0
  && selectedReferenceClips.value.length === referenceSelected.value.size
  && selectedReferenceClips.value.every(clip => clip.duration > 0 && clip.text)
  && Number(referenceSelectedDuration.value.toFixed(6)) <= referenceDetail.value.maxDuration);
const referencePreviewUrl = computed(() => `/api/workspaces/${encodeURIComponent(props.workspaceId)}/production/references/${encodeURIComponent(activeReferenceSpeaker.value)}?combined=${encodeURIComponent(JSON.stringify([...referenceSelected.value]))}`);
const speakerContextStory = ref(null); const speakerPlayerIndex = ref(undefined);
const activeSpeakerKey = ref(""); const activeSpeakerIndex = ref(null); const speakerOccurrenceSelection = ref({});
const speakerPlayerReady = ref(false); const pendingSpeakerIndex = ref(null); const locatedSpeakerIndex = ref(null);
let startSpeakerPlayback: ((index?: number) => void) | null = null;
const speakerPlayerMuted = ref(true);
const copiedSpeakerKey = ref("");
const speakerBatchSelection = ref(new Set());
const speakerBatchDraft = ref({ type: "character", stableKey: "", characterName: "" });
const speakerBatchSaving = ref(false);
let copiedSpeakerKeyTimer: number | undefined;

const HistoryList = defineComponent({ props: { title: String, records: Array }, setup(inner) { return () => h("details", { class: "history-box" }, [h("summary", `${inner.title}（${inner.records?.length || 0}）`), ...(inner.records || []).slice().reverse().map(record => h("article", [h("header", [h("b", record.id), h("small", formatTime(record.editedAt))]), h("p", record.note || "无说明"), h("pre", JSON.stringify(record.changes || record.skipDecision || {}, null, 2))]))]); } });

async function api(suffix, options = {}) { const response = await fetch(`/api/workspaces/${encodeURIComponent(props.workspaceId)}/production${suffix}`, { headers: { "Content-Type": "application/json" }, ...options }); const payload = await response.json(); if (!response.ok) throw new Error(payload.message || payload.error); return payload; }
async function checkSourceAvailability() {
  const storyId = props.status?.workspace?.identity?.storyId;
  if (!storyId) { sourceCheck.value = null; return; }
  try {
    const res = await fetch(`/api/story-source-check?storyId=${encodeURIComponent(storyId)}`);
    const payload = await res.json();
    if (res.ok) sourceCheck.value = payload.availability;
  } catch { sourceCheck.value = null; }
}
async function load() { if (!props.workspaceId) return; loading.value = true; try { const payload = await api(""); exists.value = payload.exists; production.value = payload.production; if (production.value?.voiceOutput) ttsProviders.value = [...production.value.voiceOutput.providers]; if (!exists.value) await checkSourceAvailability(); syncDrafts(); await syncSelectedCnRun(); await syncSelectedScriptRun(); if (production.value) await loadTtsLines(); else ttsLines.value = []; if (props.section === "production-voice" && production.value?.voice.speakers.scannedAt) await loadSpeakerContextStory(); loaded.value = true; } catch (cause) { emit("error", cause); } finally { loading.value = false; } }
async function loadTtsLines() {
  const providers = production.value.voiceOutput.providers;
  const results = await Promise.all(providers.map(async provider => ({
    provider, ...(await api(`/tts/lines?voiceOutput=${encodeURIComponent(provider)}`)),
  })));
  volumeSpeakers.value = results.flatMap(result => (result.volumeSpeakers || []).map(speaker => ({ ...speaker, provider: result.provider })));
  const rows = new Map();
  for (const result of results) for (const line of result.lines) {
    if (!rows.has(line.index)) rows.set(line.index, { ...line, outputs: [] });
    rows.get(line.index).outputs.push({ ...line, provider: result.provider });
  }
  ttsLines.value = [...rows.values()].sort((a, b) => a.index - b.index).map(row => ({
    ...row,
    outputs: providers.map(provider => row.outputs.find(output => output.provider === provider) || {
      provider, status: 'NOT_CREATED', audioReady: false, skipped: row.skipped,
    }),
  }));
}
async function loadSpeakerContextStory() { if (speakerContextStory.value) return; speakerContextStory.value = (await api("/context-story")).story; }
function syncDrafts() { if (!production.value) return; cnDraft.value = Object.fromEntries(production.value.story.map(row => [row.index, row.TextCn])); scriptDraft.value = Object.fromEntries(production.value.story.map(row => [row.index, row.TextJpVoice])); speakerDraft.value = Object.fromEntries(production.value.voice.speakers.items.map(item => [item.stableKey, { type: item.resolution?.type || (item.reason === "collective-speaker" ? "collective" : "character"), stableKey: item.resolution?.stableKey || "", characterName: item.resolution?.characterName || "", membersText: (item.resolution?.members || (item.inference?.confidence === "high" ? item.inference.members : []) || []).join(", ") }])); const first = humanSpeakers.value[0]; if (first && !activeSpeakerKey.value) { activeSpeakerKey.value = first.stableKey; activeSpeakerIndex.value = speakerIndices(first)[0] ?? null; speakerOccurrenceSelection.value[first.stableKey] = activeSpeakerIndex.value; } }
function run(action, params = {}) { emit("run", action, ['production-reference-prepare', 'production-tts'].includes(action) ? { npcAnalysisModel: scriptModel.value, ...params } : params); }
function rescanSpeakers() { if (!window.confirm("重新扫描会更新成员建议并保留已保存的说话人判断；不会自动重跑参考音或 TTS。确认继续？")) return; run("production-speaker-scan"); }
function persistModel(target, storageKey, defaultModel = "gemini-3.7-flash") { if (!target.value) target.value = defaultModel; localStorage.setItem(storageKey, target.value); return target.value; }
async function mutate(suffix, method, body) { try { await api(suffix, { method, body: JSON.stringify(body) }); await load(); emit("changed"); } catch (cause) { emit("error", cause); } }
async function reimportCnSource() {
  if (!window.confirm("新建版本并重新导入所选字幕源，按日语原文迁移配音。原版本可随时切回，字幕需重新生成并确认。继续？")) return;
  try {
    await api("/cn/reimport", { method: "POST", body: JSON.stringify({ sourceMode: cnSourceMode.value, confirmed: true }) });
    speakerContextStory.value = null;
    selectedCnRun.value = null; selectedCnRunId.value = "";
    selectedScriptRun.value = null; selectedScriptRunId.value = "";
    await load(); emit("changed");
  } catch (cause) { emit("error", cause); }
}
function generateCn() { const model = persistModel(cnModel, "story-workbench-cn-llm-model", "gemini-4-argon"); run("production-cn-generate", { model, guidance: cnGuidance.value, refreshCache: Boolean(production.value.cn.generationCount) }); }
function generateScript() { const model = persistModel(scriptModel, "story-workbench-voice-script-llm-model"); localStorage.setItem("story-workbench-voice-script-profile", scriptProfile.value); run("production-voice-script-generate", { model, guidance: scriptGuidance.value, voiceProfile: scriptProfile.value }); }
function approveCn() { mutate("/cn/approve", "POST", { runId: selectedCnRunId.value }); } function approveScript() { mutate("/voice-script/approve", "POST", { runId: selectedScriptRunId.value }); }
function revokeCnApproval() { const count = Number(production.value?.cn.editCount || 0); if (!window.confirm(`撤销当前简中方案确认，并永久清除 ${count} 条人工微调记录？LLM 生成方案不会删除。`)) return; mutate("/cn/revoke-approval", "POST", {}); }
function revokeScriptApproval() { const count = Number(production.value?.voice.script.editCount || 0); if (!window.confirm(`撤销当前配音稿方案确认，并永久清除 ${count} 条人工微调记录和手动无语音标记？LLM 生成方案不会删除。`)) return; mutate("/voice-script/revoke-approval", "POST", {}); }
const scriptReviewRows = computed(() => { const rows = production.value?.story || []; if (production.value?.voice.script.ready || !selectedScriptRun.value?.rows) return rows; return rows.map(row => ({ ...row, TextJpVoice: selectedScriptRun.value.rows[row.index]?.text ?? row.TextJpVoice })); });
const filteredRows = computed(() => { const rows = scriptReviewRows.value; const needle = query.value.toLowerCase(); return needle ? rows.filter(row => String(row.index) === needle || [row.TextJp, row.TextTw, row.TextCn, row.TextJpVoice].some(value => String(value).toLowerCase().includes(needle))) : rows; });
const cnReviewRows = computed(() => { const rows = production.value?.story || []; if (production.value?.cn.ready || !selectedCnRun.value?.rows) return rows; return rows.map(row => ({ ...row, TextCn: selectedCnRun.value.rows[row.index]?.text ?? row.TextCn })); });
const filteredCnRows = computed(() => { const needle = query.value.toLowerCase(); return needle ? cnReviewRows.value.filter(row => String(row.index) === needle || [row.TextJp, row.TextTw, row.TextCn].some(value => String(value).toLowerCase().includes(needle))) : cnReviewRows.value; });
function storyRow(index) { return production.value?.story.find(row => Number(row.index) === Number(index)); }
function cnRunNumber(run) { if (!run) return "–"; const index = production.value?.cn.llmRuns?.findIndex(candidate => candidate.id === run.id) ?? -1; return index >= 0 ? index + 1 : "–"; }
function normalizeCnRunId(value) { return String(value || "").replace(/\.json$/u, ""); }
async function selectCnRun(runId) { const normalizedId = normalizeCnRunId(runId); if (!normalizedId || selectedCnRun.value?.id === normalizedId && selectedCnRun.value?.rows) return; cnRunLoading.value = true; try { selectedCnRunId.value = normalizedId; selectedCnRun.value = (await api(`/cn/runs/${encodeURIComponent(normalizedId)}`)).run; } catch (cause) { emit("error", cause); } finally { cnRunLoading.value = false; } }
async function syncSelectedCnRun() { const runs = production.value?.cn.llmRuns || []; if (!runs.length) { selectedCnRunId.value = ""; selectedCnRun.value = null; return; } const preferred = normalizeCnRunId(production.value.cn.approvedRunId || production.value.cn.lastRunId || runs.at(-1).id); if (!runs.some(run => run.id === selectedCnRunId.value) || production.value.cn.ready) selectedCnRunId.value = preferred; await selectCnRun(selectedCnRunId.value); }
function scriptRunNumber(run) { if (!run) return "–"; const index = production.value?.voice.script.llmRuns?.findIndex(candidate => candidate.id === run.id) ?? -1; return index >= 0 ? index + 1 : "–"; }
async function selectScriptRun(runId) { const normalizedId = normalizeCnRunId(runId); if (!normalizedId || selectedScriptRun.value?.id === normalizedId && selectedScriptRun.value?.rows) return; scriptRunLoading.value = true; try { selectedScriptRunId.value = normalizedId; selectedScriptRun.value = (await api(`/voice-script/runs/${encodeURIComponent(normalizedId)}`)).run; } catch (cause) { emit("error", cause); } finally { scriptRunLoading.value = false; } }
async function syncSelectedScriptRun() { const runs = production.value?.voice.script.llmRuns || []; if (!runs.length) { selectedScriptRunId.value = ""; selectedScriptRun.value = null; return; } const preferred = normalizeCnRunId(production.value.voice.script.approvedRunId || production.value.voice.script.lastRunId || runs.at(-1).id); if (!runs.some(run => run.id === selectedScriptRunId.value) || production.value.voice.script.ready) selectedScriptRunId.value = preferred; await selectScriptRun(selectedScriptRunId.value); }
const cnChangedCount = computed(() => (production.value?.story || []).filter(row => cnDraft.value[row.index] !== row.TextCn).length);
const scriptChangedCount = computed(() => (production.value?.story || []).filter(row => scriptDraft.value[row.index] !== row.TextJpVoice).length);
function saveCn() { const changes = production.value.story.filter(row => cnDraft.value[row.index] !== row.TextCn).map(row => ({ index: row.index, text: cnDraft.value[row.index] })); mutate("/cn", "PATCH", { changes, note: cnEditNote.value }); }
function saveScript() { const changes = production.value.story.filter(row => scriptDraft.value[row.index] !== row.TextJpVoice).map(row => ({ index: row.index, text: scriptDraft.value[row.index] })); mutate("/voice-script", "PATCH", { changes, note: scriptEditNote.value }); }
const customCharacterKey = ref("");
const customCharacterName = ref("");
const customCharacterQuery = ref("");
const customCharacterMatches = ref([]);
const customCharacterSearching = ref(false);
const customCharacterSearchError = ref("");
watch([customCharacterQuery, () => props.workspaceId], ([query], previous, onCleanup) => {
  let stale = false;
  customCharacterMatches.value = [];
  customCharacterSearchError.value = "";
  customCharacterSearching.value = Boolean(query);
  const timer = setTimeout(async () => {
    if (!query) return;
    try {
      const result = await api(`/character-references?query=${encodeURIComponent(query)}`);
      if (!stale) customCharacterMatches.value = result.items;
    } catch (cause) { if (!stale) customCharacterSearchError.value = cause.message; }
    finally { if (!stale) customCharacterSearching.value = false; }
  }, 200);
  onCleanup(() => { stale = true; clearTimeout(timer); });
});
function selectCustomCharacter(character) {
  customCharacterKey.value = character.stableKey;
  customCharacterName.value = character.nameCn;
}
const addingCustomCharacter = ref(false);
async function addCustomCharacter() {
  addingCustomCharacter.value = true;
  try {
    await api("/character-references", { method: "POST", body: JSON.stringify({ stableKey: customCharacterKey.value, nameCn: customCharacterName.value }) });
    customCharacterKey.value = ""; customCharacterName.value = ""; customCharacterQuery.value = "";
    await load(); emit("changed");
  } catch (cause) { emit("error", cause); }
  finally { addingCustomCharacter.value = false; }
}
const showAllSpeakers = ref(false);
const humanSpeakers = computed(() => production.value?.voice.speakers.items.filter(item =>
  showAllSpeakers.value || item.requiresHuman || item.resolvedAt || item.resolution?.type === "silent"
) || []);
const storyCharacterNameReferences = computed(() => production.value?.voice.speakers.characterNameReferences || []);
const storyCharacterNameReferenceByKey = computed(() => new Map(storyCharacterNameReferences.value.map(item => [item.stableKey, item])));
function speakerNameReference(item) { return storyCharacterNameReferenceByKey.value.get(item.sourceSpeaker) || storyCharacterNameReferenceByKey.value.get(item.stableKey); }
const speakerContextPlayerKey = computed(() => `${props.workspaceId}:${production.value?.base.digest || "context"}`);
function speakerIndices(item) { return [...new Set((item.storyIndices || (Number.isSafeInteger(item.storyIndex) ? [item.storyIndex] : [])).map(Number).filter(Number.isSafeInteger))]; }
function selectedSpeakerIndex(item) { return Number.isSafeInteger(speakerOccurrenceSelection.value[item.stableKey]) ? speakerOccurrenceSelection.value[item.stableKey] : (speakerIndices(item)[0] ?? null); }
function speakerContextRows(item) { const index = selectedSpeakerIndex(item); const rows = (production.value?.story || []).filter(row => row.TextJp || row.TextTw || row.TextCn); const position = rows.findIndex(row => row.index === index); if (position < 0) return (production.value?.story || []).slice(Math.max(0, index - 2), index + 3); return rows.slice(Math.max(0, position - 2), position + 3); }
async function applySpeakerPlayerIndex(index) {
  if (startSpeakerPlayback) {
    const start = startSpeakerPlayback;
    startSpeakerPlayback = null;
    start(index);
  } else {
    speakerPlayerIndex.value = undefined;
    await nextTick();
    speakerPlayerIndex.value = index;
  }
  locatedSpeakerIndex.value = index;
}
async function locateSpeaker(item, index) { activeSpeakerKey.value = item.stableKey; activeSpeakerIndex.value = index; speakerOccurrenceSelection.value = { ...speakerOccurrenceSelection.value, [item.stableKey]: index }; await loadSpeakerContextStory(); if (!speakerPlayerReady.value) { pendingSpeakerIndex.value = index; return; } await applySpeakerPlayerIndex(index); }
async function handleSpeakerPlayerInitiated(startPlayback: (index?: number) => void) { startSpeakerPlayback = startPlayback; speakerPlayerReady.value = true; if (!Number.isSafeInteger(pendingSpeakerIndex.value)) return; const index = pendingSpeakerIndex.value; pendingSpeakerIndex.value = null; await applySpeakerPlayerIndex(index); }
function resetSpeakerPlayer() { startSpeakerPlayback = null; speakerPlayerReady.value = false; speakerPlayerIndex.value = undefined; pendingSpeakerIndex.value = null; locatedSpeakerIndex.value = null; }
watch(speakerContextPlayerKey, resetSpeakerPlayer);
const knownSpeakers = computed(() => { const byKey = new Map(); for (const item of production.value?.voice.speakers.items || []) if (item.resolution?.type === "character") byKey.set(item.resolution.stableKey, item.resolution); return [...byKey.values()]; });
const speakerCharacterOptions = computed(() => {
  const isUsableCharacter = item => item?.stableKey && item.stableKey !== "???" && item.characterName !== "？？？";
  const byKey = new Map(knownSpeakers.value.filter(isUsableCharacter).map(item => [item.stableKey, item]));
  for (const item of storyCharacterNameReferences.value) {
    const candidate = {
      stableKey: item.stableKey,
      displayName: item.nameCn,
      characterName: item.characterName || item.nameCn || item.nameJp || item.nameKr || item.stableKey,
    };
    if (isUsableCharacter(candidate) && (!byKey.has(item.stableKey) || item.custom)) byKey.set(item.stableKey, candidate);
  }
  return [...byKey.values()].sort((left, right) =>
    String(left.characterName).localeCompare(String(right.characterName), "zh-CN"));
});
const allHumanSpeakersSelected = computed(() =>
  humanSpeakers.value.length > 0 && humanSpeakers.value.every(item => speakerBatchSelection.value.has(item.stableKey)));
const referenceSpeakers = computed(() => { const byKey = new Map(knownSpeakers.value.map(item => [item.stableKey, item])); for (const item of production.value?.voice.speakers.items || []) { if (item.resolution?.type === "collective") for (const stableKey of item.resolution.members || []) if (!byKey.has(stableKey)) byKey.set(stableKey, { stableKey, characterName: stableKey }); } return [...byKey.values()]; });
watch(referenceSpeakers, speakers => {
  if (activeReferenceSpeaker.value && !speakers.some(item => item.stableKey === activeReferenceSpeaker.value)) {
    activeReferenceSpeaker.value = "";
    referenceDetail.value = null;
    referenceSelected.value = new Set();
  }
});
function fillSpeakerCharacterName(item) { const draft = speakerDraft.value[item.stableKey]; if (!draft || draft.type !== "character") return; const known = speakerCharacterOptions.value.find(candidate => candidate.stableKey === draft.stableKey); if (known) draft.characterName = known.characterName; }
async function copyText(value) { const textarea = document.createElement("textarea"); textarea.value = value; textarea.style.position = "fixed"; textarea.style.opacity = "0"; document.body.appendChild(textarea); textarea.select(); const copied = document.execCommand("copy"); textarea.remove(); if (copied) return; if (navigator.clipboard) { await navigator.clipboard.writeText(value); return; } throw new Error("无法复制韩文稳定 key，请手动选择文本复制"); }
async function copySpeakerKey(stableKey) { try { await copyText(stableKey); copiedSpeakerKey.value = stableKey; window.clearTimeout(copiedSpeakerKeyTimer); copiedSpeakerKeyTimer = window.setTimeout(() => { if (copiedSpeakerKey.value === stableKey) copiedSpeakerKey.value = ""; }, 1600); } catch (cause) { emit("error", cause); } }
function speakerMemberLabel(key) { const character = speakerCharacterOptions.value.find(item => item.stableKey === key); return character ? `${character.characterName} (${key})` : key; }
function addCollectiveMember(item, key) { if (!key) return; const draft = speakerDraft.value[item.stableKey]; draft.membersText = [...new Set([...parseCollectiveMemberKeys(draft.membersText), key])].join(", "); }
function useSpeakerSuggestion(item) { speakerDraft.value[item.stableKey] = { ...speakerDraft.value[item.stableKey], type: "collective", membersText: (item.inference?.members || []).join(", ") }; }
function saveSpeaker(item) { fillSpeakerCharacterName(item); const draft = speakerDraft.value[item.stableKey]; const resolution = draft.type === "collective" ? { type: "collective", members: parseCollectiveMemberKeys(draft.membersText) } : draft; mutate(`/speakers/${encodeURIComponent(item.stableKey)}`, "PATCH", { resolution, note: "人工确认说话人例外" }); }
function toggleBatchSpeaker(stableKey, checked) { const next = new Set(speakerBatchSelection.value); if (checked) next.add(stableKey); else next.delete(stableKey); speakerBatchSelection.value = next; }
function toggleAllHumanSpeakers(checked) { speakerBatchSelection.value = checked ? new Set(humanSpeakers.value.map(item => item.stableKey)) : new Set(); }
function fillBatchSpeakerCharacterName() { const known = speakerCharacterOptions.value.find(item => item.stableKey === speakerBatchDraft.value.stableKey); speakerBatchDraft.value.characterName = known?.characterName || ""; }
async function saveSpeakerBatch() {
  fillBatchSpeakerCharacterName();
  const stableKeys = [...speakerBatchSelection.value];
  if (!stableKeys.length) return;
  const resolution = ["npc", "silent"].includes(speakerBatchDraft.value.type)
    ? { type: speakerBatchDraft.value.type }
    : { type: "character", stableKey: speakerBatchDraft.value.stableKey, characterName: speakerBatchDraft.value.characterName };
  speakerBatchSaving.value = true;
  try {
    await api("/speakers", { method: "PATCH", body: JSON.stringify({ stableKeys, resolution, note: `批量确认 ${stableKeys.length} 个说话人` }) });
    speakerBatchSelection.value = new Set();
    await load();
    emit("changed");
  } catch (cause) { emit("error", cause); }
  finally { speakerBatchSaving.value = false; }
}
async function loadReference(stableKey) { try { referenceDetail.value = null; syncReferenceVariants.value = false; activeReferenceSpeaker.value = stableKey; const detail = await api(`/references/${encodeURIComponent(stableKey)}`); if (activeReferenceSpeaker.value !== stableKey) return; referenceDetail.value = detail; referenceSelected.value = new Set(detail.selected); } catch (cause) { emit("error", cause); } }
function canAddReference(clip) {
  const gap = referenceSelected.value.size ? referenceDetail.value.gapSeconds : 0;
  return clip.duration > 0 && Boolean(clip.text)
    && Number((referenceSelectedDuration.value + gap + clip.duration).toFixed(6)) <= referenceDetail.value.maxDuration;
}
function toggleReference(name, checked) { const next = new Set(referenceSelected.value); if (checked) next.add(name); else next.delete(name); referenceSelected.value = next; }
async function saveReference() {
  const stableKey = activeReferenceSpeaker.value;
  referenceSaving.value = true;
  try {
    await api(`/references/${encodeURIComponent(stableKey)}`, {
      method: "PUT",
      body: JSON.stringify({ selected: [...referenceSelected.value], syncVariants: syncReferenceVariants.value }),
    });
    await load();
    if (activeReferenceSpeaker.value === stableKey) await loadReference(stableKey);
    emit("changed");
  } catch (cause) { emit("error", cause); }
  finally { referenceSaving.value = false; }
}
const skippedSet = computed(() => new Set(production.value?.voice.script.effectiveSkippedIndices || []));
function toggleSkip(index, skipped) { mutate("/voice-script/skip", "POST", { index, skipped }); }
async function assemble() { await mutate("/assemble", "POST", {}); }
const finalRecordingReady = computed(() => Boolean((production.value?.assembly.allCurrent ?? production.value?.assembly.current) && Object.values(production.value?.voice.outputs || {}).every((output: any) => !output.assembly.inspection.errors.length)));
const recordingVideoUrl = computed(() => `/api/workspaces/${encodeURIComponent(props.workspaceId)}/production/recording/video?voiceOutput=${production.value?.voiceOutput.provider}&v=${encodeURIComponent(production.value?.recording.completedAt || '')}`);
async function revealRecording() { try { await api("/recording/reveal", { method: "POST", body: "{}" }); } catch (cause) { emit("error", cause); } }
function setDefaultBranch(index, selectionGroup) { mutate("/branches", "PATCH", { defaultSelectionGroups: { [index]: selectionGroup } }); }
function completePreview() { mutate("/preview/complete", "POST", {}); }
async function selectVoiceOutput(provider) { await mutate("/voice-outputs", "PATCH", { activeProvider: provider }); }
async function materializeStory() { if (!window.confirm("将当前装配生成到 public/story，作为播放器和录制输入，确认继续？")) return; await mutate("/formal-story", "POST", { confirmed: true }); }
const cnStateLabel = computed(() => production.value?.cn.ready ? (production.value.cn.approvalSource === "existing-viewer-baseline" ? "已采用存量基线" : "整体通过，可随时微调") : !production.value?.cn.generationCount ? "等待 LLM" : "等待整体审查");
const speakerStateLabel = computed(() => !production.value?.voice.speakers.scannedAt ? "尚未扫描" : production.value.voice.speakers.ready ? "自动确认完成" : `${production.value.voice.speakers.unresolvedCount} 个例外待处理`);
const scriptStateLabel = computed(() => production.value?.voice.script.ready ? (production.value.voice.script.approvalSource === "existing-viewer-baseline" ? "已采用存量基线" : "整体通过，可随时微调") : !production.value?.voice.script.generationCount ? "等待生成" : "等待整体审查");
const voicePrerequisitesReady = computed(() => production.value?.voice.speakers.ready && production.value?.voice.references.ready && production.value?.voice.script.ready);
const voiceStateLabel = computed(() => voicePrerequisitesReady.value ? "前置任务已完成" : [speakerStateLabel.value, scriptStateLabel.value].join(" · "));
const assemblyReady = computed(() => production.value?.cn.ready && voicePrerequisitesReady.value && (production.value?.voice.tts.allReady ?? production.value?.voice.tts.voiceStoryReady));
const isEventStory = computed(() => props.status?.workspace?.identity?.type === "event");
const isMainStory = computed(() => props.status?.workspace?.identity?.type === "main");
const isOtherStory = computed(() => props.status?.workspace?.identity?.type === "other");
const importingCustomBase = ref(false);
const customBaseForm = ref<{ storyId: string; title: string; customStoryPath: string; customAssetsDir: string; story: any }>({
  storyId: "", title: "", customStoryPath: "", customAssetsDir: "", story: null,
});
async function onWorkbenchCustomFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) { customBaseForm.value.story = null; return; }
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || !Array.isArray(parsed.content) || !parsed.content.length) {
      throw new Error("自定义剧本 JSON 必须包含非空 content[] 数组");
    }
    customBaseForm.value.story = parsed;
  } catch (cause) {
    customBaseForm.value.story = null;
    emit("error", cause);
  }
}
async function importWorkbenchCustomStory() {
  const identity = props.status?.workspace?.identity;
  if (!identity?.storyId) return;
  importingCustomBase.value = true;
  try {
    const res = await fetch("/api/workspaces/custom/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storyId: identity.storyId,
        directoryId: identity.directoryId || "",
        ...(customBaseForm.value.customStoryPath ? { customStoryPath: customBaseForm.value.customStoryPath } : {}),
        ...(customBaseForm.value.customAssetsDir ? { customAssetsDir: customBaseForm.value.customAssetsDir } : {}),
        ...(customBaseForm.value.title ? { title: customBaseForm.value.title } : {}),
        ...(customBaseForm.value.story ? { story: customBaseForm.value.story } : {}),
      }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || payload.error || "导入自定义剧情失败");
    await load();
    emit("changed");
  } catch (cause) {
    emit("error", cause);
  } finally {
    importingCustomBase.value = false;
  }
}
const finalPlayerOpen = ref(false);
const finalPlayerMuted = ref(false);
const finalPreviewStory = ref<any>(null);
const finalPlayerSerial = ref(0);
const finalPlayerKey = computed(() => `${props.workspaceId}:final:${finalPlayerSerial.value}`);
const importedVideoUrl = computed(() => `/api/workspaces/${encodeURIComponent(props.workspaceId)}/production/imported-video?v=${encodeURIComponent(production.value?.base?.importedRecording?.name || "")}`);
async function loadFinalPreviewStory(reload = false) {
  if (!reload && finalPreviewStory.value) return;
  try {
    const endpoint = production.value?.assembly?.current ? "/assembly/story" : "/context-story";
    finalPreviewStory.value = (await api(endpoint)).story;
    finalPlayerSerial.value += 1;
  } catch (cause) {
    emit("error", cause);
  }
}
async function toggleFinalPlayer() {
  finalPlayerOpen.value = !finalPlayerOpen.value;
  if (finalPlayerOpen.value) await loadFinalPreviewStory(true);
}
function shortDigest(value) { return String(value || "").replace("sha256:", "").slice(0, 10); } function formatTime(value) { return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : ""; }

watch(() => props.workspaceId, () => { adaptiveFrames.value = true; encoderBackend.value = 'webcodecs'; encoderQueue.value = 12; speakerContextStory.value = null; finalPreviewStory.value = null; finalPlayerOpen.value = false; resetSpeakerPlayer(); activeSpeakerKey.value = ""; speakerBatchSelection.value = new Set(); selectedCnRunId.value = ""; selectedCnRun.value = null; selectedScriptRunId.value = ""; selectedScriptRun.value = null; load(); }); watch(() => props.section, next => { if (next !== "production-voice") { resetSpeakerPlayer(); return; } if (production.value?.voice.speakers.scannedAt) loadSpeakerContextStory().catch(cause => emit("error", cause)); }); watch(() => props.latestJob?.status, (next, previous) => { if (next && next !== "running" && previous === "running") load(); });
onMounted(load);
</script>
