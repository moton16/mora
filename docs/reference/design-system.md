# Mora（词拍）视觉设计语言与主题包规范（Design System v2）

> **状态**：Phase 1 定稿（代码真源：`packages/core/src/theme/`、`packages/core/src/layout/`）
> **适用端**：Android 手机（`compact`）、平板竖屏/分屏（`medium`）、平板横屏与 Windows 桌面端（`expanded`）

---

## 1. 四大核心设计原则

1. **统一间距，保持秩序**：
   - 全站严格执行 `4 / 8 / 12 / 16 / 24 / 32px` 空间阶梯；
   - 任何端型均锁死真实视口高度（`100dvh`）与内部滚动区，首页一屏完结，禁止拉出失衡长条或大片无意义留空；
   - 布局断点基于真实容器宽度（`ResizeObserver` / 媒体查询），严禁对容器宽度施加 CSS `transition`。
2. **视觉降噪，少即是多**：
   - 首页只保留词书切换、简洁今日进度与并排的「新学 / 复习」双主卡；不放算法参数、不放演示控件、不放鸡汤语录；
   - 进入新学或复习流时，自动隐藏主导航，画布 100% 归还给当前词条；
   - **手写草稿绝不常驻占栏**：背词页主体始终居中纯净，手写草稿以**悬浮触发按钮 + 右侧悬浮浮层抽屉**按需呼出，不用时不占一像素主视野；
   - Review 开场正面绝对零剧透；底部三档评级（`忘记了 / 模糊 / 认识`）严格等宽、等视觉权重，仅以底部细色杠区分，杜绝实心大绿按钮诱导虚高自评；揭晓后提供「记错了」悔棋；
   - 开发者向的主题 JSON 编辑、WCAG 数值审计、透明度滑块统一折叠进「设置 → 自定义主题包」二级页。
3. **优化图标、图表、边框设计**：
   - **去框化**：以干净的两层明度差与柔和扩散阴影区分层级，取消“白框套白框”的 `1px` 满屏硬描边；毛玻璃主题采用纯净高斯模糊与极细高光边，禁止波点噪点纹理；
   - 图标统一细线风格（`strokeWidth 1.65~1.7`），品牌标为高对比单色几何节拍印记；
   - 首页进度采用克制的极细进度条 + `tabular-nums` 大数字，替代笨重粗圆环。
4. **优化字体和文案**：
   - **彻底清零 AI 味、emoji 与工程/算法黑话**：前台界面严禁出现 `DR`、`ρ`、`FSRS`、`双池防饿死`、`软覆盖`、`脚手架`、`黄金窗`、`零落盘`、`乐观直通`、`Media3` 等术语；记忆曲线等专业数据仅收进揭晓页 `i` 信息浮层按需查看；
   - 使用系统可靠可用的现代无衬线与可选书卷衬线字体栈，仅用 `400 / 500 / 600` 标准字重，全站数字启用 `font-variant-numeric: tabular-nums`；
   - 词头开场正面保持完整词形，音节分隔点（`de·pos·it`）仅在揭晓后出现，不干扰整词识别；
   - 移动端彻底隐藏桌面键盘键帽（`<kbd>`）与鼠标提示。

---

## 2. 四套官方内置主题包

| ID | 名称 | 模式 (`mode`) | 画布底色 (`bgCanvas`) | 卡片底色 (`bgCard`) | 主文字 (`textPrimary`) | 辅助字 (`textMuted`) | 主强调色 (`accentPrimary`) |
|---|---|---|---|---|---|---|---|
| `paper-light` | **宣纸** | `paper` | `#F2EFE9` | `#FCFBF8` | `#1E1A16` | `#6A6156` | `#2A5C4E` |
| `dark-focus` | **松烟** | `dark` | `#141619` | `#1C1F24` | `#EFECE6` | `#919AA6` | `#7CB9A6` |
| `glass-warm` | **暖雾** | `wallpaper-glass` | `#E6DDD0` | `rgba(252,249,244,0.78)` | `#1C1917` | `#5E554B` | `#265447` |
| `glass-dusk` | **暮色** | `wallpaper-glass` | `#141922` | `rgba(20,25,34,0.74)` | `#F2EFE9` | `#98A1AF` | `#84C4B0` |

