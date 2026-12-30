import type {
  FreqStars,
  GlobalWordId,
  WordEnDef,
  WordEntryType,
  WordNoteRecord,
} from '@mora/core/domain';

export type WordStatus = 'mastered' | 'learning' | 'leech' | 'new';

export interface MobileWordExample {
  id: number | null;
  en: string;
  zh: string;
}

export interface MobileDerivationItem {
  id: string;
  word: string;
  pos: string;
  zh: string;
  status: WordStatus;
}

export interface MobileWordCard {
  id: GlobalWordId;
  numericId: number | null;
  word: string;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  primaryPos: string;
  familyRootId: string;
  etymSpreadKey: string | null;
  correctOptionId: string;
  defs: { pos: string; zh: string; isKey?: boolean }[];
  distractors: { id: string; pos: string; zh: string }[];
  exampleId: number | null;
  exampleEn: string;
  exampleZh: string;
  examples?: MobileWordExample[];
  etymology: {
    origin: string;
    morphemes: string[];
    chain: string;
  };
  derivations: MobileDerivationItem[];
  collocations: { phrase: string; zh: string }[];
  confusions: { word: string; diff: string; meaningZh?: string }[];
  noteMd: string;
  userNoteMd?: string;
  agentNotes?: WordNoteRecord[];
  entryType?: WordEntryType;
  freqStars?: FreqStars | null;
  enDefsSa?: WordEnDef[];
  isCustomWord?: boolean;
  seedStabilityDays: number;
}

export interface MobileArticleItem {
  id: string;
  title: string;
  articleType: 'story' | 'dialogue' | 'confusion_guide' | 'quiz';
  contentMd: string;
  targetWordIds: string[];
  isRead: boolean;
  createdAt: number;
  isSample?: boolean;
}

export interface MobileAuditLogItem {
  opId: string;
  toolName: string;
  reason: string;
  summary: string;
  affectedCount: number;
  revertStatus: 'active' | 'partial' | 'full';
  revertedAt: number | null;
  createdAt: number;
}

export interface WeeklyCadencePoint {
  day: string;
  count: number;
  isToday?: boolean;
}

export const WEEKLY_CADENCE: readonly WeeklyCadencePoint[] = [
  { day: '二', count: 64 },
  { day: '三', count: 88 },
  { day: '四', count: 72 },
  { day: '五', count: 96 },
  { day: '六', count: 54 },
  { day: '日', count: 80 },
  { day: '今', count: 34, isToday: true },
] as const;

