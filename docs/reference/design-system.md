# Mora（词拍）视觉设计语言与主题包规范（Design System v1）

> **状态**：Phase 1 定稿（代码真源：`packages/core/src/theme/`、`packages/core/src/layout/`）
> **适用端**：Android 手机（`compact`）、Android 平板（`medium` / `expanded`）、Windows 桌面端（`expanded`）

---

## 1. 设计哲学：静谧书卷 × 节拍克制

**Mora（音拍 / 停顿）** 的视觉系统围绕“让注意力回到词形、声音与记忆节拍本身”展开，克制商业词汇软件常见的喧嚣激励元素：

1. **低噪专注（Calm First）**：无营销横幅、无数字红点、无恐吓式红色积压大字；仅在有未读 Agent 巩固短文或新审计日志时，在导航图标角呈现单像素柔点。
2. **纸感与书卷呼吸感（Tactile Paper & Glass）**：用大面积留白、细微 1px 描边（`borderSubtle`）和温润衬线词形替代重阴影与浮夸渐变，让长时间平板手写与桌面速刷不疲劳。
3. **诚实而温柔的信号色（Honest Semantics）**：四个学习状态色（`statusGood` 墨竹绿、`statusHard` 琥珀赭、`statusAgain` 绯朱红、`statusNew` 霁青蓝）统一走中低饱和、高对比度通道；呼出例句提示后按钮从 Good 柔转为 Hard 琥珀色，给出直观且不刺眼的反馈。
4. **双美学平权（Dual Aesthetics）**：
   - **极简纸感 / 暗黑专注**：纯色/纸感低干扰模式，面向平板手写草稿、长短文阅读与桌面高频刷词。
   - **壁纸毛玻璃（暖书卷 / 暮色书房）**：保留经典书卷壁纸氛围，同时强制通过离线预烘焙模糊（`360px` 缩放 + `sigma=18`）与 WCAG 2.1 自动蒙版 Alpha 校对，做到“好看绝不伤眼”。

---

## 2. 四套官方内置主题包

| ID | 名称 | 模式 (`mode`) | 核心底色 (`bgCanvas`) | 词卡底色 (`bgCard`) | 主文字 (`textPrimary`) | 主强调色 (`accentPrimary`) | 适用场景 |
|---|---|---|---|---|---|---|---|
| `paper-light` | **极简纸感** | `paper` | `#F6F3EC` | `#FFFCF6` | `#1F1B16` | `#2F5D50` | 日间默认；平板手写与桌面长时间阅读 |
| `dark-focus` | **暗黑专注** | `dark` | `#111316` | `#181B20` | `#ECE9E2` | `#7FB6A4` | 夜间低眩光刷词与深度专注 |
| `glass-warm` | **暖书卷毛玻璃** | `wallpaper-glass` | `#231E19` | `rgba(250,246,239,0.74)` | `#1C1917` | `#2F5D50` | 亮调/自然风景/晨雾书卷壁纸 |
| `glass-dusk` | **暮色书房毛玻璃** | `wallpaper-glass` | `#12161B` | `rgba(20,24,30,0.68)` | `#F3EFE7` | `#84C1AE` | 暗调/夜色/雨窗书房壁纸 |

---

## 3. 排版与字阶系统

| 角色 | 字体族 Token | 字号阶梯（1.0x） | 行高 / 字距 | 用途 |
|---|---|---|---|---|
| **Display Word（主词形）** | `--mora-font-serif`（霞鹜文楷 / Noto Serif SC / Georgia） | `36px`（紧凑）– `44px`（宽屏） | `1.15` / `-0.015em` | 词卡主词形；音节分隔符 `·` 采用 `textMuted` 降噪着色 |
| **Phonetic / Kbd（音标与快捷键）** | `--mora-font-mono`（JetBrains Mono / Consolas） | `13px`–`14px` | `1.4` / `0` | 美/英双音标、快捷键徽章、状态数值 |
| **Title / Section** | `--mora-font-sans`（Inter / PingFang SC / Microsoft YaHei UI） | `18px`–`22px` | `1.35` / `-0.01em` | 页面标题、短文标题、词书名 |
| **Body / Example（例句与释义）** | `--mora-font-serif`（短文/例句） / `--mora-font-sans`（UI） | `15px`–`16px` | `1.65` | 英文例句、中文释义、Agent 巩固短文（目标词浅下划线） |
| **Caption / Meta** | `--mora-font-sans` | `12px`–`13px` | `1.45` | 积压缓释副文案、来源标（极淡 `Agent`/`AI`）、词性标签 |

