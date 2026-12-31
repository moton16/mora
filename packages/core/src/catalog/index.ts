import { z } from 'zod';
import { MPACK_PACK_ID_REGEX } from '../mpack/index.ts';

const SAFE_FILE_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

export const CatalogDictionaryPackSchema = z.object({
  id: z.string().min(1).max(64),
  fileName: z
    .string()
    .regex(SAFE_FILE_NAME_PATTERN, 'Invalid dictionary fileName')
    .refine((v) => !v.includes('..'), 'Path traversal not allowed'),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(SHA256_HEX_PATTERN, 'Invalid SHA-256 hex'),
  wordCount: z.number().int().positive(),
});

export const CatalogAudioPackSchema = z.object({
  packId: z.string().regex(MPACK_PACK_ID_REGEX, 'Invalid audio packId'),
  name: z.string().min(1).max(80),
  fileName: z
    .string()
    .regex(SAFE_FILE_NAME_PATTERN, 'Invalid audio pack fileName')
    .refine((v) => v.endsWith('.mpack') && !v.includes('..'), 'Must be a valid .mpack filename'),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(SHA256_HEX_PATTERN, 'Invalid SHA-256 hex'),
  entryCount: z.number().int().positive(),
  accents: z.array(z.enum(['us', 'uk'])).min(1),
  includesExamples: z.boolean(),
});

export const CatalogWordbookSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  description: z.string().max(240).default(''),
  category: z.string().min(1).max(32).default('exam'),
  wordCount: z.number().int().positive(),
  dictionaryPackId: z.string().min(1).max(64),
  audioPackId: z.string().regex(MPACK_PACK_ID_REGEX).nullable().optional(),
  source: z.string().min(1).max(160).optional(),
  license: z.string().min(1).max(80).optional(),
  year: z.number().int().min(1990).max(2100).optional(),
  inclusionRule: z.string().min(1).max(240).optional(),
  entryType: z.enum(['word', 'phrase']).optional(),
  recommendedOrder: z.enum(['ord', 'freq', 'random']).optional(),
});

export const ResourceCatalogV1Schema = z.object({
  schemaVersion: z.literal(1),
  releaseTag: z.string().min(1).max(64),
  updatedAt: z.string().min(1),
  dictionaryPacks: z.array(CatalogDictionaryPackSchema).min(1),
  audioPacks: z.array(CatalogAudioPackSchema),
  wordbooks: z.array(CatalogWordbookSchema).min(1),
});

export type CatalogDictionaryPack = z.infer<typeof CatalogDictionaryPackSchema>;
export type CatalogAudioPack = z.infer<typeof CatalogAudioPackSchema>;
export type CatalogWordbook = z.infer<typeof CatalogWordbookSchema>;
export type ResourceCatalogV1 = z.infer<typeof ResourceCatalogV1Schema>;

export type CatalogSourcePresetId = 'github_direct' | 'mirror_ghfast' | 'mirror_ghproxy' | 'custom';

export interface CatalogSourcePreset {
  readonly id: Exclude<CatalogSourcePresetId, 'custom'>;
  readonly label: string;
  readonly baseUrl: string;
}

export interface CatalogSourceConfig {
  sourceId: CatalogSourcePresetId;
  customBaseUrl: string;
}

export const GITHUB_RELEASE_BASE_URL =
  'https://github.com/moton16/mora/releases/download/data-v2' as const;

export const CATALOG_SOURCE_PRESETS: readonly CatalogSourcePreset[] = [
  {
    id: 'github_direct',
    label: 'GitHub 直连',
    baseUrl: GITHUB_RELEASE_BASE_URL,
  },
  {
    id: 'mirror_ghfast',
    label: '镜像线路 1',
    baseUrl: `https://ghfast.top/${GITHUB_RELEASE_BASE_URL}`,
  },
  {
    id: 'mirror_ghproxy',
    label: '镜像线路 2',
    baseUrl: `https://gh-proxy.com/${GITHUB_RELEASE_BASE_URL}`,
  },
] as const;

export const DEFAULT_CATALOG_SOURCE: CatalogSourceConfig = {
  sourceId: 'github_direct',
  customBaseUrl: '',
};

/**
 * Built-in v2 catalog fallback corresponding to the `data-v2` GitHub Release.
 * Allows browsing wordbooks and starting downloads even before a live catalog refresh.
 */
