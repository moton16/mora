# Mora 离线词典与 `.mpack` 音频构建管线 (`scripts/build-dict`)

本目录包含 Mora Phase 1 的只读词典 `words.db`、构建期增强质控与 RTX 5060 Ti GPU `.mpack` 音频打包脚本。所有输入、临时缓存与输出均严格落盘 `D:\` / `F:\`，**零 C 盘写入**，且严禁引入侵权词源。

## 1. 构建只读词典 `D:\MoraData\words.db`

使用词典构建 Python 3.12 环境（`pyphen` / `cmudict` / `zhconv` / `pyarrow`）：

```pwsh
& "F:\mora-research\track-a-dict\.venv\Scripts\python.exe" .\scripts\build-dict\build_words_db.py `
  --data-dir "F:\mora-research\track-a-dict\data" `
  --out-dir "D:\MoraData"
```

产物：`D:\MoraData\words.db` 与 `D:\MoraData\words_build_report.json`。

## 2. 质控自检、导出增强分片与合入 `mora-enrich-v1`

```pwsh
# 9 项缺陷门禁自检
& "F:\mora-research\track-a-dict\.venv\Scripts\python.exe" .\scripts\build-dict\validate_enrichment.py --self-test

# 合入已通过质控的增强文件（自动把 b:pending 解析为真实 words.db ID）
& "F:\mora-research\track-a-dict\.venv\Scripts\python.exe" .\scripts\build-dict\enrich_pipeline.py merge `
  --db "D:\MoraData\words.db" `
  --input "F:\mora-research\track-c-gpu\sample_30_enriched.json" `
  --anchors "F:\mora-research\track-c-gpu\out\sample_30_anchors.json"

# 导出待并行子代理增强的本地分片队列
& "F:\mora-research\track-a-dict\.venv\Scripts\python.exe" .\scripts\build-dict\enrich_pipeline.py export-queue `
  --db "D:\MoraData\words.db" `
  --out-dir "D:\MoraData\enrich-queue"
```

## 3. RTX 5060 Ti GPU Kokoro-82M `.mpack` 音频打包

使用 GPU 隔离环境（`onnxruntime-gpu==1.26.0` + `kokoro-onnx==0.7.0`，严禁在运行期把 GPL `espeak-ng` 链入 APK 或桌面二进制）：

```pwsh
# 100 词高频原型包（~300 条美/英单词与主例句，验证全链路 < 1 分钟）
& "F:\mora-research\track-c-gpu\.venv\Scripts\python.exe" .\scripts\build-dict\build_mpack.py `
  --db "D:\MoraData\words.db" `
  --out-dir "D:\MoraData\audio\packs" `
  --work-dir "F:\mora-cache\mpack-work" `
  --pack-id "ky-cet6-proto" `
  --limit 100

# 全量词书正式包（--limit 0，--examples-per-word 0 打包全部例句配音；默认 50 条/批 ffmpeg 编码，可加 --two-pass-loudnorm 回退双遍响度）
& "F:\mora-research\track-c-gpu\.venv\Scripts\python.exe" -u .\scripts\build-dict\build_mpack.py `
  --db "D:\MoraData\words.db" `
  --out-dir "D:\MoraData\audio\packs" `
  --work-dir "F:\mora-cache\mpack-work" `
  --pack-id "ky-cet6-v1" `
  --limit 0 `
  --examples-per-word 0 `
  --gpu-workers 4 `
  --ffmpeg-workers 12 `
  --ffmpeg-batch-size 50
```
