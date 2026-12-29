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
