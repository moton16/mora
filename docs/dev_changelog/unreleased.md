# 未发版技术变更流水（Unreleased）

> **阅读提示**：非必要可**不读**本文件，日常开发阅读 [DEVELOPER.md](../DEVELOPER.md) 即可；仅在补充流水或溯源排障时查阅，避免占用上下文。
> **提交与记账约束**：每次代码改动后须及时 commit 并同步更新 `unreleased.md`；发版归档时，将同类/同批次连续 commit 合并为 `[C<m>–C<n>]` 并保留「涵盖提交」与「代码改动概况」，独立重要节点单列。
> **头部标注规范**：每次记录开头注明「commit 序号 — GitHub 用户名,YYYY-MM-DD,Agent 平台,模型底模（仅系统提示词明确告知时填写，否则省略） — 改动梗概」，例如：`C13 — moton16,2026-12-28,antigravity,Gemini-4-Neon — 改动梗概`。
> **文档分工红线**：面向普通用户的更新仅写根目录 [CHANGELOG.md](../../CHANGELOG.md)（纯大白话，禁技术细节）；所有代码逻辑、实现细节与技术流水仅写在本目录与 [DEVELOPER.md](../DEVELOPER.md)。

> 历史归档：`v0.1.0-alpha.0`（C1–C12）全部技术变更流水已归档至 [v0.1.md](v0.1.md)。后续开发变更请在下方 `## [Unreleased]` 继续追加。

---

## [Unreleased]

### C13 — moton16,2026-12-28,antigravity — Phase 3 闭环：Windows Tauri 2 原生壳、双端学习统计与 14 天负荷预测、双端 WebDAV 云同步与凭据安全存储

- **核心层扩展（`packages/core` & `packages/agent-bridge`）**：
  - 新增 `packages/core/src/fsrs/stats.ts` 与单测 `stats.test.ts`：实现纯 TS 周对齐 12 周学习日历聚合、近 7 日节拍、连续学习天数（`buildStudyCalendar`）以及复用 FSRS-6 五层仿真器的未来 14 天负荷预测（`buildLoadForecast14d`，支持「含新词 / 仅复习」切换、周末轻载与峰值/预估耗时计算）。
  - 新增 `packages/core/src/sync/dbStoreAdapter.ts` 与单测 `dbStoreAdapter.test.ts`：提供仅依赖 `DbExecutor`（零 `db.transaction()`，完整兼容 Tauri 端 `TAURI_TX_READ_UNSUPPORTED` 契约）的跨端 `DbSyncStoreAdapter`，覆盖 `review.logged` 写入 `review_logs` 与拉取远端事件后的全实体物化（`user_notes` / `user_settings` / `agent_articles` / `fsrs_cards`）。
  - 修复 `SyncEngine`（`packages/core/src/sync/engine.ts`）冻结段发布至 `head.json` 后未回调 `updateFrozenSegmentStatus(..., 'head_updated')` 导致重复上传的隐患，并在 `packages/agent-bridge/src/sync/nodeWebdav.ts` 同步补齐该方法。
- **Windows Tauri 2 原生壳（`apps/desktop/src-tauri/`）**：
  - 从零搭建 Tauri 2 Rust 工程（`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、`capabilities/default.json`、BrandMark 多尺寸图标），明确禁用 `tauri-plugin-sql`。
  - 实现自研 `rusqlite` `DbManager`（`src/db.rs`）：双库（可写 `user.db` + 只读 `words.db`）、`WAL + synchronous=NORMAL + busy_timeout=5000 + foreign_keys=ON`、`atomic_batch`（`BEGIN IMMEDIATE` + 3 次抖动 `SQLITE_BUSY` 重试）、Base64 BLOB 桥接与 `PRAGMA data_version` 读接口。
  - 实现 `localaudio.localhost` 自定义 URI 协议（`src/localaudio.rs`）：按 `MPK1` 64B 头 CRC32 校验并支持 HTTP `OPTIONS`/`HEAD`/`GET`/`200`/`206 Partial Content`/`416 Range Not Satisfiable` 零拷贝直读 `.mpack` Ogg Opus 切片。
  - 实现父目录 `notify` 监听 + 250ms 防抖 + `PRAGMA data_version` 变更比对（`src/watcher.rs`），跨进程（如 `mora-mcp` / `mora` CLI 写入 `user.db`）时向前端发射 `mora://db-changed` 热刷新。
  - 实现 Windows Credential Manager 安全凭据存储（`src/secrets.rs`，`keyring`）、Rust 侧 `ureq` WebDAV 代理与 RFC 1952 `flate2` gzip（`src/webdav.rs`，密码不出系统凭据库）以及与 `agent-bridge` 兼容的跨进程 `.sync.lock`（`src/sync_lock.rs`）。
