export type WordStatus = 'mastered' | 'learning' | 'leech' | 'new';

export interface RelatedWordItem {
  id: string;
  word: string;
  pos: string;
  zh: string;
  status: WordStatus;
}

export interface WordBookOption {
  id: string;
  name: string;
  learned: number;
  total: number;
  source?: string;
  license?: string;
  year?: number;
  inclusionRule?: string;
  entryType?: 'word' | 'phrase';
  sourceType?: 'builtin' | 'custom' | 'agent';
  description?: string;
  recommendedOrder?: number;
}

export interface DailyCadencePoint {
  day: string;
  count: number;
  isToday?: boolean;
}

export const WEEKLY_CADENCE: readonly DailyCadencePoint[] = [
  { day: '二', count: 64 },
  { day: '三', count: 88 },
  { day: '四', count: 72 },
  { day: '五', count: 96 },
  { day: '六', count: 54 },
  { day: '日', count: 80 },
  { day: '今', count: 34, isToday: true },
] as const;

export function buildSamplePreviewReviewLogs(
  nowMs: number,
  todayCompleted: number,
): Array<{ reviewed_at: number; mode: 'learn' | 'review' }> {
  const dayMs = 86_400_000;
  const logs: Array<{ reviewed_at: number; mode: 'learn' | 'review' }> = [];
  // Deterministic 84-day preview activity pattern so Web preview has a calm, realistic calendar
  for (let daysAgo = 83; daysAgo >= 1; daysAgo--) {
    // Keep last 18 days active for a realistic streak; earlier days have natural rest gaps
    if (daysAgo > 18 && (daysAgo % 5 === 0 || daysAgo % 11 === 0)) continue;
    const count =
      daysAgo === 1
        ? 80
        : daysAgo === 2
          ? 54
          : daysAgo === 3
            ? 96
            : daysAgo === 4
              ? 72
              : daysAgo === 5
                ? 88
                : daysAgo === 6
                  ? 64
                  : 18 + ((daysAgo * 23) % 68);
    const baseTs = nowMs - daysAgo * dayMs;
    const learnPart = Math.min(20, Math.round(count * 0.25));
    for (let i = 0; i < count; i++) {
      logs.push({
        reviewed_at: baseTs - i * 1000,
        mode: i < learnPart ? 'learn' : 'review',
      });
    }
  }
  const todayLearn = Math.min(12, Math.round(todayCompleted * 0.3));
  for (let i = 0; i < todayCompleted; i++) {
    logs.push({
      reviewed_at: nowMs - i * 1000,
      mode: i < todayLearn ? 'learn' : 'review',
    });
  }
  return logs;
}

export const WORD_BOOKS: readonly WordBookOption[] = [
  {
    id: 'kaoyan-cet6',
    name: '考研 · 六级核心词',
    learned: 1420,
    total: 6500,
    source: 'ECDICT（MIT）+ Wiktionary / Kaikki',
    license: 'MIT / CC BY-SA 4.0',
    year: 2026,
    inclusionRule: '考研与六级词频并集，含常用补漏词',
    entryType: 'word',
    sourceType: 'builtin',
  },
  {
    id: 'cet6-high',
    name: '六级高频词',
    learned: 680,
    total: 2400,
    source: 'ECDICT（MIT）公开考频',
    license: 'MIT',
    year: 2026,
    inclusionRule: '按 CET-6 考频标签筛选',
    entryType: 'word',
    sourceType: 'builtin',
  },
  {
    id: 'ielts-reading',
    name: '雅思阅读高频',
    learned: 310,
    total: 3200,
    source: 'ECDICT（MIT）+ NAWL 学术词表',
    license: 'MIT / CC BY-SA 4.0',
    year: 2026,
    inclusionRule: '学术阅读高频词筛选',
    entryType: 'word',
    sourceType: 'builtin',
  },
] as const;

export interface WordEnDefItem {
  pos: string;
  def: string;
  register?: string;
  source: string;
  license: string;
}

export interface AgentNoteItem {
  id: string;
  contentMd: string;
  origin: 'ai' | 'agent';
  updatedAt: number;
}