---

## 4. 空间、圆角与动效节奏

- **空间网格**：基于 `4px` 原子步进，主阶梯为 `4 / 8 / 12 / 16 / 20 / 24 / 32 / 48px`。
- **圆角系统**：
  - 纸感 / 暗黑：`card = 18px`，`button = 12px`，`pill = 999px`
  - 壁纸毛玻璃：`card = 22px`，`button = 14px`，`pill = 999px`
- **动效约束**：
  - 微反馈（按钮按压、Tab 切换、状态点亮）：`durationFastMs = 140~160ms`
  - 视图过渡（揭晓展开、例句脚手架滑出）：`durationBaseMs = 220~240ms`
  - 支持 `reducedMotion: true` 全局关闭位移动画。

---

## 5. WCAG 2.1 对比度门禁与壁纸蒙版自动校对

所有主题（含外部导入 JSON）均须通过 `packages/core/src/theme/contrast.ts` 校验：

- **正文硬门槛**：`textPrimary` vs `bgCard` 对比度 **`CR >= 4.5:1`**（AA 级）
- **辅助字门槛**：`textSecondary` vs `bgCard` 对比度 **`CR >= 3.5:1`**
- **壁纸毛玻璃解析求解（`solveGlassScrim`）**：
  - 对卡片承载区采样相对亮度得到均值与极端分位 `(p10Luma, p90Luma)`；
  - 浅色蒙版分支使用最暗局部 `p10Luma` 校验深字对比度，深色蒙版分支使用最亮局部 `p90Luma` 校验浅字对比度；
  - 在 `[minScrimAlpha, maxScrimAlpha]`（默认 `[0.32, 0.86]`）内以步长 `0.02` 搜索满足 `CR >= 4.5` 的**最小 Alpha**，在通透感与绝对可读性之间取得最优平衡。

---

## 6. 三档响应式断点协议

| 断点档位 | 宽度范围 | 布局形态 | 核心页面结构 |
|---|---|---|---|
| `compact` | `< 600px` | 手机单栏 | 全宽卡片 + 底部 3 图标导航；手写草稿以顶栏按需浮层挂载 |
| `medium` | `600px – 839px` | 分屏 / 小平板单栏 | 居中限宽 `maxWidth: 640px`，助记与点词详情以侧滑抽屉展开 |
| `expanded` | `>= 840px` | 平板横屏 / Windows 桌面双栏 | 左侧精简轨/主词卡，右侧助记 Tab、手写草稿槽（切词自动清屏）或短文点词详情 |

---

## 7. Theme Token JSON Schema v1（跨端导入契约）

```json
{
  "schemaVersion": 1,
  "id": "custom-moss",
  "name": "青苔宣纸",
  "mode": "paper",
  "colors": {
    "bgCanvas": "#F2F4EF",
    "bgCard": "#FAFBF8",
    "bgCardElevated": "#FFFFFF",
    "borderSubtle": "#D8DFD2",
    "textPrimary": "#1B211A",
    "textSecondary": "#4F5A4D",
    "textMuted": "#7B8678",
    "accentPrimary": "#35664D",
    "statusGood": "#2E7D5B",
    "statusHard": "#B7791F",
    "statusAgain": "#B83B3B",
    "statusNew": "#4E7494",
    "inkDefault": "#232B22"
  },
  "glass": {
    "enabled": false,
    "blurSigma": 0,
    "minScrimAlpha": 0,
    "maxScrimAlpha": 0,
    "autoContrastFloor": 4.5
  },
  "typography": {
    "fontSerif": "\"LXGW WenKai\", \"Noto Serif SC\", Georgia, serif",
    "fontSans": "Inter, \"PingFang SC\", \"Microsoft YaHei UI\", sans-serif",
    "fontMono": "\"JetBrains Mono\", Consolas, monospace",
    "wordSizeScale": 1.0,
    "lineHeightBody": 1.65
  },
  "radius": { "card": 18, "button": 12, "pill": 999 },
  "motion": { "durationFastMs": 140, "durationBaseMs": 220, "reducedMotion": false }
}
```
