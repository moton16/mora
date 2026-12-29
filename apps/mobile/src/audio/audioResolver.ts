import type { DbExecutor } from '@mora/core/db';
import { sha256Hex } from '@mora/core/domain';
import { formatMpackAndroidUri, type MpackAccent, type MpackTargetType } from '@mora/core/mpack';
import * as Speech from 'expo-speech';
import { MoraAudio } from '../../modules/mora-native/src/index.ts';

export interface AudioEntryRow {
  pack_id: string;
  offset: number;
  length: number;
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

/**
 * 4-tier offline-first pronunciation playback:
 * 1. Offline `.mpack` slice via Kotlin Media3 `MpackDataSource` (`mpack://`)
 * 2. Local permanent `tts-cache/` `.ogg` (hookable via `cachedFileUri`)
 * 3. Optional LAN Kokoro / Azure F0 (Phase 1.5 cloud hook)
 * 4. Offline system TTS fallback (`expo-speech`)
 */
export async function playWordOrExampleAudio(params: {
  text: string;
  accent: MpackAccent;
  wordsDb?: DbExecutor | null;
  targetType?: MpackTargetType;
  targetId?: number;
  cachedFileUri?: string | null;
}): Promise<'mpack' | 'cache' | 'speech'> {
  if (MoraAudio.isNativeAvailable && params.wordsDb && params.targetType && params.targetId) {
    const uri = await resolveMpackUriFromWordsDb(
      params.wordsDb,
      params.targetType,
      params.targetId,
      params.accent,
    );
    if (uri) {
      const ok = await MoraAudio.playClip(uri);
      if (ok) return 'mpack';
    }
  }

  if (MoraAudio.isNativeAvailable && params.cachedFileUri) {
    const ok = await MoraAudio.playClip(params.cachedFileUri);
    if (ok) return 'cache';
  }

  Speech.stop();
  Speech.speak(params.text, {
    language: params.accent === 'uk' ? 'en-GB' : 'en-US',
    rate: 0.94,
  });
  return 'speech';
}