export interface PreviewWordCard {
  id: `b:${number}` | `c:${string}`;
  numericId?: number;
  word: string;
  entryType?: 'word' | 'phrase';
  freqStars?: 1 | 2 | 3 | 4 | 5 | null;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  primaryPos: string;
  familyRootId?: string;
  etymSpreadKey?: string;
  correctOptionId: string;
  defs: { pos: string; zh: string; isKey?: boolean }[];
  enDefs?: WordEnDefItem[];
  distractors: { id: string; pos: string; zh: string }[];
  exampleId?: number | null;
  exampleEn: string;
  exampleZh: string;
  examples?: { id?: number; en: string; zh: string }[];
  etymology: {
    origin: string;
    morphemes: string[];
    chain: string;
  };
  derivations: RelatedWordItem[];
  collocations: { phrase: string; zh: string }[];
  confusions: { word: string; diff: string }[];
  noteMd: string;
  agentNotes?: AgentNoteItem[];
  stabilityDays: number;
  retrievability: number;
  nextIntervalDays: number;
}

export const DEFAULT_SAMPLE_WORD: PreviewWordCard = {
  id: 'b:1042',
  word: 'deposit',
  syllables: 'de·pos·it',
  phoneticUs: '/dɪˈpɑːzɪt/',
  phoneticUk: '/dɪˈpɒzɪt/',
  primaryPos: 'v.',
  correctOptionId: 'd3',
  defs: [
    { pos: 'v.', zh: '放下；沉淀，沉积；存（钱）', isKey: true },
    { pos: 'n.', zh: '存款；押金，定金；沉积物', isKey: true },
  ],
  distractors: [
    { id: 'd1', pos: 'v.', zh: '驱逐，放逐；遣送出境' },
    { id: 'd2', pos: 'v.', zh: '废弃，弃置；安排处理' },
    { id: 'd3', pos: 'v.', zh: '放下；沉淀；存（钱）' },
    { id: 'd4', pos: 'v.', zh: '贬低，降低……的价值' },
  ],
  exampleEn:
    'Rivers gradually deposit rich layers of silt along the valley floor after spring floods.',
  exampleZh: '春季洪水过后，河流逐渐在河谷底部沉积下肥沃的淤泥层。',
  examples: [
    {
      en: 'Rivers gradually deposit rich layers of silt along the valley floor after spring floods.',
      zh: '春季洪水过后，河流逐渐在河谷底部沉积下肥沃的淤泥层。',
    },
    {
      en: 'Tenants are usually asked to leave a one-month security deposit before moving in.',
      zh: '租客入住前通常需要交一个月的押金。',
    },
  ],
  etymology: {
    origin: 'Latin dēpōnere',
    morphemes: ['de- 向下', 'pos- 放置', '-it'],
    chain: '向下放置 → 放下寄存（押金、存款）→ 缓慢沉淀（沉积物）',
  },
  derivations: [
    { id: 'b:1043', word: 'deposition', pos: 'n.', zh: '沉积作用；免职；证词', status: 'learning' },
    { id: 'b:1044', word: 'repository', pos: 'n.', zh: '仓库；知识库；贮藏室', status: 'mastered' },
    { id: 'b:1045', word: 'dispose', pos: 'v.', zh: '处理，处置；使倾向于', status: 'leech' },
    { id: 'b:1046', word: 'impose', pos: 'v.', zh: '强加；征（税）', status: 'new' },
  ],
  collocations: [
    { phrase: 'security deposit', zh: '保证金，租房押金' },
    { phrase: 'mineral deposits', zh: '矿藏，矿床' },
    { phrase: 'deposit funds into', zh: '将资金存入……' },
  ],
  confusions: [
    {
      word: 'dispose',
      diff: 'dis-（分开）+ pose（放）表示处理掉；deposit 是 de-（向下）+ pos，表示放下存留。',
    },
    {
      word: 'deport',
      diff: 'port（搬运）表示运走、驱逐出境，与 pos（放置）词根不同。',
    },
  ],
  noteMd: '考研阅读常考地质与生态义「沉积物」，不止「存款」。',
  stabilityDays: 18.4,
  retrievability: 0.78,
  nextIntervalDays: 14,
};

