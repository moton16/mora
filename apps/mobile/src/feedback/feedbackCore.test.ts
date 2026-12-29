import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MOBILE_FEEDBACK_PREFS,
  dispatchFeedbackEvent,
  makeSoftTint,
  parseMobileFeedbackPrefs,
} from './feedbackCore.ts';

describe('Mobile sensory feedback core', () => {
  it('maps distinct study outcomes to differentiated sound and haptic cues', () => {
    const sink = {
      playUiSound: vi.fn(),
      triggerHaptic: vi.fn(),
    };
    const prefs = { soundEffectsEnabled: true, hapticsEnabled: true };

    dispatchFeedbackEvent('correct', prefs, sink);
    expect(sink.playUiSound).toHaveBeenLastCalledWith('correct');
    expect(sink.triggerHaptic).toHaveBeenLastCalledWith('positive');

    dispatchFeedbackEvent('wrong', prefs, sink);
    expect(sink.playUiSound).toHaveBeenLastCalledWith('wrong');
    expect(sink.triggerHaptic).toHaveBeenLastCalledWith('negative');

    dispatchFeedbackEvent('soft', prefs, sink);
    expect(sink.playUiSound).toHaveBeenLastCalledWith('soft');
    expect(sink.triggerHaptic).toHaveBeenLastCalledWith('neutral');

    dispatchFeedbackEvent('complete', prefs, sink);
    expect(sink.playUiSound).toHaveBeenLastCalledWith('complete');
    expect(sink.triggerHaptic).toHaveBeenLastCalledWith('complete');
  });

  it('keeps tap feedback tactile-only so navigation does not become noisy', () => {
    const sink = {
      playUiSound: vi.fn(),
      triggerHaptic: vi.fn(),
    };
    dispatchFeedbackEvent('tap', { soundEffectsEnabled: true, hapticsEnabled: true }, sink);
    expect(sink.triggerHaptic).toHaveBeenCalledWith('tap');
    expect(sink.playUiSound).not.toHaveBeenCalled();
  });

  it('strictly honors independent sound and haptic toggles', () => {
    const sink = {
      playUiSound: vi.fn(),
      triggerHaptic: vi.fn(),
    };
    dispatchFeedbackEvent('correct', { soundEffectsEnabled: false, hapticsEnabled: true }, sink);
    expect(sink.triggerHaptic).toHaveBeenCalledWith('positive');
    expect(sink.playUiSound).not.toHaveBeenCalled();

    sink.playUiSound.mockClear();
    sink.triggerHaptic.mockClear();

    dispatchFeedbackEvent('wrong', { soundEffectsEnabled: true, hapticsEnabled: false }, sink);
    expect(sink.playUiSound).toHaveBeenCalledWith('wrong');
    expect(sink.triggerHaptic).not.toHaveBeenCalled();
  });

  it('parses local feedback preferences safely with fallback defaults', () => {
    expect(parseMobileFeedbackPrefs(null)).toEqual(DEFAULT_MOBILE_FEEDBACK_PREFS);
    expect(parseMobileFeedbackPrefs('{bad json')).toEqual(DEFAULT_MOBILE_FEEDBACK_PREFS);
    expect(
      parseMobileFeedbackPrefs(JSON.stringify({ soundEffectsEnabled: false, reducedMotion: true })),
    ).toEqual({
      soundEffectsEnabled: false,
      hapticsEnabled: true,
      autoPlayAudio: true,
      reducedMotion: true,
    });
  });

  it('computes calm soft-tint rgba colors from theme hex tokens', () => {
    expect(makeSoftTint('#256E4E', false)).toBe('rgba(37, 110, 78, 0.110)');
    expect(makeSoftTint('#A63232', true, 0.04)).toBe('rgba(166, 50, 50, 0.220)');
    expect(makeSoftTint('not-a-color', false)).toBe('transparent');
  });
});
