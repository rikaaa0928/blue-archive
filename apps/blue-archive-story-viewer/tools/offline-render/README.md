# Canvas AV1 剧情录制

工作台的“使用新方式录制”开关启用此录制器，默认关闭。开启后默认合并静态帧；关闭“静态帧合并”则固定 60fps。原实时录制方式仍可使用。

## 运行

依赖项目 Node/pnpm 环境、Chrome、FFmpeg 和已构建的播放器。工作台通过 `run-record.sh --recording-mode=canvas` 调用录制器，使用当前装配剧情和已确认的默认选项分支。

```sh
pnpm -C lib/ba-story-player build
apps/blue-archive-story-viewer/run-record.sh mainStory/11080 \
  --story-file=/absolute/path/assembly-story.json \
  --recording-mode=canvas --adaptive-frames=true
```

直接调用时须指定完整剧情文件和剧情路径：

```sh
node apps/blue-archive-story-viewer/tools/offline-render/render-story.mjs \
  --story-file=/absolute/path/assembly-story.json --story-path=mainStory/11080 \
  --adaptive-frames --super-resolution --output=/absolute/path/output.mp4
```

默认输出 3840×2160、最高 60fps、8-bit SDR、AV1 MP4、AAC 192kbps；AV1 目标码率 35Mbps。`--subtitle=cn|en` 选择字幕，`--no-headless` 显示浏览器。仅运行一个录制任务：内部 Vite 服务器占用本机 5184 端口。

`CHROME_PATH` 可指定 Chrome 可执行文件。超分缓存缺失时需要 `REAL_ESRGAN_BIN` 指向 realesrgan-ncnn-vulkan；工作台默认路径为 `.local-files/offline-render/tools/realesrgan-ncnn-vulkan`。模型为 `realesr-animevideov3`，Spine 图集放大 2 倍、低分辨率背景放大 4 倍，图集坐标相应调整。`REAL_ESRGAN_MODELS` 可覆盖模型目录。已超分纹理保存在 `.local-files/offline-render/asset-cache`，后续录制复用。

## 渲染和时序

录制器直接合成播放器的 Pixi Canvas 与 DOM 布局信息，包括字幕、姓名、位置、标题、选项及自动点击、弹出图片、待续与下集预告。WebCodecs 从 Canvas 创建 VideoFrame，压缩块传给 Node；FFmpeg 封装视频并混合原有音频，不做视频重编码。不生成页面截图、JPEG 帧序列或中间 WebM。

虚拟时钟按每秒 60 步驱动剧情、动画与音频事件，与实际机器运行速度无关。源头静态判断仅接受静态容器和图像资源；Spine、粒子、未知对象、滤镜、遮罩和正在播放的动画按动态画面处理。布局、文字、纹理或变换变化也会生成新帧。复用帧通过 MP4 样本时长实现，不逐帧比较像素。

中间 AV1 IVF、无音轨 MP4、混音 WAV、素材清单和 `report.json` 放在 `.local-files/offline-render/<任务名>/`。工作台最终视频仍写入原来的 `scripts/record-story/videos/` 并复制到当前工作区预览路径。中间任务目录可在录制结束后清理，保留 `asset-cache` 和 `tools` 以复用素材与超分工具。

报告分别记录素材加载、画面推进/生成、Canvas 合成、VideoFrame 创建、编码队列等待/flush、视频封装及音频混合/封装耗时。画面生成与编码重叠，不能将队列等待时间当作独立编码耗时。

## 校验和范围

完成时只检查编码输出数量、ffprobe 元数据、分辨率、编码、样本数和时长，不执行整段视频解码校验。工作台保留人工预览确认流程；历史 H.265 录制记录仍显示原格式。

支持弹出图片；嵌入视频会在加载素材和渲染前拒绝，需使用原方式录制。此合成器不支持任意 HTML/CSS，复杂文字效果、变换和 L2D 场景仍需人工预览确认。可变帧率视频的上传平台兼容性需按实际平台验证。