export const SAMPLE_WORDS: PreviewWordCard[] = [
  DEFAULT_SAMPLE_WORD,
  {
    id: 'b:2088',
    word: 'subtle',
    syllables: 'sub·tle',
    phoneticUs: '/ˈsʌtl/',
    phoneticUk: '/ˈsʌtl/',
    primaryPos: 'adj.',
    correctOptionId: 'd2',
    defs: [{ pos: 'adj.', zh: '微妙的，不易察觉的；精妙的，敏锐的', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'adj.', zh: '顺从的，恭顺的；柔顺的' },
      { id: 'd2', pos: 'adj.', zh: '微妙的，不易察觉的；精妙的' },
      { id: 'd3', pos: 'adj.', zh: '稳固的，结实的；大量的' },
      { id: 'd4', pos: 'adj.', zh: '随后的，后来的，继起的' },
    ],
    exampleEn:
      'There is a subtle shift in tone between the opening chapter and the author’s final argument.',
    exampleZh: '开篇章节与作者最终论点之间的语气存在一种微妙的转变。',
    examples: [
      {
        en: 'There is a subtle shift in tone between the opening chapter and the author’s final argument.',
        zh: '开篇章节与作者最终论点之间的语气存在一种微妙的转变。',
      },
      {
        en: 'Experienced editors can spot subtle contradictions that casual readers overlook.',
        zh: '有经验的编辑能察觉普通读者容易忽略的细微矛盾。',
      },
    ],
    etymology: {
      origin: 'Latin subtīlis',
      morphemes: ['sub- 在下', 'tēla 织布经线'],
      chain: '穿过经线的细丝 → 纤细精密 → 微妙难察、敏锐',
    },
    derivations: [
      { id: 'b:2089', word: 'subtlety', pos: 'n.', zh: '微妙之处；精妙', status: 'learning' },
      { id: 'b:2090', word: 'subtly', pos: 'adv.', zh: '微妙地；巧妙地', status: 'mastered' },
      { id: 'b:2091', word: 'textile', pos: 'n.', zh: '纺织品', status: 'new' },
    ],
    collocations: [
      { phrase: 'a subtle distinction', zh: '细微的差别' },
      { phrase: 'subtle irony', zh: '含蓄的讽刺' },
    ],
    confusions: [
      {
        word: 'submissive',
        diff: 'sub-（在下）+ miss（送）表示顺从；subtle 中字母 b 不发音，强调精细微妙。',
      },
    ],
    noteMd: '字母 b 不发音，读作 /ˈsʌtl/。',
    stabilityDays: 4.2,
    retrievability: 0.66,
    nextIntervalDays: 3,
  },
  {
    id: 'b:3114',
    word: 'compose',
    syllables: 'com·pose',
    phoneticUs: '/kəmˈpoʊz/',
    phoneticUk: '/kəmˈpəʊz/',
    primaryPos: 'v.',
    correctOptionId: 'd4',
    defs: [{ pos: 'v.', zh: '组成，构成；创作（乐曲/文章）；使镇静', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'v.', zh: '压缩，压紧；精简' },
      { id: 'd2', pos: 'v.', zh: '强迫，迫使；使不得不' },
      { id: 'd3', pos: 'v.', zh: '妥协，折中；危及' },
      { id: 'd4', pos: 'v.', zh: '组成，构成；创作；使镇静' },
    ],
    exampleEn: 'She took a slow breath to compose herself before addressing the committee.',
    exampleZh: '在向委员会发言之前，她缓缓深吸一口气让自己镇定下来。',
    examples: [
      {
        en: 'She took a slow breath to compose herself before addressing the committee.',
        zh: '在向委员会发言之前，她缓缓深吸一口气让自己镇定下来。',
      },
      {
        en: 'Water is composed of hydrogen and oxygen in a fixed proportion.',
        zh: '水由氢和氧按固定比例构成。',
      },
    ],
    etymology: {
      origin: 'Latin compōnere',
      morphemes: ['com- 共同', 'pos- 放置'],
      chain: '放到一起 → 拼合构成 → 排字成文、谱曲 → 收拢心绪（镇静）',
    },
    derivations: [
      { id: 'b:3115', word: 'composure', pos: 'n.', zh: '镇静，沉着', status: 'leech' },
      { id: 'b:3116', word: 'component', pos: 'n.', zh: '组成部分，元件', status: 'mastered' },
      { id: 'b:3117', word: 'decompose', pos: 'v.', zh: '分解，腐烂', status: 'new' },
    ],
    collocations: [
      { phrase: 'be composed of', zh: '由……组成' },
      { phrase: 'compose oneself', zh: '使自己镇定下来' },
    ],
    confusions: [
      {
        word: 'comprise',
        diff: 'comprise 主动语态即可表「包含」；compose 表示「由……组成」时常用被动 be composed of。',
      },
    ],
    noteMd: '区分 be composed of 与 comprise。',
    stabilityDays: 31.2,
    retrievability: 0.89,
    nextIntervalDays: 26,
  },
  {
    id: 'b:4021',
    word: 'ubiquitous',
    syllables: 'u·biq·ui·tous',
    phoneticUs: '/juːˈbɪkwɪtəs/',
    phoneticUk: '/juːˈbɪkwɪtəs/',
    primaryPos: 'adj.',
    correctOptionId: 'd1',
    defs: [{ pos: 'adj.', zh: '无处不在的，普遍存在的', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'adj.', zh: '无处不在的，普遍存在的' },
      { id: 'd2', pos: 'adj.', zh: '模棱两可的，含糊不清的' },
      { id: 'd3', pos: 'adj.', zh: '独一无二的，空前的' },
      { id: 'd4', pos: 'adj.', zh: '显而易见的，不言自明的' },
    ],
    exampleEn: 'Quiet glass-walled coffee shops have become ubiquitous across university towns.',
    exampleZh: '安静的玻璃墙咖啡馆在大学城里已经随处可见。',
    examples: [
      {
        en: 'Quiet glass-walled coffee shops have become ubiquitous across university towns.',
        zh: '安静的玻璃墙咖啡馆在大学城里已经随处可见。',
      },
      {
        en: 'Short-form video algorithms have become ubiquitous in modern media consumption.',
        zh: '短视频算法在现代媒体消费中已经无处不在。',
      },
    ],
    etymology: {
      origin: 'Latin ubīque',
      morphemes: ['ubi 哪里', '-que 都', '-ous ……的'],
      chain: '哪里都有 → 无处不在的、随处可见的',
    },
    derivations: [
      { id: 'b:4022', word: 'ubiquity', pos: 'n.', zh: '普遍存在，无所不在', status: 'new' },
    ],
    collocations: [
      { phrase: 'ubiquitous presence', zh: '无处不在的身影' },
      { phrase: 'become ubiquitous in daily life', zh: '在日常生活中随处可见' },
    ],
    confusions: [
      {
        word: 'ambiguous',
        diff: 'ambi-（两边）表示模棱两可；ubi-（哪里）表示哪里都有。',
      },
    ],
    noteMd: '科技与社会类阅读高频中性形容词。',
    stabilityDays: 11.5,
    retrievability: 0.81,
    nextIntervalDays: 9,
  },
];

