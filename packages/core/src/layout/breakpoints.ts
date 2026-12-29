export type BreakpointTier = 'compact' | 'medium' | 'expanded';

export const BREAKPOINTS = {
  medium: 640,
  expanded: 1024,
} as const;

export interface LayoutMetrics {
  tier: BreakpointTier;
  width: number;
  height: number;
  isLandscape: boolean;
  hasRail: boolean;
  contentMaxWidth: number;
}

export function resolveBreakpointTier(width: number): BreakpointTier {
  if (width >= BREAKPOINTS.expanded) return 'expanded';
  if (width >= BREAKPOINTS.medium) return 'medium';
  return 'compact';
}

export function computeLayoutMetrics(width: number, height: number): LayoutMetrics {
  const tier = resolveBreakpointTier(width);
  const hasRail = tier === 'expanded';
  const contentMaxWidth = tier === 'expanded' ? 1120 : tier === 'medium' ? 620 : width;

  return {
    tier,
    width,
    height,
    isLandscape: width > height,
    hasRail,
    contentMaxWidth,
  };
}
