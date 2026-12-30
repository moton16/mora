# 未发版技术变更流水（Unreleased）

> **阅读提示**：非必要可**不读**本文件，日常开发阅读 [DEVELOPER.md](../DEVELOPER.md) 即可；仅在补充流水或溯源排障时查阅，避免占用上下文。
> **提交与记账约束**：每次代码改动后须及时 commit 并同步更新 `unreleased.md`；发版归档时，将同类/同批次连续 commit 合并为 `[C<m>–C<n>]` 并保留「涵盖提交」与「代码改动概况」，独立重要节点单列。
> **头部标注规范**：每次记录开头注明「commit 序号 — GitHub 用户名,YYYY-MM-DD,Agent 平台,模型底模（仅系统提示词明确告知时填写，否则省略） — 改动梗概」，例如：`C24 — moton16,2026-12-30,antigravity — 改动梗概`。
> **文档分工红线**：面向普通用户的更新仅写根目录 [CHANGELOG.md](../../CHANGELOG.md)（纯大白话，禁技术细节）；所有代码逻辑、实现细节与技术流水仅写在本目录与 [DEVELOPER.md](../DEVELOPER.md)。

> 历史归档：
> - `v0.1.0-alpha.0`（C1–C12）全部技术变更流水已归档至 [v0.1.0 alpha.0.md](v0.1.0%20alpha.0.md)。
> - `v0.1.0-alpha.1`（C13–C23）全部技术变更流水已归档至 [v0.1.0 alpha.1.md](v0.1.0%20alpha.1.md)。
>
> 后续开发变更请在下方 `## [Unreleased]` 继续追加（从 `C24` 起编）。

---

## [Unreleased]

- **C24 — moton16,2026-12-29,antigravity — 新增本地 Android Release 增量构建脚本并迁移 SDK/Gradle 热缓存至 D 盘 NVMe SSD**
  - 新增 `scripts/build-android-local.ps1`：默认保留 `apps/mobile/android` 与 `.cxx` 增量缓存（仅 `-Clean` 触发 `prebuild --clean`），支持 `-Prebuild`、`-SkipQualityGates`、`-Install`、`-UploadReleaseTag`、`-MaxWorkers`（默认 `6` 适配 16 GB 内存，同步限制 Gradle/Kotlin 堆内存与 `CMAKE_BUILD_PARALLEL_LEVEL`）及 `-StopDaemon`。
  - 签名与安全：运行时从 `F:\mora-cache\signing\mora-release-credentials.txt` 读取凭据至进程环境变量，临时拷贝 `mora-release.p12` 并于 `finally` 块清理；构建后调用 `build-tools/36.0.0/apksigner.bat verify --print-certs` 校验 APK v2/v3 签名 SHA-256 指纹（替代不兼容纯 v2/v3 签名的 `keytool -printcert -jarfile`）。
  - 零 C 盘写入与 NVMe 分层：Android SDK（`android-35/36`、`build-tools 34/35/36`、`ndk/27.1.12297006`、`cmake/3.22.1`，共 2.99 GB）、`ANDROID_USER_HOME`、`GRADLE_USER_HOME`（3.40 GB）与临时目录均落地 `D:\dependency\`（NVMe SSD，规避 `F:` 机械盘小文件随机读写瓶颈）；APK 成品落盘 `F:\mora-cache\artifacts\`。
  - 实测：`v0.1.0-alpha.1` (`versionCode=2`, `arm64-v8a`) Release APK（60.3 MB）签名指纹与凭证完全一致；首次依赖冷拉完成后本地编译 `3m 34s`，全热缓存验证 `31s`（端到端 `32s`），`C:` 剩余 `26.71 GB` 零增长，`D:` 剩余 `256.15 GB`，`E:` 剩余 `59.75 GB`（仅增约 4 GB）。
  - 同步更新 `docs/DEVELOPER.md` 仓库地图、缓存布局与 §6 本地构建命令。
- **C25 — moton16,2026-12-29,antigravity — 本地 Android Release 成品默认输出改至项目目录 `local_releases/`**
  - 将 `scripts/build-android-local.ps1` 默认 `-ArtifactDir` 改为 `<repo>/local_releases`（保留参数覆盖能力）。
  - `.gitignore` 新增 `local_releases/`，防止本地 APK 误提交。
  - 同步更新 `docs/DEVELOPER.md` 数据布局与 §6 命令说明。
