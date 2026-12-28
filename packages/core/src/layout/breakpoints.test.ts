import { describe, expect, it } from 'vitest';
import { computeLayoutMetrics, resolveBreakpointTier } from './index.ts';

describe('Mora Responsive Breakpoints', () => {
  it('classifies compact, medium, and expanded tiers accurately', () => {
    expect(resolveBreakpointTier(390)).toBe('compact');
    expect(resolveBreakpointTier(599)).toBe('compact');
    expect(resolveBreakpointTier(600)).toBe('medium');
    expect(resolveBreakpointTier(839)).toBe('medium');
    expect(resolveBreakpointTier(840)).toBe('expanded');
    expect(resolveBreakpointTier(1280)).toBe('expanded');
  });

  it('enables dual-pane only for expanded tier', () => {
    const phone = computeLayoutMetrics(390, 844);
    expect(phone.isDualPane).toBe(false);
    expect(phone.contentMaxWidth).toBe(390);

    const split = computeLayoutMetrics(720, 900);
    expect(split.isDualPane).toBe(false);
    expect(split.contentMaxWidth).toBe(640);

    const tablet = computeLayoutMetrics(1180, 820);
    expect(tablet.isDualPane).toBe(true);
    expect(tablet.isLandscape).toBe(true);
    expect(tablet.contentMaxWidth).toBe(1240);
  });
});
