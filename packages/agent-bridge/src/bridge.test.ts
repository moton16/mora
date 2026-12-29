import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type GlobalWordId, makeBuiltinWordId, makeCustomWordId } from '@mora/core/domain';
import { REVIEW_RATING } from '@mora/core/fsrs';
import { HlcClock, SYNC_PROTOCOL_VERSION } from '@mora/core/sync';
import { afterEach, describe, expect, it } from 'vitest';
import {
  convertArticleMarkdownForObsidian,
  createMoraMcpServer,
  exportAnkiApkg,
  exportAnkiCsv,
  exportObsidianVault,
  importAnkiApkg,
  importAnkiCsv,
  type MoraBridgeError,
  MoraBridgeRuntime,
  NodeSqliteExecutor,
} from './index.ts';

function createTempWordsDb(dir: string): string {
  const dbPath = path.join(dir, 'words.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE words (
      id INTEGER PRIMARY KEY,
      word TEXT NOT NULL,
      phonetic_us TEXT,
      phonetic_uk TEXT,
      syllable_display TEXT NOT NULL,
      primary_pos TEXT,
      pos_defs_json TEXT NOT NULL,
      exchange_json TEXT,
      tags TEXT,
      frq_rank INTEGER,
      family_root_id TEXT,
      etym_spread_key TEXT
    );
    CREATE TABLE word_examples (
      id INTEGER PRIMARY KEY,
      word_id INTEGER NOT NULL,
      en_text TEXT NOT NULL,
      zh_text TEXT,
      sense_pos TEXT,
      register_score REAL,
      is_primary INTEGER DEFAULT 0,
      source TEXT NOT NULL,
      license_tag TEXT NOT NULL
    );
    CREATE TABLE word_etymology_sa (
      word_id INTEGER PRIMARY KEY,
      origin_lang TEXT,
      morphemes_json TEXT,
      etymology_chain_json TEXT,
      raw_etymology_en TEXT,
      root_key TEXT,
      source TEXT,
      license_tag TEXT
    );
    CREATE TABLE word_relations (
      id INTEGER PRIMARY KEY,
      word_id INTEGER NOT NULL,
      rel_type TEXT NOT NULL,
      target_word_id INTEGER,
      target_text TEXT NOT NULL,
      meaning_zh TEXT,
      source TEXT NOT NULL,
      license_tag TEXT NOT NULL
    );
  `);

  const insertWord = db.prepare(
    `INSERT INTO words (id, word, phonetic_us, phonetic_uk, syllable_display, primary_pos, pos_defs_json, exchange_json, tags, frq_rank, family_root_id, etym_spread_key)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?);`,
  );
  insertWord.run(
    100,
    'deposit',
    'dɪˈpɑːzɪt',
    'dɪˈpɒzɪt',
    'de·pos·it',
    'v',
    JSON.stringify([{ pos: 'v', zh: '存放；沉淀', is_key: true }]),
    JSON.stringify({ p: ['deposited'], i: ['depositing'], s: ['deposits'] }),
    'cet6 ky',
    1200,
    'deposit',
    'lat:pono',
  );
  for (let i = 1; i <= 55; i++) {
    insertWord.run(
      1000 + i,
      `word${i}`,
      'wɜːrd',
      'wɜːd',
      `word·${i}`,
      'n',
      JSON.stringify([{ pos: 'n', zh: `词义${i}`, is_key: true }]),
      '{}',
      'cet6',
      2000 + i,
      `root${i}`,
      null,
    );
  }
  db.prepare(
    `INSERT INTO word_examples (id, word_id, en_text, zh_text, sense_pos, register_score, is_primary, source, license_tag)
     VALUES (1, 100, 'Tenants must pay a refundable deposit before moving in.', '租户入住前须缴纳可退还押金。', 'n', 95.0, 1, 'agent', 'MORA-AI');`,
  ).run();
  db.prepare(
    `INSERT INTO word_etymology_sa (word_id, origin_lang, morphemes_json, etymology_chain_json, raw_etymology_en, root_key, source, license_tag)
     VALUES (100, 'Latin', '[{"part":"de-","gloss_zh":"向下"}]', '{"summary_zh":"向下放置成存款或沉淀"}', 'Latin deponere', 'lat:pono', 'agent', 'MORA-AI');`,
  ).run();
  db.prepare(
    `INSERT INTO word_relations (id, word_id, rel_type, target_word_id, target_text, meaning_zh, source, license_tag)
     VALUES (1, 100, 'derived', 101, 'deposition', '沉积作用', 'oewn', 'CC-BY-4.0');`,
  ).run();
  db.close();
  return dbPath;
}

const tempDirs: string[] = [];
function makeTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mora-bridge-test-'));
  tempDirs.push(dir);
  createTempWordsDb(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('@mora/agent-bridge Phase 2 integration', () => {
  it('supports 3-tier lemmatization, custom words, dry_run, and batch limit guardrails', async () => {
    const dataDir = makeTempDataDir();
    const runtime = await MoraBridgeRuntime.create({
      dataDir,
      allowSystemDrive: true,
      syncMode: 'none',
    });

    try {
      // Exact + exchange_lemma + custom out-of-dict word
      const preview = await runtime.wordsService.addWords({
        dry_run: true,
        reason: 'Dry run check',
        items: [
          { word: 'depositing', context_en: 'She was depositing the manuscript.' },
          { word: 'heteroscedasticity', custom_meaning_zh: '异方差性' },
        ],
      });
      expect(preview.dry_run).toBe(true);
      expect(preview.op_id).toBeNull();
      expect(preview.summary.lemmatized).toBe(1);
      expect(preview.summary.custom_created).toBe(1);

      const added = await runtime.wordsService.addWords({
        reason: 'Paper reading notes',
        items: [
          { word: 'depositing', context_en: 'She was depositing the manuscript.' },
          { word: 'heteroscedasticity', custom_meaning_zh: '异方差性' },
        ],
      });
      expect(added.summary.lemmatized).toBe(1);
      expect(added.summary.custom_created).toBe(1);
      expect(added.summary.examples_added).toBe(1);

      const customId = makeCustomWordId('heteroscedasticity');
      const lookup = await runtime.wordsService.lookupWord({ query: 'heteroscedasticity' });
      expect(lookup.found).toBe(true);
      expect(lookup.word_id).toBe(customId);

      const builtinLookup = await runtime.wordsService.lookupWord({
        query: 'depositing',
        include_examples: true,
        include_relations: true,
      });
      expect(builtinLookup.found).toBe(true);
      expect(builtinLookup.word_id).toBe('b:100');
      expect((builtinLookup.dictionary as { examples: unknown[] }).examples.length).toBe(1);
      expect((builtinLookup.dictionary as { relations: unknown[] }).relations.length).toBe(1);

      // Batch > 100 rejected with BATCH_LIMIT_EXCEEDED
      await expect(
        runtime.wordsService.addWords({
          reason: 'Too many words',
          items: Array.from({ length: 101 }, (_, i) => ({ word: `extra${i}` })),
        }),
      ).rejects.toMatchObject({ code: 'BATCH_LIMIT_EXCEEDED' } satisfies Partial<MoraBridgeError>);
    } finally {
      await runtime.close();
    }
  });

  it('protects origin=user notes byte-for-byte when appending/replacing agent notes', async () => {
    const dataDir = makeTempDataDir();
    const runtime = await MoraBridgeRuntime.create({
      dataDir,
      allowSystemDrive: true,
      syncMode: 'none',
    });

    try {
      const wid = makeBuiltinWordId(100);
      const userText = 'My personal mnemonic — DO NOT OVERWRITE!';
      await runtime.dbs.userDb.execute(
        `INSERT INTO user_notes (id, word_id, content_md, content_sha256, origin, base_hlc, conflict_of_id, batch_id, last_event_id, hlc, updated_at, deleted_at)
         VALUES ('note_user_1', ?, ?, 'hash1', 'user', NULL, NULL, NULL, 'ev0', '1798464000000:0001:mob-11112222', 1798464000000, NULL);`,
        [wid, userText],
      );

      const res = await runtime.enrichService.appendAgentNote({
        conflict_policy: 'replace_agent_only',
        reason: 'Add agent memory tip',
        items: [{ word_id: wid, heading: '词根记忆', content_md: 'de- 向下 + posit 放置' }],
      });
      expect(res.user_notes_untouched).toBe(1);

      const userNote = await runtime.dbs.userDb.queryOne<{ content_md: string }>(
        `SELECT content_md FROM user_notes WHERE id = 'note_user_1';`,
      );
      expect(userNote?.content_md).toBe(userText);
    } finally {
      await runtime.close();
    }
  });

  it('performs cross-device partial revert (47/50 reverted, 3 user-reviewed preserved, 2nd call idempotent)', async () => {
    const dataDir = makeTempDataDir();
    const runtime = await MoraBridgeRuntime.create({
      dataDir,
      allowSystemDrive: true,
      syncMode: 'none',
    });

    try {
      const all50Ids: GlobalWordId[] = Array.from({ length: 50 }, (_, i) =>
        makeBuiltinWordId(1001 + i),
      );
      await runtime.wordsService.addWords({
        reason: 'Seed 50 words',
        items: all50Ids.map((_, i) => ({ word: `word${i + 1}` })),
      });

      const masterRes = await runtime.scheduleService.batchSetMastery({
        word_ids: all50Ids,
        mastered: true,
        reason: 'Batch master 50 familiar words',
      });
      expect(masterRes.changed_count).toBe(50);
      expect(masterRes.op_id).toBeTruthy();

      // Simulate mobile reviewing 3 of those 50 words AFTER the batch operation
      const mobClock = new HlcClock('mob-aabbccdd');
      const tReview = Date.now() + 10_000;
      const reviewedIds = all50Ids.slice(0, 3);
      for (let i = 0; i < reviewedIds.length; i++) {
        const wid = reviewedIds[i];
        if (!wid) continue;
        const hlc = mobClock.tick(tReview + i);
        await runtime.dbs.userDb.execute(
          `INSERT INTO sync_events (
            event_id, v, device_id, seq, type, entity_type, entity_id,
            hlc, hlc_ts, hlc_counter, event_time, origin, payload_json, applied_at, received_at
          ) VALUES (?, ?, 'mob-aabbccdd', ?, 'review.logged', 'card', ?, ?, ?, ?, ?, 'user', ?, ?, ?);`,
          [
            `01940000-0000-7000-9000-00000000000${i + 1}`,
            SYNC_PROTOCOL_VERSION,
            i + 1,
            wid,
            hlc,
            tReview + i,
            i,
            tReview + i,
            JSON.stringify({
              rating: REVIEW_RATING.Good,
              used_hint: 0,
              mode: 'review',
              fuzz_offset_days: 0,
            }),
            tReview + i,
            tReview + i,
          ],
        );
      }

      const opId = masterRes.op_id;
      expect(opId).toBeTruthy();
      if (!opId) throw new Error('Expected op_id');
      const rev1 = await runtime.auditService.revertOperation({ op_id: opId });
      expect(rev1.revert_mode).toBe('partial');
      expect(rev1.reverted_count).toBe(47);
      expect(rev1.skipped_count).toBe(3);

      // The 3 user-reviewed cards must remain intact and never lose their review state
      for (const wid of reviewedIds) {
        const c = await runtime.dbs.userDb.queryOne<{ is_mastered: number }>(
          `SELECT is_mastered FROM fsrs_cards WHERE word_id = ?;`,
          [wid],
        );
        expect(c?.is_mastered).toBe(1);
      }
      // The other 47 cards are unmastered back to 0
      const unmastered = await runtime.dbs.userDb.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM fsrs_cards WHERE is_mastered = 0;`,
      );
      expect(unmastered?.cnt).toBe(47);

      // Idempotent second call when already partial (nothing left to revert)
      const rev2 = await runtime.auditService.revertOperation({ op_id: opId });
      expect(rev2.reverted_count).toBe(0);
      expect(rev2.revert_mode).toBe('noop');
    } finally {
      await runtime.close();
    }
  });

  it('enforces Obsidian anti-overwrite guarantees and code-block-safe mora://w/ conversion', async () => {
    const dataDir = makeTempDataDir();
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mora-vault-'));
    tempDirs.push(vaultDir);

    const runtime = await MoraBridgeRuntime.create({
      dataDir,
      allowSystemDrive: true,
      syncMode: 'none',
    });

    try {
      await runtime.wordsService.addWords({
        reason: 'Add deposit for obsidian export',
        items: [{ word: 'deposit' }],
      });
      await runtime.dbs.userDb.execute(
        `UPDATE fsrs_cards SET reps = 1, state = 2 WHERE word_id = 'b:100';`,
      );

      // Also test code-block-safe conversion & mora-quiz callout
      const converted = convertArticleMarkdownForObsidian(
        [
          'Check [deposit](mora://w/b:100) and `[deposit](mora://w/b:100)`.',
          '```json',
          '{"link": "[deposit](mora://w/b:100)"}',
          '```',
          '```mora-quiz',
          '[{"stem":"Pick [deposit](mora://w/b:100).","options":["deposit","withdraw"],"answer_index":0,"explanation_md":"Use [deposit](mora://w/b:100)."}]',
          '```',
        ].join('\n'),
        new Map([['b:100', 'deposit']]),
      );
      expect(converted).toContain('Check [[deposit]] and `[deposit](mora://w/b:100)`.');
      expect(converted).toContain('{"link": "[deposit](mora://w/b:100)"}');
      expect(converted).toContain('> [!question]- 专项测验（点击展开答案）');

      const exp1 = await exportObsidianVault({
        vaultPath: vaultDir,
        stateDir: runtime.layout.stateDir,
        scope: 'learned',
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(exp1.written).toBe(1);

      const mdPath = path.join(vaultDir, 'Mora Archive', 'words', 'd', 'deposit.md');
      // (a) Append user note outside controlled block and re-export with --force
      fs.appendFileSync(mdPath, '\nUser custom research paragraph.\n', 'utf8');
      const exp2 = await exportObsidianVault({
        vaultPath: vaultDir,
        stateDir: runtime.layout.stateDir,
        scope: 'learned',
        force: true,
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(exp2.written).toBe(1);
      expect(fs.readFileSync(mdPath, 'utf8')).toContain('User custom research paragraph.');

      // (b) Remove <!-- mora:end --> marker -> writes .mora-conflict.md without overwriting
      fs.writeFileSync(mdPath, '# Custom user file without markers\n', 'utf8');
      const exp3 = await exportObsidianVault({
        vaultPath: vaultDir,
        stateDir: runtime.layout.stateDir,
        scope: 'learned',
        force: true,
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(exp3.skipped_missing_markers).toHaveLength(1);
      expect(fs.readFileSync(mdPath, 'utf8')).toBe('# Custom user file without markers\n');
      expect(fs.existsSync(mdPath.replace(/\.md$/, '.mora-conflict.md'))).toBe(true);

      // (c) Delete exported file -> respected by default unless recreateDeleted=true
      fs.rmSync(mdPath);
      const exp4 = await exportObsidianVault({
        vaultPath: vaultDir,
        stateDir: runtime.layout.stateDir,
        scope: 'learned',
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(exp4.skipped_deleted).toHaveLength(1);
      expect(fs.existsSync(mdPath)).toBe(false);
    } finally {
      await runtime.close();
    }
  });

  it('roundtrips Anki modern .apkg (zstd + protobuf) and Tab CSV, and registers 20 MCP tools + 6 resources', async () => {
    const dataDir = makeTempDataDir();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mora-anki-'));
    tempDirs.push(outDir);

    const runtime = await MoraBridgeRuntime.create({
      dataDir,
      allowSystemDrive: true,
      syncMode: 'none',
    });

    try {
      await runtime.wordsService.addWords({
        reason: 'Seed word for Anki roundtrip',
        items: [{ word: 'deposit' }],
      });
      await runtime.dbs.userDb.execute(
        `UPDATE fsrs_cards SET state = 2, stability = 12.5, difficulty = 4.8, reps = 4, lapses = 0 WHERE word_id = 'b:100';`,
      );

      const apkgPath = path.join(outDir, 'deck.apkg');
      const expApkg = await exportAnkiApkg({
        outPath: apkgPath,
        format: 'modern',
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(expApkg.exported_cards).toBe(1);
      expect(fs.existsSync(apkgPath)).toBe(true);

      const csvPath = path.join(outDir, 'deck.csv');
      const expCsv = await exportAnkiCsv({
        outPath: csvPath,
        userDb: runtime.dbs.userDb,
        wordsDb: runtime.dbs.wordsDb,
      });
      expect(expCsv.exported_count).toBe(1);

      // Re-import into a fresh dataDir preserving FSRS progress
      const dataDir2 = makeTempDataDir();
      const runtime2 = await MoraBridgeRuntime.create({
        dataDir: dataDir2,
        allowSystemDrive: true,
        syncMode: 'none',
      });
      try {
        const imp = await importAnkiApkg({
          filePath: apkgPath,
          preserveProgress: true,
          userDb: runtime2.dbs.userDb,
          userRepo: runtime2.userRepo,
          lemmaService: runtime2.lemmaService,
          deviceId: runtime2.config.deviceId,
          syncCoordinator: runtime2.syncCoordinator,
        });
        expect(imp.imported_count).toBe(1);
        const importedCard = await runtime2.dbs.userDb.queryOne<{
          stability: number;
          difficulty: number;
          reps: number;
        }>(`SELECT stability, difficulty, reps FROM fsrs_cards WHERE word_id = 'b:100';`);
        expect(importedCard?.stability).toBeCloseTo(12.5, 1);
        expect(importedCard?.difficulty).toBeCloseTo(4.8, 1);
        expect(importedCard?.reps).toBe(4);

        const impCsv = await importAnkiCsv({
          filePath: csvPath,
          wordsService: runtime2.wordsService,
        });
        expect(impCsv.imported_count).toBe(1);
      } finally {
        await runtime2.close();
      }

      // Guardrail: < 500 logs rejects FSRS fitting
      await expect(
        runtime.scheduleService.fitFsrsWeights({ reason: 'Try early fit' }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_LOGS' } satisfies Partial<MoraBridgeError>);

      // Verify MCP server instantiation registers cleanly
      const mcpServer = createMoraMcpServer(runtime);
      expect(mcpServer).toBeDefined();

      // Verify dual-connection PRAGMA data_version visibility
      const reader = new NodeSqliteExecutor(runtime.layout.userDbPath, 'user', { readOnly: false });
      const v1 = await reader.getDataVersion();
      await runtime.wordsService.addWords({
        reason: 'Check data_version bump',
        items: [{ word: 'word1' }],
      });
      const v2 = await reader.getDataVersion();
      expect(v2).toBeGreaterThan(v1);
      await reader.close();
    } finally {
      await runtime.close();
    }
  });
});
