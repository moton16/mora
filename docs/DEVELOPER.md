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
D:\code\coding\mora\
├── AGENTS.md                        # 极薄 Agent 协作入口（≤15 行）
├── README.md                        # 用户层主门面（纯大白话）
├── CHANGELOG.md                     # 用户层版本日志（仅发版更新）
├── package.json                     # 根脚本与 devDependencies（node >=24, pnpm >=11）
├── pnpm-workspace.yaml              # workspaces + hoisted linker + F 盘缓存定向
├── turbo.json / biome.json / tsconfig.base.json / vitest.config.ts
├── scripts/
│   └── setup-env.ps1                # Windows PowerShell 7 零 C 盘环境变量初始化脚本
├── packages/
│   ├── core/                        # 唯一共享纯 TS 领域层（当前已落地 Theme Token v1 / WCAG 对比度 / 响应式断点）
│   └── agent-bridge/                # 无头 MCP Server + CLI 占位包（Phase 2）
├── apps/
│   ├── desktop/                     # React 19 + Vite 前端（当前已落地全流程交互式 UI 预览与主题实验室；Phase 3 接 Tauri 2 壳）
│   └── mobile/                      # Expo SDK 57 移动端占位包（Phase 1 Step 4 接入原生壳）
└── docs/
    ├── DEVELOPER.md                 # 本文档：唯一现态开发入口
    ├── reference/
    │   └── design-system.md         # 视觉设计语言、色板语义、WCAG 算法与 Theme Token v1 规格
    └── dev_changelog/
        └── unreleased.md            # 未发版技术变更流水
```

---

## 3. 架构分层与核心数据流

```text
                ┌─────────────────────────────────────────────┐
                │          packages/core (@mora/core)         │
                │  Theme Token v1 · WCAG Contrast · Layout    │
                │  (Phase 1+ : FSRS-6 · Machine · Sync · DB)  │
                └──────────────┬───────────────┬──────────────┘
                               │               │
            ┌──────────────────▼───┐       ┌───▼──────────────────┐
            │    apps/desktop      │       │     apps/mobile      │
            │  Vite + React 19     │       │  Expo SDK 57 (RN)    │
            │  CSS Custom Props    │       │  StyleSheet + Skia   │
            │  Keyboard Hotkeys    │       │  Kotlin Stylus/Media │
            └──────────────────────┘       └──────────────────────┘
```

- **主题热切换数据流**：`PRESET_THEMES` / 外部 JSON → `parseThemeJson()`（Zod `MoraThemeTokensV1Schema` 校验 + WCAG 对比度体检）→ Zustand `useThemeStore` → `applyThemeToCssVars()`（桌面端注入 `:root` CSS Variables；移动端由 `ThemeProvider` 注入 `StyleSheet`）。
- **壁纸毛玻璃对比度校对流**：壁纸样本亮度 `(avgLuma, p10Luma, p90Luma)` → `solveGlassScrim()` 分别在浅蒙版（防 `p10` 暗区压字）与深蒙版（防 `p90` 亮区压字）区间求解满足 `CR >= autoContrastFloor (4.5)` 的最小 `alpha` → 实时下发蒙版背景色与前景字色。

---

## 4. 模块职责与改动坑位

| 模块 | 职责 | 关键入口 | 改动时的坑 / 不变量 |
|---|---|---|---|
| `packages/core/src/theme` | Theme Token v1 Schema、4 套内置预设主题（宣纸/松烟/暖雾/暮色）、WCAG 2.1 全 7 项对比度审计与壁纸最小蒙版 Alpha 求解器、JSON 导入校验 | `packages/core/src/theme/index.ts` | 保持零 DOM/RN 依赖；新增字段须提供默认值以维持 Schema v1 向前兼容；`auditThemeContrast` 必须覆盖 `textMuted` 与全部状态字色（均 `>= 4.5:1`） |
| `packages/core/src/layout` | 三档响应式断点（`compact < 640` / `medium 640~1023` / `expanded >= 1024`）纯函数计算 | `packages/core/src/layout/index.ts` | 断点须基于真实容器宽（`ResizeObserver`），禁止对容器宽加 `transition`；侧轨阈值锁定 `>= 1024` |
| `apps/desktop/src/theme` | Theme Token → CSS Custom Properties 映射、主题与学习偏好 Zustand Store、内置光影壁纸预设 | `apps/desktop/src/theme/applyTheme.ts` | 所有样式变量以 `--mora-*` 命名并与 `MoraThemeTokensV1` 一一对应，禁止在组件里硬编码主题色 |
| `apps/desktop/src/hotkeys` | 桌面全套快捷键路由与 `INPUT_CAPTURED`/`MODAL_LOCKED` 焦点隔离 | `apps/desktop/src/hotkeys/useMoraHotkeys.ts` | 必须检查 `e.repeat`、`e.isComposing` 及输入框焦点；Learn 与 Review 保持统一评定方向（`1` 忘 / `2` 模糊 / `3` 认），`S` 控制悬浮手写草稿 |
| `apps/desktop/src/views` | 首页、Learn 三阶流、Review 复习流、我的内容、外观与设置（二级子页含自定义主题包校验） | `apps/desktop/src/App.tsx` | 贯彻四大原则：统一间距、去框化降噪、克制图标边框、零工程黑话与零 emoji；背词页隐藏主导航且绝不开场剧透；手写草稿仅以悬浮浮层抽屉按需呼出 |

---

## 5. 数据布局与安全边界

- **本地数据与缓存根目录**：
  - 缓存：`F:\mora-cache\`（`pnpm-store`、`pnpm-cache`、`npm-cache`、`turbo-cache`、`expo`、`vite-cache`、`gradle`、`cargo-home`、`cargo-target`、`uv-cache`、`pip-cache`）。
  - 运行数据：`D:\MoraData\`（`audio/packs/`、`tts-cache/`、`logs/`、`state/`；后续落 `words.db` 与 `user.db`）。
- **外部主题包边界**：导入任意第三方 JSON 主题前必须经过 `parseThemeJson()` 的 Zod 白名单校验（严禁注入任意 CSS 字符串或脚本），颜色仅允许标准 `#RRGGBB` / `#RRGGBBAA` / `rgb()` / `rgba()`，并执行 WCAG 对比度合规检测给出可读性提醒。
- **版本一致性约定**：开发期保持 `0.1.0-alpha.0` 预发布版本，不提前升正式版号；发版时再统一同步 `package.json`、`CHANGELOG.md` 与 `README.md`。

---

## 6. 开发约定与测试运行

所有命令在仓库根目录 `D:\code\coding\mora\` 使用 **PowerShell 7 (`pwsh`)** 执行：

```pwsh
# 环境准备（首次或换机）
pwsh -NoProfile -File .\scripts\setup-env.ps1
pnpm install

# 代码检查与类型校验
pnpm lint
pnpm typecheck

# 单元测试（Vitest：主题 Schema、WCAG 对比度、蒙版求解、断点）
pnpm test

# 启动前端 UI 与设计语言预览工作台
pnpm dev:desktop

# 桌面前端生产构建校验
pnpm --filter @mora/desktop build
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
