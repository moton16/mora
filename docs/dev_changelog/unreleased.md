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
