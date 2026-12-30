import type { GlassScrimSolution, MoraThemeTokensV1, WallpaperLumaSample } from '@mora/core/theme';
import { deriveThemeSemantics, parseColorToRgba } from '@mora/core/theme';

export interface WallpaperPreset {
  id: string;
  name: string;
  cssBackdrop: string;
  sample: WallpaperLumaSample;
}

export const WALLPAPER_PRESETS: readonly WallpaperPreset[] = [
  {
    id: 'mist-mountain',
    name: '晨雾',
    cssBackdrop:
      'radial-gradient(circle at 20% 22%, rgba(242, 236, 224, 0.94) 0%, transparent 56%), radial-gradient(circle at 82% 28%, rgba(188, 206, 198, 0.88) 0%, transparent 58%), radial-gradient(circle at 50% 88%, rgba(126, 146, 138, 0.82) 0%, transparent 64%), linear-gradient(155deg, #dce2dc 0%, #cfc9bc 48%, #8b9b92 100%)',
    sample: { avgLuma: 0.62, p10Luma: 0.3, p90Luma: 0.87 },
  },
  {
    id: 'bamboo-courtyard',
    name: '竹影',
    cssBackdrop:
      'radial-gradient(circle at 26% 18%, rgba(170, 198, 184, 0.84) 0%, transparent 50%), radial-gradient(circle at 78% 76%, rgba(62, 92, 82, 0.92) 0%, transparent 58%), linear-gradient(142deg, #6b847a 0%, #3f5850 54%, #263632 100%)',
    sample: { avgLuma: 0.34, p10Luma: 0.09, p90Luma: 0.64 },
  },
  {
    id: 'dusk-study',
    name: '暮蓝',
    cssBackdrop:
      'radial-gradient(circle at 76% 24%, rgba(176, 132, 92, 0.36) 0%, transparent 48%), radial-gradient(circle at 22% 76%, rgba(44, 68, 96, 0.88) 0%, transparent 60%), linear-gradient(160deg, #1b2432 0%, #151c27 52%, #231f20 100%)',
    sample: { avgLuma: 0.12, p10Luma: 0.03, p90Luma: 0.29 },
  },
  {
    id: 'autumn-window',
    name: '秋光',
    cssBackdrop:
      'radial-gradient(circle at 74% 20%, rgba(246, 224, 188, 0.92) 0%, transparent 48%), radial-gradient(circle at 20% 80%, rgba(48, 34, 28, 0.92) 0%, transparent 54%), linear-gradient(135deg, #c99a70 0%, #634030 60%, #261b16 100%)',
    sample: { avgLuma: 0.44, p10Luma: 0.04, p90Luma: 0.88 },
  },
] as const;

function tintFromColor(color: string, alpha: number): string {
  const { r, g, b } = parseColorToRgba(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ThemeRuntimePrefs {
  fontStyle: 'sans' | 'serif';
  wordSize: 'normal' | 'large';
  reducedMotion?: boolean;
}

export function applyThemeToCssVars(
  theme: MoraThemeTokensV1,
  glassSolution?: GlassScrimSolution | null,
  prefs: ThemeRuntimePrefs = { fontStyle: 'sans', wordSize: 'normal', reducedMotion: false },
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

  const semantics = deriveThemeSemantics(theme, glassSolution);
  const isDarkSurface = semantics.isDarkSurface;
  const tintAlpha = isDarkSurface ? 0.16 : 0.09;

  root.setProperty('--mora-bg-canvas', theme.colors.bgCanvas);
  root.setProperty('--mora-bg-card', bgCard);
  root.setProperty('--mora-bg-elevated', bgElevated);
  root.setProperty('--mora-border-subtle', borderSubtle);
  root.setProperty('--mora-text-primary', textPrimary);
  root.setProperty('--mora-text-secondary', textSecondary);
  root.setProperty('--mora-text-muted', textMuted);
  root.setProperty('--mora-accent', theme.colors.accentPrimary);
  root.setProperty('--mora-on-accent', semantics.onAccent);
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

  const wordFont =
    prefs.fontStyle === 'serif' ? theme.typography.fontSerif : theme.typography.fontSans;
  const wordScale = (prefs.wordSize === 'large' ? 1.12 : 1) * theme.typography.wordSizeScale;

  root.setProperty('--mora-font-word', wordFont);
  root.setProperty('--mora-font-serif', theme.typography.fontSerif);
  root.setProperty('--mora-font-sans', theme.typography.fontSans);
  root.setProperty('--mora-font-mono', theme.typography.fontMono);
  root.setProperty('--mora-word-size-scale', String(wordScale));
  root.setProperty('--mora-line-height', String(theme.typography.lineHeightBody));

  root.setProperty('--mora-radius-card', `${theme.radius.card}px`);
  root.setProperty('--mora-radius-btn', `${theme.radius.button}px`);
  root.setProperty('--mora-radius-pill', `${theme.radius.pill}px`);

  const isReduced = Boolean(theme.motion.reducedMotion || prefs.reducedMotion);
  const fastMs = isReduced ? 0 : theme.motion.durationFastMs;
  const baseMs = isReduced ? 0 : theme.motion.durationBaseMs;
  root.setProperty('--mora-duration-fast', `${fastMs}ms`);
  root.setProperty('--mora-duration-base', `${baseMs}ms`);
  document.documentElement.classList.toggle('is-reduced-motion', isReduced);
  root.setProperty('--mora-glass-blur', isGlass ? `${theme.glass.blurSigma}px` : '0px');
  root.setProperty(
    '--mora-shadow-card',
    isDarkSurface ? '0 8px 28px rgba(0, 0, 0, 0.28)' : '0 2px 14px rgba(28, 24, 20, 0.045)',
  );
  root.setProperty(
    '--mora-shadow-float',
    isDarkSurface ? '0 16px 40px rgba(0, 0, 0, 0.42)' : '0 12px 32px rgba(28, 24, 20, 0.1)',
  );
}
