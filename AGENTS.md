# Agent 协作硬规则

- 改动代码或回答架构问题前，**必须先通读 [docs/DEVELOPER.md](docs/DEVELOPER.md)**。
- 致命红线（不可违背）：
  1. **零 C 盘大文件写入**：所有包缓存、构建产物、词典与音频数据一律落盘 `F:\mora-cache\` 与 `D:\MoraData\`，严禁回写 C 盘或提交本地 `.env`/凭据。
  2. **跨端边界隔离**：`packages/core` 保持纯 TypeScript 零平台依赖；严禁引入 `react-native-web`、`tauri-plugin-sql` 或将 GPL 工具（`espeak-ng`/`phonemizer`）链接进应用二进制。
  3. **词源合规红线**：严禁引入侵权或漂白词源（`kajweb/dict`、`KyleBing`、`Etymonline`、`OpenSubtitles` 等）。
  4. **UI 设计与文案门禁**：改动或新增任何前端/移动端界面前，必须先通读 [docs/reference/design-system.md](docs/reference/design-system.md) 并通过其 §6 自检清单；严禁前台泄露算法/工程黑话与 emoji、严禁背词页剧透或常驻草稿占栏。
  5. **文档分工与记账**：每次代码改动后及时 commit 并同步更新 `docs/dev_changelog/unreleased.md`；`CHANGELOG.md` 仅写面向用户的大白话，严禁泄露代码术语。
- 详细架构、主题契约、命令与开发食谱见 `docs/DEVELOPER.md`，本文档不重复展开。
