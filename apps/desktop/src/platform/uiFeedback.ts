export type DesktopSoundCue = 'tap' | 'soft' | 'correct' | 'wrong' | 'complete';

export interface DesktopFeedbackPrefs {
  soundEffectsEnabled: boolean;
  autoPlayAudio: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_DESKTOP_FEEDBACK_PREFS: DesktopFeedbackPrefs = {
  soundEffectsEnabled: true,
  autoPlayAudio: true,
  reducedMotion: false,
};

const STORAGE_KEY = 'mora.localUiPrefs.v1';

export function loadDesktopFeedbackPrefs(): DesktopFeedbackPrefs {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_DESKTOP_FEEDBACK_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DESKTOP_FEEDBACK_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopFeedbackPrefs>;
    return {
      soundEffectsEnabled:
        typeof parsed.soundEffectsEnabled === 'boolean'
          ? parsed.soundEffectsEnabled
          : DEFAULT_DESKTOP_FEEDBACK_PREFS.soundEffectsEnabled,
      autoPlayAudio:
        typeof parsed.autoPlayAudio === 'boolean'
          ? parsed.autoPlayAudio
          : DEFAULT_DESKTOP_FEEDBACK_PREFS.autoPlayAudio,
      reducedMotion:
        typeof parsed.reducedMotion === 'boolean'
          ? parsed.reducedMotion
          : DEFAULT_DESKTOP_FEEDBACK_PREFS.reducedMotion,
    };
  } catch {
    return { ...DEFAULT_DESKTOP_FEEDBACK_PREFS };
  }
}

export function saveDesktopFeedbackPrefs(prefs: DesktopFeedbackPrefs): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota / private mode failures
  }
}

interface SynthNote {
  offsetSec: number;
  freqStart: number;
  freqEnd: number;
  durationSec: number;
  gain: number;
}

const CUE_RECIPES: Record<DesktopSoundCue, readonly SynthNote[]> = {
  tap: [{ offsetSec: 0, freqStart: 640, freqEnd: 440, durationSec: 0.032, gain: 0.045 }],
  soft: [{ offsetSec: 0, freqStart: 659.25, freqEnd: 648, durationSec: 0.072, gain: 0.06 }],
  correct: [
    { offsetSec: 0, freqStart: 587.33, freqEnd: 587.33, durationSec: 0.085, gain: 0.06 },
    { offsetSec: 0.044, freqStart: 880, freqEnd: 880, durationSec: 0.11, gain: 0.075 },
  ],
  wrong: [{ offsetSec: 0, freqStart: 293.66, freqEnd: 228, durationSec: 0.125, gain: 0.085 }],
  complete: [
    { offsetSec: 0, freqStart: 587.33, freqEnd: 587.33, durationSec: 0.12, gain: 0.055 },
    { offsetSec: 0.062, freqStart: 739.99, freqEnd: 739.99, durationSec: 0.13, gain: 0.06 },
    { offsetSec: 0.124, freqStart: 880, freqEnd: 880, durationSec: 0.18, gain: 0.072 },
  ],
};

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => undefined);
  }
  return sharedCtx;
}

/**
 * Plays a warm, restrained Web Audio cue completely isolated from `sharedAudioEl`
 * word pronunciation playback. Safely no-ops when disabled or in headless tests.
 */
export function playDesktopUiSound(
  cue: DesktopSoundCue,
  enabled: boolean,
  ctxOverride?: AudioContext | null,
): boolean {
  if (!enabled) return false;
  const ctx = ctxOverride !== undefined ? ctxOverride : getAudioContext();
  if (!ctx) return false;

  const recipe = CUE_RECIPES[cue];
  if (!recipe) return false;

  try {
    const baseTime = ctx.currentTime + 0.002;
    for (const note of recipe) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = 'sine';

      const startAt = baseTime + note.offsetSec;
      const endAt = startAt + note.durationSec;

      osc.frequency.setValueAtTime(note.freqStart, startAt);
      if (note.freqEnd !== note.freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, note.freqEnd), endAt);
      }

      gainNode.gain.setValueAtTime(0.0001, startAt);
      gainNode.gain.linearRampToValueAtTime(note.gain, startAt + 0.004);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, endAt);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(endAt + 0.01);
    }
    return true;
  } catch {
    return false;
  }
}
