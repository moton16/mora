<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/mora-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/mora-wordmark-light.svg" />
    <img alt="Mora · 词拍" src="assets/brand/mora-wordmark-light.svg" height="48" />
  </picture>
</p>

# Mora（词拍）

> 离线优先、零商业噪音、原生适配手机 / 安卓平板手写笔 / Windows 桌面与 AI 协作的个人背单词应用。

当前版本为 **`v0.1.0-alpha.4` 公开测试版**：已提供 Windows 独立桌面安装包与固定签名 Android 安装包，升级至 11 本透明溯源词书（16,336 词与短语、13,586 条中文词源脉络），提供首次空白引导与自由学计划、自建词本导入、全局查词、词头点击发音与英美音切换、键盘/手写听写、手机独立随身听、自定义外部词典、数据备份还原与更新检测、A4 词单导出，以及桌面端 AI 助手协作专页与坚果云跨设备同步。

---

## 核心理念与当前能力

- **节拍克制，零商业干扰**：没有广告课、打卡红点焦虑或付费墙，界面只保留学习与内容本身。
- **防高利贷与防饿死调度**：通过动态新词闸门、断更双池恢复缓冲与易忘词限流，避免断更后复习雪崩，并在学词阶段自动错开形近词与同根词。
- **双美学视觉与自由换肤**：提供「宣纸」「松烟」「暖雾」「暮色」四套内置主题与多组光影毛玻璃背景，自动校对文字可读性，并支持一键导入自定义主题包。
- **离线全量词库与一键在线获取**：内置合规开源构建的考研/六级完整双语词库与多例句离线语音包，应用内支持多线路在线下载与本机文件兜底导入，揭晓页支持逐句点击朗读。
- **三端平级协同与 AI 助手互通**：面向手机单栏速刷、安卓平板手写笔听写/草稿与 Windows 桌面全键盘操作设计，支持随身听、学习统计与 14 天预测；配套个人学习助手服务，支持查词加词、学情诊断、巩固短文与互动测验推送、操作一键撤回，以及坚果云同步、Obsidian 笔记与 Anki 词牌互导。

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
- **历史开发技术流水**：[v0.1.0-alpha.4](docs/dev_changelog/v0.1.0%20alpha.4.md) · [v0.1.0-alpha.3](docs/dev_changelog/v0.1.0%20alpha.3.md) · [v0.1.0-alpha.1](docs/dev_changelog/v0.1.0%20alpha.1.md) · [v0.1.0-alpha.0](docs/dev_changelog/v0.1.0%20alpha.0.md)

