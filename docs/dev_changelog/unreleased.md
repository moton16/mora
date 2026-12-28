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
