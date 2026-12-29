import { computeLayoutMetrics, type LayoutMetrics } from '@mora/core/layout';
import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';

export function useBreakpoint(): LayoutMetrics {
  const { width, height } = useWindowDimensions();
  return useMemo(() => computeLayoutMetrics(width, height), [width, height]);
}
