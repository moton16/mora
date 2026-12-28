import type { GlassScrimSolution, MoraThemeTokensV1, WallpaperLumaSample } from '@mora/core/theme';
import { parseColorToRgba } from '@mora/core/theme';

export interface WallpaperPreset {
  id: string;
  name: string;
  subtitle: string;
  /** CSS multi-layer gradient simulating an offscreen 360px sigma=18 baked wallpaper */
  cssBackdrop: string;
  sample: WallpaperLumaSample;
}

export const WALLPAPER_PRESETS: readonly WallpaperPreset[] = [
  {
    id: 'mist-mountain',
    name: '山岚晨雾',
    subtitle: '偏亮暖灰 · 浅磨砂自动校对',
    cssBackdrop:
      'radial-gradient(circle at 18% 22%, rgba(237, 229, 212, 0.96) 0%, transparent 52%), radial-gradient(circle at 82% 28%, rgba(182, 202, 194, 0.90) 0%, transparent 55%), radial-gradient(circle at 50% 85%, rgba(118, 138, 128, 0.85) 0%, transparent 62%), linear-gradient(155deg, #d7dfd8 0%, #c8c1b2 48%, #7d8e84 100%)',
    sample: { avgLuma: 0.61, p10Luma: 0.28, p90Luma: 0.86 },
  },
  {
    id: 'bamboo-courtyard',
    name: '青瓦竹影',
    subtitle: '中明度冷青 · 兼顾明暗过渡',
    cssBackdrop:
      'radial-gradient(circle at 25% 18%, rgba(162, 194, 178, 0.85) 0%, transparent 48%), radial-gradient(circle at 78% 72%, rgba(56, 86, 76, 0.92) 0%, transparent 55%), radial-gradient(circle at 42% 60%, rgba(210, 216, 206, 0.62) 0%, transparent 50%), linear-gradient(140deg, #647c72 0%, #3a524a 52%, #24332f 100%)',
    sample: { avgLuma: 0.34, p10Luma: 0.09, p90Luma: 0.64 },
  },
  {
    id: 'dusk-study',
    name: '暮色书房',
    subtitle: '低明度夜蓝 · 深磨砂柔光',
    cssBackdrop:
      'radial-gradient(circle at 75% 24%, rgba(186, 134, 88, 0.42) 0%, transparent 45%), radial-gradient(circle at 22% 76%, rgba(44, 66, 92, 0.88) 0%, transparent 58%), linear-gradient(160deg, #1b2431 0%, #161d28 50%, #241f1e 100%)',
    sample: { avgLuma: 0.12, p10Luma: 0.03, p90Luma: 0.29 },
  },
  {
    id: 'autumn-window',
    name: '秋林窗影',
    subtitle: '高反差明暗 · 触发安全升 Alpha',
    cssBackdrop:
      'radial-gradient(circle at 72% 20%, rgba(248, 224, 184, 0.96) 0%, transparent 44%), radial-gradient(circle at 20% 78%, rgba(42, 28, 22, 0.95) 0%, transparent 52%), radial-gradient(circle at 52% 48%, rgba(176, 108, 66, 0.72) 0%, transparent 52%), linear-gradient(135deg, #c79367 0%, #5a3829 60%, #221712 100%)',
    sample: { avgLuma: 0.44, p10Luma: 0.04, p90Luma: 0.89 },
  },
] as const;

function tintFromColor(color: string, alpha: number): string {
  const { r, g, b } = parseColorToRgba(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyThemeToCssVars(
  theme: MoraThemeTokensV1,
  glassSolution?: GlassScrimSolution | null,
): void {
  const root = document.documentElement.style;
  const isGlass = theme.mode === 'wallpaper-glass' && theme.glass.enabled;

  const bgCard = isGlass && glassSolution ? glassSolution.scrimRgba : theme.colors.bgCard;
  const bgElevated =
    isGlass && glassSolution ? glassSolution.elevatedRgba : theme.colors.bgCardElevated;
  const textPrimary =
    isGlass && glassSolution ? glassSolution.textPrimaryHex : theme.colors.textPrimary;
  const textSecondary =
    isGlass && glassSolution ? glassSolution.textSecondaryHex : theme.colors.textSecondary;
  const textMuted = isGlass && glassSolution ? glassSolution.textMutedHex : theme.colors.textMuted;
  const borderSubtle =
    isGlass && glassSolution ? glassSolution.borderSubtleRgba : theme.colors.borderSubtle;

  const isDarkSurface =
    theme.mode === 'dark' || (isGlass && glassSolution?.polarity === 'dark-scrim');
  const tintAlpha = isDarkSurface ? 0.16 : 0.1;

  root.setProperty('--mora-bg-canvas', theme.colors.bgCanvas);
  root.setProperty('--mora-bg-card', bgCard);
  root.setProperty('--mora-bg-elevated', bgElevated);
  root.setProperty('--mora-border-subtle', borderSubtle);
  root.setProperty('--mora-text-primary', textPrimary);
  root.setProperty('--mora-text-secondary', textSecondary);
  root.setProperty('--mora-text-muted', textMuted);
  root.setProperty('--mora-accent', theme.colors.accentPrimary);
  root.setProperty('--mora-accent-soft', tintFromColor(theme.colors.accentPrimary, tintAlpha));
  root.setProperty('--mora-good', theme.colors.statusGood);
  root.setProperty('--mora-good-soft', tintFromColor(theme.colors.statusGood, tintAlpha));
  root.setProperty('--mora-hard', theme.colors.statusHard);
  root.setProperty('--mora-hard-soft', tintFromColor(theme.colors.statusHard, tintAlpha));
  root.setProperty('--mora-again', theme.colors.statusAgain);
  root.setProperty('--mora-again-soft', tintFromColor(theme.colors.statusAgain, tintAlpha));
  root.setProperty('--mora-new', theme.colors.statusNew);
  root.setProperty('--mora-new-soft', tintFromColor(theme.colors.statusNew, tintAlpha));
  root.setProperty('--mora-ink-default', theme.colors.inkDefault);

  root.setProperty('--mora-font-serif', theme.typography.fontSerif);
  root.setProperty('--mora-font-sans', theme.typography.fontSans);
  root.setProperty('--mora-font-mono', theme.typography.fontMono);
  root.setProperty('--mora-word-size-scale', String(theme.typography.wordSizeScale));
  root.setProperty('--mora-line-height', String(theme.typography.lineHeightBody));

  root.setProperty('--mora-radius-card', `${theme.radius.card}px`);
  root.setProperty('--mora-radius-btn', `${theme.radius.button}px`);
  root.setProperty('--mora-radius-pill', `${theme.radius.pill}px`);

  const fastMs = theme.motion.reducedMotion ? 0 : theme.motion.durationFastMs;
  const baseMs = theme.motion.reducedMotion ? 0 : theme.motion.durationBaseMs;
  root.setProperty('--mora-duration-fast', `${fastMs}ms`);
  root.setProperty('--mora-duration-base', `${baseMs}ms`);
  root.setProperty('--mora-glass-blur', isGlass ? `${theme.glass.blurSigma}px` : '0px');
  root.setProperty(
    '--mora-shadow-card',
    isDarkSurface ? '0 10px 30px rgba(0, 0, 0, 0.28)' : '0 8px 26px rgba(31, 27, 22, 0.06)',
  );
}
