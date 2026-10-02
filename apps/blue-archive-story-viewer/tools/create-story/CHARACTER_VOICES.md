# 共享角色音色配置

当前配置位于 `apps/blue-archive-story-viewer/.local-files/tts/character-voices.json`。
这是本机工作数据，与其他 `.local-files` 数据一样不提交 Git；备份工作目录时应包含它。

配置按 ZeroTTS 服务地址和角色中文名分组，记录当前 `referenceId`、远端音色名、已上传参考音指纹以及剧情中的 speaker 别名。匿名 NPC 也使用同一配置，正式代码不再内置音色 ID。

`voice-zero-tts.mjs`（包括 Workbench 和 `process-story.mjs` 的调用）统一读取此配置。上传或替换音色成功后更新配置；新建任务、失败重试、音频过期补生成使用当前 ID。章节 manifest 中的任务 ID、音色 ID 继续保留为历史记录，不批量迁移，也不改动已有音频。

章节参考音记录的 `selectionFingerprint` 表示该章节上一次处理过的选择。未改变选择的旧章节直接采用共享音色；修改参考音选择后，仍按原流程删除同名音色并重新上传，再更新共享配置。同一角色的上传使用锁目录防止并发替换；若进程被强制终止，确认没有运行中的对应任务后再清理错误提示中的锁目录。

首次迁移工具：

```sh
node apps/blue-archive-story-viewer/tools/create-story/tmp/bootstrap-character-voices.mjs
```

工具扫描旧 manifest，并只读查询 `GET /voices`。同名音色取远端创建时间最新的记录，记录 `migrationSelection`；不存在的音色记为 `referenceId: null`，不能继续使用旧 ID。工具拒绝覆盖已存在的共享配置，不创建或删除远端音色，不提交付费 TTS 任务。

自动化测试可通过程序参数 `characterVoices` 指向隔离的配置文件。
