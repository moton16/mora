import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import type { SqlStatement } from '@mora/core/db';
import { type DeviceId, type GlobalWordId, parseBuiltinWordId } from '@mora/core/domain';
import { CARD_STATE, type CardState } from '@mora/core/fsrs';
import { crc32 } from '@mora/core/mpack';
import { generateUuidV7 } from '@mora/core/sync';
import { MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import { getWordsSchemaCaps, resolvePosDefsWithFallback } from '../db/wordsSchemaCompat.ts';
import type { LemmaService } from '../services/lemma.service.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';

// Minimal zero-dependency ZIP Store/Deflate reader & writer for .apkg (Node 24 compatible)
function createZipArchive(entries: ReadonlyArray<{ name: string; data: Uint8Array }>): Uint8Array {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.from(entry.data);
    const compressed = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressed.length >>> 0, 18);
    local.writeUInt32LE(rawBuf.length >>> 0, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localChunks.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(compressed.length >>> 0, 20);
    central.writeUInt32LE(rawBuf.length >>> 0, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset >>> 0, 42);
    nameBuf.copy(central, 46);

    centralChunks.push(central);
    offset += local.length + compressed.length;
  }

  const centralSize = centralChunks.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

function readZipArchive(zipBytes: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(zipBytes);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new MoraBridgeError('INVALID_INPUT', 'Invalid .apkg ZIP: missing EOCD');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const map = new Map<string, Uint8Array>();

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOff = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compSlice = buf.subarray(dataStart, dataStart + compSize);
    const data =
      method === 0 ? new Uint8Array(compSlice) : new Uint8Array(zlib.inflateRawSync(compSlice));
    map.set(name, data);
  }
  return map;
}

function encodeEmptyProtobufMedia(): Uint8Array {
  // Anki 2.1.50+ MediaEntries (empty repeated MediaEntry) zstd-compressed
  return new Uint8Array(zlib.zstdCompressSync(Buffer.alloc(0)));
}

function initAnkiCollectionSqlite(
  dbPath: string,
  params: {
    deckName: string;
    nowSec: number;
    cards: Array<{
      wordId: string;
      word: string;
      frontHtml: string;
      backHtml: string;
      tags: string;
      stability: number;
      difficulty: number;
      reps: number;
      lapses: number;
      state: number;
      dueDays: number;
    }>;
  },
): void {
  const db = new DatabaseSync(dbPath);
  const deckId = 1700000001001;
  const modelId = 1700000002001;
  const modelsJson = JSON.stringify({
    [modelId]: {
      id: modelId,
      name: 'MoraVocab',
      type: 0,
      mod: params.nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Recall',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
          bqfmt: '',
          bafmt: '',
          did: null,
          bfont: '',
          bsize: 0,
        },
      ],
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 16, media: [] },
      ],
      css: '.card { font-family: Inter, sans-serif; text-align: center; } @media (prefers-color-scheme: dark) { .card { background: #141619; color: #efece6; } }',
    },
  });
  const decksJson = JSON.stringify({
    1: {
      id: 1,
      name: 'Default',
      mod: params.nowSec,
      usn: 0,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      desc: '',
      dyn: 0,
      conf: 1,
    },
    [deckId]: {
      id: deckId,
      name: params.deckName,
      mod: params.nowSec,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      desc: 'Exported by Mora',
      dyn: 0,
      conf: 1,
    },
  });

  db.exec(`
    CREATE TABLE col (
      id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, scm integer NOT NULL,
      ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL, ls integer NOT NULL,
      conf text NOT NULL, models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL
    );
    CREATE TABLE notes (
      id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL,
      usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld text NOT NULL,
      csum integer NOT NULL, flags integer NOT NULL, data text NOT NULL
    );
    CREATE TABLE cards (
      id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL,
      mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL,
      due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL,
      lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL, odid integer NOT NULL,
      flags integer NOT NULL, data text NOT NULL
    );
    CREATE TABLE revlog (
      id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL,
      ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL
    );
    CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);
  `);

  db.prepare(
    `INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
     VALUES (1, ?, ?, ?, 11, 0, -1, 0, '{}', ?, ?, '{}', '{}');`,
  ).run(params.nowSec, params.nowSec * 1000, params.nowSec * 1000, modelsJson, decksJson);

  const insertNote = db.prepare(
    `INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
     VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, '');`,
  );
  const insertCard = db.prepare(
    `INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
     VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, 2500, ?, ?, 0, 0, 0, 0, ?);`,
  );

  for (let i = 0; i < params.cards.length; i++) {
    const c = params.cards[i];
    if (!c) continue;
    const nid = params.nowSec * 1000 + i + 1;
    const cid = nid + 100_000;
    const ankiType = c.state === 0 ? 0 : c.state === 2 ? 2 : 1;
    const fsrsData =
      c.stability > 0 ? JSON.stringify({ s: c.stability, d: c.difficulty, dr: 0.87 }) : '{}';
    insertNote.run(
      nid,
      `mora_${c.wordId}_${i}`,
      modelId,
      params.nowSec,
      ` ${c.tags} `,
      `${c.frontHtml}\x1f${c.backHtml}`,
      c.word,
    );
    insertCard.run(
      cid,
      nid,
      deckId,
      params.nowSec,
      ankiType,
      ankiType,
      c.dueDays,
      Math.max(1, Math.round(c.stability)),
      c.reps,
      c.lapses,
      fsrsData,
    );
  }

  db.close();
}