export const SAMPLE_CONSOLIDATION_ARTICLE = {
  id: 'art-2026-12-28',
  title: 'The Quiet Geology of Daily Habit',
  subtitle: '串联近 7 天易忘的 4 个词',
  createdAt: '今天 07:40',
  contentMd: [
    'Most lasting knowledge arrives like river silt: each quiet morning session leaves a thin [deposit](mora://w/b:1042) that barely looks visible at noon, yet reshapes the entire valley over a winter.',
    '',
    'When screens grow loud and [ubiquitous](mora://w/b:4021), it takes deliberate restraint to [compose](mora://w/b:3114) your attention and notice the [subtle](mora://w/b:2088) difference between recognizing a word in context and truly owning it.',
    '',
    '```mora-quiz',
    JSON.stringify([
      {
        stem: 'Which word best matches "to lay down gradually over time" in the first paragraph?',
        options: [
          '[deposit](mora://w/b:1042)',
          '[compose](mora://w/b:3114)',
          '[subtle](mora://w/b:2088)',
          '[ubiquitous](mora://w/b:4021)',
        ],
        answer_index: 0,
        explanation_md:
          '[deposit](mora://w/b:1042) 源自 de-（向下）+ pos（放置），除“存款/押金”外常考“沉淀、沉积”。',
      },
      {
        stem: 'In the second paragraph, which word means "seeming to be everywhere at once"?',
        options: [
          '[subtle](mora://w/b:2088)',
          '[ubiquitous](mora://w/b:4021)',
          '[compose](mora://w/b:3114)',
          '[deposit](mora://w/b:1042)',
        ],
        answer_index: 1,
        explanation_md:
          '[ubiquitous](mora://w/b:4021) 来自拉丁语 ubīque（哪里都有），表“无处不在的”。',
      },
    ]),
    '```',
  ].join('\n'),
  paragraphs: [
    [
      {
        text: 'Most lasting knowledge arrives like river silt: each quiet morning session leaves a thin ',
      },
      { text: 'deposit', wordId: 'b:1042' },
      { text: ' that barely looks visible at noon, yet reshapes the entire valley over a winter.' },
    ],
    [
      { text: 'When screens grow loud and ' },
      { text: 'ubiquitous', wordId: 'b:4021' },
      { text: ', it takes deliberate restraint to ' },
      { text: 'compose', wordId: 'b:3114' },
      { text: ' your attention and notice the ' },
      { text: 'subtle', wordId: 'b:2088' },
      { text: ' difference between recognizing a word in context and truly owning it.' },
    ],
  ],
};

