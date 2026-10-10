# 剧情制作快速入口

完整流程、产物边界和失效规则只维护在
[`INDEPENDENT_TRACK_WORKFLOW.md`](./INDEPENDENT_TRACK_WORKFLOW.md)。本文件仅保留环境准备与启动方式。

## 一次性环境准备

在仓库根目录执行：

```bash
CYPRESS_INSTALL_BINARY=0 node common/scripts/install-run-rush.js update
pnpm -C lib/ba-story-player build
```

应用或仓库 `.env` 至少配置原始表路径；实际执行相应功能时，再配置 Vertex、ZeroTTS、R2
凭据。密钥不要写入 `.local-files` 或提交到仓库。

```dotenv
BA_SCENARIO_SCHEMA_PATH=/path/to/ScenarioScriptDBSchema.json
BA_SCENARIO_MODE_SCHEMA_PATH=/path/to/ScenarioModeDBSchema.json
GOOGLE_CLOUD_PROJECT=your-project
GOOGLE_CLOUD_LOCATION=us-central1
ZERO_TTS_API_KEY=...
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
R2_BUCKET=...
R2_PUBLIC_BASE_URL=https://assets.example.com
```

如果需要由工具下载原始表，首次还要构建下载器镜像：

```bash
docker build -t ba-asset-downloader:v2.3.0 \
  apps/blue-archive-story-viewer/tools/create-story/docker
```

## 启动工作台

```bash
pnpm -C apps/blue-archive-story-viewer story-workbench
```

每次启动会先重新构建 `ba-story-player`，再构建工作台界面；播放器构建失败时会停止启动。

默认录制为离线 4K、Chrome WebCodecs AV1，开启静态帧合并（动态画面最高 60fps）；手动录制、一键完成和系列批量完成使用同一默认设置。需要实时录制时可取消界面中的离线录制勾选，或传入 `--recording-mode=realtime`。

一键完成仍会将缺少角色语音资源的明确名称（如钢盔团 B）按 NPC 配音。若存在 `???` / `？？？` 且仍按 NPC 处理的说话人，则照常生成、上传配音并装配剧情，但跳过自动录制，标记为等待人工处理；确认映射为角色后可继续一键完成。系列批处理会继续处理其他章节。

离线录制每次会重新获取当前剧情的配音，并保存为本次录制专用文件，避免同一音频 URL 更新后复用旧音色；背景、Spine 和 BGM 等公共资源继续复用共享缓存。

浏览器打开 `http://127.0.0.1:4178`。默认只监听 localhost；远端机器需要局域网访问时，在应用
`.env` 中配置 `STORY_WORKBENCH_HOST=192.168.0.121`（替换为该机器的局域网地址），
`STORY_WORKBENCH_PORT` 默认是 `4178`，并在防火墙允许客户端访问此端口。
活动和主线都可以批量选择
全部或部分片段；默认“一键完成”会采用生成结果和默认 NPC，保留已选分支，仅为空缺页面补
第一个选项，并录制到完整性验收，
也可只推进到人工审核后再继续。简中默认使用 `gemini-3.1-pro-preview`，语音情感标注默认使用
`gemini-3.7-flash`。若 `public/story` 已有同一剧情，工作台会先验证原始结构，再继承已完成的
字幕、配音稿和语音。

录制遇到 `#nextepisode` 下一话预告时，转场展开后额外停留 3 秒；有 BGM（含延续的
BGM）时停留 5 秒。工作台录制完成后会把预告背景原图保存到 `.local-files/covers/`，
按主线或活动的剧情顺序归入下一话的封面候选，不自动选择或替换已有封面。例如 31090
的预告会成为 31100 的候选；系列最后一话没有后续章节时不分配候选。

ZeroTTS 任务显示完成但下载接口明确返回 `The specified key does not exist.` 时，增量
生成会复用已有且匹配任务的本地音频；没有匹配缓存的行会重新创建任务，消耗合成额度。
每条任务链最多自动恢复一次，并保留原任务 ID。其他 500 错误不会触发重新合成，
日志会显示失败的接口路径；即使后续行失败，本轮下载和恢复的进度也会保存。

工作台会在模型调用、资源下载、ZeroTTS、R2、正式剧情文件生成和视频录制等有成本或有外部
影响的操作前确认。流程不包含任何视频发布步骤。

本地数据目录和清理边界见 [`README.md`](./README.md)。
