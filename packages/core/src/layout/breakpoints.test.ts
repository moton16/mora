import { describe, expect, it } from 'vitest';
import { computeLayoutMetrics, resolveBreakpointTier } from './index.ts';

describe('Mora Responsive Breakpoints', () => {
  it('classifies compact, medium, and expanded tiers accurately', () => {
    expect(resolveBreakpointTier(390)).toBe('compact');
    expect(resolveBreakpointTier(639)).toBe('compact');
    expect(resolveBreakpointTier(640)).toBe('medium');
    expect(resolveBreakpointTier(1023)).toBe('medium');
    expect(resolveBreakpointTier(1024)).toBe('expanded');
    expect(resolveBreakpointTier(1280)).toBe('expanded');
  });

  it('enables side rail only for expanded tier', () => {
    const phone = computeLayoutMetrics(390, 844);
    expect(phone.hasRail).toBe(false);
    expect(phone.contentMaxWidth).toBe(390);

    const split = computeLayoutMetrics(744, 960);
    expect(split.hasRail).toBe(false);
    expect(split.contentMaxWidth).toBe(620);

    const tablet = computeLayoutMetrics(1180, 760);
    expect(tablet.hasRail).toBe(true);
    expect(tablet.isLandscape).toBe(true);
    expect(tablet.contentMaxWidth).toBe(1120);
  });
});
