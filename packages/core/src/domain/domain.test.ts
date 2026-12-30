import { describe, expect, it } from 'vitest';
import {
  type KnownWordLookup,
  makeBuiltinWordId,
  makeCustomWordId,
  normalizeLemma,
  parseBuiltinWordId,
  parseCustomWordId,
  parseWordListInput,
  resolveWordLemma,
  resolveWordMeaningFallback,
  splitDualWordNotes,
} from './index.ts';

describe('domain word IDs & multi-word phrase compatibility', () => {
  it('parses builtin/custom IDs and handles multi-word phrases deterministically', () => {
    expect(parseBuiltinWordId('b:1517')).toBe(1517);
    expect(parseBuiltinWordId('c:abcdef012345')).toBeNull();
    expect(parseCustomWordId('c:abcdef012345')).toBe('abcdef012345');
    expect(parseCustomWordId('b:1517')).toBeNull();
    expect(parseCustomWordId('c:BAD')).toBeNull();

    expect(normalizeLemma('  Break   Down  ')).toBe('break down');
    const id1 = makeCustomWordId('Break Down');
    const id2 = makeCustomWordId('break   down');
    expect(id1).toBe(id2);
    expect(parseCustomWordId(id1)).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('dual word notes & domain_notes_json meaning fallback', () => {
  it('keeps userNote and agentNotes isolated without swallowing either side', () => {
    const split = splitDualWordNotes([
      { id: 'n-agent-1', contentMd: 'agent tip 1', origin: 'agent', updatedAt: 300 },
      { id: 'n-user-1', contentMd: 'my personal note', origin: 'user', updatedAt: 100 },
      { id: 'n-ai-1', contentMd: 'ai tip 2', origin: 'ai', updatedAt: 200 },
    ]);
    expect(split.userNote?.id).toBe('n-user-1');
    expect(split.agentNotes.map((n) => n.id)).toEqual(['n-agent-1', 'n-ai-1']);
  });

  it('falls back to domain_notes_json when pos_defs_json is empty (e.g. internet/online)', () => {
    expect(
      resolveWordMeaningFallback(
        '[]',
        JSON.stringify([{ domain: '计', note: '因特网，互联网' }]),
        'internet',
      ),
    ).toBe('[计] 因特网，互联网');
    expect(
      resolveWordMeaningFallback(
        JSON.stringify([{ pos: 'n.', def: '押金；沉淀物' }]),
        JSON.stringify(['ignored']),
        'deposit',
      ),
    ).toBe('n. 押金；沉淀物');
    expect(resolveWordMeaningFallback('[]', '[]', 'fallback')).toBe('fallback');
    expect(resolveWordMeaningFallback('[bad-json', '{"经":"拨款"}', 'grants')).toBe('[经] 拨款');
  });
});

describe('3-tier lemmatization & word list import parser', () => {
  const exactMap = new Map([
    ['go', { wordId: makeBuiltinWordId(1), word: 'go', numericId: 1 }],
    ['study', { wordId: makeBuiltinWordId(2), word: 'study', numericId: 2 }],
    ['run', { wordId: makeBuiltinWordId(3), word: 'run', numericId: 3 }],
    ['break down', { wordId: makeBuiltinWordId(4), word: 'break down', numericId: 4 }],
    ['abandon', { wordId: makeBuiltinWordId(5), word: 'abandon', numericId: 5 }],
    ['customword', { wordId: makeCustomWordId('customword'), word: 'customword' }],
  ]);
  const exchangeMap = new Map([
    ['betterment', { wordId: makeBuiltinWordId(10), word: 'better', numericId: 10 }],
  ]);
  const lookup: KnownWordLookup = {
    getExact: (norm) => exactMap.get(norm) ?? null,
    getByExchange: (norm) => exchangeMap.get(norm) ?? null,
  };

  it('resolves exact, exchange, irregular, rule-based stems, phrases, and custom fallback', () => {
    expect(resolveWordLemma('Abandon', lookup)).toMatchObject({
      found: true,
      matchMode: 'exact',
      source: 'builtin',
      wordId: 'b:5',
    });
    expect(resolveWordLemma('went', lookup)).toMatchObject({
      found: true,
      matchMode: 'irregular',
      source: 'builtin',
      wordId: 'b:1',
    });
    expect(resolveWordLemma('betterment', lookup)).toMatchObject({
      found: true,
      matchMode: 'exchange_lemma',
      source: 'builtin',
      wordId: 'b:10',
    });
    expect(resolveWordLemma('studies', lookup)).toMatchObject({
      found: true,
      matchMode: 'rule_lemma',
      source: 'builtin',
      wordId: 'b:2',
    });
    expect(resolveWordLemma('running', lookup)).toMatchObject({
      found: true,
      matchMode: 'rule_lemma',
      source: 'builtin',
      wordId: 'b:3',
    });
    expect(resolveWordLemma('  Break   Down ', lookup)).toMatchObject({
      found: true,
      matchMode: 'exact',
      entryType: 'phrase',
      wordId: 'b:4',
    });
    expect(resolveWordLemma('customword', lookup)).toMatchObject({
      found: true,
      matchMode: 'custom',
      source: 'custom',
    });
    expect(resolveWordLemma('quantum leap', lookup)).toMatchObject({
      found: false,
      matchMode: 'none',
      source: null,
      entryType: 'phrase',
      wordId: makeCustomWordId('quantum leap'),
    });
  });

  it('parses plain text, CSV, and TSV lists into matched, custom, duplicates, and invalid lines', () => {
    const plainRes = parseWordListInput(
      [
        '# comment',
        'abandon',
        'went',
        'going',
        'run',
        'running',
        'break down - 出故障',
        'serendipity 意外发现珍奇事物的运气',
        '12345!!!',
      ].join('\n'),
      lookup,
    );
    expect(plainRes.matchedBuiltin.map((i) => i.wordId)).toEqual(['b:5', 'b:1', 'b:3', 'b:4']);
    expect(plainRes.duplicates.map((d) => d.rawWord)).toEqual(['running']);
    expect(plainRes.customToCreate.some((c) => c.word === 'going')).toBe(true);
    expect(plainRes.customToCreate.find((c) => c.word === 'serendipity')?.meaning).toBe(
      '意外发现珍奇事物的运气',
    );
    expect(plainRes.invalidLines).toHaveLength(1);
    expect(plainRes.total).toBe(8);

    const csvRes = parseWordListInput(
      'word,meaning\n"abandon","v. 放弃"\n"take off","起飞"\n',
      lookup,
    );
    expect(csvRes.matchedBuiltin).toHaveLength(1);
    expect(csvRes.matchedBuiltin[0]?.customMeaning).toBe('v. 放弃');
    expect(csvRes.customToCreate).toHaveLength(1);
    expect(csvRes.customToCreate[0]).toMatchObject({
      word: 'take off',
      entryType: 'phrase',
      meaning: '起飞',
    });

    const tsvRes = parseWordListInput('单词\t释义\nstudies\t学习\nfoo bar\t示例短语\n', lookup);
    expect(tsvRes.matchedBuiltin[0]).toMatchObject({ wordId: 'b:2', matchMode: 'rule_lemma' });
    expect(tsvRes.customToCreate[0]).toMatchObject({ word: 'foo bar', meaning: '示例短语' });
  });
});
