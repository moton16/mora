import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DESKTOP_FEEDBACK_PREFS,
  loadDesktopFeedbackPrefs,
  playDesktopUiSound,
} from './uiFeedback.ts';

function createFakeAudioContext() {
  const oscCalls: Array<{ freq: number; rampTo?: number }> = [];
  const ctx = {
    currentTime: 1.0,
    state: 'running',
    destination: {},
    resume: vi.fn(async () => undefined),
    createOscillator: vi.fn(() => {
      const entry: { freq: number; rampTo?: number } = { freq: 0 };
      oscCalls.push(entry);
      return {
        type: 'sine',
        frequency: {
          setValueAtTime: vi.fn((f: number) => {
            entry.freq = f;
          }),
          exponentialRampToValueAtTime: vi.fn((f: number) => {
            entry.rampTo = f;
          }),
        },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    })),
  };
  return { ctx: ctx as unknown as AudioContext, oscCalls };
}

describe('Desktop Web Audio UI feedback', () => {
  it('returns default local prefs cleanly in non-browser environment', () => {
    expect(loadDesktopFeedbackPrefs()).toEqual(DEFAULT_DESKTOP_FEEDBACK_PREFS);
  });

  it('skips synthesis when sound effects are disabled', () => {
    const { ctx, oscCalls } = createFakeAudioContext();
    expect(playDesktopUiSound('correct', false, ctx)).toBe(false);
    expect(oscCalls).toHaveLength(0);
  });

  it('synthesizes distinct note patterns for correct, wrong, soft, and complete cues', () => {
    const ok = createFakeAudioContext();
    expect(playDesktopUiSound('correct', true, ok.ctx)).toBe(true);
    expect(ok.oscCalls.map((n) => Math.round(n.freq))).toEqual([587, 880]);

    const miss = createFakeAudioContext();
    expect(playDesktopUiSound('wrong', true, miss.ctx)).toBe(true);
    expect(miss.oscCalls).toHaveLength(1);
    expect(Math.round(miss.oscCalls[0]?.freq ?? 0)).toBe(294);
    expect(Math.round(miss.oscCalls[0]?.rampTo ?? 0)).toBe(228);

    const done = createFakeAudioContext();
    expect(playDesktopUiSound('complete', true, done.ctx)).toBe(true);
    expect(done.oscCalls).toHaveLength(3);
  });

  it('safely no-ops when AudioContext is unavailable', () => {
    expect(playDesktopUiSound('tap', true, null)).toBe(false);
  });
});
