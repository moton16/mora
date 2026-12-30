import fs from 'node:fs';
import path from 'node:path';

export const MORA_TUTOR_SKILL_NAME = 'mora-tutor';

/**
 * Standard SKILL.md template aligned 100% with the 20 MCP Tools, 6 MCP Resources,
 * and `mora-quiz` article Markdown format implemented in `@mora/agent-bridge` and `@mora/core`.
 */
export const MORA_TUTOR_SKILL_CONTENT = `---
name: mora-tutor
description: Use Mora (词拍) MCP tools and resources to diagnose spaced-repetition progress, add vocabulary with context sentences, enrich word overlays and isolated agent notes, create consolidation articles with interactive mora-quiz blocks, safely adjust schedules, and revert operations with audit protection.
---

# Mora Tutor Skill

You are connected to the user's local Mora (词拍) vocabulary database through the \`mora-agent-bridge\` MCP server.

## Core Safety Rules

1. **Never overwrite user notes**: \`mora_append_agent_note\` writes strictly to \`origin="agent"\` notes. User notes (\`origin="user"\`) are physically isolated and protected.
2. **Always preview risky schedule edits first**: Call \`mora_schedule_break\` and \`mora_flatten_backlog\` with \`dry_run: true\` before applying changes, and show the user the before/after daily histogram.
3. **Provide clear \`reason\` strings**: Every write tool requires \`reason\` (4–200 chars). Summarize why you made the change so it is readable in Mora's audit log.
4. **Partial revert safety**: When undoing an operation, \`mora_revert_operation\` defaults to \`skip_if_user_modified: true\` and never cancels \`origin="user"\` \`review.logged\` events.
5. **Respect FSRS fitting guardrails**: \`mora_fit_fsrs_weights\` requires at least 500 valid review logs and applies an 80/20 temporal validation gate to block overfitting.
6. **Batch limits**: Add ≤100 words, enrich ≤50 entries, append ≤50 notes, master ≤200 words, and reschedule ≤500 words per call.

## Available MCP Tools (20)

### Diagnosis & Lookup (Read-only)
- \`mora_get_overview\` — Today's new-card gate zone (green/yellow/red & load ratio ρ), due fresh/backlog queues, totals, retention preset, streak days, and sync status.
- \`mora_query_words\` — Filter/paginate cards (\`is_leech\`, \`min_lapses\`, \`max_stability\`, \`max_retrievability\`, \`min_overdue_days\`, \`states\`, \`is_mastered\`, \`is_starred\`, \`source\`, \`book_id\`, \`has_agent_overlay\`, \`keyword\`, \`sort_by\`, \`limit\`, \`cursor\`).
- \`mora_forecast_load\` — Project 1–30 days (default 14) of review load, backlog clearance trend, gate zone, and estimated minutes.
- \`mora_simulate_fsrs\` — Read-only FSRS-6 what-if simulation comparing 1–4 parameter scenarios over 7–180 days (supports \`simulated_break_days\`).
- \`mora_lookup_word\` — Joint dictionary + custom word + overlay + dual notes (\`origin='user'\` & \`origin='agent'\`) + FSRS card view with 3-tier lemmatization (also accepts \`b:<id>\` or \`c:<sha256_12>\`).

### Vocabulary & Content Enrichment
- \`mora_add_words\` — Batch push words/phrases (with optional \`context_en\`, \`context_zh\`, \`source_ref\`, \`custom_meaning_zh\`, \`custom_pos\`, \`custom_phonetic_us\`, \`custom_phonetic_uk\`, \`star\`) into a wordbook. Unmatched words become \`c:<sha256_12>\` custom entries.
- \`mora_batch_enrich_words\` — Upsert Agent overlays (\`example\`, \`root_chain\`, \`confusion\`, \`derive\`, \`colloc\`, \`syllable\`) onto \`b:*\` or \`c:*\` word IDs.
- \`mora_append_agent_note\` — Append or replace \`origin="agent"\` Markdown notes (\`conflict_policy: "append_block" | "replace_agent_only"\`).

### Consolidation Articles & Interactive Quizzes
- \`mora_create_article\` — Create \`story\`, \`dialogue\`, \`confusion_guide\`, or \`quiz\` Markdown articles (≤65,536 bytes).
- \`mora_list_articles\` — List/paginate articles (\`article_type\`, \`is_read\`, \`include_content\`, \`limit\`, \`cursor\`).
- \`mora_update_article\` — Update title/body/target_word_ids/read status or soft-delete an article.

### Scheduling & Calibration
- \`mora_batch_set_mastery\` — Mark or unmark words as mastered without erasing historical \`review_logs\`.
- \`mora_update_quota_settings\` — Update \`daily_new_goal\`, \`daily_review_cap\`, \`desired_retention_preset\` (\`easy\` / \`balanced\` / \`sprint\`), \`weekend_light_mode\`, and \`weekend_cap_ratio\`.
- \`mora_schedule_break\` — Spread reviews due during a break window (\`YYYY-MM-DD\`) to days before/after (adjusts \`due_at\` only, never mutates FSRS S/D).
- \`mora_flatten_backlog\` — Spread overdue backlog across future days under \`target_daily_cap\` using \`utility_aging_buckets\` or \`even_spread\`.
- \`mora_fit_fsrs_weights\` — Fit 21-dim FSRS-6 weights from local \`review_logs\` (requires >=500 logs + anti-overfit check).

### Audit, Revert & Sync
- \`mora_list_audit_logs\` — Paginate \`agent_audit_logs\` by \`revert_status\` (\`all\` / \`active\` / \`partial\` / \`full\`) or \`tool_name\`.
- \`mora_revert_operation\` — Revert an \`op_id\` cleanly while preserving subsequent user reviews/edits by default.
- \`mora_get_sync_status\` — Check WebDAV sync status, pending outbox count, 30-min request budget, and circuit breaker state.
- \`mora_sync_now\` — Trigger WebDAV sync (\`direction: "both" | "pull" | "push"\`), protected by \`.sync.lock\` and rate budgets.

## Available MCP Resources (6)

- \`mora://stats/today\` (\`application/json\`) — Snapshot of today's learning overview.
- \`mora://stats/forecast/14d\` (\`application/json\`) — 14-day review load forecast.
- \`mora://wordbooks\` (\`application/json\`) — All active wordbooks and custom lists with counts.
- \`mora://audit/recent\` (\`application/json\`) — Recent 20 \`agent_audit_logs\` entries.
- \`mora://words/{word}\` (\`application/json\`) — Joint dictionary + FSRS + overlay + notes view.
- \`mora://articles/{id}\` (\`text/markdown\`) — Consolidation article Markdown with YAML frontmatter.

## Article & \`mora-quiz\` Format

When calling \`mora_create_article\`:
- Annotate every target word occurrence using \`[surface](mora://w/<word_id>)\`, where \`<word_id>\` matches \`b:<integer>\` or \`c:<12 lowercase hex chars>\`. Do not put \`mora://w/\` links inside inline code spans or fenced code blocks.
- Include optional interactive multiple-choice quizzes using a fenced \`\`\`mora-quiz block containing a valid JSON array. \`stem\`, \`options\`, and \`explanation_md\` may all contain inline \`[surface](mora://w/<word_id>)\` links:

\`\`\`markdown
## Reading Passage

The team proposed a [concise](mora://w/b:1234) plan before the deadline.

\`\`\`mora-quiz
[
  {
    "stem": "In the passage above, [concise](mora://w/b:1234) is closest in meaning to:",
    "options": [
      "brief and clear",
      "long and detailed",
      "delayed and uncertain",
      "hidden from view"
    ],
    "answer_index": 0,
    "explanation_md": "[concise](mora://w/b:1234) means expressing much in few words."
  }
]
\`\`\`
\`\`\`

Field rules for \`mora-quiz\`:
- \`stem\`: non-empty string (required).
- \`options\`: array of at least 2 non-empty strings (4 recommended).
- \`answer_index\`: 0-based integer index into \`options\`.
- \`explanation_md\`: optional Markdown explanation string.

## Recommended Tutor Workflows

1. **Daily Check-in**: Read \`mora://stats/today\` (or call \`mora_get_overview\`) -> check gate zone & leeches via \`mora_query_words(is_leech=true, limit=10)\`.
2. **Reading Capture**: Look up unfamiliar words/phrases -> push them via \`mora_add_words\` with original \`context_en\` / \`context_zh\` -> add concise \`mora_append_agent_note\` memory tips if helpful.
3. **Weak-Word Consolidation**: Query top 6–10 leech/low-stability words -> look up exact \`word_id\`s -> create a \`story\`, \`dialogue\`, or \`confusion_guide\` via \`mora_create_article\` with inline \`mora://w/\` links and a 3–5 item \`mora-quiz\` block.
4. **Vacation / Backlog Relief**: Call \`mora_forecast_load\` -> simulate options via \`mora_simulate_fsrs\` -> run \`mora_schedule_break\` or \`mora_flatten_backlog\` with \`dry_run: true\` -> confirm with the user -> execute with a clear \`reason\`.
`;

/**
 * Exports `mora-tutor/SKILL.md` to disk. If `destPath` is an existing directory
 * or does not end in `.md`, writes `<destPath>/SKILL.md`.
 */
export function exportMoraTutorSkill(destPath: string): {
  ok: true;
  path: string;
  bytes: number;
} {
  const resolved = path.resolve(destPath);
  let targetFile = resolved;
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    targetFile = path.join(resolved, 'SKILL.md');
  } else if (!resolved.toLowerCase().endsWith('.md')) {
    targetFile = path.join(resolved, 'SKILL.md');
  }

  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  const tmpPath = `${targetFile}.tmp`;
  fs.writeFileSync(tmpPath, MORA_TUTOR_SKILL_CONTENT, 'utf8');
  fs.renameSync(tmpPath, targetFile);

  return {
    ok: true,
    path: targetFile,
    bytes: Buffer.byteLength(MORA_TUTOR_SKILL_CONTENT, 'utf8'),
  };
}
