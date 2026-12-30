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
│   └── build-dict/                  # Python 3.12 离线词典 words.db、mora-enrich-v1 质控与 RTX 5060 Ti GPU .mpack 打包管线
├── assets/
│   └── brand/                       # B2 静谧词拍（L2 极净亮白底 + 青松绿标）矢量母版 SVG、单色印记与明暗 README 横版文字组合标
├── packages/
│   ├── core/                        # 唯一共享纯 TS 领域层（domain / db / fsrs / machine / article / mpack / sync / theme / layout）
│   └── agent-bridge/                # 无头 MCP Server (20 Tools/6 Resources) + mora CLI + WebDAV SyncCoordinator + Obsidian/Anki 互导（Phase 2）
├── apps/
│   ├── desktop/                     # React 19 + Vite + Tauri 2 桌面端（Rust rusqlite DbExecutor / localaudio.localhost 206 Range / notify 热刷新 / Windows 凭据库 WebDAV 同步 / 巩固短文与随文测验 / 学习统计预测）
│   └── mobile/                      # Expo SDK 57（RN 0.86.3）+ Kotlin StylusInkView / Media3 1.11.2 MpackDataSource + ExpoDbExecutor + 听写画板 / 真库短文与随文测验 / 整理记录撤回 / 5 Tab 助记卡 / 学习统计与 SecureStore WebDAV 同步
└── docs/
    ├── DEVELOPER.md                 # 本文档：唯一现态开发入口
    ├── reference/
    │   └── design-system.md         # 视觉设计语言、色板语义、WCAG 算法与 Theme Token v1 规格
    └── dev_changelog/
        ├── v0.1.0 alpha.0.md        # v0.1.0-alpha.0 归档技术变更流水（C1–C12）
        ├── v0.1.0 alpha.1.md        # v0.1.0-alpha.1 归档技术变更流水（C13–C23）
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
| `packages/core/src/domain` | 纯 TS FIPS 180-4 SHA-256 / FNV-1a、词元规范化、`GlobalWordId`（`b:<int>` / `c:<sha256_12>`）与 `DeviceId` 校验 | `packages/core/src/domain/index.ts` | 禁止引入 `node:crypto` 或异步 Web Crypto；超纲词哈希口径不可随意更改以免破坏双端离线去重 |
| `packages/core/src/db` | 跨三端异步 `DbExecutor` / `WriteTxExecutor` / `TxExecutor` 契约、`USER_DB_INIT_PRAGMAS`、`user.db` v1 完整 16 表 DDL 与 `initializeUserDb` 迁移入口 | `packages/core/src/db/index.ts` | 保持零 SQLite 驱动依赖；`agent_audit_logs` 严格锁定 13 列、`sync_events` 使用 `v`/`hlc_ts`/`hlc_counter`；Tauri 适配器调用 `transaction()` 须抛 `TAURI_TX_READ_UNSUPPORTED` |
| `packages/core/src/fsrs` | 显式锁定 FSRS-6 21 维引擎（`ts-fsrs ^6.0.0`）、五层抗高利贷与防饿死虚拟队列、Load-Aware Fuzz、Leech 护栏、多日仿真器、80/20 权重拟合器、学习日历聚合与未来 14 天负荷预测（`stats.ts`） | `packages/core/src/fsrs/index.ts` | **严禁裸用 `DefaultScheduler()`**（`ts-fsrs` v6 默认 FSRS-7）；引擎禁用随机 fuzz、`learningSteps=[]` 与 Learn 会内重试彻底解耦；`buildDailyReviewQueue` 严禁原地修改卡片 `due_at`/`S`/`D`；权重拟合强制 `>=500` 条日志 + 防过拟合门禁 |
| `packages/core/src/machine` | Learn 三阶渐进状态机、Review 裸词+例句降档 `Hard`+悔棋状态机、听写纯状态机（`dictation.ts`：`writing`/`checking`/`completed` 与 7 日错词加速）、双键词族+Damerau-Levenshtein 形近错开（Sibling Spreading） | `packages/core/src/machine/index.ts` | Learn 回炉仅流转内存队列，仅 3/3 毕业发射 1 条 `fsrs_graduate`；Review 正面 `isReviewSpoilerAllowed` 恒为 `false`；呼出例句后 `Good`/`Easy` 强制降档 `Hard`；听写严禁 OCR，只做人工对照自核 |
| `packages/core/src/article` | 巩固短文 Markdown 块级/行内解析器（标题/段落/列表/引用/代码块、`[surface](mora://w/<word_id>)` 点词查义链接防误解析与 ```` ```mora-quiz ```` 随文互动测验解析与静默降级） | `packages/core/src/article/index.ts` | 保持零平台依赖；行内代码与转义 `\[` 内不解析 `mora://w/` 链接；非合法 JSON 的 `mora-quiz` 代码块必须安全降级为普通文本块不崩溃 |
| `packages/core/src/catalog` | 词书目录与配套离线语音清单契约（`ResourceCatalogV1Schema`、GitHub Releases `data-v1` 默认清单、直连/镜像/自定义下载线路 URL 拼装与防穿越校验） | `packages/core/src/catalog/index.ts` | 保持零平台依赖；清单只存相对 `fileName`，域名由线路配置动态拼装；拒绝 `..` 与非 `http/https` 地址 |
| `packages/core/src/mpack` | `.mpack` v1 64 字节 LE `MPK1` 二进制头编解码、纯 TS IEEE CRC-32、20B 尾部校验表（`FNV-1a-32 target_hash`）、防溢出边界与跨端 URI 校验 | `packages/core/src/mpack/index.ts` | `pack_id` 严格锁定 `^[a-z0-9][a-z0-9_-]{0,15}$`；边界检查禁写 `offset + length <= end` 防整数溢出；禁止引入 `node:zlib` |
| `packages/core/src/sync` | 13位ms+4位hex HLC 时钟、UUIDv7、全量 `SyncEventEnvelope` Schema、统一冲突域常量、`reduceCardState`/全实体确定性 Reducer、跨端审计部分撤回引擎（`auditRevert.ts`）、WebDAV `SyncEngine` 状态机、跨端 `DbSyncStoreAdapter` 与速率预算评估 | `packages/core/src/sync/index.ts` | 重放严格按 `(event_time, hlc, event_id)` 全序；`origin='user'` `review.logged` 永不被 `op.reverted` 取消；`card.starred` 不阻断排期/标熟撤回；`origin='agent'` 禁覆盖 `origin='user'` 笔记；`DbSyncStoreAdapter` 与 `revertAuditOperation` 仅依赖 `DbExecutor` + `atomicBatch()`（零 `db.transaction()`），双端共享 |
| `packages/agent-bridge` | Phase 2 无头自治中枢：`NodeSqliteExecutor`（`node:sqlite` + `WAL`/`BEGIN IMMEDIATE`）、三级词形还原、20 个 MCP Tools + 6 个 Resources、`mora` CLI、跨端部分撤回、WebDAV `SyncCoordinator`、Obsidian 受控区块导出与 Anki `.apkg`/CSV 互导 | `packages/agent-bridge/src/index.ts` | `stdio` 严禁向 `stdout` 打印日志；同机强制独立 `device_id` (`agent-*`) 与 `.sync.lock`；禁覆写 `origin='user'` 笔记与 Obsidian 区块外正文；Anki `.apkg` 避用 `COLLATE unicase` |
| `packages/core/src/theme` | Theme Token v1 Schema、4 套内置预设主题（宣纸/松烟/暖雾/暮色）、WCAG 2.1 全 7 项对比度审计、壁纸最小蒙版 Alpha 求解器、`deriveThemeSemantics()` 语义派生（`onAccent` / 中性轨道 / 分隔线）与 JSON 导入校验 | `packages/core/src/theme/index.ts` | 保持零 DOM/RN 依赖；新增字段须提供默认值以维持 Schema v1 向前兼容；`auditThemeContrast` 必须覆盖 `textMuted` 与全部状态字色（均 `>= 4.5:1`）；所有 `accentPrimary` 上文字/图标须消费 `onAccent` 防止松烟/暮色白字糊屏 |
| `packages/core/src/layout` | 三档响应式断点（`compact < 640` / `medium 640~1023` / `expanded >= 1024`）纯函数计算 | `packages/core/src/layout/index.ts` | 断点须基于真实容器宽（`ResizeObserver`），禁止对容器宽加 `transition`；侧轨阈值锁定 `>= 1024` |
| `apps/desktop/src/theme` | Theme Token → CSS Custom Properties 映射、主题与学习偏好 Zustand Store、内置光影壁纸预设 | `apps/desktop/src/theme/applyTheme.ts` | 所有样式变量以 `--mora-*` 命名并与 `MoraThemeTokensV1` 一一对应，禁止在组件里硬编码主题色 |
| `apps/desktop/src/hotkeys` | 桌面全套快捷键路由与 `INPUT_CAPTURED`/`MODAL_LOCKED` 焦点隔离 | `apps/desktop/src/hotkeys/useMoraHotkeys.ts` | 必须检查 `e.repeat`、`e.isComposing` 及输入框焦点；Learn 与 Review 保持统一评定方向（`1` 忘 / `2` 模糊 / `3` 认），`S` 控制悬浮手写草稿 |
| `apps/desktop/src-tauri` | Windows Tauri 2 原生壳：自研 `rusqlite` `DbManager`、`localaudio.localhost` 自定义协议（`MPK1` CRC32 校验 + HTTP 206 Range `.mpack` 直读）、父目录 `notify` + `PRAGMA data_version` 热刷新、Windows Credential Manager（`keyring`）、`ureq` WebDAV 代理、RFC 1952 `flate2` gzip、跨进程 `.sync.lock`、原生 Obsidian/Anki 互导、流式词书/语音包在线下载（边下边算 SHA-256 + `mora://download-progress` 进度推送 + 语音包移除）与本机兜底导入（`tools.rs`） | `apps/desktop/src-tauri/src/lib.rs` | 明确禁用 `tauri-plugin-sql`；WebDAV 密码仅驻留系统凭据库，由 Rust 侧直接拼 Basic Auth（绝不回传前端 JS）；`Cargo.lock` 锁定兼容 `rustc 1.96` 的依赖版本；构建产物始终落 `F:\mora-cache\cargo-target` |
| `apps/desktop/src/platform` & `src/sync` | `TauriDbExecutor`（`transaction()` 抛 `TAURI_TX_READ_UNSUPPORTED`）、`desktopRepo` 真实 `words.db`/`user.db` 读写与审计撤回、`audioPlayer`（优先 `localaudio.localhost` 降级系统 TTS）、`DesktopSyncService`（30s/120s 防抖推 + 前台拉） | `apps/desktop/src/platform/desktopRepo.ts` | 非 Tauri 浏览器环境自动降级为内存示例预览，不阻断 `pnpm dev:desktop` 视觉调试；`localaudio.localhost` 不可用时静默回退 Web Speech |
| `apps/desktop/src/engine` | 桌面端学习会话 Zustand Store（支持 `tauri-db` 真库持久化 + `mora://db-changed` 热刷新 + `web-preview` 双模式；直连 `@mora/core` FSRS-6 五层调度、Learn/Review 状态机、HLC 事件落盘与 `DesktopSyncService`） | `apps/desktop/src/engine/useMoraStudyStore.ts` | 记忆节奏偏好映射至 `DR 0.85/0.87/0.90`；前台严禁暴露算法/工程黑话，仅在揭晓页 `i` 浮层展示实时稳定度/回忆率/下次间隔 |
| `apps/desktop/src/views` | 首页、Learn 三阶流、Review 复习流、随身听（`WalkmanView`，零 FSRS 副作用连播离线 `.mpack`）、听写模式（`DictationView`，60/40 手写画布/键盘默写 + 锁定自核 + 7 日错词加速）、学习统计（12 周日历热力图 + 未来 14 天负荷预测）、我的内容（接入 `agent_articles` 真库多篇切换、`mora://w/` 点词查义、`mora-quiz` 随文互动测验与 `agent_audit_logs` 一键撤回）、外观与设置（含「词书与离线语音」直连/镜像下载中心、云同步、自定义主题包校验及「数据与工具」页：记忆曲线校准 / Obsidian 与 Anki 图形化互导）及 `BrandMark` 侧栏单色标 / `public/favicon.*` | `apps/desktop/src/App.tsx` | 贯彻四大原则：统一间距、去框化降噪、克制图标边框、零工程黑话与零 emoji；背词页隐藏主导航且绝不开场剧透；手写草稿仅以悬浮浮层抽屉按需呼出；统计页作为二级钻取页不向首页叠卡片；品牌图标改动须以 `assets/brand/` 为唯一真源同步三端 |
| `apps/mobile/modules/mora-native` | Kotlin 原生手写笔 `StylusInkView`（契约 C14）与 `Media3 1.11.2` `MpackDataSource` / `MoraPlaybackService`（契约 C13） | `apps/mobile/modules/mora-native/src/index.ts` | 外层槽位强制 `collapsable={false}`；手指透传 RN 滚动仅捕获 `TOOL_TYPE_STYLUS`/`ERASER`；`SilenceMediaSource` 单位为微秒；绝不链接 GPL `espeak-ng` |
| `apps/mobile/src` | Expo SDK 57（RN 0.86.3）原生移动端：`ExpoDbExecutor`、`mobileRepo`（词书列表/在学词书切换、批量及按需水合 `words.db`/`user.db`、笔记/标熟/短文已读/审计撤回）、`audioResolver` 四级发声（`.mpack` → 本地缓存 → 外部 LAN Kokoro/Azure TTS 扩展槽 → `expo-speech`）、Skia 声明式光影预设与 CPU 离屏相册模糊壁纸（`MobileWallpaperBackdrop`）、按字重打包 `Inter`/`Newsreader` 与 `lucide-static` 细线图标（`MoraIcon`）、统一卡片材质 `getCardSurfaceStyle` 与 `MoraSegmentedControl`、`catalogDownload` 词书与配套离线语音直连/镜像流式下载与移除（含本机文件兜底导入）、`MobileSyncService`（`expo-secure-store` + `fflate` gzip + `AppState` 自动同步）、`ThemeProvider`（含 `useMoraThemeSemantics`/`useMoraFonts`）、Zustand `@mora/core` 引擎、原生视图 `BrandMark` 与 `assets/` 自适应/单色图标（接入 `app.json`）、5 Tab 助记卡（`MobileWordAuxCard`）、整理记录抽屉（`AuditHistoryDrawer`）与八路由（首页/内容/设置/学习统计/Learn/Review/听写画板/巩固短文阅读器） | `apps/mobile/src/app/_layout.tsx` | `babel.config.js` `react-native-worklets/plugin` 必置末位；`app.json` 禁写 `newArchEnabled`；写事务走主连接 `AsyncMutex + BEGIN IMMEDIATE`；Skia 锁 `~2.14.0` 避 RN 0.86 崩溃；毛玻璃卡片保持 `elevation: 0` + `1px borderSubtle` 避 Android 半透明阴影灰底；字体须按 `@expo-google-fonts/*/<weight>` 子路径引入防整包膨胀；UTF-8 Base64 保持纯 TS 实现零 Node `Buffer` 依赖；听写画板零 OCR 零笔迹落盘，核对时锁定 `readOnly`；`icon.png` 保持满幅方形，自适应前景/单色层严守 `108dp` 内 `66dp` 安全区 |
| `scripts/build-dict` | 合法开源词库 `words.db` 构建、`mora-enrich-v1` 9 项质控与分片队列导出/合入、RTX 5060 Ti GPU Kokoro-82M + `ffmpeg` `.mpack` 打包 | `scripts/build-dict/README.md` | 严禁读取 `kylebing`/`kajweb` 脏源；所有缓存/临时 WAV/OGG 落 `F:\mora-cache\mpack-work\`，成品落 `D:\MoraData\`；`espeak-ng` 仅限本构建脚本离线运行 |

---

## 5. 数据布局与安全边界

- **本地数据与缓存根目录**：
  - 缓存：`F:\mora-cache\`（`pnpm-store`、`pnpm-cache`、`npm-cache`、`turbo-cache`、`expo`、`vite-cache`、`cargo-home`、`cargo-target`、`uv-cache`、`pip-cache`、`signing`）。
  - 本地发版成品：`local_releases/`（已加入 `.gitignore`，放本地 Release APK/安装包，方便就近取用）。
  - Android 本地构建热缓存（NVMe SSD）：`D:\dependency\`（`android-sdk` 含 `android-35/36`、`build-tools 34/35/36`、`ndk/27.1.12297006`、`cmake/3.22.1`，以及 `android-user`、`gradle`、`temp`；避免 `F:` 机械盘拖慢 Gradle 随机小文件读写，同时保持零 C 盘写入）。
  - 运行数据：`D:\MoraData\`（`words.db`、`audio/packs/*.mpack`、`enrich-queue/`、`tts-cache/`、`logs/`、`state/`；后续落 `user.db`）。
- **外部主题包边界**：导入任意第三方 JSON 主题前必须经过 `parseThemeJson()` 的 Zod 白名单校验（严禁注入任意 CSS 字符串或脚本），颜色仅允许标准 `#RRGGBB` / `#RRGGBBAA` / `rgb()` / `rgba()`，并执行 WCAG 对比度合规检测给出可读性提醒。
- **版本一致性约定**：当前处于 `0.1.0-alpha.1` 预发布版本，不提前升正式版号；每次发版统一同步各包 `package.json`、`tauri.conf.json`、`Cargo.toml`、`apps/mobile/app.json`（含递增 `android.versionCode`）、`CHANGELOG.md`、`README.md` 与 `docs/dev_changelog/` 归档。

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
