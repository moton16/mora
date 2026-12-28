export type WordStatus = 'mastered' | 'learning' | 'leech' | 'new';

export interface RelatedWordItem {
  id: string;
  word: string;
  pos: string;
  zh: string;
  status: WordStatus;
}

export interface PreviewWordCard {
  id: string;
  word: string;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  primaryPos: string;
  defs: { pos: string; zh: string; isKey?: boolean }[];
  distractors: { id: string; pos: string; zh: string }[];
  exampleEn: string;
  exampleZh: string;
  etymology: {
    origin: string;
    morphemes: string[];
    chain: string;
    source: 'etymology-db' | 'agent';
  };
  derivations: RelatedWordItem[];
  collocations: { phrase: string; zh: string }[];
  confusions: { word: string; diff: string; source: 'agent' | 'builtin' }[];
  noteMd: string;
  isLeech?: boolean;
  stabilityDays: number;
  retrievability: number;
  overdueDays: number;
}

export const DEFAULT_SAMPLE_WORD: PreviewWordCard = {
  id: 'b:1042',
  word: 'deposit',
  syllables: 'de·pos·it',
  phoneticUs: '/dɪˈpɑːzɪt/',
  phoneticUk: '/dɪˈpɒzɪt/',
  primaryPos: 'v.',
  defs: [
    { pos: 'v.', zh: '放下；沉淀，沉积；存（钱）', isKey: true },
    { pos: 'n.', zh: '存款；押金，定金；沉积物', isKey: true },
  ],
  distractors: [
    { id: 'd1', pos: 'v.', zh: '放下；沉淀；存（钱）' },
    { id: 'd2', pos: 'v.', zh: '驱逐，放逐；遣送出境' },
    { id: 'd3', pos: 'v.', zh: '废弃，弃置；安排处理' },
    { id: 'd4', pos: 'v.', zh: '贬低，降低……的价值' },
  ],
  exampleEn:
    'Rivers gradually deposit rich layers of silt along the valley floor after spring floods.',
  exampleZh: '春季洪水过后，河流逐渐在河谷底部沉积下肥沃的淤泥层。',
  etymology: {
    origin: 'Latin dēpōnere',
    morphemes: ['de-（向下）', 'pos-（放置）', '-it'],
    chain: '向下放置 → 放下寄存（押金/存款） → 自然界缓慢沉淀（沉积物）',
    source: 'agent',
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
      diff: 'dis-（分开）+ pose（放）→ 放开/处理掉；deposit 是 de-（向下）+ pos → 放下存留。',
      source: 'agent',
    },
    {
      word: 'deport',
      diff: 'port（搬运）→ 运走即驱逐出境；与 pos（放置）词根不同。',
      source: 'builtin',
    },
  ],
  noteMd: '考研阅读常考地质/生态义「沉积物」，不要只背「存款」。',
  stabilityDays: 18.4,
  retrievability: 0.72,
  overdueDays: 4,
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
    defs: [{ pos: 'adj.', zh: '微妙的，不易察觉的；精妙的，敏锐的', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'adj.', zh: '微妙的，不易察觉的；精妙的' },
      { id: 'd2', pos: 'adj.', zh: '顺从的，恭顺的；柔顺的' },
      { id: 'd3', pos: 'adj.', zh: '稳固的，结实的；大量的' },
      { id: 'd4', pos: 'adj.', zh: '随后的，后来的，继起的' },
    ],
    exampleEn:
      'There is a subtle shift in tone between the opening chapter and the author’s final argument.',
    exampleZh: '开篇章节与作者最终论点之间的语气存在一种微妙的转变。',
    etymology: {
      origin: 'Latin subtīlis',
      morphemes: ['sub-（在……之下）', 'tēla（织布经线）'],
      chain: '穿过织布经线的细丝 → 纤细精密 → 微妙难察、精巧敏锐',
      source: 'agent',
    },
    derivations: [
      { id: 'b:2089', word: 'subtlety', pos: 'n.', zh: '微妙之处；精妙', status: 'learning' },
      { id: 'b:2090', word: 'subtly', pos: 'adv.', zh: '微妙地；巧妙地', status: 'mastered' },
      { id: 'b:2091', word: 'textile', pos: 'n.', zh: '纺织品（同根 tēla）', status: 'new' },
    ],
    collocations: [
      { phrase: 'a subtle distinction', zh: '细微的差别' },
      { phrase: 'subtle irony', zh: '含蓄的讽刺' },
    ],
    confusions: [
      {
        word: 'submissive',
        diff: 'sub-（在下）+ miss（送）→ 甘居下风即顺从；subtle 中 b 不发音，强调精细微妙。',
        source: 'agent',
      },
    ],
    noteMd: '字母 b 不发音！读作 /ˈsʌtl/。',
    isLeech: true,
    stabilityDays: 2.6,
    retrievability: 0.58,
    overdueDays: 2,
  },
  {
    id: 'b:3114',
    word: 'compose',
    syllables: 'com·pose',
    phoneticUs: '/kəmˈpoʊz/',
    phoneticUk: '/kəmˈpəʊz/',
    primaryPos: 'v.',
    defs: [{ pos: 'v.', zh: '组成，构成；创作（乐曲/文章）；使镇静', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'v.', zh: '组成，构成；创作；使镇静' },
      { id: 'd2', pos: 'v.', zh: '压缩，压紧；精简' },
      { id: 'd3', pos: 'v.', zh: '强迫，迫使；使不得不' },
      { id: 'd4', pos: 'v.', zh: '妥协，折中；危及' },
    ],
    exampleEn: 'She took a slow breath to compose herself before addressing the committee.',
    exampleZh: '在向委员会发言之前，她缓缓深吸一口气让自己镇定下来。',
    etymology: {
      origin: 'Latin compōnere',
      morphemes: ['com-（共同）', 'pos-（放置）'],
      chain: '放到一起 → 拼合构成 → 排字成文/谱曲 → 把凌乱心绪收拢（使镇静）',
      source: 'etymology-db',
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
        diff: 'comprise 主动即可表「包含/由…构成」；compose 常需用被动 be composed of。',
        source: 'agent',
      },
    ],
    noteMd:
      '注意 Sibling Spreading：系统自动把 compose 与 deposit 错开不同新词组，避免 pos 词根短时串台。',
    stabilityDays: 31.2,
    retrievability: 0.86,
    overdueDays: 0,
  },
  {
    id: 'b:4021',
    word: 'ubiquitous',
    syllables: 'u·biq·ui·tous',
    phoneticUs: '/juːˈbɪkwɪtəs/',
    phoneticUk: '/juːˈbɪkwɪtəs/',
    primaryPos: 'adj.',
    defs: [{ pos: 'adj.', zh: '无处不在的，普遍存在的', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'adj.', zh: '无处不在的，普遍存在的' },
      { id: 'd2', pos: 'adj.', zh: '模棱两可的，含糊不清的' },
      { id: 'd3', pos: 'adj.', zh: '独一无二的，空前的' },
      { id: 'd4', pos: 'adj.', zh: '显而易见的，不言自明的' },
    ],
    exampleEn: 'Quiet glass-walled coffee shops have become ubiquitous across university towns.',
    exampleZh: '安静的玻璃墙咖啡馆在大学城里已经随处可见。',
    etymology: {
      origin: 'Latin ubīque',
      morphemes: ['ubi（哪里）', '-que（都）', '-ous（……的）'],
      chain: '哪里都有 → 无处不在的、随处可见的',
      source: 'agent',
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
        diff: 'ambi-（两边）→ 模棱两可；ubi-（哪里）→ 哪里都有。',
        source: 'agent',
      },
    ],
    noteMd: 'CET-6 科技与社会类阅读高频褒贬中性词。',
    stabilityDays: 11.5,
    retrievability: 0.81,
    overdueDays: 1,
  },
];