export const STARTER_WORDS: readonly MobileWordCard[] = [
  {
    id: 'b:1517',
    numericId: 1517,
    word: 'deposit',
    syllables: 'de·pos·it',
    phoneticUs: '/dɪˈpɑːzɪt/',
    phoneticUk: '/dɪˈpɒzɪt/',
    primaryPos: 'v.',
    familyRootId: 'deposit',
    etymSpreadKey: 'lat:pono',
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
    exampleId: null,
    exampleEn:
      'Rivers gradually deposit rich layers of silt along the valley floor after spring floods.',
    exampleZh: '春季洪水过后，河流逐渐在河谷底部沉积下肥沃的淤泥层。',
    examples: [
      {
        id: null,
        en: 'Rivers gradually deposit rich layers of silt along the valley floor after spring floods.',
        zh: '春季洪水过后，河流逐渐在河谷底部沉积下肥沃的淤泥层。',
      },
      {
        id: null,
        en: 'Tenants are usually asked to leave a one-month security deposit before moving in.',
        zh: '租客入住前通常需要交一个月的押金。',
      },
    ],
    etymology: {
      origin: 'Latin dēpōnere',
      morphemes: ['de- 向下', 'posit 放置'],
      chain: '向下放置 → 放下寄存（押金、存款）→ 缓慢沉淀（沉积物）',
    },
    derivations: [
      { id: 'b:1518', word: 'deposition', pos: 'n.', zh: '沉积作用；免职', status: 'learning' },
      { id: 'b:4801', word: 'repository', pos: 'n.', zh: '仓库；知识库', status: 'mastered' },
      { id: 'b:1630', word: 'dispose', pos: 'v.', zh: '处理，处置', status: 'leech' },
    ],
    collocations: [
      { phrase: 'security deposit', zh: '保证金，租房押金' },
      { phrase: 'mineral deposits', zh: '矿藏，矿床' },
      { phrase: 'deposit funds into', zh: '将资金存入……' },
    ],
    confusions: [
      {
        word: 'dispose',
        diff: 'dis-（分开）+ pose 表示处理掉；deposit 是 de-（向下）+ pos，表示放下存留。',
      },
      {
        word: 'deport',
        diff: 'port（搬运）表示运走、驱逐出境，与 pos（放置）词根不同。',
      },
    ],
    noteMd: '考研阅读常考地质与生态义「沉积物」。',
    seedStabilityDays: 18.4,
  },
  {
    id: 'b:5671',
    numericId: 5671,
    word: 'subject',
    syllables: 'sub·ject',
    phoneticUs: '/ˈsʌbdʒɛkt/',
    phoneticUk: '/ˈsʌbdʒɪkt/',
    primaryPos: 'n.',
    familyRootId: 'subject',
    etymSpreadKey: 'lat:subiectus',
    correctOptionId: 'd2',
    defs: [
      { pos: 'n.', zh: '主题，学科；实验对象', isKey: true },
      { pos: 'adj.', zh: '易遭受……的；受……支配的', isKey: true },
      { pos: 'v.', zh: '使经受，使遭受', isKey: true },
    ],
    distractors: [
      { id: 'd1', pos: 'n.', zh: '本质，物质；主旨' },
      { id: 'd2', pos: 'n.', zh: '主题，学科；实验对象' },
      { id: 'd3', pos: 'n.', zh: '津贴，补助金' },
      { id: 'd4', pos: 'n.', zh: '郊区，城郊' },
    ],
    exampleId: null,
    exampleEn:
      'Outdoor equipment is often subject to extreme temperature swings during field trials.',
    exampleZh: '户外设备在野外试验中常会经受剧烈的温度波动。',
    etymology: {
      origin: 'Latin subicere',
      morphemes: ['sub- 在下', 'ject 投掷'],
      chain: '置于其下 → 处于支配之下（臣民、易受影响）→ 摆上桌面的议题（主题、学科）',
    },
    derivations: [
      { id: 'b:5672', word: 'subjective', pos: 'adj.', zh: '主观的', status: 'mastered' },
      { id: 'b:3810', word: 'object', pos: 'n.', zh: '物体；目标；宾语', status: 'mastered' },
    ],
    collocations: [
      { phrase: 'be subject to', zh: '易遭受；取决于' },
      { phrase: 'research subject', zh: '研究对象' },
    ],
    confusions: [
      {
        word: 'object',
        diff: 'ob-（相对）+ ject 表示摆在眼前的物体或反对；subject 侧重处于支配之下或讨论主题。',
      },
    ],
    noteMd: '形容词 be subject to 为阅读高频短语。',
    seedStabilityDays: 7.5,
  },
  {
    id: 'b:1105',
    numericId: 1105,
    word: 'compromise',
    syllables: 'com·pro·mise',
    phoneticUs: '/ˈkɑːmprəmaɪz/',
    phoneticUk: '/ˈkɒmprəmaɪz/',
    primaryPos: 'v.',
    familyRootId: 'compromise',
    etymSpreadKey: 'lat:promitto',
    correctOptionId: 'd4',
    defs: [
      { pos: 'v.', zh: '妥协，折中；危及，损害', isKey: true },
      { pos: 'n.', zh: '妥协，折中方案', isKey: true },
    ],
    distractors: [
      { id: 'd1', pos: 'v.', zh: '包含，由……组成' },
      { id: 'd2', pos: 'v.', zh: '压缩，压紧' },
      { id: 'd3', pos: 'v.', zh: '强迫，迫使' },
      { id: 'd4', pos: 'v.', zh: '妥协，折中；危及，损害' },
    ],
    exampleId: null,
    exampleEn:
      'The committee refused to compromise on the fundamental standards of academic integrity.',
    exampleZh: '委员会拒绝在学术诚信的基本标准上作出妥协。',
    etymology: {
      origin: 'Latin compromissum',
      morphemes: ['com- 共同', 'promise 承诺'],
      chain: '双方共同立约让步 → 妥协折中 → 因让步而削弱（危及、损害）',
    },
    derivations: [
      { id: 'b:4499', word: 'promise', pos: 'v.', zh: '承诺；预示', status: 'mastered' },
    ],
    collocations: [
      { phrase: 'reach a compromise', zh: '达成妥协' },
      { phrase: 'compromise safety', zh: '危及安全' },
    ],
    confusions: [
      {
        word: 'comprise',
        diff: 'comprise 表示「包含，由……组成」；compromise 比它多出 -om-，来自 promise，表妥协或危及。',
      },
    ],
    noteMd: '熟词僻义：及物动词常考「损害，危及」。',
    seedStabilityDays: 24.0,
  },
  {
    id: 'b:6109',
    numericId: 6109,
    word: 'ubiquitous',
    syllables: 'u·biq·ui·tous',
    phoneticUs: '/juːˈbɪkwɪtəs/',
    phoneticUk: '/juːˈbɪkwɪtəs/',
    primaryPos: 'adj.',
    familyRootId: 'ubiquitous',
    etymSpreadKey: 'lat:ubique',
    correctOptionId: 'd1',
    defs: [{ pos: 'adj.', zh: '无处不在的，普遍存在的', isKey: true }],
    distractors: [
      { id: 'd1', pos: 'adj.', zh: '无处不在的，普遍存在的' },
      { id: 'd2', pos: 'adj.', zh: '模棱两可的，含糊不清的' },
      { id: 'd3', pos: 'adj.', zh: '独一无二的，空前的' },
      { id: 'd4', pos: 'adj.', zh: '显而易见的，不言自明的' },
    ],
    exampleId: null,
    exampleEn: 'Quiet glass-walled study spaces have become ubiquitous across university towns.',
    exampleZh: '安静的玻璃自习空间在大学城里已经随处可见。',
    etymology: {
      origin: 'Latin ubīque',
      morphemes: ['ubi 哪里', '-que 都', '-ous ……的'],
      chain: '哪里都有 → 无处不在的、随处可见的',
    },
    derivations: [{ id: 'b:6110', word: 'ubiquity', pos: 'n.', zh: '普遍存在', status: 'new' }],
    collocations: [{ phrase: 'ubiquitous presence', zh: '无处不在的身影' }],
    confusions: [
      {
        word: 'ambiguous',
        diff: 'ambi-（两边）表示模棱两可；ubi-（哪里）表示哪里都有、随处可见。',
      },
    ],
    noteMd: '社会与科技类阅读高频形容词。',
    seedStabilityDays: 11.5,
  },
];

