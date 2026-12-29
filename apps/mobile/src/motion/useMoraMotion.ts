import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { useMoraGlassSolution, useMoraTheme, useMoraThemeRaw } from '../theme/ThemeProvider.tsx';

export interface MoraMotionConfig {
  reduced: boolean;
  fastMs: number;
  baseMs: number;
  isDarkSurface: boolean;
}

/**
 * Bridges `@mora/core/theme`'s `motion` token, OS-level `Reduce Motion`, and Mora's local
 * "减弱动效" toggle into one lightweight hook for all Reanimated interactions.
 */
export function useMoraMotion(): MoraMotionConfig {
  const theme = useMoraTheme();
  const rawTheme = useMoraThemeRaw();
  const glassSolution = useMoraGlassSolution();
  const userReducedMotion = useMobileStudyStore((s) => s.reducedMotion);
  const [osReducedMotion, setOsReducedMotion] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setOsReducedMotion(Boolean(enabled));
      })
      .catch(() => undefined);

    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setOsReducedMotion(Boolean(enabled));
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  const reduced = Boolean(theme.motion.reducedMotion || osReducedMotion || userReducedMotion);
  const isDarkSurface =
    rawTheme.mode === 'dark' ||
    (rawTheme.mode === 'wallpaper-glass' && glassSolution?.polarity === 'dark-scrim');

  return {
    reduced,
    fastMs: reduced ? 0 : theme.motion.durationFastMs,
    baseMs: reduced ? 0 : theme.motion.durationBaseMs,
    isDarkSurface,
  };
}
