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
  'https://github.com/moton16/mora/releases/download/data-v1' as const;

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
 * Built-in v1 catalog fallback corresponding to the `data-v1` GitHub Release.
 * Allows browsing wordbooks and starting downloads even before a live catalog refresh.
 */
export const DEFAULT_RESOURCE_CATALOG: ResourceCatalogV1 = {
  schemaVersion: 1,
  releaseTag: 'data-v1',
  updatedAt: '2026-12-29T15:00:00Z',
  dictionaryPacks: [
    {
      id: 'core-en-v1',
      fileName: 'words.db',
      sizeBytes: 11_243_520,
      sha256: '1d4f3be118859d86211a414d0a0f17afbe6f8ec2e0eefdb2a7980a15ea88e68b',
      wordCount: 6559,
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
      description: '考研与大学英语六级并集核心词表，含双音标、语境例句与词根拆解',
      category: 'exam',
      wordCount: 6559,
      dictionaryPackId: 'core-en-v1',
      audioPackId: 'ky-cet6-v1',
      source: 'skywind3000/ECDICT + OEWN 2026 + Tatoeba / WikiMatrix',
      license: 'MIT / CC BY 4.0 / CC BY-SA',
      inclusionRule: 'ECDICT ky(4,804) 与 cet6(5,407) 并集，另补 60 个四级词与 400 个高频雅思词',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'ky',
      name: '考研英语核心词汇',
      description: '基于公开开源词库标签提取的考研英语核心词表',
      category: 'exam',
      wordCount: 4804,
      dictionaryPackId: 'core-en-v1',
      audioPackId: 'ky-cet6-v1',
      source: 'skywind3000/ECDICT (tag: ky)',
      license: 'MIT',
      inclusionRule: 'ECDICT ky 标签词条与 3 个基础补漏词（相较常见考研词量约缺 700 词）',
      entryType: 'word',
      recommendedOrder: 'freq',
    },
    {
      id: 'cet6',
      name: '大学英语六级 (CET-6)',
      description: '基于公开开源词库标签提取的六级高频与核心词汇',
      category: 'exam',
      wordCount: 5407,
      dictionaryPackId: 'core-en-v1',
      audioPackId: 'ky-cet6-v1',
      source: 'skywind3000/ECDICT (tag: cet6)',
      license: 'MIT',
      inclusionRule: 'ECDICT cet6 标签词条',
      entryType: 'word',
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
