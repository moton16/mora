import type { DbExecutor } from '@mora/core/db';
import type { MpackAccent, MpackTargetType } from '@mora/core/mpack';
import { Directory, File, Paths } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { MoraAudio } from '../../modules/mora-native/src/index.ts';
import {
  type AudioEntryRow,
  type AudioPlaybackTier,
  computeTtsCacheKey,
  MIN_VALID_AUDIO_BYTES,
  resolveMpackUriFromWordsDb,
  runAudioPlaybackPipeline,
} from './audioPipeline.ts';
import { getExternalTtsApiKey, loadExternalTtsConfig } from './ttsConfig.ts';

export {
  type AudioEntryRow,
  type AudioPlaybackTier,
  computeTtsCacheKey,
  resolveMpackUriFromWordsDb,
};

function getMobileTtsCacheUri(cacheKey: string): string | null {
  try {
    const file = new File(Paths.document, 'tts-cache', `${cacheKey}.ogg`);
    return file.exists && file.size >= MIN_VALID_AUDIO_BYTES ? file.uri : null;
  } catch {
    return null;
  }
}

function writeMobileTtsCache(cacheKey: string, bytes: Uint8Array): string | null {
  try {
    const cacheDir = new Directory(Paths.document, 'tts-cache');
    if (!cacheDir.exists) {
      cacheDir.create({ intermediates: true, idempotent: true });
    }
    const target = new File(cacheDir, `${cacheKey}.ogg`);
    target.write(bytes);
    return target.uri;
  } catch {
    return null;
  }
}

/**
 * Stops any ongoing word/example playback across both native `.mpack` ExoPlayer and `expo-speech`
 * so rapid card transitions never overlap audio streams.
 */
export function stopWordOrExampleAudio(): void {
  try {
    Speech.stop();
  } catch {
    // ignore
  }
  void MoraAudio.stopClip().catch(() => undefined);
}

export async function playWordOrExampleAudio(params: {
  text: string;
  accent: MpackAccent;
  wordsDb?: DbExecutor | null;
  targetType?: MpackTargetType;
  targetId?: number;
  cachedFileUri?: string | null;
}): Promise<AudioPlaybackTier> {
  return runAudioPlaybackPipeline(params, {
    isNativeAvailable: MoraAudio.isNativeAvailable,
    playClip: async (uri) => {
      try {
        Speech.stop();
      } catch {
        // ignore
      }
      return MoraAudio.playClip(uri);
    },
    speakFallback: (text, accent) => {
      void MoraAudio.stopClip().catch(() => undefined);
      Speech.stop();
      Speech.speak(text, {
        language: accent === 'uk' ? 'en-GB' : 'en-US',
        rate: 0.94,
      });
    },
    getCachedUri: getMobileTtsCacheUri,
    writeCacheBytes: writeMobileTtsCache,
    loadTtsConfig: async () => {
      const [config, apiKey] = await Promise.all([loadExternalTtsConfig(), getExternalTtsApiKey()]);
      return { config, apiKey };
    },
  });
}
