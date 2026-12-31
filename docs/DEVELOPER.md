# Mora（词拍）开发者指南

> **阅读路由**：开发或修改本仓库，**通读本文档即可**（始终维护当前 HEAD 现态，禁止顶部叠补丁）。
> `docs/` 受 `.gitignore` 的 `docs/*` 保护，本地计划/审查/草稿请放 `docs/_local/` 或 `docs/vX.Y.Z/`；历史 commit 流水在 `docs/dev_changelog/`（非溯源不读）；完整视觉与主题字典见 [docs/reference/design-system.md](reference/design-system.md)。

---

## 1. 概况与设计红线

- **定位**：离线优先、零商业噪音、Agent-Native 的跨平台背单词应用（Android 手机/平板 + Windows 桌面 + 无头 MCP/CLI），核心业务与主题规范收敛于纯 TS 包 `@mora/core`。
- **明确非目标**：不引入商业广告/付费墙、不做手写 OCR 自动判拼写、不做矢量笔迹跨端同步、不引入 `react-native-web` 强行合并移动端与桌面端 UI 视图。
- **设计红线**（改动前必读）：
  1. **零 C 盘缓存写入**：`pnpm-workspace.yaml` 锁定 `storeDir`/`cacheDir` 于 `F:\mora-cache\`；`scripts/setup-env.ps1` 将 npm/turbo/expo/vite/cargo/uv/pip 缓存统一移出 C 盘，数据根目录固定 `MORA_DATA_DIR=D:\MoraData`。
  2. **pnpm 11 配置边界**：`nodeLinker: hoisted`、`storeDir`、`cacheDir` 必须留在 `pnpm-workspace.yaml`，严禁回写 `.npmrc`。
  3. **包边界单向依赖**：`packages/core` 严禁依赖 `react`、`react-native`、`expo-*`、`@tauri-apps/*`、`node:sqlite` 或 DOM API；UI 层在 `apps/mobile`（RN 原生）与 `apps/desktop`（React + Vite + Tauri 2）各自编写薄视图。
  4. **三端 SQLite 路线**：移动端走 `expo-sqlite`、无头端走 `node:sqlite`、桌面端走自研 Rust `rusqlite`（明确弃用 `tauri-plugin-sql`），均遵循 `WAL + synchronous=NORMAL + busy_timeout=5000 + foreign_keys=ON + BEGIN IMMEDIATE`。
  5. **合规与许可隔离**：严禁引入侵权词源；GPL 工具（`espeak-ng`/`phonemizer`）仅限 PC 离线构建或独立外部子进程，绝不链接进 APK 或桌面二进制。
  6. **UI 视觉与文案硬约束**：一切新增/修改的界面与交互（涵盖桌面端与未来移动端）必须严格遵守 [docs/reference/design-system.md](reference/design-system.md) 的四大原则、双端比例预算（手机轻盈三段 / 宽屏三行齐平 Bento）、悬浮手写草稿规则、零工程黑话文案红线与合入前 10 项自检清单。

---

## 2. 仓库地图

```text
E:\coding\mora\
├── AGENTS.md                        # 极薄 Agent 协作入口（≤15 行）
├── README.md                        # 用户层主门面（纯大白话）
├── CHANGELOG.md                     # 用户层版本日志（仅发版更新）
├── package.json                     # 根脚本与 devDependencies（node >=24, pnpm >=11）
├── pnpm-workspace.yaml              # workspaces + hoisted linker + F 盘缓存定向
├── turbo.json / biome.json / tsconfig.base.json / vitest.config.ts
├── .github/workflows/
│   └── android-build.yml            # GitHub Actions 云端 Android Dev Client / Release APK 构建（ubuntu-latest）
├── scripts/
│   ├── setup-env.ps1                # Windows PowerShell 7 零 C 盘环境变量初始化脚本
│   ├── build-android-local.ps1      # 本地 Android Release/Debug APK 增量构建、apksigner 指纹核验与可选发布脚本（SDK/Gradle 走 D:\dependency\ NVMe SSD）
│   └── build-dict/                  # Python 3.12 离线词典 words.db v2（11 词书 / 16,336 词短语）、质控校验与 GPU .mpack 打包管线
├── assets/
│   └── brand/                       # B2 静谧词拍（L2 极净亮白底 + 青松绿标）矢量母版 SVG、单色印记与明暗 README 横版文字组合标
├── packages/
│   ├── core/                        # 唯一共享纯 TS 领域层（domain / db / fsrs / machine / article / catalog / dict / export / mpack / sync / theme / layout）
│   └── agent-bridge/                # 自包含单文件无头 MCP Server (20 Tools/6 Resources) + mora CLI + mora-tutor Skill 导出 + WebDAV/Obsidian/Anki
├── apps/
│   ├── desktop/                     # React 19 + Vite + Tauri 2 桌面端（无 D 盘优雅回退 / rusqlite / localaudio 206 Range / 备份更新 / MCP 托管 / BYOD / 导出与全量持久化）
│   └── mobile/                      # Expo SDK 57（RN 0.86.3）+ Kotlin 原生模块 + ExpoDbExecutor + 引导计划 / 全局查词 / 自建词本 / 独立随身听 / 拼写比对听写 / BYOD / 流式 SHA-256
└── docs/
    ├── DEVELOPER.md                 # 本文档：唯一现态开发入口
    ├── reference/
    │   └── design-system.md         # 视觉设计语言、色板语义、WCAG 算法与 Theme Token v1 规格
    └── dev_changelog/
        ├── v0.1.0 alpha.0.md        # v0.1.0-alpha.0 归档技术变更流水（C1–C12）
        ├── v0.1.0 alpha.1.md        # v0.1.0-alpha.1 归档技术变更流水（C13–C23）
        ├── v0.1.0 alpha.3.md        # v0.1.0-alpha.3 归档技术变更流水（C24–C32）
        ├── v0.1.0 alpha.4.md        # v0.1.0-alpha.4 归档技术变更流水（C33–C34）
        └── unreleased.md            # 未发版技术变更流水
```

---

## 3. 架构分层与核心数据流

```text
                ┌─────────────────────────────────────────────────────┐
                │              packages/core (@mora/core)             │
                │  DbExecutor & user.db DDL · FSRS-6 五层调度与仿真    │
                │  Learn/Review/Sibling Spread · HLC Event Reducer    │
                │  Theme Token v1 · WCAG Contrast · Layout Breakpoint │
                └─────────────────┬─────────────────┬─────────────────┘
                                  │                 │
               ┌──────────────────▼───┐         ┌───▼──────────────────┐
               │    apps/desktop      │         │     apps/mobile      │
               │  Tauri 2 + React 19  │         │  Expo SDK 57 (RN)    │
               │  Rust rusqlite/mpack │         │  expo-sqlite + Skia  │
               │  Keyring WebDAV Sync │         │  SecureStore WebDAV  │
               └──────────────────────┘         └──────────────────────┘
```

- **五层抗高利贷与防饿死调度流**：`fsrs_cards` → `createMoraFsrs6Engine()`（显式锁定 `ts-fsrs` `FSRS6Model` 21 维参数、默认 `DR=0.87`、禁用随机 Fuzz）→ `buildDailyReviewQueue()`（动态新词闸门绿/黄/红区 → `70/30` 常规或 `60/40` 恢复期双池配额 + Utility-Aging 排序 + 前 3 词高 $R$ 热身与 `3:1` 交错 + Leech 单日限流）→ 复习提交时由 `chooseLoadAwareFuzz()` 选定确定性 `fuzz_offset_days` 随事件落盘。
- **学习流与 Event-Sourced HLC 同步收敛流**：`selectSpreadNewWords()`（词族/词根/Damerau-Levenshtein 形近错开）→ `reduceLearnSession()`（三阶渐进、回炉重排不写 FSRS，3/3 毕业仅写 1 条初始记录） / `reduceReviewSession()`（裸词开场零剧透、呼出例句自动降档 `Hard`、揭晓后延迟提交可悔棋）→ `HlcClock` 签发 `SyncEventEnvelope` → 跨端拉取后经 `buildRevertedMap()` + `reduceCardState()` / `reduceUserNotes()` / `reduceUserSettings()` / `reduceAgentArticles()` 确定性物化（`origin='user'` `review.logged` 永不被撤回，冲突域精确隔离，`user_notes` 并发分叉保留兄弟副本）。
- **主题热切换数据流**：`PRESET_THEMES` / 外部 JSON → `parseThemeJson()`（Zod `MoraThemeTokensV1Schema` 校验 + WCAG 对比度体检）→ Zustand `useThemeStore` → `applyThemeToCssVars()`（桌面端注入 `:root` CSS Variables；移动端由 `ThemeProvider` 注入 `StyleSheet`）。
- **壁纸毛玻璃对比度校对流**：壁纸样本亮度 `(avgLuma, p10Luma, p90Luma)` → `solveGlassScrim()` 分别在浅蒙版（防 `p10` 暗区压字）与深蒙版（防 `p90` 亮区压字）区间求解满足 `CR >= autoContrastFloor (4.5)` 的最小 `alpha` → 实时下发蒙版背景色与前景字色。

---

## 4. 模块职责与改动坑位

| 模块 | 职责 | 关键入口 | 改动时的坑 / 不变量 |
|---|---|---|---|
| `packages/core/src/domain` | 纯 TS FIPS 180-4 SHA-256 / FNV-1a、词元规范化、`GlobalWordId`（`b:<int>` / `c:<sha256_12>` 与 `parseCustomWordId`）、`DeviceId` 校验、条目/双栏笔记与 `domain_notes_json` 兜底（`entry.ts`）、三级词形还原 `resolveWordLemma` 与词单解析器 `parseWordListInput`（`lemma.ts`） | `packages/core/src/domain/index.ts` | 禁止引入 `node:crypto` 或异步 Web Crypto；超纲词哈希口径不可随意更改以免破坏双端离线去重 |
| `packages/core/src/db` | 跨三端异步 `DbExecutor` / `WriteTxExecutor` / `TxExecutor` 契约、`USER_DB_INIT_PRAGMAS`、`user.db` v1 完整 16 表 DDL 与 `initializeUserDb` 迁移入口 | `packages/core/src/db/index.ts` | 保持零 SQLite 驱动依赖；`agent_audit_logs` 严格锁定 13 列、`sync_events` 使用 `v`/`hlc_ts`/`hlc_counter`；Tauri 适配器调用 `transaction()` 须抛 `TAURI_TX_READ_UNSUPPORTED` |
| `packages/core/src/fsrs` | 显式锁定 FSRS-6 21 维引擎（`ts-fsrs ^6.0.0`）、五层抗高利贷与防饿死虚拟队列、学习计划（`dailyNewGoal` 5–100 / `clampDailyNewGoal` / `estimateCompletionDate`）、`freeStudyMode` 与 `wordOrder`（`ord\|freq\|random`）、Load-Aware Fuzz、Leech 护栏、多日仿真器、80/20 权重拟合器、学习日历聚合与未来 14 天负荷预测（`stats.ts`） | `packages/core/src/fsrs/index.ts` | **严禁裸用 `DefaultScheduler()`**（`ts-fsrs` v6 默认 FSRS-7）；引擎禁用随机 fuzz、`learningSteps=[]` 与 Learn 会内重试彻底解耦；`buildDailyReviewQueue` 严禁原地修改卡片 `due_at`/`S`/`D`；开启 `freeStudyMode` 后不因积压锁新词；权重拟合强制 `>=500` 条日志 + 防过拟合门禁 |
| `packages/core/src/machine` | Learn 三阶渐进状态机、Review 裸词+例句降档 `Hard`+悔棋状态机、听写纯状态机与纯字符 DP 拼写比对 `diffSpelling`（`dictation.ts`：`writing`/`checking`/`completed`、7 日错词加速与差异着色）、双键词族+Damerau-Levenshtein 形近错开（Sibling Spreading） | `packages/core/src/machine/index.ts` | Learn 回炉仅流转内存队列，仅 3/3 毕业发射 1 条 `fsrs_graduate`；Review 正面 `isReviewSpoilerAllowed` 恒为 `false`；呼出例句后 `Good`/`Easy` 强制降档 `Hard`；听写严禁 OCR，只做人工对照或键盘拼写比对 |
| `packages/core/src/article` | 巩固短文 Markdown 块级/行内解析器（标题/段落/列表/引用/代码块、`[surface](mora://w/<word_id>)` 点词查义链接与 ```` ```mora-quiz ```` 测验解析降级）及易忘词生成提示词/导入校验（`prompt.ts`：`buildWeakWordsArticlePrompt`、`validateImportedArticleMarkdown`） | `packages/core/src/article/index.ts` | 保持零平台依赖；行内代码与转义 `\[` 内不解析 `mora://w/` 链接；非合法 JSON 的 `mora-quiz` 代码块必须安全降级或被导入校验拦截 |
| `packages/core/src/catalog` | 词书目录（含来源/许可/年份/收录口径透明字段）与配套离线语音清单契约、直连/镜像/自定义下载线路推荐与失败回退、GitHub Releases 更新比较（`updateCheck.ts`：`parseSemver`/`compareSemver`/`isNewerVersion`/`parseGitHubReleaseUpdate`） | `packages/core/src/catalog/index.ts` | 保持零平台依赖；清单只存相对 `fileName`，域名由线路配置动态拼装；拒绝 `..` 与非 `http/https` 地址 |
| `packages/core/src/dict` | `@mora/core/dict` BYOD 本地词典纯 TS 解析器（`MoraDictPackV1Schema`/`parseMoraDictJson`、StarDict 32/64 位 `.ifo`/`.idx`/`.dict`、DSL 与 MDict UTF-16LE 头部检测） | `packages/core/src/dict/index.ts` | 保持零平台依赖；遇到 `.dict.dz` 抛 `COMPRESSED_UNSUPPORTED`，遇到加密/DRM MDX 返回 `ENCRYPTED_UNSUPPORTED`；索引边界禁写 `offset + length <= end` |
| `packages/core/src/export` | `@mora/core/export` A4 `@media print` 词单 PDF/HTML 导出模板（`renderWordListPdfHtml` 支持 `bilingual`/`en-only`/`zh-only`/`two-column` 四布局与全量 `escapeHtml`） | `packages/core/src/export/index.ts` | 保持零平台依赖；所有动态字段必经 HTML 转义，零 emoji/工程黑话 |
| `packages/core/src/mpack` | `.mpack` v1 64 字节 LE `MPK1` 二进制头编解码、纯 TS IEEE CRC-32、20B 尾部校验表（`FNV-1a-32 target_hash`）、防溢出边界与跨端 URI 校验 | `packages/core/src/mpack/index.ts` | `pack_id` 严格锁定 `^[a-z0-9][a-z0-9_-]{0,15}$`；边界检查禁写 `offset + length <= end` 防整数溢出；禁止引入 `node:zlib` |
| `packages/core/src/sync` | 13位ms+4位hex HLC 时钟、UUIDv7、全量 `SyncEventEnvelope` Schema、统一冲突域常量、16 字段 `MoraUserSettingsSchema` 与 `resolveTypedUserSettings`、超 60 段压缩快照（`snapshots/dev_<id>/epoch_<nnnnnn>.jsonl.gz` + `head.snapshot`）、`SyncEngineOptions.desiredRetention`、全实体确定性 Reducer、跨端审计部分撤回与 `DbSyncStoreAdapter` | `packages/core/src/sync/index.ts` | 重放严格按 `(event_time, hlc, event_id)` 全序；`settings.patched` payload 必须为 `{ patch: { [key]: { value, hlc } } }`；`origin='user'` `review.logged` 永不被 `op.reverted` 取消；`origin='agent'` 禁覆盖 `origin='user'` 笔记；`DbSyncStoreAdapter` 与 `revertAuditOperation` 仅依赖 `DbExecutor` + `atomicBatch()` |
| `packages/agent-bridge` | 单文件自包含无头自治中枢（esbuild 全量内联 `@modelcontextprotocol/sdk` 与 `zod`）：`NodeSqliteExecutor`、20 MCP Tools + 6 Resources、HTTP 请求级隔离 `McpServer` + `MORA_MCP_TOKEN`/`state/mcp-token`（`0o600`、`timingSafeEqual`）、对齐桌面 `data-dir.json`、`wordsSchemaCompat.ts` 兼容 `words.db` v2 与多笔记、`mora-tutor/SKILL.md` 与 `mora skill show\|export`、WebDAV/Obsidian/Anki 互导 | `packages/agent-bridge/src/index.ts` | `stdio` 严禁向 `stdout` 打印日志；日志严禁打印 Token 明文；同机强制独立 `device_id` (`agent-*`) 与 `.sync.lock`；单测须设 `persistConfig: false` 防污染用户 `%APPDATA%\mora\bridge.json` |
| `packages/core/src/theme` | Theme Token v1 Schema、4 套内置预设主题（宣纸/松烟/暖雾/暮色）、WCAG 2.1 全 7 项对比度审计、壁纸最小蒙版 Alpha 求解器、`deriveThemeSemantics()` 语义派生（`onAccent` / 中性轨道 / 分隔线）与 JSON 导入校验 | `packages/core/src/theme/index.ts` | 保持零 DOM/RN 依赖；新增字段须提供默认值以维持 Schema v1 向前兼容；`auditThemeContrast` 必须覆盖 `textMuted` 与全部状态字色（均 `>= 4.5:1`）；所有 `accentPrimary` 上文字/图标须消费 `onAccent` 防止松烟/暮色白字糊屏 |
| `packages/core/src/layout` | 三档响应式断点（`compact < 640` / `medium 640~1023` / `expanded >= 1024`）纯函数计算 | `packages/core/src/layout/index.ts` | 断点须基于真实容器宽（`ResizeObserver`），禁止对容器宽加 `transition`；侧轨阈值锁定 `>= 1024` |
| `apps/desktop/src/theme` | Theme Token → CSS Custom Properties 映射、主题与学习偏好 Zustand Store、内置光影壁纸预设 | `apps/desktop/src/theme/applyTheme.ts` | 所有样式变量以 `--mora-*` 命名并与 `MoraThemeTokensV1` 一一对应，禁止在组件里硬编码主题色 |
| `apps/desktop/src/hotkeys` | 桌面全套快捷键路由（含 `Ctrl+K` 全局查词）与 `INPUT_CAPTURED`/`MODAL_LOCKED` 焦点隔离 | `apps/desktop/src/hotkeys/useMoraHotkeys.ts` | 必须检查 `e.repeat`、`e.isComposing` 及输入框焦点；Learn 与 Review 保持统一评定方向（`1` 忘 / `2` 模糊 / `3` 认），`S` 控制悬浮手写草稿 |
| `apps/desktop/src-tauri` | Windows Tauri 2 原生壳：无 `D:` 盘优雅回退（`data-dir.json` 与 `needs_data_dir_setup`）、自研 `rusqlite` `DbManager`、`localaudio.localhost`（206 Range `.mpack`）、`notify` + `data_version` 热刷新、系统凭据库 WebDAV 代理、`tools.rs` 修复 `make_hlc` 单调协议与 `anki`/`csv` 来源、备份/还原与 `https://` 更新检测（`backup.rs`）、流式下载取消（`cancel_download`）、空间统计/缓存清理、Win32 原生文件/目录选择器与外链（`platform.rs`）、本地 HTTP MCP 托管与 Token（`mcp.rs`）、BYOD 词典（`dicts.rs`，对齐 `MoraDictPackV1Schema` 与拒加密 MDX）、`tauri.conf.json` 收紧 `csp`/`devCsp` | `apps/desktop/src-tauri/src/lib.rs` | 明确禁用 `tauri-plugin-sql`；WebDAV 密码与 MCP Token 仅驻留系统凭据库；`needs_data_dir_setup` 时拒下大文件防落 C 盘；`make_hlc` 严守 `{:013}:{:04x}:{device_id}`；`backup_user_db` 禁覆写现库；构建产物始终落 `F:\mora-cache\cargo-target` |
| `apps/desktop/src/platform` & `src/sync` | `TauriDbExecutor`（`transaction()` 抛 `TAURI_TX_READ_UNSUPPORTED`）、`desktopRepo` 真实 `words.db` v2 / `user.db` 读写（`c:*` 动态 4 选项、双栏笔记、自建词本、导入短文、规范 `sync_events` payload 与审计撤回）、`tauriBridge`（47 个 Tauri 命令全量对齐）、`audioPlayer`、`DesktopSyncService` | `apps/desktop/src/platform/desktopRepo.ts` | Tauri 环境下启动失败/未配数据目录展示 `DataDirSetupScreen`，严禁静默跌回 `web-preview` 或注入假数据；`moraTutorSkill.ts` 须与 `packages/agent-bridge/src/skill/moraTutorSkill.ts` 保持字节一致 |
| `apps/desktop/src/engine` | 桌面端学习会话 Zustand Store（`tauri-db` 空库零假数据 + `mora://db-changed` 热刷新 + `web-preview` 双模式；直连 `@mora/core` FSRS-6 五层调度、全量 16 字段偏好持久化、学习计划/自由学/词序与 `DesktopSyncService`） | `apps/desktop/src/engine/useMoraStudyStore.ts` | 记忆节奏映射至 `DR 0.85/0.87/0.90` 并消费 21 维 `fsrs_weights`；0 待复习时禁用复习卡绝不回退示例词；前台严禁暴露算法/工程黑话 |
| `apps/desktop/src/views` | 首页、3 步首次引导与计划弹窗（`SetupModals`）、词头点击发音与常显美/英切换、`GlobalLookupModal` 全局查词、Learn/Review（含标星与撤熟）、独立随身听（ref 播控）、听写（键盘默写 `diffSpelling`）、学习统计、我的内容（6 分类真实检索、自建词本与词单匹配预览、易忘词 Prompt 与短文校验导入、审计撤回）、设置与二级专页（`SettingsExtraPages`：MCP 协作专页、BYOD 本地词典、更新检测/备份还原/空间管理与 4 布局 A4 PDF/HTML 词单导出） | `apps/desktop/src/App.tsx` | 贯彻四大原则：统一间距、去框化降噪、克制图标边框、零工程黑话与零 emoji；背词页隐藏主导航且绝不开场剧透；`@media (max-width: 639px)` 隐藏 `web-preview` 预览坞防遮挡顶/底栏；品牌图标改动以 `assets/brand/` 为唯一真源同步三端 |
| `apps/mobile/modules/mora-native` | Kotlin 原生手写笔 `StylusInkView`（契约 C14）与 `Media3 1.11.2` `MpackDataSource` / `MoraPlaybackService`（契约 C13） | `apps/mobile/modules/mora-native/src/index.ts` | 外层槽位强制 `collapsable={false}`；手指透传 RN 滚动仅捕获 `TOOL_TYPE_STYLUS`/`ERASER`；`SilenceMediaSource` 单位为微秒；绝不链接 GPL `espeak-ng` |
| `apps/mobile/src` | Expo SDK 57（RN 0.86.3）原生移动端：`ExpoDbExecutor`、`mobileRepo`（空库零假数据、兼容 `words.db` v2 与整型/枚举 `recommended_order`、`c:*` 动态 4 选项、双栏笔记）、流式 `streamingSha256.ts` 与下载取消、3 步引导与计划（`WordbookPlanSheet`）、词头点击发音与常显美/英切换、全局查词（`WordSearchSheet`）、自建词本（`WordbookManagerSheet`）、6 分类真实检索内容列表与短文 Prompt/导入、独立 `/walkman` 随身听、听写画板/键盘默写（`diffSpelling`）、BYOD `.mora-dict.json`、A4 可打印 HTML 词单导出（`Share`）、电脑端 AI 助手协作卡、备份/更新检测、全量设置持久化与 `ThemeProvider`/`BrandMark` | `apps/mobile/src/app/_layout.tsx` | `babel.config.js` `react-native-worklets/plugin` 必置末位；`app.json` 禁写 `newArchEnabled`；写事务走主连接 `AsyncMutex + BEGIN IMMEDIATE`；Skia 锁 `~2.14.0`；毛玻璃保持 `elevation: 0` + `1px borderSubtle`；UTF-8 Base64 保持纯 TS；听写锁定会话快照防同步清画布；零 `expo-print`/`expo-clipboard`/`expo-document-picker` 时如实降级 `Share`/`File.pickFileAsync` |
| `scripts/build-dict` | `words.db` v2 离线词库构建与核验（`build_words_db.py`、`dict_helpers.py`、`verify_words_db.py`、`enrich_pipeline.py`）：保留 6,559 既有 ID 与 25,874 音频条目、11 本透明溯源词书共 16,336 词/短语（14,936 单词 + 1,400 短语）、`word_en_defs_sa`（34,392 行）、`word_discriminations`（5,009 行）、`word_roots`（611 行）、`colloc`/`variant_of` 关系与 GPU `.mpack` 打包 | `scripts/build-dict/README.md` | 严禁读取 `kylebing`/`kajweb`/`Etymonline`/`OpenSubtitles`/`mahavivo` 等违规源；缓存/临时 WAV/OGG 落 `F:\mora-cache\mpack-work\`，成品落 `D:\MoraData\`；`espeak-ng` 仅限本构建脚本离线运行 |

---

## 5. 数据布局与安全边界

- **本地数据与缓存根目录**：
  - 缓存：`F:\mora-cache\`（`pnpm-store`、`pnpm-cache`、`npm-cache`、`turbo-cache`、`expo`、`vite-cache`、`cargo-home`、`cargo-target`、`uv-cache`、`pip-cache`、`signing`）。
  - 本地发版成品：`local_releases/`（已加入 `.gitignore`，放本地 Release APK/安装包，方便就近取用）。
  - Android 本地构建热缓存（NVMe SSD）：`D:\dependency\`（`android-sdk` 含 `android-35/36`、`build-tools 34/35/36`、`ndk/27.1.12297006`、`cmake/3.22.1`，以及 `android-user`、`gradle`、`temp`；避免 `F:` 机械盘拖慢 Gradle 随机小文件读写，同时保持零 C 盘写入）。
  - 运行数据：`D:\MoraData\`（`words.db`、`audio/packs/*.mpack`、`enrich-queue/`、`tts-cache/`、`logs/`、`state/`；后续落 `user.db`）。
- **外部主题包边界**：导入任意第三方 JSON 主题前必须经过 `parseThemeJson()` 的 Zod 白名单校验（严禁注入任意 CSS 字符串或脚本），颜色仅允许标准 `#RRGGBB` / `#RRGGBBAA` / `rgb()` / `rgba()`，并执行 WCAG 对比度合规检测给出可读性提醒。
- **版本一致性约定**：当前处于 `0.1.0-alpha.4` 预发布版本（`data-v2` 离线词库目录），不提前升正式版号；每次发版统一同步各包 `package.json`、`tauri.conf.json`、`Cargo.toml`、`apps/mobile/app.json`（含递增 `android.versionCode`）、`CHANGELOG.md`、`README.md` 与 `docs/dev_changelog/` 归档。

---

## 6. 开发约定与测试运行

所有命令在仓库根目录 `E:\coding\mora\` 使用 **PowerShell 7 (`pwsh`)** 执行：

```pwsh
# 环境准备（首次或换机）
pwsh -NoProfile -File .\scripts\setup-env.ps1
pnpm install

# 代码检查与类型校验
pnpm lint
pnpm typecheck

# 单元测试（Vitest：DbExecutor/user.db DDL、FSRS-6 五层调度与 180 天仿真、Learn/Review/词族错开、HLC 同步 Reducer、Theme/WCAG、断点）
pnpm test

# 启动前端 UI 与设计语言预览工作台（浏览器预览模式）
pnpm dev:desktop

# 启动 Windows Tauri 2 桌面端原生壳（连接 D:\MoraData\words.db / user.db / .mpack）
pnpm dev:desktop:tauri

# Rust 原生壳单元测试与编译校验（构建产物固定落 F:\mora-cache\cargo-target）
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml

# 启动移动端 Metro（配合 GitHub Actions 云端产出的 Dev Client APK 真机热重载）
pnpm dev:mobile

# 本地增量构建 Android Release APK（arm64-v8a，自动加载签名并用 apksigner 核验指纹，成品落 local_releases\）
pwsh -NoProfile -File .\scripts\build-android-local.ps1
# 升级原生依赖后全量重建并真机安装：
# pwsh -NoProfile -File .\scripts\build-android-local.ps1 -Clean -Install

# 桌面前端与无头 Agent Bridge 生产构建校验
pnpm --filter @mora/desktop build
pnpm --filter @mora/agent-bridge build

# 无头 CLI 与 MCP Server（stdio / 本地 HTTP）
node packages/agent-bridge/dist/cli/index.js status --json
node packages/agent-bridge/dist/mcp/index.js --stdio
```

- **文档与提交约定**：每次代码改动后须及时 commit，并同步更新 `docs/dev_changelog/unreleased.md`（若架构、接口、Token Schema 或配置发生变化，须同提交更新本文档）；发版时整合同类 commit 归档至 `docs/dev_changelog/vX.Y.md`；`CHANGELOG.md` 严禁写入代码细节。
- **本机环境提示**：PATH 未安装独立 `pnpm` 时用 `corepack pnpm`（根 `turbo run typecheck` 可改跑分包 `corepack pnpm --filter <pkg> typecheck`）；`cargo` 命令须显式指定 `RUSTUP_HOME=C:\Users\14166\.rustup`（配合 `CARGO_HOME`/`CARGO_TARGET_DIR` 落 `F:\mora-cache\`）。

---

## 7. 常见任务食谱（How-to）

### 新增一套内置预设主题包
1. 在 `packages/core/src/theme/presets.ts` 按 `MoraThemeTokensV1` 定义新主题对象（`id` 匹配 `^[a-z0-9][a-z0-9_-]{1,39}$`）。
2. 运行 `pnpm test` 验证新主题通过 `MoraThemeTokensV1Schema` 且 7 组前景/卡片背景对比度均满足 WCAG `>= 4.5:1`。
3. 桌面端 `SettingsView` 会自动从 `PRESET_THEMES` 读取并渲染主题色球，无需硬编码新增按钮。

### 为界面新增页面、功能入口或快捷键（Desktop / Mobile 通用）
1. 先核对 [docs/reference/design-system.md](reference/design-system.md) 的首页信息预算与四大原则：确认新功能归属（优先下沉至「内容」「设置」或抽屉，不向首页硬塞卡片），并核对文案黑名单（零 emoji、零算法/工程黑话）。
2. 在 `apps/desktop/src/views/`（或后续 `apps/mobile/src/`）编写组件，仅消费语义主题 Token（`var(--mora-*)` / `MoraThemeTokensV1`），不硬编码色值、不堆砌 `1px` 嵌套描边、不引入非标字重。
3. 如需单键快捷键，在 `apps/desktop/src/hotkeys/useMoraHotkeys.ts` 注册并遵循 `INPUT_CAPTURED`、`MODAL_LOCKED`、`e.repeat` 护栏，保持 `1` 忘 / `2` 模糊 / `3` 认方向一致；移动端隐藏键帽。
4. 逐项勾选 `docs/reference/design-system.md` §6 的 10 项 UI 自检清单，跑通 `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter @mora/desktop build` 并完成手机（`390×844`）/ 平板（`1140×740`）/ 桌面三端实拍核验后再提交。