export const SAMPLE_ORGANIZE_LOGS = [
  {
    id: 'op_019b658a',
    time: '今天 07:38',
    summary: '已跳过 12 个已掌握基础词，并平滑分摊下周 38 个复习峰值。',
    count: '涉及 50 个词',
  },
  {
    id: 'op_019b6120',
    time: '昨天 21:15',
    summary: '为近期易忘的 4 个词生成巩固短文《The Quiet Geology of Daily Habit》。',
    count: '1 篇短文',
  },
];

export const SAMPLE_CUSTOM_THEME_JSON = `{
  "schemaVersion": 1,
  "id": "moss-parchment",
  "name": "青苔宣纸",
  "description": "柔和灰绿宣纸底色，适合午后长文阅读",
  "mode": "paper",
  "colors": {
    "bgCanvas": "#EDF1EB",
    "bgCard": "#FAFBF8",
    "bgCardElevated": "#F1F5EE",
    "borderSubtle": "#D5DFD0",
    "textPrimary": "#1A221B",
    "textSecondary": "#465347",
    "textMuted": "#5A675B",
    "accentPrimary": "#2F5E46",
    "statusGood": "#256E4E",
    "statusHard": "#8F5B0E",
    "statusAgain": "#A63232",
    "statusNew": "#38607F",
    "inkDefault": "#202A21"
  },
  "glass": {
    "enabled": false,
    "blurSigma": 0,
    "minScrimAlpha": 0,
    "maxScrimAlpha": 0,
    "autoContrastFloor": 4.5
  },
  "typography": {
    "fontSerif": "\\"Newsreader Variable\\", \\"Noto Serif SC\\", Georgia, serif",
    "fontSans": "\\"Inter Variable\\", \\"Noto Sans SC\\", \\"PingFang SC\\", sans-serif",
    "fontMono": "\\"JetBrains Mono\\", Consolas, monospace",
    "wordSizeScale": 1.0,
    "lineHeightBody": 1.65
  },
  "radius": {
    "card": 20,
    "button": 12,
    "pill": 999
  },
  "motion": {
    "durationFastMs": 140,
    "durationBaseMs": 220,
    "reducedMotion": false
  }
}`;
