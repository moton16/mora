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

export function stopDesktopAudio(): void {
  if (sharedAudioEl) {
    try {
      sharedAudioEl.pause();
      sharedAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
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

function speakViaWebSpeechAndWait(
  text: string,
  accent: MpackAccent,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return new Promise((resolve) => {
      const ms = Math.min(2400, Math.max(700, text.length * 65));
      const t = window.setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          window.clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const onAbort = () => {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      finish();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = accent === 'uk' ? 'en-GB' : 'en-US';
      utter.rate = 0.94;
      utter.onend = () => {
        signal?.removeEventListener('abort', onAbort);
        finish();
      };
      utter.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        finish();
      };
      window.speechSynthesis.speak(utter);
      // Safety fallback in case browser speech synthesis never fires onend
      window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        finish();
      }, 15_000);
    } catch {
      signal?.removeEventListener('abort', onAbort);
      finish();
    }
  });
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

/**
 * Plays pronunciation and resolves once playback finishes (or is aborted via `signal`).
 * Used by Walkman sequential playback loop.
 */
export async function playDesktopAudioAndWait(params: {
  text: string;
  accent: MpackAccent;
  targetType?: MpackTargetType;
  targetId?: number | null;
  signal?: AbortSignal;
}): Promise<'mpack' | 'speech'> {
  if (params.signal?.aborted) return 'speech';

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

          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
              el.removeEventListener('ended', onDone);
              el.removeEventListener('error', onErr);
              params.signal?.removeEventListener('abort', onAbort);
            };
            const onDone = () => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve();
            };
            const onErr = () => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(new Error('Audio element error'));
            };
            const onAbort = () => {
              el.pause();
              onDone();
            };
            el.addEventListener('ended', onDone, { once: true });
            el.addEventListener('error', onErr, { once: true });
            params.signal?.addEventListener('abort', onAbort, { once: true });
            el.play().catch((err) => {
              if (!settled) {
                settled = true;
                cleanup();
                reject(err);
              }
            });
          });
          return 'mpack';
        } catch {
          if (params.signal?.aborted) return 'mpack';
          // Fall back to system speech
        }
      }
    }
  }

  await speakViaWebSpeechAndWait(params.text, params.accent, params.signal);
  return 'speech';
}