export const SAMPLE_MOBILE_ARTICLE: MobileArticleItem = {
  id: 'sample-article-1',
  title: 'The Quiet Geology of Daily Habit',
  articleType: 'story',
  targetWordIds: ['b:1517', 'b:6109', 'b:1105', 'b:5671'],
  isRead: false,
  createdAt: Date.now() - 3600 * 1000,
  isSample: true,
  contentMd: [
    'Most lasting knowledge arrives like river silt: each quiet morning session leaves a thin [deposit](mora://w/b:1517) that barely looks visible at noon, yet reshapes the entire valley over a winter.',
    '',
    'When screens grow loud and [ubiquitous](mora://w/b:6109), beginners are often [subject](mora://w/b:5671) to constant interruption. Still, steady learners refuse to [compromise](mora://w/b:1105) the few quiet minutes that keep memory alive.',
    '',
    '```mora-quiz',
    JSON.stringify([
      {
        stem: 'Which word in the passage means "to lay down gradually over time"?',
        options: [
          '[deposit](mora://w/b:1517)',
          '[compromise](mora://w/b:1105)',
          '[subject](mora://w/b:5671)',
          '[ubiquitous](mora://w/b:6109)',
        ],
        answer_index: 0,
        explanation_md:
          '[deposit](mora://w/b:1517) 源自 de-（向下）+ posit（放置），除“存款/押金”外常考“沉淀、沉积”。',
      },
      {
        stem: 'In "refuse to ____ the quiet minutes", which verb fits "危及、损害"?',
        options: [
          '[ubiquitous](mora://w/b:6109)',
          '[compromise](mora://w/b:1105)',
          '[deposit](mora://w/b:1517)',
          '[subject](mora://w/b:5671)',
        ],
        answer_index: 1,
        explanation_md:
          '[compromise](mora://w/b:1105) 作及物动词在阅读中常考熟词僻义「危及，损害」。',
      },
    ]),
    '```',
  ].join('\n'),
};
