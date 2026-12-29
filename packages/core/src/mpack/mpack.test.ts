import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { crc32 as nodeCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  assertValidMpackSlice,
  computeMpackTargetHash,
  crc32,
  encodeMpackFooter,
  encodeMpackHeader,
  formatDesktopLocalAudioMpackUrl,
  formatMpackAndroidUri,
  isValidMpackPackId,
  MPACK_FLAG_FOOTER_INDEX,
  MPACK_FLAG_OGG_OPUS,
  MPACK_HEADER_SIZE,
  MpackFormatError,
  parseLocalAudioMpackPath,
  parseMpackAndroidUri,
  parseMpackHeader,
  verifyMpackBuffer,
} from './index.ts';

describe('@mora/core/mpack binary contract (C13)', () => {
  it('matches Node zlib IEEE CRC-32 across test vectors', () => {
    const vectors = ['', '123456789', 'MPK1', 'word:6109:us', 'OggS\x00\x02hello-mora'];
    const enc = new TextEncoder();
    for (const v of vectors) {
      const bytes = enc.encode(v);
      expect(crc32(bytes)).toBe(nodeCrc32(bytes) >>> 0);
    }
    // Standard CRC-32 check value for ASCII "123456789"
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
  });

  it('round-trips a full MPK1 pack buffer (64B header + Ogg payloads + 20B footer index)', () => {
    const clip1 = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x11, 0x22]);
    const clip2 = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0xaa, 0xbb, 0xcc, 0xdd]);
    const payloadSize = clip1.byteLength + clip2.byteLength;

    const entries = [
      {
        offset: MPACK_HEADER_SIZE,
        length: clip1.byteLength,
        crc32: crc32(clip1),
        targetHash: computeMpackTargetHash('word', 1393, 'us'),
      },
      {
        offset: MPACK_HEADER_SIZE + clip1.byteLength,
        length: clip2.byteLength,
        crc32: crc32(clip2),
        targetHash: computeMpackTargetHash('example', 1393, 'us'),
      },
    ];
    const footer = encodeMpackFooter(entries);
    const headerBytes = encodeMpackHeader({
      packId: 'ky-cet6-v1',
      entryCount: entries.length,
      payloadSize,
      flags: MPACK_FLAG_OGG_OPUS | MPACK_FLAG_FOOTER_INDEX,
      indexCrc32: footer.indexCrc32,
    });

    const fullPack = new Uint8Array(MPACK_HEADER_SIZE + payloadSize + footer.bytes.byteLength);
    fullPack.set(headerBytes, 0);
    fullPack.set(clip1, MPACK_HEADER_SIZE);
    fullPack.set(clip2, MPACK_HEADER_SIZE + clip1.byteLength);
    fullPack.set(footer.bytes, MPACK_HEADER_SIZE + payloadSize);

    const verified = verifyMpackBuffer(fullPack, 'ky-cet6-v1');
    expect(verified.header.packId).toBe('ky-cet6-v1');
    expect(verified.header.entryCount).toBe(2);
    expect(verified.header.payloadOffset).toBe(64);
    expect(verified.header.payloadSize).toBe(payloadSize);
    expect(verified.entries).toEqual(entries);

    // Tamper 1 payload byte -> must fail entry CRC check
    const tampered = new Uint8Array(fullPack);
    tampered[MPACK_HEADER_SIZE + 4] = (tampered[MPACK_HEADER_SIZE + 4] ?? 0) ^ 0xff;
    expect(() => verifyMpackBuffer(tampered, 'ky-cet6-v1')).toThrow(MpackFormatError);

    // Tamper 1 header byte -> must fail header CRC check
    const badHeader = new Uint8Array(fullPack);
    badHeader[12] = (badHeader[12] ?? 0) ^ 0x01;
    expect(() => parseMpackHeader(badHeader)).toThrowError(/CRC32 mismatch/);

    // Mismatched expectedPackId -> rejected
    expect(() => parseMpackHeader(fullPack, { expectedPackId: 'other-pack' })).toThrowError(
      /pack_id mismatch/,
    );
  });

  it('enforces pack_id regex, overflow-safe slice bounds, and strict URI parsing', () => {
    expect(isValidMpackPackId('ky-cet6-v1')).toBe(true);
    expect(isValidMpackPackId('ky_cet6_proto_01')).toBe(true);
    expect(isValidMpackPackId('too-long-pack-id-17')).toBe(false);
    expect(isValidMpackPackId('../escape')).toBe(false);
    expect(isValidMpackPackId('UpperCase')).toBe(false);
    expect(isValidMpackPackId('')).toBe(false);

    const hdrBytes = encodeMpackHeader({
      packId: 'ky-cet6-v1',
      entryCount: 1,
      payloadSize: 1000,
    });
    const header = parseMpackHeader(hdrBytes);
    expect(() => assertValidMpackSlice(header, 64, 1000)).not.toThrow();
    expect(() => assertValidMpackSlice(header, 63, 10)).toThrow(MpackFormatError);
    expect(() => assertValidMpackSlice(header, 64, 0)).toThrow(MpackFormatError);
    expect(() => assertValidMpackSlice(header, 1000, 65)).toThrow(MpackFormatError);
    expect(() => assertValidMpackSlice(header, Number.MAX_SAFE_INTEGER, 10)).toThrow(
      MpackFormatError,
    );

    const androidUri = formatMpackAndroidUri('ky-cet6-v1', 64, 4096);
    expect(androidUri).toBe('mpack://ky-cet6-v1/64/4096');
    expect(parseMpackAndroidUri(androidUri)).toEqual({
      packId: 'ky-cet6-v1',
      offset: 64,
      length: 4096,
    });
    expect(() => parseMpackAndroidUri('mpack://ky-cet6-v1/64/4096?foo=1')).toThrow(
      MpackFormatError,
    );
    expect(() => parseMpackAndroidUri('mpack://../64/4096')).toThrow(MpackFormatError);

    const desktopUrl = formatDesktopLocalAudioMpackUrl('ky-cet6-v1', 64, 4096);
    expect(desktopUrl).toBe('http://localaudio.localhost/mpack/ky-cet6-v1/64/4096');
    expect(parseLocalAudioMpackPath('/mpack/ky-cet6-v1/64/4096')).toEqual({
      packId: 'ky-cet6-v1',
      offset: 64,
      length: 4096,
    });
    expect(() => parseLocalAudioMpackPath('/mpack/../64/4096')).toThrow(MpackFormatError);
  });

  it('cross-verifies the Python-built D:\\MoraData ky-cet6-proto.mpack & words.db audio_entries when present', () => {
    const mpackPath = 'D:\\MoraData\\audio\\packs\\ky-cet6-proto.mpack';
    const dbPath = 'D:\\MoraData\\words.db';
    if (!existsSync(mpackPath) || !existsSync(dbPath)) {
      return;
    }

    const buf = new Uint8Array(readFileSync(mpackPath));
    const verified = verifyMpackBuffer(buf, 'ky-cet6-proto');
    expect(verified.header.entryCount).toBe(300);
    expect(verified.entries).toHaveLength(300);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          'SELECT target_type, target_id, accent, pack_id, offset, length FROM audio_entries WHERE pack_id = ? ORDER BY offset ASC;',
        )
        .all('ky-cet6-proto') as Array<{
        target_type: 'word' | 'example';
        target_id: number;
        accent: 'us' | 'uk';
        pack_id: string;
        offset: number;
        length: number;
      }>;

      if (rows.length === 0) {
        // Prototype rows are intentionally superseded once full ky-cet6-v1 is indexed into words.db
        const prodCount = db
          .prepare('SELECT COUNT(*) AS cnt FROM audio_entries WHERE pack_id = ?;')
          .get('ky-cet6-v1') as { cnt: number };
        expect(prodCount.cnt).toBeGreaterThanOrEqual(25000);
        return;
      }

      expect(rows).toHaveLength(300);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const foot = verified.entries[i];
        expect(row).toBeDefined();
        expect(foot).toBeDefined();
        if (!row || !foot) continue;
        expect(foot.offset).toBe(row.offset);
        expect(foot.length).toBe(row.length);
        expect(foot.targetHash).toBe(
          computeMpackTargetHash(row.target_type, row.target_id, row.accent),
        );
        // Verify OggS magic at exact offset
        expect(String.fromCharCode(...buf.subarray(row.offset, row.offset + 4))).toBe('OggS');
      }
    } finally {
      db.close();
    }
  });

  it('cross-verifies the full D:\\MoraData ky-cet6-v1.mpack & words.db audio_entries when present', () => {
    const mpackPath = 'D:\\MoraData\\audio\\packs\\ky-cet6-v1.mpack';
    const dbPath = 'D:\\MoraData\\words.db';
    if (!existsSync(mpackPath) || !existsSync(dbPath)) {
      return;
    }

    const buf = new Uint8Array(readFileSync(mpackPath));
    const header = parseMpackHeader(buf, { expectedPackId: 'ky-cet6-v1' });
    expect(header.entryCount).toBeGreaterThanOrEqual(25000);
    const footerStart = header.payloadOffset + header.payloadSize;
    const footerBytes = buf.subarray(footerStart);
    expect(footerBytes.byteLength).toBe(header.entryCount * 20);
    expect(crc32(footerBytes)).toBe(header.indexCrc32);

    const view = new DataView(footerBytes.buffer, footerBytes.byteOffset, footerBytes.byteLength);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          'SELECT target_type, target_id, accent, pack_id, offset, length FROM audio_entries WHERE pack_id = ? ORDER BY offset ASC;',
        )
        .all('ky-cet6-v1') as Array<{
        target_type: 'word' | 'example';
        target_id: number;
        accent: 'us' | 'uk';
        pack_id: string;
        offset: number;
        length: number;
      }>;

      expect(rows).toHaveLength(header.entryCount);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        const base = i * 20;
        const footOffset = Number(view.getBigUint64(base, true));
        const footLength = view.getUint32(base + 8, true);
        const footCrc = view.getUint32(base + 12, true);
        const footHash = view.getUint32(base + 16, true);

        expect(footOffset).toBe(row.offset);
        expect(footLength).toBe(row.length);
        expect(footHash).toBe(computeMpackTargetHash(row.target_type, row.target_id, row.accent));
        expect(String.fromCharCode(...buf.subarray(row.offset, row.offset + 4))).toBe('OggS');

        // Spot-check full IEEE CRC-32 across first, last, and every 500th clip to keep test fast
        if (i === 0 || i === rows.length - 1 || i % 500 === 0) {
          expect(crc32(buf.subarray(row.offset, row.offset + row.length))).toBe(footCrc);
        }
      }
    } finally {
      db.close();
    }
  });
});
