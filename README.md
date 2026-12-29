<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/mora-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/mora-wordmark-light.svg" />
    <img alt="Mora · 词拍" src="assets/brand/mora-wordmark-light.svg" height="48" />
  </picture>
</p>

# Mora（词拍）

> 离线优先、零商业噪音、原生适配手机 / 安卓平板手写笔 / Windows 桌面与 AI 协作的个人背单词应用。

当前版本为 **`v0.1.0-alpha.0` 公开测试版**：已完成核心记忆调度引擎、跨端设计语言与主题体系、全量考研/六级离线词库与多例句配音管线、多端前端交互工作台、Android 移动端原生基础壳，以及个人学习助手命令行/连接服务与多工具互导能力；移动端进阶视图与 Windows 独立桌面壳持续完善中。

---

## 核心理念与当前能力

- **节拍克制，零商业干扰**：没有广告课、打卡红点焦虑或付费墙，界面只保留学习与内容本身。
- **防高利贷与防饿死调度**：通过动态新词闸门、断更双池恢复缓冲与易忘词限流，避免断更后复习雪崩，并在学词阶段自动错开形近词与同根词。
- **双美学视觉与自由换肤**：提供「宣纸」「松烟」「暖雾」「暮色」四套内置主题，自动校对壁纸背景与文字可读性，并支持一键导入自定义主题包。
- **离线全量词库与多例句配音**：基于合规开源词源构建考研/六级完整双语词库与离线语音包，揭晓页支持逐句点击听读全部例句。
- **三端平级协同与 AI 助手互通**：面向手机单栏速刷、安卓平板手写笔草稿与桌面全键盘操作设计；配套个人学习助手服务，支持查词加词、学情诊断、巩固短文推送、操作撤回，以及坚果云同步、Obsidian 笔记与 Anki 词牌互导。

## 快速启动与预览

前置要求：Node.js `>= 24.0.0`、pnpm `>= 11.0.0`（Windows 终端推荐使用 PowerShell 7）。

```pwsh
# 1. 初始化缓存目录与环境变量（Windows 下将缓存移出 C 盘）
pwsh -NoProfile -File .\scripts\setup-env.ps1

# 2. 安装依赖
pnpm install

# 3. 启动前端界面与多视口预览工作台
pnpm dev:desktop
```

启动后在浏览器打开本地地址（默认 `http://localhost:5173`），即可通过右下角视口切换条体验：
- 视口模式：手机单栏 / 平板竖屏 / 平板横屏 / 桌面宽屏
- 内置主题：宣纸 / 松烟 / 暖雾 / 暮色（及自定义主题导入）
- 核心流程：首页进度、三阶新词学习、零剧透复习揭晓、逐句例句朗读、悬浮手写草稿抽屉、我的内容与外观设置

## 文档导航

- **版本更新日志**：[CHANGELOG.md](CHANGELOG.md)
- **开发者文档**：[docs/DEVELOPER.md](docs/DEVELOPER.md)
- **视觉与主题设计语言规范**：[docs/reference/design-system.md](docs/reference/design-system.md)
- **历史开发技术流水**：[docs/dev_changelog/v0.1.md](docs/dev_changelog/v0.1.md)

