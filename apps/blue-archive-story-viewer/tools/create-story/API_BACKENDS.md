# LLM 与 TTS 服务配置

## LLM：CPA / OpenAI Responses SDK

字幕翻译和校对、日语配音稿情感标注、封面策划、系列封面策划及图片视觉审核，
统一使用官方 `openai` JavaScript SDK 的 `client.responses.create()`。

在应用或仓库 `.env` 中设置：

```dotenv
CPA_API_URL=http://your-cpa-host:port/v1
CPA_API_KEY=your-key
```

`CPA_API_URL` 可使用主机根地址（自动补 `/v1`）或含 `/v1` 的 API base URL；自定义路径保留原样。
不再要求这些 LLM 调用配置 Google Cloud project、location 或 ADC。
旧 `--project` / `--location` 参数仍可解析，但文本 LLM 不使用它们。
简中工作台默认模型由 `gemini-3.1-pro-preview` 改为 `gemini-4-argon`；
其他模型名及显式指定的自定义模型保持原样。
校对响应缓存使用独立的 Responses 命名空间，并区分 CPA 地址。

封面生图按原设置继续使用 Gemini 图像接口、模型与 Google Cloud 配置；
它与使用 CPA 的策划和图片审核客户端分开。

## TTS：ZeroTTS 或 GUFO

默认仍为 ZeroTTS。单章、系列批处理和独立 TTS 编辑器中均可选择 GUFO。
CLI 示例：

```sh
node tools/create-story/voice-zero-tts.mjs STORY.json \
  --type main --story-id STORY_ID --tts-provider gufo \
  --tts-base-url http://192.168.0.121:8080/v1 \
  --model fish-drama-3 --stage all
```

可用服务端环境变量：

```dotenv
STORY_TTS_PROVIDER=zerotts
GUFO_API_URL=http://192.168.0.121:8080/v1
GUFO_TTS_MODEL=fish-drama-3
GUFO_API_KEY=
GUFO_NPC_VOICE=default
```

GUI 地址／模型优先于环境默认值。API Key 仅在服务器端设置，按 GUFO 文档
使用 `Authorization: Bearer`，无鉴权的服务可留空。

GUFO 使用 `POST /v1/audio/speech`，命名角色将已经选择的参考音转为单声道 WAV，
以 `reference_audio` Base64 和 `reference_text` 内联克隆；不向 ZeroTTS 上传或删除音色。
匿名 NPC 使用 GUFO 的默认／命名预设音色，可通过 `GUFO_NPC_VOICE` 指定。
返回 WAV 验证后转为 MP3，继续复用现有 NPC 效果、多人混音、响度归一化和 R2 发布流程。
独立编辑器允许指定 GUFO 命名音色；留空时按角色查找本地已经准备好的参考音。

每条合成记录保存 provider、模型、服务地址和参考音指纹，避免跨后端复用任务。
单句修订和断点恢复沿用 manifest 中的服务配置。
选择后端不会自动重新生成已继承且未修改的存量语音。
`--stage prepare` 和 `--dry-run` 不会调用 GUFO 合成；`all` / `poll` 会实际请求合成。

GUFO 单个制作队列固定为 2 并发，普通台词和多人合声成员共享两个名额。
队列按参考音及服务配置分组提交，同一角色的台词优先连续发送；输出仍按原台词索引保存。
每条结果完成后保存 manifest；失败时停止新派发，等待在途请求结束后再报告错误。
参考音仍随每次请求内联发送；客户端复用最近两份参考 WAV 的 Base64，文件变更后重新编码。
这种调度有利于 GUFO 复用相同参考音的服务端缓存；不预先上传音色，也不改变服务端缓存策略。

## 同时生成 ZeroTTS 与 GUFO

工作台单篇和系列批处理可勾选一种或两种 TTS 后端。两路 TTS 与上传分别在子进程中并发执行；
清单、音频、上传地址、装配和预览验收状态独立保存。失败的一路可增量重试，成功产物保留。
历史后端继续使用原产物路径，新增后端使用版本内 `voice-outputs/<provider>/`，R2 使用独立命名空间。
字幕、配音稿、说话人和参考音选择共用；修改这些内容时分别计算两路产物是否过期。

