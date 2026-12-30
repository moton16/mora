import { describe, expect, it } from 'vitest';
import {
  ByodDictError,
  createMoraDictLookup,
  inspectMdxHeader,
  parseDslDictionary,
  parseMoraDictJson,
  parseStarDictBundle,
} from './index.ts';

function buildUtf16LeBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return bytes;
}

function buildSyntheticMdx(xmlHeader: string): Uint8Array {
  const xmlBytes = buildUtf16LeBytes(xmlHeader);
  const out = new Uint8Array(4 + xmlBytes.byteLength + 4 + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, xmlBytes.byteLength, false);
  out.set(xmlBytes, 4);
  // Adler32 placeholder + minimal trailing bytes
  view.setUint32(4 + xmlBytes.byteLength, 0x01020304, false);
  return out;
}

function buildStarDictFixture(offsetBits: 32 | 64) {
  const enc = new TextEncoder();
  const def1 = enc.encode('n. test meaning');
  const def2 = enc.encode('v. break into parts');
  const dict = new Uint8Array(def1.byteLength + def2.byteLength);
  dict.set(def1, 0);
  dict.set(def2, def1.byteLength);

  const w1 = enc.encode('alpha\0');
  const w2 = enc.encode('break down\0');
  const offsetLen = offsetBits === 64 ? 8 : 4;
  const idx = new Uint8Array(w1.byteLength + offsetLen + 4 + w2.byteLength + offsetLen + 4);
  const view = new DataView(idx.buffer);

  let pos = 0;
  idx.set(w1, pos);
  pos += w1.byteLength;
  if (offsetBits === 64) {
    view.setUint32(pos, 0, false);
    view.setUint32(pos + 4, 0, false);
  } else {
    view.setUint32(pos, 0, false);
  }
  pos += offsetLen;
  view.setUint32(pos, def1.byteLength, false);
  pos += 4;

  idx.set(w2, pos);
  pos += w2.byteLength;
  if (offsetBits === 64) {
    view.setUint32(pos, 0, false);
    view.setUint32(pos + 4, def1.byteLength, false);
  } else {
    view.setUint32(pos, def1.byteLength, false);
  }
  pos += offsetLen;
  view.setUint32(pos, def2.byteLength, false);

  const ifo = [
    "StarDict's dict ifo file",
    'version=2.4.2',
    'bookname=Test Open Dict',
    'wordcount=2',
    `idxfilesize=${idx.byteLength}`,
    `idxoffsetbits=${offsetBits}`,
    'sametypesequence=m',
  ].join('\n');

  return { ifo, idx, dict };
}

describe('@mora/core/dict clean-room BYOD parsers', () => {
  it('validates and queries .mora-dict.json v1 packs', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      id: 'my-open-dict',
      name: 'My Open Dict',
      source: 'user-notes',
      license: 'CC BY 4.0',
      entries: [
        {
          word: 'Break Down',
          entryType: 'phrase',
          defs: [{ pos: 'phr.v.', def: '出故障；分解' }],
        },
      ],
    });
    const pack = parseMoraDictJson(raw);
    const lookup = createMoraDictLookup(pack);
    expect(lookup.size).toBe(1);
    expect(lookup.lookup('  break   down ')?.defs[0]?.def).toBe('出故障；分解');
    expect(lookup.lookup('missing')).toBeNull();
    expect(() => parseMoraDictJson('{bad')).toThrow(ByodDictError);
  });

  it('parses uncompressed StarDict 32-bit and 64-bit bundles and rejects gzip .dict.dz', () => {
    for (const bits of [32, 64] as const) {
      const fx = buildStarDictFixture(bits);
      const bundle = parseStarDictBundle(fx.ifo, fx.idx, fx.dict);
      expect(bundle.size).toBe(2);
      expect(bundle.lookup('ALPHA')?.rawText).toBe('n. test meaning');
      expect(bundle.lookup('break down')?.rawText).toBe('v. break into parts');
      expect(bundle.lookup('nope')).toBeNull();
    }

    const fx = buildStarDictFixture(32);
    const fakeGz = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    try {
      parseStarDictBundle(fx.ifo, fx.idx, fakeGz);
      expect.unreachable('should reject gzipped dict');
    } catch (err) {
      expect(err).toBeInstanceOf(ByodDictError);
      expect((err as ByodDictError).code).toBe('COMPRESSED_UNSUPPORTED');
    }
  });

  it('parses plain-text ABBYY Lingvo .dsl dictionaries with tag stripping and escapes', () => {
    const dsl = [
      '#NAME "Open Learner DSL"',
      '#INDEX_LANGUAGE "English"',
      '#CONTENTS_LANGUAGE "Chinese"',
      '',
      'abandon',
      '\t[m1][p]v.[/p] [trn]放弃；遗弃 \\[note\\][/trn][/m]',
      '',
      'carry out',
      '  [m1][b]执行[/b][/m]',
    ].join('\n');

    const parsed = parseDslDictionary(dsl);
    expect(parsed.name).toBe('Open Learner DSL');
    expect(parsed.size).toBe(2);
    expect(parsed.lookup('ABANDON')?.plainText).toBe('v. 放弃；遗弃 [note]');
    expect(parsed.lookup('carry out')?.plainText).toBe('执行');
  });

  it('identifies unencrypted MDict headers and rejects encrypted/DRM headers cleanly', () => {
    const plainMdx = buildSyntheticMdx(
      '<Dictionary GeneratedByEngineVersion="2.0" Encrypted="No" Title="Open Test" Encoding="UTF-8" Format="Html" />',
    );
    const okRes = inspectMdxHeader(plainMdx);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.header.title).toBe('Open Test');
      expect(okRes.header.encrypted).toBe(false);
    }

    const drmMdx = buildSyntheticMdx(
      '<Dictionary GeneratedByEngineVersion="2.0" Encrypted="2" Title="Locked Commercial" />',
    );
    const encRes = inspectMdxHeader(drmMdx);
    expect(encRes.ok).toBe(false);
    if (!encRes.ok) {
      expect(encRes.code).toBe('ENCRYPTED_UNSUPPORTED');
    }

    const bad = inspectMdxHeader(new Uint8Array([0, 0, 0, 4, 1, 2, 3, 4]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe('INVALID_FORMAT');
    }
  });
});
