# 剧情数据与缺失资源提取容器

项目脚本在本机 Docker 或 Podman 容器中调用固定版本
`ZM-Kimu/Blue-Archive-Asset-Downloader v3.0.0`，默认使用日服 `jp`。
不依赖在线解包服务；首次运行仍需从游戏服务器获取客户端、元数据和资源包。

## 构建

在仓库根目录运行（Linux amd64 和 arm64 均使用宿主机原生架构）：

```sh
podman build -t ba-asset-downloader:v3.0.0 apps/blue-archive-story-viewer/tools/create-story/docker
```

Docker 用户将 `podman` 换为 `docker`。镜像从公开 .NET SDK 和 uv 镜像构建，
无需预先存在旧版下载器镜像。构建包含 Git、Python、UnityPy 和 LibCpp2IL。

## 剧情表

```sh
pnpm -C apps/blue-archive-story-viewer sync-ba-story-data
pnpm -C apps/blue-archive-story-viewer sync-ba-story-data --skip-download
pnpm -C apps/blue-archive-story-viewer sync-ba-story-data --region gl --table ScenarioModeDBSchema
```

入口只下载 ExcelDB，默认导出 12 张剧情、本地化与播放器配置表。
`--table` 可重复，指定后仅导出指定表。`--skip-download` 复用数据库，
必要的密钥／schema 准备仍可能联网。JSON 写入临时文件后原子替换。

资源目录由 `BA_ASSET_DATA_DIR`、`BA_SCENARIO_SCHEMA_PATH` 或项目默认路径解析。
产物为 `<data-dir>/extracted/Table/ExcelDB/*.json`。
数据库、解密临时文件和运行缓存应保留在忽略目录中，不提交 Git。

## 缺失资源

`ensure-story-base-assets.mjs <story.json> --check-only` 检查 CDN/R2 可用性。
去掉 `--check-only` 会同步播放器表，按需调用 `extract-story-assets.py`
下载／解包背景、Spine、弹窗和音频并上传 R2；需要 R2 环境配置。

## 容器与代理配置

自动优先选择 Docker，其次 Podman；可用 `BA_CONTAINER_RUNTIME` 指定可执行文件。
镜像通过 `BA_ASSET_DOWNLOADER_IMAGE` 覆盖（底库入口兼容 `BA_DOWNLOADER_IMAGE`）。
Podman 绑定目录使用 SELinux 标签与 rootless UID 映射，以便宿主用户读取产物。
底库提取使用 `HTTPS_PROXY` / `HTTP_PROXY`；表同步使用 `--proxy`。
本机回环代理在容器内转换为 `host.docker.internal`，未配置时直接联网。

## 升级验证

Python 脚本依赖上游内部 API。升级时需验证两个提取入口、真实单表导出、
背景／Spine 提取、JSON 可解析性及宿主文件权限。