function makeTempWorkDir(prefix: string): string {
  const base = process.env.MORA_DATA_DIR
    ? path.join(process.env.MORA_DATA_DIR, 'state', 'tmp')
    : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

export async function exportAnkiApkg(params: {
  outPath: string;
  format?: 'modern' | 'legacy';
  deck?: string;
  bookId?: string;
  userDb: NodeSqliteExecutor;
  wordsDb: NodeSqliteExecutor | null;
}) {
  const format = params.format ?? 'modern';
  const deckName = params.deck?.trim() || 'Mora::Vocab';
  const nowSec = Math.floor(Date.now() / 1000);
  const tmpDir = makeTempWorkDir('mora-apkg-');

  try {
    const cardRows = params.bookId
      ? await params.userDb.query<{
          word_id: string;
          state: number;
          stability: number;
          difficulty: number;
          reps: number;
          lapses: number;
          due_at: number | null;
        }>(
          `SELECT c.word_id, c.state, c.stability, c.difficulty, c.reps, c.lapses, c.due_at
           FROM wordbook_items wi
           JOIN fsrs_cards c ON c.word_id = wi.word_id
           WHERE wi.book_id = ? AND wi.deleted_at IS NULL;`,
          [params.bookId],
        )
      : await params.userDb.query<{
          word_id: string;
          state: number;
          stability: number;
          difficulty: number;
          reps: number;
          lapses: number;
          due_at: number | null;
        }>(`SELECT word_id, state, stability, difficulty, reps, lapses, due_at FROM fsrs_cards;`);

    const wordsCaps = await getWordsSchemaCaps(params.wordsDb);
    const bwCols = [
      'word',
      'phonetic_us',
      'pos_defs_json',
      ...(wordsCaps.hasDomainNotes ? ['domain_notes_json'] : []),
    ].join(', ');
    const cardsToPack: Parameters<typeof initAnkiCollectionSqlite>[1]['cards'] = [];
    for (const r of cardRows) {
      let word = r.word_id;
      let phUs = '';
      let defsHtml = '';
      let exHtml = '';
      const bId = parseBuiltinWordId(r.word_id);
      if (bId !== null && params.wordsDb) {
        const bw = await params.wordsDb.queryOne<{
          word: string;
          phonetic_us: string | null;
          pos_defs_json: string;
          domain_notes_json?: string | null;
        }>(`SELECT ${bwCols} FROM words WHERE id = ?;`, [bId]);
        if (bw) {
          word = bw.word;
          phUs = bw.phonetic_us ? `/${bw.phonetic_us}/` : '';
          const parsed = resolvePosDefsWithFallback(
            bw.pos_defs_json,
            wordsCaps.hasDomainNotes ? bw.domain_notes_json : null,
          ).posDefs;
          defsHtml = parsed.map((d) => `${d.pos ?? ''} ${d.zh ?? ''}`).join('<br>');
          const ex = await params.wordsDb.queryOne<{ en_text: string; zh_text: string | null }>(
            `SELECT en_text, zh_text FROM word_examples WHERE word_id = ? ORDER BY is_primary DESC LIMIT 1;`,
            [bId],
          );
          if (ex) {
            exHtml = `<p>${ex.en_text}<br><small>${ex.zh_text ?? ''}</small></p>`;
          }
        }
      } else if (r.word_id.startsWith('c:')) {
        const cw = await params.userDb.queryOne<{ word: string; pos_defs_json: string }>(
          `SELECT word, pos_defs_json FROM custom_words WHERE word_id = ?;`,
          [r.word_id],
        );
        if (cw) {
          word = cw.word;
          const parsed = JSON.parse(cw.pos_defs_json || '[]') as Array<{
            pos?: string;
            zh?: string;
          }>;
          defsHtml = parsed.map((d) => `${d.pos ?? ''} ${d.zh ?? ''}`).join('<br>');
        }
      }
      const frontHtml = `<h1>${word}</h1><div>${phUs}</div>${exHtml ? `<details><summary>提示例句</summary>${exHtml}</details>` : ''}`;
      const backHtml = `<div>${defsHtml}</div>${exHtml}`;
      const dueDays = r.due_at ? Math.max(0, Math.round((r.due_at / 1000 - nowSec) / 86400)) : 0;
      cardsToPack.push({
        wordId: r.word_id,
        word,
        frontHtml,
        backHtml,
        tags: 'mora',
        stability: r.stability,
        difficulty: r.difficulty,
        reps: r.reps,
        lapses: r.lapses,
        state: r.state,
        dueDays,
      });
    }

    const mainDbPath = path.join(tmpDir, 'collection.db');
    initAnkiCollectionSqlite(mainDbPath, { deckName, nowSec, cards: cardsToPack });
    const mainDbBytes = fs.readFileSync(mainDbPath);

    let archiveEntries: Array<{ name: string; data: Uint8Array }>;
    if (format === 'modern') {
      const stubDbPath = path.join(tmpDir, 'stub.db');
      initAnkiCollectionSqlite(stubDbPath, {
        deckName: 'Default',
        nowSec,
        cards: [
          {
            wordId: 'stub',
            word: 'Please update Anki',
            frontHtml: 'Please update to Anki 2.1.50+ to view this modern Mora deck.',
            backHtml: 'collection.anki21b',
            tags: 'stub',
            stability: 0,
            difficulty: 0,
            reps: 0,
            lapses: 0,
            state: 0,
            dueDays: 0,
          },
        ],
      });
      archiveEntries = [
        { name: 'collection.anki2', data: fs.readFileSync(stubDbPath) },
        { name: 'collection.anki21b', data: new Uint8Array(zlib.zstdCompressSync(mainDbBytes)) },
        { name: 'media', data: encodeEmptyProtobufMedia() },
      ];
    } else {
      archiveEntries = [
        { name: 'collection.anki2', data: mainDbBytes },
        { name: 'media', data: Buffer.from('{}', 'utf8') },
      ];
    }

    const zipBytes = createZipArchive(archiveEntries);
    fs.mkdirSync(path.dirname(path.resolve(params.outPath)), { recursive: true });
    fs.writeFileSync(params.outPath, zipBytes);

    return {
      ok: true as const,
      out_path: params.outPath,
      format,
      exported_cards: cardsToPack.length,
      bytes: zipBytes.byteLength,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function clamp(lo: number, hi: number, v: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export async function importAnkiApkg(params: {
  filePath: string;
  bookId?: string;
  preserveProgress?: boolean;
  userDb: NodeSqliteExecutor;
  userRepo: UserRepo;
  lemmaService: LemmaService;
  deviceId: DeviceId;
  syncCoordinator: SyncCoordinator;
}) {
  if (!fs.existsSync(params.filePath)) {
    throw new MoraBridgeError('NOT_FOUND', `.apkg file not found: ${params.filePath}`);
  }
  const zipBytes = fs.readFileSync(params.filePath);
  const files = readZipArchive(zipBytes);

  let sqliteBytes: Uint8Array | null = null;
  const anki21b = files.get('collection.anki21b');
  if (anki21b) {
    sqliteBytes = new Uint8Array(zlib.zstdDecompressSync(anki21b));
  } else {
    sqliteBytes = files.get('collection.anki21') ?? files.get('collection.anki2') ?? null;
  }
  if (!sqliteBytes) {
    throw new MoraBridgeError('INVALID_INPUT', 'No collection SQLite database found inside .apkg');
  }

  const tmpDir = makeTempWorkDir('mora-apkg-in-');
  const tmpDbPath = path.join(tmpDir, 'import.sqlite');
  fs.writeFileSync(tmpDbPath, sqliteBytes);

  try {
    // Open read-only; avoid COLLATE unicase ordering to dodge `no such collation sequence: unicase`
    const db = new DatabaseSync(tmpDbPath, { readOnly: true });
    const colRow = db.prepare(`SELECT crt FROM col LIMIT 1;`).get() as { crt?: number } | undefined;
    const crtSec = Number(colRow?.crt ?? Math.floor(Date.now() / 1000));

    const noteRows = db
      .prepare(
        `SELECT n.id AS nid, n.flds, n.sfld, c.type, c.due, c.ivl, c.factor, c.reps, c.lapses, c.data
         FROM notes n
         LEFT JOIN cards c ON c.nid = n.id
         ORDER BY n.id ASC;`,
      )
      .all() as Array<{
      nid: number;
      flds: string;
      sfld: string | null;
      type: number | null;
      due: number | null;
      ivl: number | null;
      factor: number | null;
      reps: number | null;
      lapses: number | null;
      data: string | null;
    }>;
    db.close();

    const nowMs = Date.now();
    const opId = generateUuidV7(nowMs);
    const bookId = params.bookId?.trim() || 'wb_anki_import';
    const preserve = params.preserveProgress ?? true;

    await params.userRepo.ensureDeviceRegistered();
    const { clock, nextSeq } = await params.userRepo.createClockAndSeq();
    const stmts: SqlStatement[] = [];
    const affectedEventIds: string[] = [];
    const affectedEntityIds: string[] = [];
    let importedCount = 0;

    // Ensure target wordbook
    const wbEv = params.userRepo.buildEventEnvelope({
      clock,
      seq: nextSeq(),
      type: 'wordbook.upserted',
      entityType: 'wordbook',
      entityId: bookId,
      eventTime: nowMs,
      origin: 'user',
      opId,
      payload: {
        id: bookId,
        name: 'Anki Import',
        category: 'anki_import',
        description: `Imported from ${path.basename(params.filePath)}`,
        source_type: 'custom',
        created_at: nowMs,
        updated_at: nowMs,
        deleted_at: null,
      },
    });
    affectedEventIds.push(wbEv.event_id);
    stmts.push(...params.userRepo.buildInsertSyncEventStmts(wbEv, nowMs));
    stmts.push({
      sql: `INSERT OR IGNORE INTO wordbooks (id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at)
            VALUES (?, 'Anki Import', 'anki_import', ?, 'custom', ?, ?, ?, NULL);`,
      params: [bookId, `Imported from ${path.basename(params.filePath)}`, wbEv.hlc, nowMs, nowMs],
    });

    const seenWords = new Set<GlobalWordId>();
    for (let idx = 0; idx < noteRows.length; idx++) {
      const r = noteRows[idx];
      if (!r) continue;
      const fields = r.flds.split('\x1f');
      const rawField0 = fields[0] ?? '';
      const h1Match = /<h1[^>]*>([^<]+)<\/h1>/i.exec(rawField0);
      const firstLine = rawField0.split(/<(?:br|div|details|p)\b|\r?\n/i)[0] ?? rawField0;
      const headCandidate = (h1Match?.[1] ?? firstLine).replace(/<[^>]+>/g, '').trim();
      const headRaw = headCandidate || (r.sfld ?? '').trim();
      if (!headRaw || headRaw.toLowerCase().includes('please update to anki')) continue;

      const resolved = await params.lemmaService.resolve(headRaw);
      const wordId = resolved.wordId;
      if (!wordId || seenWords.has(wordId)) continue;
      seenWords.add(wordId);

      if (!resolved.found) {
        const backClean = (fields[1] ?? '').replace(/<[^>]+>/g, ' ').trim() || headRaw;
        const posDefs = JSON.stringify([{ pos: 'n.', zh: backClean.slice(0, 200), is_key: true }]);
        const cwEv = params.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: 'custom_word.upserted',
          entityType: 'custom_word',
          entityId: wordId,
          eventTime: nowMs,
          origin: 'user',
          opId,
          payload: {
            word_id: wordId,
            word: headRaw,
            norm_lemma: resolved.normLemma,
            phonetic_us: null,
            phonetic_uk: null,
            syllable_display: null,
            pos_defs_json: posDefs,
            source_ref: `anki:${path.basename(params.filePath)}`,
            origin: 'user',
            license_tag: 'user-private',
            updated_at: nowMs,
            deleted_at: null,
          },
        });
        affectedEventIds.push(cwEv.event_id);
        affectedEntityIds.push(wordId);
        stmts.push(...params.userRepo.buildInsertSyncEventStmts(cwEv, nowMs));
        stmts.push({
          sql: `INSERT OR IGNORE INTO custom_words (
            word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
            pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
          ) VALUES (?,?,?,NULL,NULL,NULL,?,?, 'user', 'user-private', ?,?,NULL);`,
          params: [
            wordId,
            headRaw,
            resolved.normLemma,
            posDefs,
            `anki:${path.basename(params.filePath)}`,
            cwEv.hlc,
            nowMs,
          ],
        });
      }

      const itemEv = params.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'wordbook.item_added',
        entityType: 'wordbook',
        entityId: `${bookId}::${wordId}`,
        eventTime: nowMs,
        origin: 'user',
        opId,
        payload: {
          book_id: bookId,
          word_id: wordId,
          ord: idx + 1,
          added_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        },
      });
      affectedEventIds.push(itemEv.event_id);
      stmts.push(...params.userRepo.buildInsertSyncEventStmts(itemEv, nowMs));
      stmts.push({
        sql: `INSERT OR IGNORE INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
              VALUES (?,?,?,?,?,?,NULL);`,
        params: [bookId, wordId, idx + 1, nowMs, itemEv.hlc, nowMs],
      });

      if (preserve) {
        let stability = 0;
        let difficulty = 0;
        let cardData: { s?: number; d?: number } = {};
        if (r.data) {
          try {
            cardData = JSON.parse(r.data) as { s?: number; d?: number };
          } catch {
            cardData = {};
          }
        }
        const ivl = r.ivl ?? 0;
        const factor = r.factor ?? 2500;
        if (typeof cardData.s === 'number' && typeof cardData.d === 'number') {
          stability = clamp(0.4, 36_500, cardData.s);
          difficulty = clamp(1, 10, cardData.d);
        } else {
          stability = clamp(0.4, 36_500, ivl > 0 ? ivl : 1);
          difficulty = clamp(1, 10, 11 - (factor - 1300) / 150);
        }

        const state: CardState =
          r.type === 2 ? CARD_STATE.Review : r.type === 1 ? CARD_STATE.Learning : CARD_STATE.New;
        const dueAt =
          state === CARD_STATE.Review && r.due !== null ? (crtSec + r.due * 86400) * 1000 : nowMs;
        const reps = r.reps ?? 0;
        const lapses = r.lapses ?? 0;

        const impEv = params.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: 'card.imported',
          entityType: 'card',
          entityId: wordId,
          eventTime: nowMs,
          origin: 'user',
          opId,
          payload: {
            state,
            stability,
            difficulty,
            reps,
            lapses,
            due_at: dueAt,
            last_review_at: reps > 0 ? nowMs : null,
            source: 'anki' as const,
          },
        });
        affectedEventIds.push(impEv.event_id);
        affectedEntityIds.push(wordId);
        stmts.push(...params.userRepo.buildInsertSyncEventStmts(impEv, nowMs));
        stmts.push({
          sql: `INSERT INTO fsrs_cards (
            word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
            is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
            last_hlc, last_event_id, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,0,0,0,NULL,NULL,?,?,?)
          ON CONFLICT(word_id) DO NOTHING;`,
          params: [
            wordId,
            state,
            dueAt,
            stability,
            difficulty,
            reps,
            lapses,
            reps > 0 ? nowMs : null,
            impEv.hlc,
            impEv.event_id,
            nowMs,
          ],
        });
      }

      importedCount += 1;
    }

    if (stmts.length > 0) {
      stmts.push(
        params.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_import_anki',
          deviceId: params.deviceId,
          reason: `Import Anki .apkg (${path.basename(params.filePath)})`,
          summary: `Imported ${importedCount} cards into ${bookId}`,
          beforeSnapshot: { kind: 'anki_import', book_id: bookId },
          afterSnapshot: { kind: 'anki_import', imported_count: importedCount },
          affectedEventIds,
          affectedEntityIds: [...new Set(affectedEntityIds)],
          createdAt: nowMs,
        }),
      );
      await params.userDb.atomicBatch(stmts);
      params.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      op_id: opId,
      book_id: bookId,
      imported_count: importedCount,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