- **桌面端真库接线、统计页与云同步（`apps/desktop/src/`）**：
  - 新增 `platform/tauriBridge.ts`、`platform/tauriDbExecutor.ts`（含单测）、`platform/audioPlayer.ts`、`platform/desktopRepo.ts` 与 `sync/desktopSyncService.ts`；重写 `useMoraStudyStore.ts` 支持 `tauri-db`（真实 `words.db` 6,559 词 + `user.db` 持久化 + 热刷新 + 词书切换 + 按需词条水合）与 `web-preview` 双模式自动切换。
  - 桌面端 `ContentInboxView` 接入真实 `agent_articles`（`mora://w/` 点词查义 + 已读事件）与 `agent_audit_logs` 一键跨端部分撤回；`StatsView` 落地 4 项概览 KPI、12 周学习日历热力图与未来 14 天堆叠负荷预测图；`SettingsView` 新增「云同步」二级子页与离线资源状态栏。
- **移动端学习统计与 WebDAV 云同步（`apps/mobile/src/`）**：
  - 新增 `src/app/stats.tsx`（注册至 `_layout.tsx`，从首页近 7 日节拍及内容页钻入）与 `src/sync/mobileSyncService.ts`（`expo-secure-store` 存密码、`fflate` 纯 JS gzip、纯 TS UTF-8 Base64、RN `fetch`、`AppState` 前后台自动拉推与 30s/120s 写防抖）。
  - 更新 `useMobileStudyStore.ts`（加载 150 天 `review_logs`、持久化 `mobile_device_id` 并挂载 `MobileSyncService`）及 `settings.tsx`（新增「云同步」可折叠配置面板）。
- **验证与实拍**：
  - `pnpm lint`（137 文件 0 错误）、`pnpm -r typecheck`（4 包全过）、`pnpm test`（13 文件 / 51 测试全过）、`cargo test`（5/5 通过，含真盘 `ky-cet6-v1.mpack` 校验）、`cargo build`、`@mora/desktop` 与 `@mora/agent-bridge` 构建全部通过。
  - 完成桌面（`1280×800`）、平板横屏（`1140×740`）、手机（`390×844`）三端视口浏览器实拍核验，发现并修复了手机端 14 天预测横轴日期挤压、底部详情断字及上限虚线贴近柱顶数字三项布局问题，最终 0 console error 通过复测。

### C14 — moton16,2026-12-28,antigravity — Phase 2 端侧收口：移动端听写画板、真库短文与双端 mora-quiz 随文测验、整理记录跨端撤回及揭晓页 5 Tab 助记卡