export const DEFAULT_RESOURCE_CATALOG: ResourceCatalogV1 = {
  schemaVersion: 1,
  releaseTag: 'data-v2',
  updatedAt: '2026-12-31T08:00:00Z',
  dictionaryPacks: [
    {
      id: 'core-en-v2',
      fileName: 'words.db',
      sizeBytes: 32_927_744,
      sha256: 'd45eb8cce512431e25d098a3f854231e12cbb669f6fc0efdf2d16922dca7a839',
      wordCount: 16_336,
    },
  ],
  audioPacks: [
    {
      packId: 'ky-cet6-v1',
      name: '考研 / 六级双口音语音包',
      fileName: 'ky-cet6-v1.mpack',
      sizeBytes: 253_503_961,
      sha256: 'f7a86ac2788744e2c6dd7a0d897ac240b95d066ad56b9f28cd742ee6dbfb8de3',
      entryCount: 25_874,
      accents: ['us', 'uk'],
      includesExamples: true,
    },
  ],
  wordbooks: [
    {
      id: 'kaoyan-cet6',
      name: '考研 / 六级核心词汇',
      description: '考研与大学英语六级核心并集词表，含双音标、英英释义、词根词源与例句',
      category: 'exam',
      wordCount: 6559,
      dictionaryPackId: 'core-en-v2',
      audioPackId: 'ky-cet6-v1',
      source: 'ECDICT (skywind3000/ECDICT) ∪ 17 高频漏标补丁',
      license: 'MIT',
      year: 2017,
      inclusionRule:
        '保留既有 6,559 个词条（cet6 ∪ ky ∪ cet4 ∪ ielts 高频 ∪ 补丁词）以兼容语音包与历史记录',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'ky',
      name: '考研英语核心词汇',
      description: '基于公开开源词库标注提取的考研英语核心词表',
      category: 'exam',
      wordCount: 4804,
      dictionaryPackId: 'core-en-v2',
      audioPackId: 'ky-cet6-v1',
      source: 'ECDICT (skywind3000/ECDICT) tag=ky ∪ 17 高频漏标补丁',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 ky 的词条并补入 17 个高频多义漏标词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'cet6',
      name: '大学英语六级词汇',
      description: '基于公开开源词库标注提取的六级核心词汇',
      category: 'exam',
      wordCount: 5407,
      dictionaryPackId: 'core-en-v2',
      audioPackId: 'ky-cet6-v1',
      source: 'ECDICT (skywind3000/ECDICT) tag=cet6',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 cet6 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'cet4',
      name: '大学英语四级词汇',
      description: '基于公开开源词库标注提取的四级核心词汇',
      category: 'exam',
      wordCount: 3848,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=cet4',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 cet4 的全部单词（错词与重复变体已归并指向标准拼写）',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'gk',
      name: '高考英语核心词汇',
      description: '基于公开开源词库标注提取的高考核心词汇',
      category: 'exam',
      wordCount: 3677,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=gk',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 gk 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'zk',
      name: '中考英语基础词汇',
      description: '基于公开开源词库标注提取的中考基础词汇',
      category: 'exam',
      wordCount: 1602,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=zk',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 zk 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'ielts',
      name: '雅思核心词汇',
      description: '基于公开开源词库标注提取的雅思核心词汇',
      category: 'exam',
      wordCount: 5038,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=ielts',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 ielts 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'toefl',
      name: '托福核心词汇',
      description: '基于公开开源词库标注提取的托福核心词汇',
      category: 'exam',
      wordCount: 6970,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=toefl',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 toefl 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'gre',
      name: 'GRE 进阶词汇',
      description: '基于公开开源词库标注提取的 GRE 进阶词汇',
      category: 'exam',
      wordCount: 7504,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT (skywind3000/ECDICT) tag=gre',
      license: 'MIT',
      year: 2017,
      inclusionRule: 'ECDICT 标注 gre 的全部单词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'phrases-core',
      name: '核心高频短语',
      description: '常用动词短语、介词搭配与阅读高频逻辑连接词',
      category: 'phrase',
      wordCount: 600,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT + OEWN 2026 + Tatoeba/WikiMatrix 语料共现筛选',
      license: 'MIT;CC-BY-4.0;CC-BY-2.0;CC-BY-SA-4.0',
      year: 2026,
      inclusionRule:
        '精选 600 条常用动词短语、介词搭配与阅读高频逻辑连接词，过滤专有名词、残片与俚语',
      entryType: 'phrase',
      recommendedOrder: 'freq',
    },
    {
      id: 'phrases-academic',
      name: '学术阅读拓展短语',
      description: '学术与书面语正式动词短语、形容词搭配与衔接短语',
      category: 'phrase',
      wordCount: 800,
      dictionaryPackId: 'core-en-v2',
      audioPackId: null,
      source: 'ECDICT + OEWN 2026 + WikiMatrix 百科语料筛选',
      license: 'MIT;CC-BY-4.0;CC-BY-SA-4.0',
      year: 2026,
      inclusionRule:
        '精选 800 条学术/书面语正式动词短语、形容词搭配与衔接短语（与 phrases-core 互斥）',
      entryType: 'phrase',
      recommendedOrder: 'freq',
    },
  ],
};

