import { describe, expect, it } from 'vitest';
import { parseArticleInline, parseArticleMarkdown } from './parser.ts';
import { buildWeakWordsArticlePrompt, validateImportedArticleMarkdown } from './prompt.ts';

describe('article markdown & mora-quiz parser', () => {
  it('parses mora://w/ links while ignoring inline code and escaped brackets', () => {
    const segs = parseArticleInline(
      'Check [deposit](mora://w/b:1517), `[deposit](mora://w/b:1517)`, \\[deposit](mora://w/b:1517), and **key** [custom](mora://w/c:abcdef012345).',
    );
    const words = segs.filter((s) => s.kind === 'word');
    expect(words).toHaveLength(2);
    expect(words[0]).toMatchObject({ text: 'deposit', wordId: 'b:1517' });
    expect(words[1]).toMatchObject({ text: 'custom', wordId: 'c:abcdef012345' });

    const codeSegs = segs.filter((s) => s.kind === 'code');
    expect(codeSegs).toHaveLength(1);
    expect(codeSegs[0]?.text).toBe('[deposit](mora://w/b:1517)');

    const boldSegs = segs.filter((s) => s.kind === 'bold');
    expect(boldSegs).toHaveLength(1);
    expect(boldSegs[0]?.text).toBe('key');
  });

  it('parses headings, lists, blockquotes, ordinary code blocks, and mora-quiz blocks', () => {
    const md = [
      '# Quiet Geology',
      '',
      'Each morning leaves a [deposit](mora://w/b:1517) in memory.',
      '',
      '> Stay [composed](mora://w/b:1105) when overloaded.',
      '',
      '- Notice [subtle](mora://w/b:2088) cues',
      '- Review daily',
      '',
      '```json',
      '{"raw": "[ignore](mora://w/b:9999)"}',
      '```',
      '',
      '```mora-quiz',
      JSON.stringify([
        {
          stem: 'Rivers gradually ____ silt along the valley floor.',
          options: ['[deposit](mora://w/b:1517)', 'deport', 'dispose', 'impose'],
          answer_index: 0,
          explanation_md: '[deposit](mora://w/b:1517) means to lay down gradually.',
        },
      ]),
      '```',
    ].join('\n');

    const doc = parseArticleMarkdown(md);
    expect(doc.quizCount).toBe(1);
    expect(doc.annotatedWordIds).toEqual(['b:1517', 'b:1105', 'b:2088']);
    expect(doc.annotatedWordIds).not.toContain('b:9999');

    expect(doc.blocks.map((b) => b.kind)).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'list',
      'code',
      'quiz',
    ]);

    const quizBlock = doc.blocks.find((b) => b.kind === 'quiz');
    expect(quizBlock?.kind).toBe('quiz');
    if (quizBlock?.kind === 'quiz') {
      expect(quizBlock.items).toHaveLength(1);
      expect(quizBlock.items[0]?.answerIndex).toBe(0);
      expect(quizBlock.items[0]?.options[0]?.label).toBe('A');
      expect(quizBlock.items[0]?.options[0]?.segments[0]).toMatchObject({
        kind: 'word',
        wordId: 'b:1517',
      });
    }
  });

  it('degrades malformed mora-quiz JSON gracefully without throwing', () => {
    const md = 'Intro\n\n```mora-quiz\n{not valid json\n```\n';
    const doc = parseArticleMarkdown(md);
    expect(doc.quizCount).toBe(0);
    expect(doc.blocks.some((b) => b.kind === 'code')).toBe(true);
  });

  it('builds a mora-quiz prompt and validates imported consolidation markdown', () => {
    const prompt = buildWeakWordsArticlePrompt(
      [
        { wordId: 'b:1517', word: 'deposit', meaning: '沉淀；押金', lapses: 4 },
        { wordId: 'c:abcdef012345', word: 'break down', meaning: '出故障' },
      ],
      { level: 'kaoyan', articleType: 'story', quizCount: 2 },
    );
    expect(prompt).toContain('mora://w/b:1517');
    expect(prompt).toContain('mora://w/c:abcdef012345');
    expect(prompt).toContain('```mora-quiz');

    const goodMd = [
      '# Valley Notes',
      '',
      'Heavy rain leaves a [deposit](mora://w/b:1517) when engines [break down](mora://w/c:abcdef012345).',
      '',
      '```mora-quiz',
      JSON.stringify([
        {
          stem: 'The bus ____ on the mountain road.',
          options: ['[break down](mora://w/c:abcdef012345)', 'went up', 'ran out', 'came by'],
          answer_index: 0,
          explanation_md: 'Fixed phrase.',
        },
      ]),
      '```',
    ].join('\n');

    const ok = validateImportedArticleMarkdown(goodMd);
    expect(ok.valid).toBe(true);
    expect(ok.errors).toHaveLength(0);
    expect(ok.stats.quizCount).toBe(1);
    expect(ok.stats.annotatedWordCount).toBe(2);

    const badQuiz = validateImportedArticleMarkdown('Title\n\n```mora-quiz\n{oops\n```');
    expect(badQuiz.valid).toBe(false);
    expect(badQuiz.errors.length).toBeGreaterThan(0);

    const unclosed = validateImportedArticleMarkdown('# Title\n\n```mora-quiz\n[]');
    expect(unclosed.valid).toBe(false);
  });
});