- **核心层共享引擎（`packages/core`）**：
  - 新增 `@mora/core/article`（`src/article/parser.ts`、`article.test.ts`）：纯 TS 零依赖解析巩固短文 Markdown（标题、段落、有序/无序列表、引用、普通代码块、行内代码与转义保护、`[surface](mora://w/<word_id>)` 点词查义链接与 ```` ```mora-quiz ```` 互动测验块，非法 JSON 安全降级为普通代码块）。
  - 新增 `packages/core/src/machine/dictation.ts` 与 `dictation.test.ts`：听写纯状态机（`writing` → `checking` → `completed`、释义提示开关、逐词核对标记与结束时发射 `boost_wrong_words` 副作用）。
  - 新增 `packages/core/src/sync/auditRevert.ts`：将桌面端与移动端共用的跨端部分撤回逻辑下沉为纯 `DbExecutor` + `atomicBatch()` 函数 `revertAuditOperation()`（永不取消 `origin='user'` `review.logged`，精确按冲突域跳过用户后续改动并回写 `op.reverted` 与物化表），同步在 `dbStoreAdapter.test.ts` 补齐部分撤回单测；顺手修复 `dbStoreAdapter.ts` 中 `getAllEvents()` 将 `'fsrs_params.updated'` 误写为 `'fsrs.params_updated'` 的字段名笔误。
- **移动端数据仓库与四块端侧 UI（`apps/mobile/src/`）**：
  - 新增 `src/db/mobileRepo.ts` 并升级 `useMobileStudyStore.ts`：接入真实 `words.db`/`user.db` 批量与按需水合（搭配、辨析、词根、同族词、Agent 助记层、用户笔记、`agent_articles`、`agent_audit_logs`），补全笔记 650ms 防抖持久化、同族词实时标熟/取消标熟（`card.mastered`/`card.unmastered`）、短文已读同步（`article.read_changed`）、整理记录一键撤回与听写错词 7 日优先复习（`card.boosted` `source: 'dictation'`）。
  - 新增全屏听写画板 `src/app/dictation.tsx`（注册至 `_layout.tsx` 隐藏底栏）：左 60% 原生横线手写笔槽（`DictationCanvasSlot`，`collapsable={false}`、`56dp` 行距、支持笔/指切换，核对阶段自动切 `readOnly` 锁定笔迹允许手指滚屏，零 OCR 零笔迹落盘），右 40% 发音控制与标准拼写人工对照自核列表，手机竖屏听写态全宽书写、核对态平滑切换 60/40 并排对照。
  - 新增真库巩固短文原生阅读器 `src/app/article.tsx`：接入真实 `agent_articles` 多篇切换与自动标记已读，渲染 `[surface](mora://w/<word_id>)` 按需水合点词查义（手机端 Bottom Sheet / 平板横屏 `>= 1024px` 固定右侧 38% 释义与本篇目标词栏）及互动 `mora-quiz` 随文测验。
  - 新增 `src/components/AuditHistoryDrawer.tsx` 挂载于 `content.tsx` 顶栏（手机 Bottom Sheet / 平板右抽屉），展示 `agent_audit_logs` 并支持一键跨端部分撤回。
  - 新增 `src/components/MobileWordAuxCard.tsx` 并替换 `learn.tsx` / `review.tsx` 原精简词源卡片：补齐 5 Tab 助记卡（搭配 / 派生活态联动标熟 / 词根 / 辨析 / 笔记持久化）及 Review 专属可折叠记忆详情。
- **桌面端同步升级（`apps/desktop/src/`）**：
  - `desktopRepo.ts` 的 `revertAuditOperationDesktop` 重构为调用共享 `revertAuditOperation()`（删减 330+ 行重复实现）。
  - `ContentInboxView.tsx`、`sampleWords.ts` 与 `mora.css` 接入 `@mora/core/article`，补齐多篇短文切换胶囊、富文本块渲染与 `mora-quiz` 随文互动测验（答题实时反馈、解析内点词查义、计分与一键重做）。
- **验证与三端实测**：
  - `pnpm lint`（148 文件 0 错误）、`pnpm -r typecheck`（4 包全过）、`pnpm test`（15 文件 / 56 测试全过）、`@mora/desktop` 与 `@mora/agent-bridge` 生产构建全部通过；UI 静态扫描 0 emoji、0 硬编码色值、0 `@mora/core` 平台依赖泄露。
  - 通过浏览器在桌面（`1280×800`）、平板横屏（`1140×740`）、手机（`390×844`）三个视口完整实测内容页短文点词查义、`mora-quiz` 正误反馈/解析查词/重做与整理记录抽屉，均 0 控制台报错且无横向溢出。

### C15 — moton16,2026-12-29,antigravity — 全端功能收尾、局域网离线传包、Windows NSIS 打包与全链路联调缺陷修补

- **移动端 Skia 模糊壁纸、四级 TTS 扩展槽与局域网收包（`apps/mobile/src/` & `.github/workflows/android-build.yml`）**：
  - 新增 `src/theme/wallpaperPresets.ts`（含单测）与 `src/theme/MobileWallpaperBackdrop.tsx`：接入 `@shopify/react-native-skia` 离屏 `360px`（`sigma=18`）模糊壁纸烘焙与 `solveGlassScrim()` 动态对比度蒙版，并在 `ThemeProvider.tsx` / `_layout.tsx` / `settings.tsx` 提供光影预设与本地相册选图。
  - 新增 `src/audio/audioPipeline.ts`（含单测）与 `src/audio/ttsConfig.ts`，升级 `audioResolver.ts` 接通四级音频管线（`.mpack` → 本地 `tts-cache` → 外部 LAN Kokoro/OpenAI-compatible 或 Azure Neural TTS 扩展槽并落盘缓存 → `expo-speech` 兜底，API Key 仅驻留 `expo-secure-store`）。
  - 新增 `src/sync/lanPackProtocol.ts`（含单测）与 `src/sync/lanPackTransfer.ts`，在 `settings.tsx` 补齐局域网流式拉取桌面端 `words.db`/`*.mpack`（带 6 位配对码、进度回调、`MPK1`/SQLite 魔数校验与原子落盘）及本地文件选单导入。
  - 扩展 `.github/workflows/android-build.yml` 支持 `variant=release` 密钥签名（`ANDROID_KEYSTORE_BASE64` / 密码 / 别名注入 `signingConfigs.release` 并在 `always()` 清理临时 keystore）。
- **桌面端随身听、听写视图与图形化工具链（`apps/desktop/src/` & `apps/desktop/src-tauri/src/`）**：
  - 新增真实 `WalkmanView.tsx`（随身听离线 `.mpack` 顺序连播，支持来源切换、连读例句、停顿节拍、`Space/Q/W/Esc` 快捷键，零 FSRS 副作用）与 `DictationView.tsx`（复用 `@mora/core/machine` 听写状态机，60/40 横线手写画布/键盘默写、锁定态人工并排自核、错词写入 7 日 `card.boosted`），替换原占位弹窗。
  - 新增 Rust 原生工具模块 `src-tauri/src/tools.rs` 与只读局域网传包服务 `src-tauri/src/lan_share.rs`（含 3 项新增 Rust 单测），打通 7 个 Tauri 命令并在 `SettingsView.tsx` 落地「数据与工具」二级页：记忆曲线校准（`fitFsrs6Weights` 写回 `fsrs_params.updated`）、离线 `words.db`/`*.mpack` 校验导入与热重载、局域网 6 位配对码流式传包（支持 HTTP 206 Range）、Obsidian 受控区块增量导出、Anki `.apkg`/CSV 图形化互导。
  - 修正 `packages/agent-bridge/src/export/anki-apkg.ts` 将临时目录从 `os.tmpdir()` 切换至 `${MORA_DATA_DIR}/state/tmp`，严格落实零 C 盘写入。
- **全链路 E2E 联调挖出并修补的三处跨端缺陷**：
  - **Obsidian 巩固短文受控区块合并保护**：同步修补 `packages/agent-bridge/src/export/obsidian.ts` 与 `apps/desktop/src-tauri/src/tools.rs`，使短文重导出与词条一致保留 `<!-- mora:end -->` 之外的用户手写笔记，标记缺失时安全产出 `.mora-conflict.md`。
  - **无头桥接远端实体物化统一**：将 `packages/agent-bridge/src/sync/nodeWebdav.ts` 的 `NodeLocalStoreAdapter` 统一收敛至 `@mora/core/sync` 的 `DbSyncStoreAdapter`（删减 370+ 行重复代码），修复 `mora sync` 拉取远端事件后未物化 `agent_articles`/`wordbook_items`/`user_notes` 等表的问题。
  - **多端并发首次同步 `manifest.json` CAS 护栏**：修补 `packages/core/src/sync/engine.ts`（并补充 3 端并发单测至 `engine.test.ts`），首次创建 `manifest.json` 发送 `If-None-Match: *`、将 412 CAS 重试扩展至 6 次、仅在 CAS 成功后将冻结段标记为 `head_updated`。
- **质量门禁、实测与安装包**：
  - 全量通过 Biome（159 文件 0 错误 0 警告）、4 包 `tsc --noEmit`、Node 24 Vitest（18 文件 / 65 测试，含 `D:\MoraData` 真库与 241.76 MB `.mpack` 核验）、Rust `cargo test --lib`（8/8 通过）、UI 文案静态扫描（0 emoji / 0 工程黑话）与三端视口（`1280×800` / `1140×740` / `390×844`）浏览器巡检（0 控制台报错）。
  - 实跑通过真库 `mora-mcp --stdio`（20 Tools + 6 Resources）、`mora` CLI、Obsidian 双重受控区块导出、Anki `.apkg`/CSV 互导重入、审计撤回、本地 HTTP WebDAV 三端并发收敛（解决 3 次真实 412 CAS 冲突）与 HTTP 429 熔断恢复（强制 60s 冷却、0 泄漏请求、半开探测闭合）。
  - 产出 Windows Tauri 2 Release 二进制与 NSIS 安装包 `F:\mora-cache\cargo-target\release\bundle\nsis\Mora_0.1.0-alpha.0_x64-setup.exe`（3.94 MiB）并完成真机冷启动与跨进程并发读库校验。

### C16 — moton16,2026-12-29,antigravity — 修复 Android CI pnpm 版本重复声明并放行局域网明文传包

- **GitHub Actions CI（`.github/workflows/android-build.yml`）**：移除 `pnpm/action-setup@v4` 的显式 `version` 参数以避免与根 `package.json` `packageManager` 字段冲突；将 `concurrency.group` 按构建变体（`debug`/`release`）隔离。
- **Android 局域网传输兼容（`apps/mobile/app.json`）**：在 `expo-build-properties.android` 开启 `usesCleartextTraffic: true`，确保 Android 9+ 允许手机/平板通过局域网 HTTP 拉取桌面端 `words.db`/`.mpack` 与调用 LAN TTS。

### C17 — moton16,2026-12-29,antigravity — 修复 mora-native Android 命名空间冲突并补齐 Media3 UnstableApi 注解

- **Gradle 插件与命名空间修复（`apps/mobile/modules/mora-native/android/build.gradle`）**：将含 Java 保留字的 `app.mora.native` 更名为 `app.mora.bridge`，切换至 Expo SDK 57 标准 `expo-module-gradle-plugin` 并声明 `expoModule { canBePublished false }`。
- **Media3 Kotlin 兼容性补强（`MoraAudioModule.kt` / `MoraPlaybackService.kt` / `MpackDataSource.kt` / `RoutingDataSource.kt`）**：补充 `@file:OptIn(UnstableApi::class)`，并为 `ConcatenatingMediaSource2.Builder.add()` 传入词条/例句初始占位时长（`1_500L`/`3_500L` ms）规避运行期校验异常；同步完成本地 Android Metro + Hermes 字节码打包干跑（2,153 模块，6 MB `.hbc` 零错误）。

### C18 — moton16,2026-12-29,antigravity — 固定 Android 正式签名、上线双端词书与配套离线语音在线下载并下线局域网传包

- **固定 Android Release 签名（`.github/workflows/android-build.yml` + GitHub Secrets）**：
  - 生成长期固定 RSA 4096 PKCS12 签名密钥（本地冷备于 `F:\mora-cache\signing\`，零入库、零 C 盘写入）并写入 `ANDROID_KEYSTORE_BASE64`/`PASSWORD`/`ALIAS`/`KEY_PASSWORD` Secrets。
  - 强化 CI workflow：`release` 构建强制校验固定签名密钥存在、通过 `keytool -list` 预检、断言 `buildTypes.release` 已切换至 `signingConfigs.release`，并在出包后打印 APK 签名指纹，彻底消除测试/发版覆盖安装冲突。
- **词书与配套离线语音托管（GitHub Release `data-v1` + `@mora/core/catalog`）**：
  - 发布公开数据资产 Release `data-v1`（托管 `catalog.json`、`words.db` 10.7 MB、`ky-cet6-v1.mpack` 241.76 MB）。
  - 新增纯 TS 共享模块 `packages/core/src/catalog/`（含单测）：定义 `ResourceCatalogV1Schema`、内置离线兜底清单、`GitHub 直连 / 镜像线路 1 / 镜像线路 2 / 自定义地址` URL 拼接与防穿越校验。
- **双端词书中心重构与旧局域网传包清理（`apps/desktop` & `apps/mobile`）**：
  - 删除 `apps/desktop/src-tauri/src/lan_share.rs` 及 `apps/mobile/src/sync/lanPack*`；保留本机文件导入作为无网兜底。
  - 桌面端 Rust 层（`tools.rs`、`lib.rs`）升级纯 Rust 流式 `Sha256Hasher`，新增 `fetch_catalog_json`、`download_offline_asset`（后台流式写 `.part`、发射 `mora://download-progress`、SHA-256 + SQLite/`MPK1` CRC32 校验后原子落盘）与 `delete_audio_pack`；`SettingsView.tsx` 新增「词书与离线语音」子页。
  - 移动端新增 `src/sync/catalogDownload.ts`（流式下载 + 字节数/SQLite/`MPK1` 头部 CRC32 校验 + 语音包移除），补齐 `mobileRepo.ts` 与 `useMobileStudyStore.ts` 的词书列表与在学词书切换持久化和首页词书联动，重构 `settings.tsx` 为「词书与离线语音」在线管理面板。

### C19 — moton16,2026-12-29,antigravity — 跨端克制动效、词拍轻音效、Android 原生触感与背词正误区分优化

- **Android 原生零焦点冲突音效与触觉反馈（`apps/mobile/modules/mora-native`）**：
  - 新增 `MoraSoundFeedback.kt` 并挂载于 `MoraAudioModule.kt`：采用原生 `SoundPool`（`USAGE_ASSISTANCE_SONIFICATION` / `CONTENT_TYPE_SONIFICATION`，不抢占 AudioFocus，避免中断单词朗读与后台音乐），首次启动纯代码合成 5 个极简木纸风格 16-bit PCM WAV 音色（`tap` / `soft` / `correct` / `wrong` / `complete`）至应用缓存目录预加载；遵循系统静音/震动模式并在连接耳机/蓝牙音频时放行。
  - 触觉反馈通过 `View.performHapticFeedback` 实现 6 档语义映射（API 30+ 自动启用 `CONFIRM` / `REJECT`，低版本优雅降级），零 `VIBRATE` 权限入侵且遵循系统触感总开关；JS 侧 `MoraAudio.ts` 具备能力探测与旧 Dev Client APK 安全降级。
- **移动端微交互体系与背词闭环升级（`apps/mobile/src/`）**：
  - 盘活已安装的 `react-native-reanimated` v4：新增 `feedback/feedbackCore.ts`（含单测）、`feedback/mobileFeedback.ts`、`motion/useMoraMotion.ts`（融合 `theme.motion`、`AccessibilityInfo.isReduceMotionEnabled()` 与本地「减弱动效」开关）、`components/MoraPressable.tsx`（70ms 物理微缩 + 低饱和 Android ripple）、`components/MoraSwitch.tsx`（140ms 滑块开关）及 `components/MoraMotionParts.tsx`（阶段圆点弹跳、语义结果胶囊、动画 Toast、进度条与 7 日柱动画、选项正误微弹/轻抖反馈容器、发音脉动）。
  - 彻底解决背词“死寂感”与“正误无区分”：`learn.tsx` 1 阶四选一新增 170ms/260ms 非阻塞原地对错确认节拍（选对绿底微弹、选错红底 5px 轻抖并高亮正确项，再点可立刻跳过），揭晓页补齐全阶段语义结果胶囊与 `FadeInDown` 展开、词头 `LinearTransition` 消除单帧跳帧、切词淡入与自动朗读、完成结算和弦；`review.tsx` 保持底栏三键等宽等权的同时落地三档差异化触感/音效与揭晓页评定状态胶囊（含例句降档「模糊」回显）。
  - 修复 `audioResolver.ts` 切词/降级时 `expo-speech` 与 `.mpack` 播放器可能重叠出声的竞态缺陷；修复 `article.tsx` 随文测验无解析时不显示正误结果徽标的逻辑漏洞并补齐选项语义高亮与错题轻抖；升级 `dictation.tsx` 核查对/错语义底色与反馈、`FloatingScratchpadOverlay.tsx` 外层平滑滑入滑出（不碰 `StylusInkView` 触摸层）、`MobileWordAuxCard.tsx`、`AuditHistoryDrawer.tsx`、首页/内容/统计与设置页交互（新增仅本地落盘 `user_settings.local_ui_prefs` 的「自动朗读单词 / 按键音效 / 触觉反馈 / 减弱动效」开关，不污染 WebDAV 同步）。
- **桌面端同步对齐（`apps/desktop/src/`）**：
  - 新增 `platform/uiFeedback.ts`（含单测）：独立 Web Audio `AudioContext` 合成与 Android 声学一致的 5 档词拍轻音，与 `sharedAudioEl` 朗读通道完全隔离；`useMoraUiStore.ts` 本地持久化音效/自动朗读/减弱动效偏好并接通 `applyTheme.ts` 与 `mora.css`（补齐全局 `:active` 微缩、切词/揭晓/轻抖/微弹/抽屉/Toast 动效及 `@media (prefers-reduced-motion: reduce)` 无障碍护栏）。
  - 同步升级 `LearnView.tsx`、`ReviewView.tsx`、`WordDisplay.tsx`、`ContentInboxView.tsx`、`DictationView.tsx` 与 `SettingsView.tsx`，实现双端一致的正误区分、自动朗读与完成反馈。
- **验证**：
  - 全量通过 Biome（168 文件 0 错误 0 警告）、四包 `tsc --noEmit`、Vitest（20 文件 / 75 测试全过）、`@mora/desktop` 生产构建、Android Expo Metro + Hermes 字节码打包干跑（2,159 模块零报错）以及桌面/平板/手机三档视口浏览器交互与正误反馈实测（0 控制台报错）。

### C20 — moton16,2026-12-29,antigravity — 确立「静谧词拍（B2）」统一品牌标识并全端落地图标与 README 组合标

- **品牌母版与 README 横版组合标（`assets/brand/` & `README.md`）**：
  - 确立 `B2 · 静谧词拍` 品牌几何语言（`24×24` 光学网格：左右双立柱 + 中段悬拍 + 嵌套基线休止圆点，去音频化并隐含 `Mora` 首字母 `M` 轮廓），采用青松绿微光实底（`#326E5D → #2A5C4E → #1E4539`）、宣纸暖白主标（`#FCFBF8`）与浅玉青休止点（`#A6D3C3`）。
  - 落盘全套矢量母版 `mora-icon.svg`、`mora-icon-square.svg`、`mora-mark-mono.svg`，以及 `Inter` 现代无衬线与 `Newsreader` 书卷衬线两套明暗横版文字组合标（`mora-wordmark-{light,dark}.svg`、`mora-wordmark-editorial-{light,dark}.svg`）；在 `README.md` 顶部接入按系统明暗自动切换的 `<picture>` 组合标。
- **桌面端、Web Favicon 与软件内 `BrandMark` 绝对统一（`apps/desktop`）**：
  - 使用无头 Chromium 精确栅格化 + `@tauri-apps/cli icon` 生成全套 Windows Tauri 2 图标（`32x32.png`、`64x64.png`、`128x128.png`、`128x128@2x.png`、`icon.png`、`icon.ico`），更新 `src-tauri/tauri.conf.json` 打包清单。
  - 新增 `apps/desktop/public/` 网页图标资产（`favicon.svg`、`favicon.ico`、`apple-touch-icon.png`）并接入 `apps/desktop/index.html` 与 `theme-color`；同步将 `src/components/BrandMark.tsx` 升级为 `B2` 单色 `currentColor` 印记。
- **Android 移动端图标与侧栏统一（`apps/mobile`）**：
  - 生成并落盘 `apps/mobile/assets/` 全套 `1024×1024` 图标（全幅 `icon.png`、按 `108dp` 安全区精确居中的 `adaptive-foreground.png` / `adaptive-background.png` 与适配 Android 13+ Material You 的 `adaptive-monochrome.png`），接入 `apps/mobile/app.json`（同步配置 `backgroundColor: "#F2EFE9"` 消除冷启白屏）。
  - 新增零外部依赖的 `apps/mobile/src/components/BrandMark.tsx`（以纯原生 `View` 在同款 `24×24` 光学网格上与桌面端 1:1 对齐），替换 `apps/mobile/src/app/(tabs)/_layout.tsx` 旧版单竖点占位。
- **验证**：
  - 全部光栅图标与横版文字标均经实图核验（修正 SVG `<feDropShadow>` 缩放坐标系偏差与文字标中点间距）；全量通过 Biome（177 文件 0 错误）、四包 `tsc --noEmit`、Vitest（20 文件 / 75 测试全过）、`@mora/desktop` Vite 构建、Expo 公开配置解析校验及 Rust `cargo test --lib`（7/7 通过）。

### C21 — moton16,2026-12-29,antigravity — 切换 B2 应用图标与 README 组合标至「极净亮白底 + 青松绿标（L2）」

- **品牌母版与 README 组合标（`assets/brand/`）**：
  - 将 `mora-icon.svg`、`mora-icon-square.svg` 与四套横版文字组合标由深青松底对调为 `L2 · 极净亮白` 方案：底面采用 `#FFFFFF → #FAF9F6 → #F0EFEA` 微光渐变配细轮廓边（确保在纯白 GitHub / 浅色任务栏不融边），三竖拍改为青松绿垂直渐变（`#2E6556 → #245144`），基线休止圆点采用浅松绿（`#73AC9A`）。
- **双端与网页图标刷新（`apps/desktop` & `apps/mobile`）**：
  - 重新栅格化并替换 Windows Tauri 全套图标（`apps/desktop/src-tauri/icons/*`）、网页 Favicon（`apps/desktop/public/*`）与 Android 1024px 图标（`apps/mobile/assets/icon.png`、`adaptive-background.png`、`adaptive-foreground.png`）；同步更新 `apps/mobile/app.json` 的 `android.adaptiveIcon.backgroundColor` 为 `#FAF9F6`（`adaptive-monochrome.png` 与双端侧栏单色 `BrandMark` 保持不变）。
- **验证**：
  - 实图抽检全部更新 PNG 及纯白/暗色双底 README 组合标；全量通过 Biome（177 文件 0 错误）、四包 `tsc --noEmit`、Vitest（20 文件 / 75 测试全过）、`@mora/desktop` Vite 构建、Expo 配置校验及 Rust `cargo test --lib`（7/7 通过）。

### C22 — moton16,2026-12-29,antigravity — 补齐 design-system.md 与 DEVELOPER.md 的 B2-L2 品牌与跨端图标规范

- **设计系统规范（`docs/reference/design-system.md`）**：在原则三与 §3 跨端实现对齐表中补全 `B2 · 静谧词拍` 的 `24×24` 光学几何参数、`L2 · 极净亮白` 应用图标色值与阴影坐标系规则、Android `108dp/66dp` 安全区要求，以及双端侧栏 `BrandMark` 单色统一约定。
- **开发者指南（`docs/DEVELOPER.md`）**：同步更新仓库地图中 `assets/brand/` 说明与 §4 桌面端/移动端模块职责表及图标坑位（`assets/brand/` 单一真源、移动端满幅 `icon.png` 与自适应安全区）。

### C23 — moton16,2026-12-29,antigravity — 对齐安卓与桌面端主题渲染和视觉设计语言（保留安卓首页三段式布局）

- **跨端主题语义契约与 WCAG 护栏（`packages/core/src/theme` & `apps/desktop`）**：
  - 在 `packages/core/src/theme/contrast.ts` 新增纯 TS `pickContrastColor()` 与 `deriveThemeSemantics()`（导出 `MoraThemeSemantics`），统一推导 `onAccent`（四套内置主题下均 `>= 4.5:1`，宣纸/暖雾得 `#FFFFFF`，松烟/暮色得 `#141619`）、基于 `textPrimary` 低透明派生的 `trackSubtle` / `trackSwitchOff` / `segmentedTrack` / `dividerSubtle`、实心 `switchThumb`（`#FFFFFF`）、`segmentedActiveBg` 与不透明 `toastText`；同步补充 `theme.test.ts` 单测门禁。
  - 桌面端 `applyTheme.ts` 注入 `--mora-on-accent`，修正 `mora.css` 中 `.mora-swatch-check`、`.mora-preview-bar-btn.is-active` 与 `.mora-preview-pill.is-active` 在松烟/暮色下的硬编码白字残留。
- **安卓端光影壁纸、字体与 Lucide 细线图标基础设施（`apps/mobile/src/`）**：
  - 重写 `MobileWallpaperBackdrop.tsx` 与 `wallpaperPresets.ts`：内置光影预设彻底弃用易在 Android 跨 EGL 上下文静默失效的 `Skia.Surface.MakeOffscreen`，改用单一全屏声明式 Skia `<Canvas>` 直接渲染 `<LinearGradient>` + 同 RGB 渐隐 `<RadialGradient>`（`basePositions` 与桌面端 1:1 对齐）；相册选图优先走 CPU `Skia.Surface.Make` + 显式 `RGBA_8888` 像素采样，失败降级为声明式 `<Blur mode="clamp" />` 并输出诊断日志。
  - 安装纯 TTF 零原生依赖包 `lucide-static`、`@expo-google-fonts/inter`、`@expo-google-fonts/newsreader`，在 `_layout.tsx` 以按字重子路径导入仅加载 `400/500/600` 6 个字重（裁减 26 个未用字重约 6.5 MB）及 `lucide.ttf`；新增 `ThemeProvider` 的 `useMoraThemeSemantics()` / `useMoraFonts()`、`surfaceStyles.ts`（毛玻璃 `1px` `borderSubtle` 高光边 + `elevation: 0` 防 Android 半透明灰底伪影；纯色模式无边框 + 轻阴影）、`MoraIcon.tsx`（含 `MoraIcon.test.ts` 21 项码点全核验）与 `MoraSegmentedControl.tsx`。
  - 修复 `MoraSwitch.tsx`（实心白球 + 中性暗墨关态轨 + 对齐桌面 `44×26` 尺寸）与 `MoraMotionParts.tsx`（进度条、7 日柱、阶段圆点与 Toast 不再误用 `borderSubtle` 与半透明 `bgCard`）。
- **安卓端全页面视觉对齐与对比度清零（不改首页布局）**：
  - `apps/mobile/src/app/(tabs)/index.tsx`：原封不动保留 `compact` 三段式布局与 `expanded` Bento；删除 0 记录时的硬编码假数据 `WEEKLY_CADENCE` 回退改走 `buildStudyCalendar` 实时日历；对齐「复习」数字强调色、卡片表面材质、克制细线图标与 Inter/Newsreader 字体。
  - `apps/mobile/src/app/(tabs)/settings.tsx`：对齐桌面端「圆形主题色球 + 外环对勾徽标」「背景光影圆形预览球」「凹槽分段控制器」（复习节奏/默认发音/同步方式/下载线路/补充语音），清零全文件及 `stats.tsx` 全部硬编码 `#FFFFFF`。
  - 同步升级 `(tabs)/_layout.tsx`（底栏与侧轨补齐三图标）、`content.tsx`、`learn.tsx`（极简底部「看答案」+ 音标播音图标 + 返回/草稿图标）、`review.tsx`、`stats.tsx`、`article.tsx`、`dictation.tsx`、`MobileWordAuxCard.tsx`、`AuditHistoryDrawer.tsx` 与 `FloatingScratchpadOverlay.tsx`。
- **验证**：
  - 全量通过 Biome（182 文件 0 错误）、四包 `tsc --noEmit`、Vitest（21 文件 / 77 测试全过）、`@mora/desktop` Vite 构建及 Android Expo Metro + Hermes 实包导出干跑（2,176 模块、34 项精简资产、6.1 MB `.hbc` 零报错，产物落 `F:\mora-cache\expo-bundle-check`）。