export const SAMPLE_CONSOLIDATION_ARTICLE = {
  id: 'art-2026-12-28',
  title: 'The Quiet Geology of Daily Habit',
  subtitle: '基于近 7 天易忘词自动编织 · 含 4 个目标词',
  createdAt: '今天 07:40',
  origin: 'Agent',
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

export const SAMPLE_AUDIT_LOG = {
  opId: 'op_019b658a',
  time: '今天 07:38',
  toolName: 'schedule_relief_plan',
  summary: '将 12 个考研高熟度基础词批量标「熟」，并为下周考试周平滑分摊 38 条复习峰值。',
  detail: '影响 50 张卡片 · 保持 FSRS 原始稳定度诚实 · 支持跨端部分撤回',
};

export const SAMPLE_CUSTOM_THEME_JSON = `{
  "schemaVersion": 1,
  "id": "moss-parchment",
  "name": "青苔宣纸（外部导入）",
  "description": "柔和灰绿宣纸底色，适合午后长文阅读",
  "mode": "paper",
  "colors": {
    "bgCanvas": "#EFF3EC",
    "bgCard": "#FAFBF8",
    "bgCardElevated": "#FFFFFF",
    "borderSubtle": "#D5DFD0",
    "textPrimary": "#1A221B",
    "textSecondary": "#49564A",
    "textMuted": "#778478",
    "accentPrimary": "#35664D",
    "statusGood": "#2B7A57",
    "statusHard": "#B0751C",
    "statusAgain": "#B53939",
    "statusNew": "#4A7291",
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
    "fontSerif": "\\"LXGW WenKai\\", \\"Noto Serif SC\\", Georgia, serif",
    "fontSans": "Inter, \\"PingFang SC\\", \\"Microsoft YaHei UI\\", sans-serif",
    "fontMono": "\\"JetBrains Mono\\", Consolas, monospace",
    "wordSizeScale": 1.0,
    "lineHeightBody": 1.68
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
