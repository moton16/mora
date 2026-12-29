import { parseColorToRgba } from '@mora/core/theme';
import type { HapticKind, UiSoundCue } from '../../modules/mora-native/src/index.ts';

export type FeedbackEvent = 'tap' | 'select' | 'correct' | 'soft' | 'wrong' | 'complete' | 'toggle';

export interface MobileFeedbackPrefs {
  soundEffectsEnabled: boolean;
  hapticsEnabled: boolean;
  autoPlayAudio: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_MOBILE_FEEDBACK_PREFS: MobileFeedbackPrefs = {
  soundEffectsEnabled: true,
  hapticsEnabled: true,
  autoPlayAudio: true,
  reducedMotion: false,
};

export interface FeedbackSink {
  playUiSound: (cue: UiSoundCue) => void;
  triggerHaptic: (kind: HapticKind) => void;
}

interface EventMapping {
  sound?: UiSoundCue;
  haptic?: HapticKind;
}

const FEEDBACK_EVENT_MAP: Record<FeedbackEvent, EventMapping> = {
  tap: { haptic: 'tap' },
  select: { sound: 'tap', haptic: 'select' },
  toggle: { sound: 'tap', haptic: 'tap' },
  correct: { sound: 'correct', haptic: 'positive' },
  soft: { sound: 'soft', haptic: 'neutral' },
  wrong: { sound: 'wrong', haptic: 'negative' },
  complete: { sound: 'complete', haptic: 'complete' },
};

/**
 * Pure dispatcher that translates high-level study/UI semantics into restrained
 * tactile + audio cues while respecting local user toggles.
 */
export function dispatchFeedbackEvent(
  event: FeedbackEvent,
  prefs: Pick<MobileFeedbackPrefs, 'soundEffectsEnabled' | 'hapticsEnabled'>,
  sink: FeedbackSink,
): void {
  const mapping = FEEDBACK_EVENT_MAP[event];
  if (!mapping) return;
  if (prefs.hapticsEnabled && mapping.haptic) {
    sink.triggerHaptic(mapping.haptic);
  }
  if (prefs.soundEffectsEnabled && mapping.sound) {
    sink.playUiSound(mapping.sound);
  }
}

/**
 * Parses a persisted JSON value for local device-only UI feedback prefs with safe defaults.
 */
export function parseMobileFeedbackPrefs(rawJson: string | null | undefined): MobileFeedbackPrefs {
  if (!rawJson) return { ...DEFAULT_MOBILE_FEEDBACK_PREFS };
  try {
    const parsed = JSON.parse(rawJson) as Partial<MobileFeedbackPrefs>;
    return {
      soundEffectsEnabled:
        typeof parsed.soundEffectsEnabled === 'boolean'
          ? parsed.soundEffectsEnabled
          : DEFAULT_MOBILE_FEEDBACK_PREFS.soundEffectsEnabled,
      hapticsEnabled:
        typeof parsed.hapticsEnabled === 'boolean'
          ? parsed.hapticsEnabled
          : DEFAULT_MOBILE_FEEDBACK_PREFS.hapticsEnabled,
      autoPlayAudio:
        typeof parsed.autoPlayAudio === 'boolean'
          ? parsed.autoPlayAudio
          : DEFAULT_MOBILE_FEEDBACK_PREFS.autoPlayAudio,
      reducedMotion:
        typeof parsed.reducedMotion === 'boolean'
          ? parsed.reducedMotion
          : DEFAULT_MOBILE_FEEDBACK_PREFS.reducedMotion,
    };
  } catch {
    return { ...DEFAULT_MOBILE_FEEDBACK_PREFS };
  }
}

/**
 * Computes a calm theme-consistent tinted surface color from any semantic token color.
 */
export function makeSoftTint(color: string, isDark: boolean, boost = 0): string {
  try {
    const { r, g, b } = parseColorToRgba(color);
    const alpha = Math.min(0.32, (isDark ? 0.18 : 0.11) + boost);
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  } catch {
    return 'transparent';
  }
}