export function normalizeCatalogBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请填写下载地址');
  }
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new Error('下载地址需以 https:// 或 http:// 开头');
  }
  return trimmed;
}

export function resolveCatalogBaseUrl(source: CatalogSourceConfig): string {
  if (source.sourceId === 'custom') {
    return normalizeCatalogBaseUrl(source.customBaseUrl);
  }
  const preset = CATALOG_SOURCE_PRESETS.find((p) => p.id === source.sourceId);
  return preset ? preset.baseUrl : GITHUB_RELEASE_BASE_URL;
}

export function resolveCatalogAssetUrl(source: CatalogSourceConfig, fileName: string): string {
  const cleaned = fileName.trim();
  if (!SAFE_FILE_NAME_PATTERN.test(cleaned) || cleaned.includes('..')) {
    throw new Error(`非法资源文件名：${fileName}`);
  }
  const base = resolveCatalogBaseUrl(source);
  return `${base}/${encodeURIComponent(cleaned)}`;
}

export function parseResourceCatalog(raw: unknown): ResourceCatalogV1 {
  const parsed = ResourceCatalogV1Schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`词书目录格式无效：${first ? first.message : '请切换下载线路重试'}`);
  }
  return parsed.data;
}

export interface ResolvedWordbookPackages {
  wordbook: CatalogWordbook;
  dictionaryPack: CatalogDictionaryPack;
  audioPack: CatalogAudioPack | null;
}

export function resolveWordbookPackages(
  catalog: ResourceCatalogV1,
  bookId: string,
): ResolvedWordbookPackages | null {
  const wordbook = catalog.wordbooks.find((b) => b.id === bookId);
  if (!wordbook) return null;
  const dictionaryPack = catalog.dictionaryPacks.find((d) => d.id === wordbook.dictionaryPackId);
  if (!dictionaryPack) return null;
  const audioPack = wordbook.audioPackId
    ? (catalog.audioPacks.find((a) => a.packId === wordbook.audioPackId) ?? null)
    : null;
  return { wordbook, dictionaryPack, audioPack };
}

const SQLITE_HEADER_MAGIC = [
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
] as const;

export function hasSqliteHeaderMagic(bytes: Uint8Array): boolean {
  if (bytes.length < SQLITE_HEADER_MAGIC.length) return false;
  for (let i = 0; i < SQLITE_HEADER_MAGIC.length; i++) {
    if (bytes[i] !== SQLITE_HEADER_MAGIC[i]) return false;
  }
  return true;
}

export function formatResourceSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function getRecommendedCatalogSources(options?: {
  preferMirror?: boolean;
  locale?: string;
}): readonly CatalogSourcePreset[] {
  const isZhLocale = Boolean(options?.locale && /^zh\b/i.test(options.locale));
  const preferMirror = options?.preferMirror ?? isZhLocale;
  if (!preferMirror) return CATALOG_SOURCE_PRESETS;
  const order: Array<Exclude<CatalogSourcePresetId, 'custom'>> = [
    'mirror_ghfast',
    'mirror_ghproxy',
    'github_direct',
  ];
  return order
    .map((id) => CATALOG_SOURCE_PRESETS.find((p) => p.id === id))
    .filter((p): p is CatalogSourcePreset => Boolean(p));
}

export function getCatalogSourceHint(sourceId: CatalogSourcePresetId): string {
  switch (sourceId) {
    case 'github_direct':
      return '如遇下载缓慢或连接超时，建议切换为镜像线路 1 或镜像线路 2。';
    case 'mirror_ghfast':
      return '当前使用镜像线路 1，适合国内网络下载离线词库与语音包。';
    case 'mirror_ghproxy':
      return '当前使用镜像线路 2，可作为镜像线路 1 的备用加速通道。';
    case 'custom':
      return '当前使用自定义地址，请确保该地址托管了完整的 catalog.json 与对应资源文件。';
  }
}

export function pickFallbackCatalogSource(
  failedSourceId: CatalogSourcePresetId,
): CatalogSourcePresetId | null {
  switch (failedSourceId) {
    case 'github_direct':
      return 'mirror_ghfast';
    case 'mirror_ghfast':
      return 'mirror_ghproxy';
    case 'mirror_ghproxy':
    case 'custom':
      return null;
  }
}

export * from './updateCheck.ts';
