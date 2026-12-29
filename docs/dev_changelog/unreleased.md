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
