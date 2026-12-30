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
- **C26 — moton16,2026-12-29,antigravity — `@mora/core` Stage 1–3 底座扩展（新增 `dict`/`export`、同步快照、计划/词序、词形还原、听写拼写比对与更新比较）**
  - 新增 `@mora/core/dict`（`src/dict/byod.ts`：`MoraDictPackV1Schema`、StarDict 32/64 位、DSL 与 MDict 头部检测并拒加密/`.dict.dz`）与 `@mora/core/export`（`src/export/pdfTemplate.ts`：A4 `@media print` 四布局 HTML 词单模板与全量 `escapeHtml`），同步更新 `package.json` subpath exports 与 `src/index.ts`。
  - `fsrs` 新增学习计划（`MIN/MAX_DAILY_NEW_GOAL`、`clampDailyNewGoal`、`estimateCompletionDate`）、`freeStudyMode` 与 `wordOrder`（`'ord' | 'freq' | 'random'`）；`sync` 补齐超 60 段压缩快照（`snapshots/dev_<id>/epoch_<nnnnnn>.jsonl.gz` 与 `head.snapshot`）、`SyncEngineOptions.desiredRetention` 及 16 字段 `MoraUserSettingsSchema` / `resolveTypedUserSettings`。
  - `domain` 新增 `parseCustomWordId`、`detectWordEntryType`、`splitDualWordNotes`、`resolveWordMeaningFallback`、三级词形还原 `resolveWordLemma` 与词单解析器 `parseWordListInput`；`article` 新增 `buildWeakWordsArticlePrompt` 与 `validateImportedArticleMarkdown`；`machine/dictation.ts` 新增纯 DP `diffSpelling`；`catalog` 补齐透明词书溯源字段、推荐/回退下载线路与 `updateCheck.ts` Semver/GitHub Releases 比较。
  - 验证：`corepack pnpm --filter @mora/core typecheck`、`vitest run packages/core/src`（17 文件 / 74 用例）与 `biome check packages/core` 全过。
- **C27 — moton16,2026-12-29,antigravity — `packages/agent-bridge` 自包含单文件打包、HTTP 请求级隔离 `McpServer`、数据目录对齐与 `mora-tutor` Skill 导出**
  - HTTP 无状态模式重构为每请求新建隔离 `McpServer` + `StreamableHTTPServerTransport`，解决并发竞态；Bearer Token 优先读取 `MORA_MCP_TOKEN`、缺省落盘 `<data_dir>/state/mcp-token`（`0o600`）并以 `crypto.timingSafeEqual` 校验，日志严禁打印明文。
  - `paths.ts` 对齐桌面 `%APPDATA%\com.mora.desktop\data-dir.json` 并跳过已失效临时目录，新增 `persistConfig` 防止单测污染用户配置。
  - 新增 `src/db/wordsSchemaCompat.ts` 兼容 `words.db` v2 列/`word_en_defs_sa`/`domain_notes_json`，修复 `anki-csv.ts` 多笔记吞行；`build` 改为单文件内联 `@modelcontextprotocol/sdk` 与 `zod`（仅留 Node 内置模块导入）。
  - 新增 `src/skill/moraTutorSkill.ts`（逐项对齐 20 Tools / 6 Resources / `mora-quiz` 规范）与 `mora skill show|export` 子命令。
  - 验证：`@mora/agent-bridge` `typecheck`/`build`/`test`（8/8）、`biome check` 与无 `node_modules` 独立冒烟全过。
- **C28 — moton16,2026-12-29,antigravity — `scripts/build-dict` 升级 `words.db` v2（11 本透明溯源词书、16,336 词/短语与英英/辨析/词根分表）**
  - 重构 `build_words_db.py` 并新增 `dict_helpers.py`、`verify_words_db.py`；同步适配 `enrich_pipeline.py` 探测 `entry_type` 与 `word_en_defs_sa`。
  - 100% 保留既有 6,559 词 ID（变更 0）、252 条精写词源、475 条精写例句与 25,874 条 `audio_entries`；修复 9 个空 `pos_defs_json` 词、22 个缺失双音标词及 `reservior`/`uptodate` 错变体标注（建立 `variant_of`）。
  - 扩展至 11 本透明溯源词书（14,936 单词 + 1,400 短语 = 16,336），新增 `word_en_defs_sa`（34,392 行）、`word_discriminations`（5,009 行）、`word_roots`（611 行）与 `colloc` 关系（1,398 条），违规源扫描为 0。
  - 验证：`verify_words_db.py`、`validate_enrichment.py --self-test`（9/9）与 `py_compile` 全过。
