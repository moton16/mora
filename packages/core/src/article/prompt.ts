import { type GlobalWordId, isGlobalWordId } from '../domain/wordId.ts';
import { parseArticleMarkdown } from './parser.ts';

export interface WeakWordPromptEntry {
  wordId: GlobalWordId;
  word: string;
  meaning: string;
  phonetic?: string;
  lapses?: number;
}

export interface WeakWordsPromptOptions {
  level?: 'cet4' | 'cet6' | 'kaoyan' | 'ielts' | 'general';
  articleType?: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  targetWordCount?: number;
  quizCount?: number;
  lengthWords?: number;
  topic?: string;
}

const LEVEL_LABELS: Readonly<Record<NonNullable<WeakWordsPromptOptions['level']>, string>> = {
  cet4: '大学英语四级（CET-4）',
  cet6: '大学英语六级（CET-6）',
  kaoyan: '考研英语',
  ielts: '雅思阅读（IELTS）',
  general: '通用进阶英语',
};

const ARTICLE_TYPE_LABELS: Readonly<
  Record<NonNullable<WeakWordsPromptOptions['articleType']>, string>
> = {
  story: '连贯短文故事',
  dialogue: '自然情景对话',
  confusion_guide: '易混词对比辨析短文',
  quiz: '语境填空测验短文',
};

/**
 * Generates a ready-to-copy prompt for any AI assistant to author a Mora consolidation
 * article strictly following `[word](mora://w/<word_id>)` and ```` ```mora-quiz ```` formatting.
 */
export function buildWeakWordsArticlePrompt(
  words: readonly WeakWordPromptEntry[],
  options: WeakWordsPromptOptions = {},
): string {
  const maxWords = Math.max(1, Math.min(30, options.targetWordCount ?? 12));
  const seen = new Set<GlobalWordId>();
  const selected: WeakWordPromptEntry[] = [];
  for (const w of words) {
    if (!isGlobalWordId(w.wordId) || seen.has(w.wordId)) continue;
    seen.add(w.wordId);
    selected.push(w);
    if (selected.length >= maxWords) break;
  }

  const levelLabel = LEVEL_LABELS[options.level ?? 'general'];
  const typeLabel = ARTICLE_TYPE_LABELS[options.articleType ?? 'story'];
  const quizCount = Math.max(
    1,
    Math.min(10, options.quizCount ?? Math.min(4, Math.max(2, selected.length))),
  );
  const lengthWords = Math.max(120, Math.min(600, options.lengthWords ?? 240));
  const topicLine = options.topic?.trim()
    ? `主题方向：${options.topic.trim()}`
    : '主题方向：贴近日常学习、工作或科普阅读的自然场景';

  const wordLines =
    selected.length > 0
      ? selected.map((w, idx) => {
          const meta: string[] = [];
          if (w.phonetic) meta.push(w.phonetic);
          if (typeof w.lapses === 'number' && w.lapses > 0) meta.push(`易忘 ${w.lapses} 次`);
          const suffix = meta.length > 0 ? `（${meta.join('，')}）` : '';
          return `${idx + 1}. ${w.word}${suffix} — ${w.meaning} — 链接格式: \`[${w.word}](mora://w/${w.wordId})\``;
        })
      : ['（请替换为你的目标词表，每行包含单词、中文释义与 word_id）'];

  const sampleWord = selected[0]?.word ?? 'deposit';
  const sampleId = selected[0]?.wordId ?? 'b:1517';

  return [
    '请为我撰写一篇可直接导入 Mora（词拍）阅读器的英语巩固短文，严格只输出纯 Markdown 正文，不要在最外层包裹多余解释或代码块。',
    '',
    '## 写作要求',
    `- 难度水平：${levelLabel}`,
    `- 文章体裁：${typeLabel}`,
    `- ${topicLine}`,
    `- 篇幅要求：英文正文约 ${lengthWords} 词，自然覆盖全部目标词，语境地道不生硬`,
    `- 随文测验：文末附带 ${quizCount} 道四选一语境填空题`,
    '',
    '## 目标词表（必须全部覆盖并保留精确 ID）',
    ...wordLines,
    '',
    '## 必须遵守的 Markdown 格式契约',
    '1. 首行使用 `# 英文标题`（可附简洁副标题或一句中文引言）。',
    `2. 正文中每次出现目标词（含变形词形）时，必须使用 \`[文中的实际词形](mora://w/<精确word_id>)\` 标注，例如 \`[${sampleWord}](mora://w/${sampleId})\`。`,
    '3. 请勿改写 `mora://w/` 协议前缀或词条 ID，也不要把该链接放进反引号行内代码里。',
    '4. 文末使用且仅使用标准 ```` ```mora-quiz ```` JSON 数组代码块，每题必须包含 `stem`、`options`（4 个字符串）、`answer_index`（0–3 整数）、`explanation_md` 字段。',
    '',
    '## `mora-quiz` 输出示例',
    '```mora-quiz',
    JSON.stringify(
      [
        {
          stem: 'Choose the word that best fits the context: Rivers slowly ____ fine silt along the valley.',
          options: [`[${sampleWord}](mora://w/${sampleId})`, 'depart', 'delay', 'deny'],
          answer_index: 0,
          explanation_md: `[${sampleWord}](mora://w/${sampleId}) 在此表示逐渐沉积、沉淀。`,
        },
      ],
      null,
      2,
    ),
    '```',
  ].join('\n');
}