双选后装配两套剧情，录制按后端串行执行，使用带 `-zerotts` / `-gufo` 后缀的视频名。
页面可切换试听与预览后端，视频需分别验收；正式播放器剧情文件使用当前选中的后端。
旧版已继承的生成语音不会作为新增后端的合成结果：请切换到新增后端重新扫描说话人并准备参考音。

## TTS 请求的排版换行

ZeroTTS 发送待合成文本时、以及两种后端发送参考音频转写时，统一合并排版换行。GUFO 待合成文本按保存配音稿中的实际换行逐行独立请求，按顺序拼接成一条音频；不会根据日文原文排版重新拆分。前一行末尾没有标点时补句号（日语/中文用 `。`，其他文本用 `.`），已有标点保留；单独一行情绪标签直接接后续台词。字幕和保存的配音稿不改写，参考音选择和音频间隔不变。

处理后的参考转写参与参考音指纹；任务保留原始 `generatedText` 并另存 `synthesisText`，便于区分作者稿与实际合成文本。旧音频不主动批量重生成，后续明确运行的语音任务才会采用新格式。

## 配音稿生成规则

共享规则版本 `fish-script-v2-inline-faithful` 同时用于 Fish S2 Pro（ZeroTTS）和 Drama 3（GUFO）：完整保留日语原词、读音和顺序；合并排版换行并按缺标点补句号；连续语气共用简短情绪提示，仅在真实情绪转折时增加标签。自动校验漏词、重复、改写和非法标签，失败进入原有三次重试，不把残缺稿作为成功结果。音频是否完整朗读仍需另外验收，文本校验不等同于 ASR。

CLI 的 `--voice-profile standard` 使用兼容情绪提示；`--voice-profile drama-3` 还允许局部、成对的 `<whisper>`、`<emphasis>`、`<soft>`、`<fast>`、`<slow>`、`<stress>`、`<forceful>`。工作台生成区域可选择规则，生成记录保存规则名称及版本；系列批处理在已选择 GUFO 时使用 Drama 3 规则，否则使用兼容规则。

共享配音稿可保存 Drama 3 词级标签。GUFO 原样传送这些标签；ZeroTTS 仅去掉配对标签本身，保留标签中的全部词语及原有情绪提示，避免把不兼容的标记交给 S2。参考音转写独立保持真实台词，不由配音稿生成规则改写。既有已确认稿与参考音选择不自动修改。

## 源响度音频与播放增益

`speaker-playback-gain-v2` 保留现有角色级 LUFS / 峰值算法，但不再对单人台词编码增益。音频保持未烘焙响度增益的源字节，每条任务保存 `playbackGainDb`，发布及组装写入剧情行 `VoiceJpGainDb`（dB）。工作台试听、播放器及离线录制都应用相同系数；没有该字段的旧剧情按 0 dB 播放。播放器通过独立 Web Audio GainNode 支持正增益，仍与用户音量和静音设置相乘。

角色源集变化只更新单人台词增益元数据，不重新上传未变化的音频。旧烘焙音频在下次处理时从保留源文件原样恢复；发布使用带源内容修订的 URL，旧剧情 URL 不被覆盖。既有剧情不主动批量迁移或重录。

团队合声仍需混音：成员的源音频与角色增益在混音时结合，最终合声的播放增益为 0，避免重复放大；成员音频或其增益变化时才需要重新混音、发布合声文件。

试听区域支持当前视频的角色全局微调及单句微调，范围均为 `-24` 到 `+24 dB`。实际增益为自动增益 + 角色微调 + 单句微调；旧音频已烘焙的自动增益仅展示，不在播放时重复应用。角色微调作用于当前大版本、对应配音后端的所有该角色台词，不跨章节共用；团队合声有独立的整体微调，不修改成员比例。

