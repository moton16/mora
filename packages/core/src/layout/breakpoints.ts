export type BreakpointTier = 'compact' | 'medium' | 'expanded';

export const BREAKPOINTS = {
  medium: 600,
  expanded: 840,
} as const;

export interface LayoutMetrics {
  tier: BreakpointTier;
  width: number;
  height: number;
  isLandscape: boolean;
  isDualPane: boolean;
  contentMaxWidth: number;
}

export function resolveBreakpointTier(width: number): BreakpointTier {
  if (width >= BREAKPOINTS.expanded) return 'expanded';
  if (width >= BREAKPOINTS.medium) return 'medium';
  return 'compact';
}

export function computeLayoutMetrics(width: number, height: number): LayoutMetrics {
  const tier = resolveBreakpointTier(width);
  const isDualPane = tier === 'expanded';
  const contentMaxWidth = tier === 'expanded' ? 1240 : tier === 'medium' ? 640 : width;

  return {
    tier,
    width,
    height,
    isLandscape: width > height,
    isDualPane,
    contentMaxWidth,
  };
}
