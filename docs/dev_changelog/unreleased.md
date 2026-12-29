# 未发版技术变更流水（Unreleased）

> **阅读提示**：非必要可**不读**本文件，日常开发阅读 `docs/DEVELOPER.md` 即可；仅在补充流水或溯源排障时查阅，避免占用上下文。
> **提交与记账约束**：每次代码改动后须及时 commit 并同步更新 `unreleased.md`；发版归档时，将同类/同批次连续 commit 合并为 `[C<m>–C<n>]` 并保留「涵盖提交」与「代码改动概况」，独立重要节点单列。
> **头部标注规范**：每次记录开头注明「commit 序号 — GitHub 用户名,YYYY-MM-DD,Agent 平台,模型底模（仅系统提示词明确告知时填写，否则省略） — 改动梗概」。
> **文档分工红线**：面向普通用户的更新仅写根目录 `CHANGELOG.md`（纯大白话，禁技术细节）；所有代码逻辑、实现细节与技术流水仅写在本目录与 `docs/DEVELOPER.md`。

---

## [Unreleased]

### C1 — local,2026-12-28,Antigravity — feat(init): 初始化 Mora Monorepo、规范文档体系、Theme Token v1 与前端多端 UI 预览
> **代码改动概况**：
> - 根工程配置：`package.json`、`pnpm-workspace.yaml`（pnpm 11 `nodeLinker: hoisted` + `F:\mora-cache\` 定向 + `allowBuilds.esbuild`）、`turbo.json`、`tsconfig.base.json`、`biome.json`、`vitest.config.ts`、`.gitignore`（`docs/*` 白名单）、`scripts/setup-env.ps1`。
> - 规范文档分层：`AGENTS.md`（≤15 行薄入口）、`README.md`、`CHANGELOG.md`、`docs/DEVELOPER.md`（唯一现态 7 节入口）、`docs/reference/design-system.md`、`docs/dev_changelog/unreleased.md`。
> - `packages/core/src/theme/` & `packages/core/src/layout/`：实现 `MoraThemeTokensV1Schema`（Zod v4 严格颜色白名单）、WCAG 2.1 相对亮度/对比度/壁纸最小蒙版 Alpha 求解器 `solveGlassScrim`（极性跟随壁纸主亮度 + `p10`/`p90` 极端分位保护）、4 套内置预设主题包（`paper-light`、`dark-focus`、`glass-warm`、`glass-dusk`）、外部 JSON 主题导入校验与三档响应式断点（`compact < 600` / `medium 600~839` / `expanded >= 840`）。
> - `apps/desktop/src/`：基于 React 19 + Vite + Zustand + CSS Custom Properties 实现全流程交互式 UI 预览与主题实验室（首页动态新词闸门演示、Learn 三阶流 + 随手草稿画板、Review 例句脚手架自动降档 Hard + 词族活态点亮、我的内容与 Agent 巩固短文/审计一键撤回、Theme Studio 含 WCAG 审计/壁纸求解滑块/外部 JSON 热切换），并附 `apps/mobile`、`packages/agent-bridge` 占位包。
> - 测试：`packages/core/src/theme/theme.test.ts` 与 `packages/core/src/layout/breakpoints.test.ts`。

- **核心实现与细节收口**：
  - `D1`: `pnpm-workspace.yaml` 遵守 pnpm 11 迁移规范，将 `nodeLinker`、`storeDir`、`cacheDir` 与 `allowBuilds` 全部收口在 workspace 配置中，零 C 盘写入。
  - `D2`: `solveGlassScrim` 在 `auto` 极性下优先匹配壁纸整体明度（`avgLuma < 0.42` 优先深磨砂，避免暗壁纸贴出刺眼白卡），仅当自然极性在允许 Alpha 区间内无法满足 `CR >= 4.5` 时切换备选极性。
  - `D3`: 桌面快捷键 `useMoraHotkeys` 落地 `INPUT_CAPTURED`（输入框/IME 组合输入放行）、`MODAL_LOCKED` 与 `e.repeat` 防连按护栏；浏览器实机验收修复窄屏顶栏按钮 `white-space: nowrap` 防折行。
- **验证**：
  - `pnpm lint`：**42 files checked, 0 errors, 0 warnings**
  - `pnpm typecheck`：**4/4 packages passed**（`@mora/core`、`@mora/agent-bridge`、`@mora/desktop`、`@mora/mobile`）
  - `pnpm test`：**2 test files, 6 passed**
  - `pnpm --filter @mora/desktop build`：**1745 modules, built cleanly**
  - 浏览器实机验收 `http://localhost:5173/`（极简纸感 / 暖书卷毛玻璃 / 暗黑专注 / 手机 390px / 平板双栏 1160px / 外部 JSON 热导入）：**HTTP 200，0 console errors**。


### C2 — local,2026-12-28,Antigravity — refactor(ui): 按四大核心原则彻底重构 Mora 设计语言、三端视口壳层、悬浮手写抽屉与全量对比度审计
> **代码改动概况**：
> - `packages/core/src/theme/`：`auditThemeContrast` 补齐 `textMuted`、`statusGood`、`statusHard`、`statusAgain` 全 7 组前景/卡片背景 WCAG AA（`>= 4.5:1`）审计；修正 4 套内置主题（宣纸 / 松烟 / 暖雾 / 暮色）与磨砂求解器辅助字/状态字色，修复 `glass-warm` 画布底色；移除未打包字体依赖并收敛标准字重与可靠字体栈。
> - `packages/core/src/layout/`：将三档断点调整为 `compact < 640` / `medium 640~1023` / `expanded >= 1024`，单测同步更新。
> - `apps/desktop/src/`：全量重构前端布局、样式与交互：
>   - `App.tsx` & `styles/mora.css`：锁死设备视口高度（桌面 `100dvh`、手机 `390×844` 适配视口内滚动、平板 `1140×740`），移除 `width` 过渡动画并改用 `ResizeObserver` 监听真实容器宽；删除常驻黑条，改为右下角轻量悬浮预览开关；背词路由隐藏主导航实现全画布沉浸；全面去框化并删除波点背景层。
>   - `components/FloatingScratchpad.tsx` & `WordDisplay.tsx` & `WordAuxCard.tsx` & `BrandMark.tsx`：废除占栏的 `InkScratchpad`，改为悬浮笔按钮 + 右侧悬浮浮层抽屉（按需弹出、零挤压主背词区、切词自动清屏）；正面保持完整词形，仅在揭晓时展示紧凑音节分隔点；统一 5 Tab 助记卡并将记忆曲线数据收进 `i` 信息浮层。
>   - `views/HomeView.tsx`、`LearnView.tsx`、`ReviewView.tsx`：首页回归一屏极净布局（词书切换 + 简洁进度 + 并排新学/复习双卡）；彻底封堵 Review 宽屏开场剧透，三档评级改等宽等权无偏心底栏并补齐揭晓后「记错了」悔棋；Learn 1 阶补「看答案」与乱序干扰项，统一 Learn/Review 键盘方向（`1` 忘 / `2` 模糊 / `3` 认）且移动端隐藏键帽；全站清零 AI 味文案、emoji 与算法/工程黑话。
>   - `views/ContentInboxView.tsx` & `views/SettingsView.tsx`：重做「内容」实用工具与可点击分组列表（点词即查改为底部浮层 Sheet，整理记录收进右上历史抽屉）；用普通用户视角「外观与设置」替代原 `ThemeStudioView`，JSON 主题导入与 WCAG 校验下沉至「自定义主题包」二级页。
> - 文档同步更新：`docs/reference/design-system.md`（升级为 Design System v2）、`docs/DEVELOPER.md`。

- **验证**：
  - `biome check .`：**44 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit`（`@mora/core` & `@mora/desktop`）：**0 errors**
  - `vitest run`：**2 test files, 6 passed**（含 4 主题 × 7 组全项 WCAG AA 校验）
  - `vite build`（`@mora/desktop`）：**built cleanly**
  - 浏览器实拍验收 `http://localhost:5173/`（桌面 1280×800、平板 1140×740、手机 390×768、悬浮手写抽屉、Review 零剧透/揭晓、内容与设置页）：**HTTP 200，0 console errors**，手机首页零垂直滚动、三端比例与层级均验证通过。


### C3 — local,2026-12-28,Antigravity — feat(ui): 打包离线可变字体、升级宽屏主页双栏秩序布局与直观设备切换条
> **代码改动概况**：
> - `apps/desktop/package.json` & `src/main.tsx` & `packages/core/src/theme/presets.ts`：引入离线开源可变字体 `@fontsource-variable/inter` 与 `@fontsource-variable/newsreader`（OFL 协议，Vite 自动内联打包），中文字体栈切换为优先调用 `Noto Sans SC` / `HarmonyOS Sans SC` / `Noto Serif SC` 替代 Windows 微软雅黑回退，全面开启光学字距与 `tabular-nums`。
> - `apps/desktop/src/views/HomeView.tsx` & `styles/mora.css` & `data/sampleWords.ts`：宽屏（`>= 1024px`）与平板竖屏（`640~1023px`）主页升级为居中限宽 `960px` 双栏平衡秩序布局——左侧为「今日进度 + 近 7 日节拍柱图」与「新学 / 复习」双主行动卡，右侧等高对齐「在学词书进度」「随身听 / 听写快捷入口」与「巩固短文预览卡」；手机端（`390×768`）保持一屏零滚动并融入精简 7 日节拍微图。
> - `apps/desktop/src/App.tsx`：右下角悬浮预览切换由单按钮改为直观的 `[ 手机 | 竖屏 | 平板 | 桌面 | 主题设置 ]` 分段胶囊，一键切换四端视口。

- **验证**：
  - `biome check .`：**44 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit`（`@mora/core` & `@mora/desktop`）：**0 errors**
  - `vitest run`：**2 test files, 6 passed**
  - `vite build`：成功打包 `inter-latin-wght-normal.woff2`（49 kB）与 `newsreader-latin-wght-normal.woff2`（59 kB）。
  - 浏览器实拍复验 `http://localhost:5173/`（桌面宣纸/暖雾、平板 1140×740、手机 390×768）：**HTTP 200，0 console errors**，字体加载与三端比例验证通过。


### C4 — local,2026-12-28,Antigravity — fix(ui): 消除宽屏新学/复习卡片纵向空腔，收拢手机端主页垂直重心
> **代码改动概况**：
> - `apps/desktop/src/views/HomeView.tsx` & `styles/mora.css`：
>   - 宽屏与平板横屏首页重构为严格三行等高齐平的 2 列 Bento 栅格：第 1 行「今日进度 + 近 7 日」对齐「在学词书」，第 2 行「新学 / 复习」（收敛至自然高度 `~156px`，消除原先被拉长后的空洞留白）对齐「随身听 / 听写」，第 3 行「巩固短文」对齐新增的「近期易忘」（3 条高频易混词，支持一键发音或直达复习）。
>   - 手机端首页取消 `justify-content: space-between` 造成的上下断层，改为将「今日进度 + 近 7 日微图 + 新学/复习双卡 + 巩固短文条」作为整体垂直居中收拢（进度与双卡间距收紧至 `28px`），上下留白对称且零垂直滚动。

- **验证**：
  - `biome check .`：**44 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit` / `vitest run`（6/6）/ `vite build`：全部通过。
  - 浏览器实拍复验 `http://localhost:5173/`（平板 1140×740 暖雾、手机 390×768 暖雾、桌面 1280×800 宣纸）：`新学`/`复习` 高度收紧至 `157px`、手机端进度与双卡间距 `28px`，0 console errors。


### C5 — local,2026-12-28,Antigravity — fix(ui): 手机端首页统一 12px 模块化卡片间距并消除切视口单帧闪烁
> **代码改动概况**：
> - `apps/desktop/src/views/HomeView.tsx` & `styles/mora.css`：手机端首页升级为与宽屏完全同源的统一 `12px` 间距模块化卡片流（今日进度与近 7 日节拍 → 新学/复习双卡 → 随身听/听写双卡 → 巩固短文 → 近期易忘），在 `390×844` 标准屏下消除底部大块留空且所有模块等距对齐。
> - `apps/desktop/src/App.tsx`：非桌面预设视口同步以目标预设尺寸计算 `computeLayoutMetrics`，消除从桌面切换至手机模式时等待 `ResizeObserver` 回调导致的单帧挤压闪烁；桌面全屏仍实时响应 `ResizeObserver`。

- **验证**：
  - `biome check .`：**44 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit` / `vitest run`（6/6）/ `vite build`：全部通过。
  - 浏览器实拍复验 `http://localhost:5173/`（`1280×900` 视口下 `390×844` 手机帧）：5 块卡片全部严格 `12px` 等间距，底栏余量 `39~47px` 协调收口，0 console errors。


### C6 — local,2026-12-28,Antigravity — fix(ui): 手机首页回归极简三段构图并按 1.6:1 光学比例收紧底部贴合
> **代码改动概况**：
> - `apps/desktop/src/views/HomeView.tsx` & `styles/mora.css`：取消手机端过度堆砌的 5 卡方案，回归克制轻盈的三段构图（顶栏词书 → 今日进度与近 7 日微图 → 新学/复习双卡与巩固短文条）；通过上方 `flex: 1.25` / 中间 `flex: 0.78` 的黄金光学弹性留白，将下端三块自然下沉收口在底栏上方 `18px` 处，彻底消除底部空区与视觉拥挤；平板/桌面端保持三行齐平 Bento 不变。

- **验证**：
  - `biome check .`：**44 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit` / `vitest run`（6/6）/ `vite build`：全部通过。
  - 浏览器 `390×844` 实拍复验 `http://localhost:5173/`（宣纸 & 暖雾）：顶空 `163~165px`、中距 `102~103px`、底栏余量 `18px`，0 console errors。


### C7 — local,2026-12-28,Antigravity — docs(design): 固化 Design System v2 布局/交互/文案硬约束与 UI 自检门禁清单
> **代码改动概况**：
> - `docs/reference/design-system.md`：全面升级为可执行的跨端 UI 设计与交互硬约束规范——固化四大原则的量化指标（`4/8/12/16/20/24/32px` 间距、手机极简三段 `1.6:1` 光学比例与 `18px` 底距、宽屏 `960px` 三行齐平双列 Bento 与反拉长红线、背词 100% 沉浸单主体、悬浮手写浮层零偏移、Review 零剧透/等权评定/可悔棋、去框化层级、离线可变字体 `Inter Variable` + `Newsreader Variable` 与中文栈、禁用工程黑话对照表）、7 项 WCAG AA 对比度门禁、Desktop/Mobile 跨端实现映射表，以及 §6 合入前 10 项 UI 自检门禁清单。
> - `AGENTS.md`（10 行，严格 `<= 15` 行）与 `docs/DEVELOPER.md`：新增 UI 设计与文案硬红线，将后续所有前端与移动端界面新增/改动绑定至 `docs/reference/design-system.md` 强制阅读与三端实拍核验流程。

- **验证**：
  - `AGENTS.md` 行数核查 `<= 15` 行，`biome check .` 全绿，仓库工作树无遗漏文档冲突。


### C8 — local,2026-12-28,Antigravity — feat(core): 落地 Phase 1 `@mora/core` 纯 TS 核心引擎（DbExecutor/DDL、FSRS-6 五层调度、Learn/Review/词族错开、HLC 同步 Reducer）
> **代码改动概况**：
> - `packages/core/package.json` & `src/index.ts`：引入 `ts-fsrs ^6.0.0`（根 `devDependencies` 补齐 `@types/node ^24` 供测试侧 `node:sqlite` 校验），新增 `./domain`、`./db`、`./fsrs`、`./machine`、`./sync` 子路径导出，并保持非测试源码零平台 IO / 零 Node 内置 / 零 DOM / 零 RN 依赖。
> - `packages/core/src/domain/`（`hash.ts`、`wordId.ts`）：纯 TS FIPS 180-4 同步 `sha256Hex` 与 `fnv1a32`、`normalizeLemma`、`b:<int>` / `c:<sha256_12>` 全局 `GlobalWordId` 与 `DeviceId` 校验。
> - `packages/core/src/db/`（`executor.ts`、`schema.ts`）：落地跨三端异步 `DbExecutor` / `WriteTxExecutor` / `TxExecutor`、`MoraDbError(TAURI_TX_READ_UNSUPPORTED)`、`USER_DB_INIT_PRAGMAS`、`computeBusyRetryDelayMs`（`50/150/450ms ±25%`）、`runBufferedWriteTransaction` 与完整 `user.db` v1 16 表幂等 DDL（`agent_audit_logs` 锁定 13 列、`sync_events` 对齐 `v`/`hlc_ts`/`hlc_counter`、`user_notes` 并发冲突列、`agent_articles` 独立 `read_hlc`、`initializeUserDb` 原子建库）。
> - `packages/core/src/fsrs/`（`types.ts`、`engine.ts`、`fuzz.ts`、`queue.ts`、`simulator.ts`）：基于 `defineScheduler({ model: FSRS6Model, chrono: dateChrono })` 显式锁定 FSRS-6 21 维参数（严禁裸调默认 FSRS-7 的 `DefaultScheduler()`，禁用随机 Fuzz，`learningSteps/relearningSteps = []`），落地默认 `DR=0.87`、动态新词闸门（绿/黄/红区 + 7 天前瞻波峰预警 + 软覆盖）、`70/30` 常规与 `60/40` 恢复期双池 + Utility-Aging 精确评分 + 前 3 词高 $R$ 热身与 `3:1` 交错、负荷感知 Fuzz（`ivl >= 3d` + 周末轻松日加权）、Leech 单日限流（`lapses >= 6 && S < 3`）及多策略 180 天蒙特卡洛仿真器。
> - `packages/core/src/machine/`（`learn.ts`、`review.ts`、`siblingSpreading.ts`）：落地 Learn 三阶渐进状态机（Stage 1 四选一乱序防背位重排 + 2 词后回炉 + 可选听音选义、Stage 2 例句提示、Stage 3 裸词毕业仅写 1 条初始 FSRS 记录、迟延提交可「记错了」回炉及标熟撤销）、Review 状态机（正面零剧透门禁、例句脚手架自动降档 `Hard`、悔棋重排不重复写 FSRS）及双键（`familyRootId` + `etymSpreadKey`）叠加 Damerau-Levenshtein 形近错开算法。
> - `packages/core/src/sync/`（`hlc.ts`、`events.ts`、`reducer.ts`、`contracts.ts`）：落地定长 `<13ms>:<4hex>:<device_id>` `HlcClock`（含时钟漂移吸收、16 位计数器溢出与极端时钟钳制）、纯 TS RFC 9562 `generateUuidV7`、全量 26 类 `SyncEventEnvelopeSchema`、B1/B2 统一语义域冲突常量 `CONFLICTING_USER_TYPES`、强最终一致 `reduceCardState`（`review.logged` `origin='user'` 永不被撤回、按 `(event_id, word_id)` 细粒度部分撤回、Active-Global-Weights FSRS-6 权重解析、防幽灵复活）、`reduceUserNotes`（物理隔离 + 确定性兄弟冲突副本）、`reduceUserSettings`（字段级 LWW）、`reduceAgentArticles`（独立 `read_hlc`）以及坚果云 30 分钟滑动窗口限流/熔断评估器。
> - 测试与文档：`db.test.ts`（含真实 `node:sqlite` 内存库全量 DDL 验证 + 零平台依赖静态边界门禁）、`fsrs.test.ts`（含 180 天过载与 7 天断更恢复仿真对比 `mora`/`fifo`/`r_asc`/`r_desc`）、`machine.test.ts`、`sync.test.ts`；同步更新 `docs/DEVELOPER.md`。

- **验证**：
  - `pnpm lint`（Biome）：**69 files checked, 0 errors, 0 warnings**
  - `pnpm typecheck`（Turbo）：**4/4 packages passed**（`@mora/core`、`@mora/agent-bridge`、`@mora/desktop`、`@mora/mobile`）
  - `pnpm test`（Vitest）：**6 test files, 32 passed**（含 180 天 `cap=60` 过载仿真 `mora` `endBacklog=0 / starvedMature=0% / belowHalfR=0%` 对比 `fifo` `978`、`r_asc` `29.0%` 饿死、`r_desc` `611` 积压，及 7 天断更 7 天清零对比 `fifo` 30 天）
  - `pnpm --filter @mora/desktop build`：**1749 modules, built cleanly**（现有 UI 布局与设计规范零改动）。


### C9 — local,2026-12-28,Antigravity — feat(phase1): 落地 `@mora/core/mpack`、`scripts/build-dict` 生产词库与 GPU `.mpack` 管线，并接通桌面端真实核心引擎
> **代码改动概况**：
> - `packages/core/src/mpack/`（`format.ts`、`index.ts`、`mpack.test.ts`）& `packages/core/package.json` & `src/index.ts`：新增纯 TS `.mpack` v1（契约 C13）64 字节 Little-Endian `MPK1` 二进制头编解码、纯 TS IEEE CRC-32、20B 尾部校验表（`FNV-1a-32 target_hash`）、防整数溢出切片边界校验及 Android `mpack://` / Tauri `localaudio.localhost` 严格 URI 解析；保持零 `node:*` / DOM / RN 依赖。
> - `scripts/build-dict/`（`build_words_db.py`、`validate_enrichment.py`、`enrich_pipeline.py`、`build_mpack.py`、`README.md`）：
>   - `build_words_db.py`：仅从合法开源底座（ECDICT MIT + OEWN 2026 CC-BY-4.0 + CMUdict BSD-3 + pyphen MPL-1.1 + Tatoeba CC-BY-2.0 + WikiMatrix CC-BY-SA-4.0 + `droher/etymology-db` CC-BY-SA-3.0）实建 `D:\MoraData\words.db`（`6,559` 词含 463 个漏标补漏词如 `subject`/`credit`/`present`，`9.21 MB`，0 西里尔 `ә` 残留，100% 补满 Tier 1/2/3 同词性干扰项，`15,789` 词族/近反义边，`12,281` 简体例句，点查 `0.032 ms` / FTS5 `0.027 ms`）。
>   - `validate_enrichment.py` & `enrich_pipeline.py`：落地 `mora-enrich-v1` 9/9 缺陷门禁自检、幂等合入（实测合入 30 词示范增强样本并自动解析 `subject` `b:pending`，0 拒收）与本地 `D:\MoraData\enrich-queue\` 分片队列导出（P1 例句缺口 222 词 / 12 分片 + P2 Top 1,000 多义高频词 / 50 分片）。
>   - `build_mpack.py`：基于本机 RTX 5060 Ti `onnxruntime-gpu==1.26.0`（`HEURISTIC+pad1d+tf32`）+ 同形异音重音前移表 + `ffmpeg` `-45dB` 裁剪/响度归一化（`24kbps voip .ogg`）实建 100 词高频原型包 `D:\MoraData\audio\packs\ky-cet6-proto.mpack`（300 条音频、`2.12 MB`、全量 `OggS` + CRC-32 + `words.db` `audio_entries` 落盘）。
> - `apps/desktop/src/engine/useMoraStudyStore.ts` & `App.tsx` & `views/HomeView.tsx` & `LearnView.tsx` & `ReviewView.tsx` & `data/sampleWords.ts`：用直连 `@mora/core`（FSRS-6 21 维引擎、`buildDailyReviewQueue` 动态新词闸门与 60/40 恢复期、`selectSpreadNewWords`、`reduceLearnSession`、`reduceReviewSession`、`chooseLoadAwareFuzz`、`HlcClock` + `reduceCardState`）的真实状态引擎替换原模拟数据，同时零回退 Design System v2 视觉布局与无黑话文案。
> - 文档同步：`docs/DEVELOPER.md`（路径对齐 `E:\coding\mora\` 并补充 `mpack` / `engine` / `scripts/build-dict` 职责表）。

- **验证**：
  - `biome check .`：**73 files checked, 0 errors, 0 warnings**
  - `turbo run typecheck`：**4/4 packages passed**
  - `vitest run`（Node 24）：**7 test files, 36 passed**（含 Python 产物 `D:\MoraData\audio\packs\ky-cet6-proto.mpack` 300/300 条目与 `D:\MoraData\words.db` `audio_entries` 的跨语言逐字节 CRC-32 / `FNV-1a-32` / `OggS` 交叉核验）
  - `validate_enrichment.py --self-test`：**9/9 PASS**；`enrich_pipeline.py merge`：**30/30 merged, 0 rejected**
  - `vite build`（`@mora/desktop`）：**1803 modules, built cleanly in 1.98s**
  - 浏览器实测 `http://localhost:5173/`（桌面 1280×800 / 平板 / 手机视口、积压红区 `新学 0` + `含 32 个积压词` + `+5` 软覆盖、Review 零剧透/例句降档/实时 `i` 记忆详情/完成进度 `+1`、Learn 4 选 1 进阶）：**全量通过，0 console errors**。


### C10 — local,2026-12-28,Antigravity — feat(mobile): 落地 Expo SDK 57 移动端原生壳、Kotlin 手写笔/Media3 `.mpack` 模块、ExpoDbExecutor 与 Android 云端 CI
> **代码改动概况**：
> - `apps/mobile/`（`package.json`、`app.json`、`babel.config.js`、`metro.config.js`、`tsconfig.json`）& `apps/desktop/package.json` & `pnpm-lock.yaml`：接入契约 C12 锁定的 **Expo SDK 57（`expo ~57.0.34` / `RN 0.86.3` / `React 19.2.4` 全仓统一）**、`@shopify/react-native-skia ~2.14.0`（规避 `2.6.x` RN 0.86 崩溃）、`@shopify/flash-list ~2.3.3`、`react-native-reanimated ~4.5.1` + `react-native-worklets ~0.10.1`（`babel.config.js` 置末位）、`expo-router ~57.0.32`、`expo-sqlite ~57.0.7`、`expo-file-system ~57.0.7`（v57 新 `File`/`Paths` API）、`expo-build-properties`（`compileSdk/targetSdk 36 / minSdk 24 / NDK 27.1.12297006`）；`metro.config.js` 隔离 `agent-bridge` 与 `desktop`。
> - `apps/mobile/modules/mora-native/`（`expo-module.config.json`、`android/build.gradle`、`AndroidManifest.xml`、`StylusInkView.kt`、`MoraInkModule.kt`、`MpackDataSource.kt`、`RoutingDataSource.kt`、`MoraPlaybackService.kt`、`MoraAudioModule.kt`、`src/StylusInkView.tsx`、`src/MoraAudio.ts`）：
>   - 契约 C14：Kotlin 原生 `StylusInkView` 实现 `TOOL_TYPE_FINGER` 返回 `false` 全量透传 RN 滚动、独占 `TOOL_TYPE_STYLUS`/`ERASER` + `getHistoricalX/Y` 二次贝塞尔平滑 + API 33+ `FLAG_CANCELED` 防掌压回滚，TS 包装层强制 `collapsable={false}`。
>   - 契约 C13：Kotlin `AndroidX Media3 1.11.2` 实现 `MpackDataSource`（64B LE `MPK1` Header + IEEE CRC-32 + 防路径穿越 + 防溢出切片边界 + 线程安全 `FileChannel.read(bb, pos)` + LRU 句柄池）、`RoutingDataSource`、`MoraPlaybackService`（`ConcatenatingMediaSource2` + `SilenceMediaSource` 微秒静音拼接 + 锁屏保活）与 `MoraAudioModule`。
> - `apps/mobile/src/`（`db/expoDbExecutor.ts`、`audio/audioResolver.ts`、`theme/ThemeProvider.tsx`、`layout/useBreakpoint.ts`、`store/useMobileStudyStore.ts`、`components/FloatingScratchpadOverlay.tsx`、`app/_layout.tsx`、`app/(tabs)/{index,content,settings,_layout}.tsx`、`app/{learn,review}.tsx`）：
>   - 落地契约 C15 `ExpoDbExecutor`（主连接 `AsyncMutex + BEGIN IMMEDIATE` + `USER_DB_INIT_PRAGMAS` + `SQLITE_BUSY` 抖动重试）、四级发声解析（`.mpack` → `tts-cache/` → 扩展云/局域网槽 → `expo-speech`）、原生 `StyleSheet + ThemeProvider` 热切 4 套主题与自定义 JSON 主题包、以及严格遵循 Design System v2 的手机极简三段/平板双栏 Bento 首页、全沉浸 Learn 三阶与零剧透 Review 复习流（直连 `user.db` 持久化与 `words.db` 动态加载）。
> - `.github/workflows/android-build.yml`：落地 GitHub Actions `ubuntu-latest` 云端 Android Dev Client / Release APK 构建工作流（自动剔除 Windows 缓存定向路径、跑齐 lint/typecheck/test 门禁、校验 `expo-modules-autolinking`、Gradle 缓存加速、输出 APK Artifact）。
> - 文档同步更新：`docs/DEVELOPER.md`。

- **验证**：
  - `biome check .`：**95 files checked, 0 errors, 0 warnings**
  - `turbo run typecheck`：**4/4 packages passed**（含完整 `@mora/mobile` + `modules/mora-native`）
  - `vitest run`（Node 24）：**7 test files, 36 passed**
  - `vite build`（`@mora/desktop`）：**1803 modules, built cleanly in 1.99s**
  - `expo-modules-autolinking search --platform android --json`：精准识别本地模块 `mora-native`（`app.mora.ink.MoraInkModule`、`app.mora.audio.MoraAudioModule`），`duplicates: []`
  - 零 C 盘污染核验：`C:` 剩余 `26.50 GB`（零下降），`%USERPROFILE%\.expo` 不存在，全部 pnpm 依赖落 `F:\mora-cache\pnpm-store`。


### C11 — local,2026-12-28,Antigravity — feat(phase2): 落地 Agent Bridge MCP/CLI、WebDAV 同步引擎、Obsidian/Anki 互导、FSRS-6 权重拟合、P1 222 词例句补全与全量多例句配音支持
> **代码改动概况**：
> - `packages/core/src/fsrs/optimizer.ts` & `src/sync/engine.ts` & `events.ts` & `reducer.ts`：
>   - 新增 FSRS-6 21 维权重拟合器 `fitFsrs6Weights`（严格门禁 `>=500` 条有效日志、排除例句提示记录、时间序 80/20 交叉验证与防过拟合护栏）。
>   - 新增纯 TS WebDAV `SyncEngine` 状态机（`manifest` / `head` / 冻结分段拉推、429/503 熔断与 `half_open` 探测含 404 空目录兼容、锁提供者抽象）及 5 类新实体事件与确定性 Reducer（`reduceCustomWords`、`reduceAgentWordOverlays`、`reduceWordbooks`、`reduceWordbookItems`、`reduceCustomThemes`）。
>   - 新增单测：`packages/core/src/fsrs/optimizer.test.ts`、`packages/core/src/sync/engine.test.ts`；`packages/core/src/mpack/mpack.test.ts` 新增全量 `ky-cet6-v1.mpack` 与 `words.db` `audio_entries` 跨语言校验用例。
> - `packages/agent-bridge/`：落地完整 Phase 2 无头自治中枢：
>   - `db/`（`NodeSqliteExecutor` 基于 `node:sqlite` + `WAL`/`BEGIN IMMEDIATE`、`UserRepo`）与 `config/`（跨端独立 `agent-<8hex>` 设备 ID、零 C 盘路径校验）。
>   - `services/`：三级词形还原（精确/词形变形表/规则回退）、学情诊断与 14 日负荷预测、批量加词/标熟/标星与超纲词入库、受控增强层与笔记写入（严禁覆盖 `origin='user'` 笔记）、巩固短文推送、排期平滑/FSRS 权重拟合与跨端细粒度部分撤回（`origin='user'` `review.logged` 永不撤回）。
>   - `sync/`（文件锁 `.sync.lock`、Node WebDAV 传输层、`SyncCoordinator`）与 `export/`（Obsidian 受控区块 `<!-- mora:begin/end -->` 双向同步与冲突保护、Anki 现代 `.apkg` zstd+protobuf 与 Tab CSV 互导）。
>   - `mcp/`（20 Tools + 6 Resources，`stdio` 零 stdout 污染 / 本地 HTTP）与 `cli/`（`mora` 全命令集，esbuild 产出 `dist/cli/index.js` + `dist/mcp/index.js`），配套集成测试 `src/bridge.test.ts`。
> - 离线词库与全量多例句配音管线（`scripts/build-dict/`）：
>   - 并行补全 P1 222 个例句缺口词并合入 `D:\MoraData\words.db`（`222/222 merged, 0 rejected, 444 examples inserted`，全库 6,559 词例句缺口清零，总例句达 12,756 条）；修复 `validate_enrichment.py` 支持含点号词头（如 `i.e.`）。
>   - 升级 `build_mpack.py` 支持 `--examples-per-word 0` 打包每词全部例句配音，并加固 WAV/OGG 原子落盘（`.tmp` + `os.replace`）与 RIFF/OggS 续跑完整性校验。
> - 桌面端与移动端多例句朗读 UI（`apps/desktop/src/`、`apps/mobile/src/`）：
>   - 移动端（`starterWords.ts`、`useMobileStudyStore.ts`、`review.tsx`、`learn.tsx`）加载每词全部 `word_examples` 并支持逐句点击播放 `.mpack`/回退配音；桌面端（`sampleWords.ts`、`WordAuxCard.tsx`、`ReviewView.tsx`、`LearnView.tsx`、`mora.css`）同步升级揭晓多例句逐句点击朗读及提示句朗读，严格遵守 Design System v2 间距、去框化与无黑话红线。
> - 文档更新：`docs/DEVELOPER.md`、`scripts/build-dict/README.md`、`CHANGELOG.md`。

- **验证**：
  - `biome check .`：**122 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit`：**4/4 packages passed**（`@mora/core`、`@mora/agent-bridge`、`@mora/desktop`、`@mora/mobile`）
  - `vitest run`（Node 24）：**10 test files, 47 passed**
  - `pnpm --filter @mora/agent-bridge build`：`dist/cli/index.js`（411.7 kB）+ `dist/mcp/index.js`（346.9 kB）
  - `pnpm --filter @mora/desktop build`：**1805 modules, built cleanly in 2.10s**
  - 真实 `D:\MoraData\words.db` 端到端实测：编译版 `mora` CLI 与 `mora-mcp --stdio` JSON-RPC 实测通过（20 Tools / 6 Resources、`mora_lookup_word("depositing")` 命中 `b:1517` 4 例句 8 关系、`mora_lookup_word("i.e.")` 命中 `b:2814` 2 例句、`mora://stats/today` 与 `mora://words/depositing` 正常返回，stdout 零杂音），并顺手修复 `word_relations.word_id` 列名错配。
  - 浏览器三端实拍核验 `http://localhost:5173/`（桌面 `1280×800` / 平板 `1140×740` / 手机 `390×844`）：多例句揭晓卡、提示句点击朗读、Review 零剧透与 Learn 揭晓全通过，**0 console errors**，移动端 0 `<kbd>` 键帽。
  - 注：全量 `ky-cet6-v1.mpack`（6,559 词 × 美/英 + 12,756 例句）正在本机 RTX 5060 Ti 后台合成中，完成后补记实测校验指标。


### C12 — local,2026-12-28,Antigravity — perf(mpack): 批处理加速 ffmpeg 编码与懒加载 G2P，并完成全量 `ky-cet6-v1.mpack`（25,874 条音频）跨语言核验
> **代码改动概况**：
> - `scripts/build-dict/build_mpack.py` & `README.md`：
>   - 新增 50 条/批单进程多 `-i`/多 `-map` `ffmpeg` 批处理编码（`_encode_batch_ogg`），以校准后的单遍 `silenceremove + volume=6dB + alimiter(-1.5dB)` 对齐 Kokoro-82M 例句响度（原样本均值 `-22.7 LUFS` → 输出 `~-16.5 LUFS / -1.5 dBTP`，与双遍 `loudnorm` 一致），保留 `--two-pass-loudnorm` 可选开关并在单条异常时自动回退单条编码；
>   - 将 G2P 音素预计算改为按需懒加载（仅对缺失 WAV 执行），断点续跑跳过已缓存 OGG/WAV 校验并行化。
> - `packages/core/src/mpack/mpack.test.ts`：兼容原型包 `ky-cet6-proto` 被全量 `ky-cet6-v1` 覆盖 `words.db` `audio_entries` 后的断言逻辑，并执行全量 `ky-cet6-v1.mpack` 跨语言核验。

- **全量 `.mpack` 产物与验证**：
  - 产物：`D:\MoraData\audio\packs\ky-cet6-v1.mpack`（**241.76 MB**，`253,503,961` bytes，`header_crc32=0x735e6302`，`index_crc32=0x99d9b8ab`）与 `ky-cet6-v1.report.json`。
  - 覆盖度（`D:\MoraData\words.db` `audio_entries`）：**6,559 / 6,559** 词美音 + **6,559 / 6,559** 词英音 + **12,756 / 12,756** 全量例句（含 P1 补全 444 例句）= **25,874 / 25,874（100% 覆盖）**，`offset ∈ [64, 252986481]` 逐字节闭合。
  - `biome check .`：**122 files checked, 0 errors, 0 warnings**
  - `tsc --noEmit`：**4/4 packages passed**
  - `vitest run`：**10 test files, 47 passed**（含 TypeScript `@mora/core/mpack` 对真实 `ky-cet6-v1.mpack` 全部 25,874 条 `offset`/`length`/`FNV-1a-32`/`OggS` 与采样 CRC-32 交叉核验，`871ms` 通过）。
