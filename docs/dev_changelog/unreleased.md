# 未发版技术变更流水（Unreleased）

> **阅读提示**：非必要可**不读**本文件，日常开发阅读 [DEVELOPER.md](../DEVELOPER.md) 即可；仅在补充流水或溯源排障时查阅，避免占用上下文。
> **提交与记账约束**：每次代码改动后须及时 commit 并同步更新 `unreleased.md`；发版归档时，将同类/同批次连续 commit 合并为 `[C<m>–C<n>]` 并保留「涵盖提交」与「代码改动概况」，独立重要节点单列。
> **头部标注规范**：每次记录开头注明「commit 序号 — GitHub 用户名,YYYY-MM-DD,Agent 平台,模型底模（仅系统提示词明确告知时填写，否则省略） — 改动梗概」，例如：`C33 — moton16,2026-12-31,antigravity — 改动梗概`。
> **文档分工红线**：面向普通用户的更新仅写根目录 [CHANGELOG.md](../../CHANGELOG.md)（纯大白话，禁技术细节）；所有代码逻辑、实现细节与技术流水仅写在本目录与 [DEVELOPER.md](../DEVELOPER.md)。

> 历史归档：
> - `v0.1.0-alpha.0`（C1–C12）全部技术变更流水已归档至 [v0.1.0 alpha.0.md](v0.1.0%20alpha.0.md)。
> - `v0.1.0-alpha.1`（C13–C23）全部技术变更流水已归档至 [v0.1.0 alpha.1.md](v0.1.0%20alpha.1.md)。
> - `v0.1.0-alpha.3`（C24–C32）全部技术变更流水已归档至 [v0.1.0 alpha.3.md](v0.1.0%20alpha.3.md)。
>
> 后续开发变更请在下方 `## [Unreleased]` 继续追加（从 `C33` 起编）。

---

## [Unreleased]

- **C33 — moton16,2026-12-31,antigravity — 统一双端新学与复习揭晓态底栏按钮左右极性（`记错了` 在左、`下一词` 在右）**
  - 修复 `apps/desktop/src/views/{LearnView,ReviewView}.tsx` 与 `apps/mobile/src/app/{learn,review}.tsx` 揭晓态按钮方向与评定行相反的问题：统一为左 `记错了`（红杠）、右 `下一词`（绿杠），与评定行左「不认识/忘记了」右「认识」保持同一侧肌肉记忆。
  - 桌面端揭晓态同步绑定数字键 `1`（记错了）/ `3`（下一词）及对应键帽提示（`Space`/`Enter` 仍为下一词），并更新 `apps/desktop/src/App.tsx` 快捷键说明与 `docs/reference/design-system.md`。