export interface ArticleValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    blockCount: number;
    annotatedWordCount: number;
    quizCount: number;
    wordIds: GlobalWordId[];
  };
}

const RAW_MORA_LINK_RE = /\[[^\]\n]+\]\(mora:\/\/w\/([^)\s]+)\)/g;
const QUIZ_FENCE_OPEN_RE = /^(`{3,}|~{3,})\s*mora-quiz\s*$/im;

/**
 * Validates imported article Markdown against Mora's `parseArticleMarkdown` contract,
 * catching empty bodies, malformed `mora-quiz` JSON fences, and invalid word IDs.
 */
export function validateImportedArticleMarkdown(md: string): ArticleValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const normalized = md.replace(/\r\n/g, '\n').trim();

  if (!normalized) {
    return {
      valid: false,
      errors: ['短文内容为空，请粘贴或导入有效的 Markdown 文本。'],
      warnings: [],
      stats: { blockCount: 0, annotatedWordCount: 0, quizCount: 0, wordIds: [] },
    };
  }

  const doc = parseArticleMarkdown(normalized);

  if (doc.blocks.length === 0) {
    errors.push('未解析到有效的正文段落，请检查 Markdown 内容。');
  }

  const hasQuizFenceInRaw = QUIZ_FENCE_OPEN_RE.test(normalized);
  if (hasQuizFenceInRaw && doc.quizCount === 0) {
    errors.push('检测到 mora-quiz 测验块，但 JSON 格式无效或未正确闭合，请修正后重试。');
  }

  const lines = normalized.split('\n');
  let openFenceMarker: string | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!openFenceMarker) {
      const m = /^(`{3,}|~{3,})\s*[^\s]*\s*$/.exec(trimmed);
      if (m?.[1]) openFenceMarker = m[1].slice(0, 3);
    } else if (trimmed.startsWith(openFenceMarker)) {
      openFenceMarker = null;
    }
  }
  if (openFenceMarker) {
    errors.push('存在未闭合的代码块，请补充结尾的围栏标记。');
  }

  const hasHeading = doc.blocks.some((b) => b.kind === 'heading');
  if (!hasHeading) {
    warnings.push('建议在首行添加 `# 标题`，便于在短文列表中识别。');
  }

  if (doc.annotatedWordIds.length === 0) {
    warnings.push('未检测到有效的词条标注链接（`mora://w/...`），阅读时将无法点词查义。');
  }

  if (!hasQuizFenceInRaw && doc.quizCount === 0) {
    warnings.push('未包含 `mora-quiz` 随文测验题，仍可作为普通巩固短文阅读。');
  }

  for (const match of normalized.matchAll(RAW_MORA_LINK_RE)) {
    const rawId = match[1] ?? '';
    if (!isGlobalWordId(rawId)) {
      warnings.push(`发现无法识别的词条 ID：${rawId}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      blockCount: doc.blocks.length,
      annotatedWordCount: doc.annotatedWordIds.length,
      quizCount: doc.quizCount,
      wordIds: doc.annotatedWordIds,
    },
  };
}
