import type { DbExecutor } from '@mora/core/db';
import {
  formatDesktopLocalAudioMpackUrl,
  type MpackAccent,
  type MpackTargetType,
} from '@mora/core/mpack';
import { isTauriRuntime } from './tauriBridge.ts';

interface AudioEntryRow {
  pack_id: string;
  offset: number;
  length: number;
}

let sharedAudioEl: HTMLAudioElement | null = null;
let boundWordsDb: DbExecutor | null = null;

export function setDesktopAudioWordsDb(wordsDb: DbExecutor | null): void {
  boundWordsDb = wordsDb;
}

function getAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  return sharedAudioEl;
}

function speakViaWebSpeech(text: string, accent: MpackAccent): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = accent === 'uk' ? 'en-GB' : 'en-US';
    utter.rate = 0.94;
    window.speechSynthesis.speak(utter);
  } catch {
    // Graceful no-op when headless or speech synthesis unavailable
  }
}

async function resolveLocalAudioUrl(
  targetType: MpackTargetType,
  targetId: number,
  accent: MpackAccent,
): Promise<string | null> {
  if (!isTauriRuntime() || !boundWordsDb) return null;
  try {
    const row = await boundWordsDb.queryOne<AudioEntryRow>(
      `SELECT pack_id, offset, length FROM audio_entries
       WHERE target_type = ? AND target_id = ? AND accent = ?;`,
      [targetType, targetId, accent],
    );
    if (!row) return null;
    return formatDesktopLocalAudioMpackUrl(row.pack_id, row.offset, row.length, false);
  } catch {
    return null;
  }
}

/**
 * Plays word or example pronunciation on Desktop:
 * 1. Tauri custom protocol `http://localaudio.localhost/mpack/{packId}/{offset}/{length}` (206 Range `.mpack` Ogg Opus)
 * 2. Fallback to system Web Speech synthesis when offline pack or entry is absent
 */
export async function playDesktopAudio(params: {
  text: string;
  accent: MpackAccent;
  targetType?: MpackTargetType;
  targetId?: number | null;
}): Promise<'mpack' | 'speech'> {
  if (params.targetType && typeof params.targetId === 'number' && params.targetId > 0) {
    const url = await resolveLocalAudioUrl(params.targetType, params.targetId, params.accent);
    if (url) {
      const el = getAudioElement();
      if (el) {
        try {
          if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
          }
          el.pause();
          el.currentTime = 0;
          el.src = url;
          await el.play();
          return 'mpack';
        } catch {
          // Fall back to system speech if codec or playback fails
        }
      }
    }
  }

  speakViaWebSpeech(params.text, params.accent);
  return 'speech';
}
