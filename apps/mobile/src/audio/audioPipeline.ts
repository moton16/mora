import type { DbExecutor } from '@mora/core/db';
import { sha256Hex } from '@mora/core/domain';
import { formatMpackAndroidUri, type MpackAccent, type MpackTargetType } from '@mora/core/mpack';

export type ExternalTtsProvider = 'none' | 'lan_kokoro' | 'azure';

export interface ExternalTtsConfig {
  provider: ExternalTtsProvider;
  /** OpenAI-compatible / Kokoro FastAPI LAN base URL, e.g. http://192.168.1.10:8880 */
  lanBaseUrl: string;
  lanVoiceUs: string;
  lanVoiceUk: string;
  /** Azure Cognitive Services Speech region, e.g. eastasia */
  azureRegion: string;
  azureVoiceUs: string;
  azureVoiceUk: string;
  hasApiKey: boolean;
}

export const DEFAULT_EXTERNAL_TTS_CONFIG: ExternalTtsConfig = {
  provider: 'none',
  lanBaseUrl: '',
  lanVoiceUs: 'af_heart',
  lanVoiceUk: 'bf_emma',
  azureRegion: 'eastasia',
  azureVoiceUs: 'en-US-AvaNeural',
  azureVoiceUk: 'en-GB-SoniaNeural',
  hasApiKey: false,
};

export interface AudioEntryRow {
  pack_id: string;
  offset: number;
  length: number;
}

export type AudioPlaybackTier = 'mpack' | 'cache' | 'remote_tts' | 'speech';

export const REMOTE_TTS_TIMEOUT_MS = 6000;
export const MIN_VALID_AUDIO_BYTES = 128;

export function validateExternalTtsInput(input: {
  provider: ExternalTtsProvider;
  lanBaseUrl: string;
  azureRegion: string;
}): string | null {
  if (input.provider === 'lan_kokoro') {
    const url = input.lanBaseUrl.trim();
    if (!url || !(url.startsWith('http://') || url.startsWith('https://'))) {
      return '请输入以 http:// 或 https:// 开头的局域网语音服务地址';
    }
  } else if (input.provider === 'azure') {
    const region = input.azureRegion.trim();
    if (!/^[a-z0-9-]{2,32}$/.test(region)) {
      return '请输入有效的微软语音服务区域（如 eastasia）';
    }
  }
  return null;
}

/**
 * Computes the deterministic permanent cache key shared across PC/Mobile (A2 / C2 spec).
 * Format: `sha256("${provider}:${voice}:${speed.toFixed(2)}:${normText}")`
 */
export function computeTtsCacheKey(params: {
  provider: 'kokoro' | 'azure';
  voice: string;
  speed: number;
  text: string;
}): string {
  const normText = params.text.trim().replace(/\s+/g, ' ');
  return sha256Hex(`${params.provider}:${params.voice}:${params.speed.toFixed(2)}:${normText}`);
}