- **C29 — moton16,2026-12-29,antigravity — `apps/desktop/src-tauri` 无 D 盘优雅回退、`make_hlc` 修复、备份/更新/原生弹窗/MCP 托管/BYOD 词典与 CSP 收紧**
  - `paths.rs`/`lib.rs` 实现 `MORA_DATA_DIR` → `data-dir.json` → `D:\MoraData` → 非系统固定盘探测 → 安全占位（`needs_data_dir_setup` 时拒下大文件防落 C 盘），移除启动 `.expect()` Panic。
  - `tools.rs` 修复 `make_hlc` 为严格 `{:013}:{:04x}:{device_id}` 单调递增并修复 `card.imported` 来源为 `"anki"`/`"csv"`；导出兼容 `domain_notes_json`。
  - 新增 `backup.rs`（`VACUUM INTO` 备份、`integrity_check` 还原、`https://` GitHub 更新检测、存储统计与清理）、`platform.rs`（Win32 文件/目录选择器、原子读写与 `ShellExecuteW` 外链）、`mcp.rs`（凭据库 Token 与无黑框本地 HTTP MCP 托管）、`dicts.rs`（BYOD 词典导入/检索/移除，严格对齐 `MoraDictPackV1Schema` 并在正负例单测下拒加密 MDX）；`download_offline_asset` 支持 `cancel_download` 清理 `.part`。
  - `tauri.conf.json` 收紧 `csp` 与 `devCsp`（零新增 Cargo 依赖）。
  - 验证：`cargo test`（16 passed; 0 failed; 0 warnings，含 9 组 `.mora-dict.json` 负例）。
- **C30 — moton16,2026-12-29,antigravity — `apps/mobile/src` Stage 1–3 全量升级（空库零假数据、引导计划、全局查词、自建词本、独立随身听、听写拼写比对与 BYOD）**
  - 删除 `seedStarterCards()`，空库保持 0 假卡；修复 60 词循环与复习截断；打通 `c:*` 动态 4 选项、`words.db` v2 列探测与整型/枚举 `recommended_order` 区分、双栏笔记保存态、`fsrs_weights` 消费与全量设置持久化。
  - 新增 `WordbookPlanSheet`（3 步引导/计划）、`WordSearchSheet`（全局查词）、`WordbookManagerSheet`（自建词本与词单匹配预览）、`app/walkman.tsx`（独立随身听）与 `sync/streamingSha256.ts`（分块流式校验）；词头点击发音并常显美/英切换。
  - `content.tsx` 6 分类真实检索与短文 Prompt/导入校验；`dictation.tsx` 支持画板/键盘默写切换、`diffSpelling` 与会话快照锁定；`settings.tsx` 补齐电脑端 AI 助手协作卡、`.mora-dict.json` BYOD、备份/恢复、更新检测与 4 布局 A4 可打印 HTML 词单导出（无原生打印/剪贴板时如实降级 `Share`）。
  - 验证：`@mora/mobile typecheck`、`biome check apps/mobile/src` 与 `MoraIcon.test.ts` 全过。
- **C31 — moton16,2026-12-29,antigravity — `apps/desktop/src` Stage 1–3 全量升级、跨端契约/视觉修复与文档同步**
  - 空库零假数据并新增 `DataDirSetupScreen`（移除启动异常静默跌回 `web-preview`）；修复未学词排除、复习截断、硬编码路径、随身听竞态与听写清空画布；打通 `c:*` 动态 4 选项、`words.db` v2 兼容、双栏笔记与全量 16 字段设置持久化。
  - 新增 `SetupModals`（3 步引导与学习计划，去 `MCP` 术语）、`GlobalLookupModal`（`Ctrl+K` 全局查词）、`SettingsExtraPages`（MCP 协作专页、BYOD 本地词典、更新/备份/空间维护与 4 布局 PDF/HTML 词单导出）及逐字同步 `packages/agent-bridge` 的 `moraTutorSkill.ts`；词头点击发音并常显美/英切换；`ContentInboxView` 升级为 6 分类真实检索、自建词本与易忘词 Prompt/导入校验；`DictationView` 接入 `diffSpelling`。
  - 修复跨端审计全部阻塞项：`agent_articles` 补 `updated_at`/`origin='ai'` 与 `target_word_ids_json`、`wordbook.item_added` 改用 `entity_type='wordbook'`、`settings.patched` 改为 `{ value, hlc }` 包装、补齐各事件必填字段、放宽 `TauriUpdateCheckRaw` 可空字段。
  - 视觉复拍修复：清除 16 处未定义 CSS 变量、修复窄屏查词单栏/计划与 PDF 导出换行、MCP 网格限宽、搜索放大镜内收、去除裸反引号并在 `@media (max-width: 639px)` 隐藏窄屏 `web-preview` 调试坞与 `(Ctrl+K)`。
  - 同步更新 `docs/DEVELOPER.md`（现态架构、模块表、§6 `corepack pnpm` 与 `RUSTUP_HOME` 环境提示）及 `docs/dev_changelog/unreleased.md`。
  - 验证：`@mora/desktop typecheck`/`build`、`biome check .`（204 files）与全仓 `vitest run`（24 files / 99 tests）全过；两轮桌面/窄屏视觉复拍签收。
