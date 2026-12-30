import type { MoraThemeSemantics, MoraThemeTokensV1 } from '@mora/core/theme';
import type { ViewStyle } from 'react-native';

/**
 * Shared card surface styling aligned with Design System v2 Principle 3:
 * - Solid themes (`paper` / `dark`): borderless layered elevation (`borderWidth: 0`).
 * - Glass themes (`wallpaper-glass`): 1px specular border and `elevation: 0` on Android
 *   to avoid Material's muddy gray shadow bleeding underneath translucent rgba fills.
 */
export function getCardSurfaceStyle(
  theme: MoraThemeTokensV1,
  semantics: MoraThemeSemantics,
  options?: { radius?: number; elevated?: boolean },
): ViewStyle {
  const backgroundColor = options?.elevated ? theme.colors.bgCardElevated : theme.colors.bgCard;
  const borderRadius = options?.radius ?? theme.radius.card;

  if (semantics.isGlassSurface) {
    return {
      backgroundColor,
      borderRadius,
      borderWidth: 1,
      borderColor: theme.colors.borderSubtle,
      shadowColor: '#1C1814',
      shadowOpacity: semantics.isDarkSurface ? 0.24 : 0.05,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 2 },
      elevation: 0,
    };
  }

  return {
    backgroundColor,
    borderRadius,
    borderWidth: 0,
    shadowColor: semantics.isDarkSurface ? '#000000' : '#1C1814',
    shadowOpacity: semantics.isDarkSurface ? 0.28 : 0.05,
    shadowRadius: semantics.isDarkSurface ? 16 : 12,
    shadowOffset: { width: 0, height: semantics.isDarkSurface ? 6 : 2 },
    elevation: semantics.isDarkSurface ? 4 : 2,
  };
}