export async function resolveMpackUriFromWordsDb(
  wordsDb: DbExecutor | null,
  targetType: MpackTargetType,
  targetId: number,
  accent: MpackAccent,
): Promise<string | null> {
  if (!wordsDb) return null;
  const row = await wordsDb.queryOne<AudioEntryRow>(
    'SELECT pack_id, offset, length FROM audio_entries WHERE target_type = ? AND target_id = ? AND accent = ?;',
    [targetType, targetId, accent],
  );
  if (!row) return null;
  try {
    return formatMpackAndroidUri(row.pack_id, row.offset, row.length);
  } catch {
    return null;
  }
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function synthesizeExternalTtsBytes(params: {
  text: string;
  accent: MpackAccent;
  config: ExternalTtsConfig;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array | null> {
  const { config, text, accent, apiKey } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  if (config.provider === 'none' || !text.trim()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_TTS_TIMEOUT_MS);

  try {
    if (config.provider === 'lan_kokoro') {
      const base = config.lanBaseUrl.trim().replace(/\/+$/, '');
      if (!base) return null;
      const voice = accent === 'uk' ? config.lanVoiceUk : config.lanVoiceUs;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'audio/ogg, audio/mpeg, application/octet-stream',
      };
      if (apiKey.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
      }
      const res = await fetchFn(`${base}/v1/audio/speech`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'kokoro',
          input: text.trim(),
          voice,
          response_format: 'opus',
          speed: 1.0,
        }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.byteLength >= MIN_VALID_AUDIO_BYTES ? bytes : null;
    }

    if (config.provider === 'azure') {
      const region = config.azureRegion.trim();
      if (!region || !apiKey.trim()) return null;
      const voice = accent === 'uk' ? config.azureVoiceUk : config.azureVoiceUs;
      const lang = accent === 'uk' ? 'en-GB' : 'en-US';
      const ssml = `<speak version="1.0" xml:lang="${lang}"><voice xml:lang="${lang}" name="${escapeXml(voice)}">${escapeXml(text.trim())}</voice></speak>`;
      const res = await fetchFn(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': apiKey.trim(),
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'ogg-24khz-16bit-mono-opus',
          'User-Agent': 'MoraMobile/0.1',
        },
        body: ssml,
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.byteLength >= MIN_VALID_AUDIO_BYTES ? bytes : null;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface AudioPipelineAdapters {
  isNativeAvailable: boolean;
  playClip: (uri: string) => Promise<boolean>;
  speakFallback: (text: string, accent: MpackAccent) => void;
  getCachedUri: (cacheKey: string) => string | null;
  writeCacheBytes: (cacheKey: string, bytes: Uint8Array) => string | null;
  loadTtsConfig: () => Promise<{ config: ExternalTtsConfig; apiKey: string }>;
  fetchImpl?: typeof fetch;
}

/**
 * Pure 4-tier offline-first audio resolution pipeline:
 * 1. Offline `.mpack` slice (`mpack://`)
 * 2. Local permanent `tts-cache/<sha256>.ogg`
 * 3. Optional LAN Kokoro / Azure F0 TTS (permanently cached to `tts-cache/` on hit)
 * 4. Offline system TTS fallback (`expo-speech`)
 */
export async function runAudioPlaybackPipeline(
  params: {
    text: string;
    accent: MpackAccent;
    wordsDb?: DbExecutor | null;
    targetType?: MpackTargetType;
    targetId?: number;
    cachedFileUri?: string | null;
  },
  adapters: AudioPipelineAdapters,
): Promise<AudioPlaybackTier> {
  if (adapters.isNativeAvailable && params.wordsDb && params.targetType && params.targetId) {
    const uri = await resolveMpackUriFromWordsDb(
      params.wordsDb,
      params.targetType,
      params.targetId,
      params.accent,
    );
    if (uri) {
      const ok = await adapters.playClip(uri);
      if (ok) return 'mpack';
    }
  }

  if (adapters.isNativeAvailable && params.cachedFileUri) {
    const ok = await adapters.playClip(params.cachedFileUri);
    if (ok) return 'cache';
  }

  if (adapters.isNativeAvailable && params.text.trim().length > 0) {
    const { config, apiKey } = await adapters.loadTtsConfig();
    if (config.provider !== 'none') {
      const keyProvider: 'kokoro' | 'azure' = config.provider === 'azure' ? 'azure' : 'kokoro';
      const voice =
        config.provider === 'azure'
          ? params.accent === 'uk'
            ? config.azureVoiceUk
            : config.azureVoiceUs
          : params.accent === 'uk'
            ? config.lanVoiceUk
            : config.lanVoiceUs;
      const cacheKey = computeTtsCacheKey({
        provider: keyProvider,
        voice,
        speed: 1.0,
        text: params.text,
      });

      const cachedUri = adapters.getCachedUri(cacheKey);
      if (cachedUri) {
        const ok = await adapters.playClip(cachedUri);
        if (ok) return 'cache';
      }

      const bytes = await synthesizeExternalTtsBytes({
        text: params.text,
        accent: params.accent,
        config,
        apiKey,
        fetchImpl: adapters.fetchImpl,
      });
      if (bytes) {
        const savedUri = adapters.writeCacheBytes(cacheKey, bytes);
        if (savedUri) {
          const ok = await adapters.playClip(savedUri);
          if (ok) return 'remote_tts';
        }
      }
    }
  }

  adapters.speakFallback(params.text, params.accent);
  return 'speech';
}