设置保存在对应配音产物根目录的 `voice-volume.json`，独立于自动响度结果和 TTS 清单，重新生成后继续保留。`PATCH /production/tts/volume?voiceOutput=gufo|zerotts` 接收 `{ scope: "speaker", speakerKey, gainDb }` 或 `{ scope: "line", index, gainDb }`；0 表示恢复该项默认值。保存不修改音频或上传状态，准备完成的当前配音会重新装配增益元数据，已有视频标记为需重新录制。运行任务期间禁止保存。

## 团队发言成员建议

说话人扫描对团队台词逐行推理，不把整篇 `일동` 绑定成同一个团队。同一行明确列出至少两位可解析角色、具有共同特写或相同表情指令且不处于选择分支时，标记为高置信度并预填成员；隐藏动作不作为共同发言证据。

其余行结合前 12 / 后 8 行上下文，通过现有 Responses 客户端（`CPA_API_URL` / `CPA_API_KEY`、默认 `gemini-4-argon`）给出成员建议。候选限于上下文里可解析的角色，保留完整韩文稳定 key；模型建议始终需要人工判断，接口失败不阻断扫描。

普通流程中建议均不生效，点击“保存判断”才确认；可填入建议、从下拉框追加成员或手动编辑。系列“一键完成（默认选择）”自动采用高置信度团队，其余例外继续使用 NPC 音色，保留建议供后续修改。重新扫描保留同一基线里已保存的说话人判断及参考音选择，不主动重生成语音或重录。

GUFO 的 NPC 独立生成，使用与 ZeroTTS 当前 NPC 预设相同的原始参考素材，不复用 ZeroTTS 成品。配置文件默认为 `.local-files/tts/npc-reference.json`（可通过 `GUFO_NPC_REFERENCE_CONFIG` 指定），内容例如：

```json
{
  "presetReferenceId": "voice_193_8jCd8isNspPy",
  "audioPath": "npc-reference/reference.wav",
  "referenceText": "参考音频中的准确原文"
}
```

`audioPath` 相对于配置文件目录；预设 ID 必须与当前 ZeroTTS NPC 预设匹配。文件缺失、文本为空或预设不匹配时，在合成前报告明确错误。原始参考音及文本参与指纹计算，转换为 WAV 后随 GUFO 请求发送，NPC 音效仍只对独立生成的音频应用一次。


## 批处理数据源

新建批次可为未开始章节统一指定 `jp`（日服）、`global`（国际服）或 `inherit`（沿用前面已选数据源），各章节可单独覆盖。默认 `inherit`：优先读取同系列前面章节明确选择的来源，包括未选入本批次的前序章节；中间旧章节的自动检测结果不会覆盖更早的明确选择。没有明确选择时沿用最近的实际来源，仍无来源时才自动检测。已有当前版本来源优先保留，明确指定来源时传入 `production-prepare`，不让下一章再次回到自动检测。

`PATCH /api/batches/:id` 支持 `{sourceMode, chapterSourceModes: {storyId: "jp" | "global" | "inherit" | "follow"}}`，`follow` 清除章节覆盖。运行中可保存后续未开始章节设置，runner 在认领下一章时读取最新值；认领后或已有制作基线的章节拒绝更改。续跑保留选择，切换来源处理已开始章节仍需新版本。批次状态更新加锁，避免进度写入覆盖设置或将启动状态写回旧的 queued。

## GUFO 逐行合成与默认后端

新的制作基线与批次默认仅选择 GUFO Drama 3；已有后端产物和明确选择保留，仍可手动选择 ZeroTTS 或双后端。界面默认策略迁移一次，之后继续记住用户的明确选择。

GUFO 只对保存稿中的实际换行分段，空行不提交，单独的情绪标签随下一段发送；连续语气提示及跨行配对标签在各请求中保持有效。各行串行请求后拼接 WAV，再走现有 MP3、NPC 音效、播放增益和上传流程。两名队列 worker 各自同时只发一个请求，总请求并发仍为 2。参考音转写继续合并换行并按缺标点补句号。多行任务保存 `synthesisSegments` 和新指纹，后续明确运行时才重生成旧的合并音频。

中文字幕校验会拒绝将带多个平假名的整句日文原样填入 `TextCn`，覆盖首次翻译、第二轮校对及缓存读取；失败按原有规则重试，避免正确译文在第二轮被改回日文。