---

## 3. WCAG 2.1 全项对比度门禁与壁纸蒙版求解

`packages/core/src/theme/contrast.ts` 中的 `auditThemeContrast` 对以下 **7 组前景/卡片背景**全部执行 **`CR >= 4.5:1`**（AA 级）自动化校验：

- `textPrimary / bgCard`
- `textSecondary / bgCard`
- `textMuted / bgCard`
- `accentPrimary / bgCard`
- `statusGood / bgCard`
- `statusHard / bgCard`
- `statusAgain / bgCard`

壁纸毛玻璃模式下，`solveGlassScrim` 根据壁纸亮度采样 `(avgLuma, p10Luma, p90Luma)` 匹配自然极性，并在极端局部暗区/亮区下求解满足 `CR >= 4.5:1` 的最小蒙版 Alpha。

---

## 4. 三档响应式断点与导航协议

| 档位 | 真实容器宽度 | 导航形态（非背词页） | 背词页（Learn / Review）形态 |
|---|---|---|---|
| `compact` | `< 640px` | 底部 3 图标导航（首页 / 内容 / 设置） | 隐藏底栏；单主体居中；底栏操作贴底拇指热区；隐藏键盘键帽 |
| `medium` | `640px – 1023px` | 底部 3 图标导航 + 居中限宽 `620px` | 隐藏底栏；单主体居中 `max-width: 600px`；手写草稿经悬浮笔按钮右侧抽屉呼出 |
| `expanded` | `>= 1024px` | 左侧 68px 极简窄轨（首页 / 内容 / 设置） | 隐藏侧轨全画布沉浸；单主体居中 `max-width: 600px`；手写草稿经悬浮笔按钮或 `S` 键右侧悬浮抽屉呼出 |

---

## 5. 桌面端统一键盘快捷键协议

- `1`：忘记了 / 不认识（Learn 1 阶四选一时为第 1 项）
- `2`：模糊（Learn 1 阶四选一时为第 2 项）
- `3`：认识（Learn 1 阶四选一时为第 3 项）
- `4`：Learn 1 阶四选一第 4 项
- `Space` / `Enter`：看答案 / 下一词
- `Q` / `W`：美音 / 英音发音
- `E`：提示一句例句（Review）或提示中文（Learn 2 阶）
- `D`：揭晓后切换助记标签
- `F`：标为熟词
- `S`：展开 / 收起悬浮手写草稿抽屉
- `P`：切换主题
- `Esc`：关闭浮层 / 收起草稿 / 返回首页

> Learn 与 Review 的评定方向严格一致（左 `1` 忘、中 `2` 模糊、右 `3` 认），杜绝肌肉记忆反转。

---

## 6. Theme Token JSON Schema v1（跨端导入契约）

```json
{
  "schemaVersion": 1,
  "id": "moss-parchment",
  "name": "青苔宣纸",
  "mode": "paper",
  "colors": {
    "bgCanvas": "#EDF1EB",
    "bgCard": "#FAFBF8",
    "bgCardElevated": "#F1F5EE",
    "borderSubtle": "#D5DFD0",
    "textPrimary": "#1A221B",
    "textSecondary": "#465347",
    "textMuted": "#5A675B",
    "accentPrimary": "#2F5E46",
    "statusGood": "#256E4E",
    "statusHard": "#8F5B0E",
    "statusAgain": "#A63232",
    "statusNew": "#38607F",
    "inkDefault": "#202A21"
  },
  "glass": {
    "enabled": false,
    "blurSigma": 0,
    "minScrimAlpha": 0,
    "maxScrimAlpha": 0,
    "autoContrastFloor": 4.5
  },
  "typography": {
    "fontSerif": "\"Newsreader Variable\", \"Noto Serif SC\", Georgia, serif",
    "fontSans": "\"Inter Variable\", \"Noto Sans SC\", \"PingFang SC\", sans-serif",
    "fontMono": "\"JetBrains Mono\", Consolas, monospace",
    "wordSizeScale": 1.0,
    "lineHeightBody": 1.65
  },
  "radius": { "card": 20, "button": 12, "pill": 999 },
  "motion": { "durationFastMs": 140, "durationBaseMs": 220, "reducedMotion": false }
}
```
