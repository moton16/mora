import type { MoraThemeTokensV1 } from './schema.ts';

export const DEFAULT_THEME_ID = 'paper-light' as const;

export const PAPER_LIGHT_THEME: MoraThemeTokensV1 = {
  schemaVersion: 1,
  id: 'paper-light',
  name: '极简纸感',
  description: '温润宣纸暖白底色与墨竹强调色，专供平板手写与长时间深度学习',
  mode: 'paper',
  colors: {
    bgCanvas: '#F6F3EC',
    bgCard: '#FFFCF6',
    bgCardElevated: '#FFFFFF',
    borderSubtle: '#E3DCD0',
    textPrimary: '#1F1B16',
    textSecondary: '#5C5449',
    textMuted: '#8B8275',
    accentPrimary: '#2F5D50',
    statusGood: '#2E7D5B',
    statusHard: '#B7791F',
    statusAgain: '#B83B3B',
    statusNew: '#4E7494',
    inkDefault: '#2B2620',
  },
  glass: {
    enabled: false,
    blurSigma: 0,
    minScrimAlpha: 0,
    maxScrimAlpha: 0,
    autoContrastFloor: 4.5,
  },
  typography: {
    fontSerif: '"LXGW WenKai", "Noto Serif SC", "Songti SC", Georgia, serif',
    fontSans: 'Inter, "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    wordSizeScale: 1.0,
    lineHeightBody: 1.65,
  },
  radius: {
    card: 18,
    button: 12,
    pill: 999,
  },
  motion: {
    durationFastMs: 140,
    durationBaseMs: 220,
    reducedMotion: false,
  },
};

export const DARK_FOCUS_THEME: MoraThemeTokensV1 = {
  schemaVersion: 1,
  id: 'dark-focus',
  name: '暗黑专注',
  description: '低眩光深墨岩与柔和象牙字色，适配夜间速刷与沉浸阅读',
  mode: 'dark',
  colors: {
    bgCanvas: '#111316',
    bgCard: '#181B20',
    bgCardElevated: '#20242B',
    borderSubtle: '#2C323C',
    textPrimary: '#ECE9E2',
    textSecondary: '#A6ABB4',
    textMuted: '#6E7682',
    accentPrimary: '#7FB6A4',
    statusGood: '#5CC08C',
    statusHard: '#E0A44A',
    statusAgain: '#E06C6C',
    statusNew: '#6CA6D9',
    inkDefault: '#EAE6DD',
  },
  glass: {
    enabled: false,
    blurSigma: 0,
    minScrimAlpha: 0,
    maxScrimAlpha: 0,
    autoContrastFloor: 4.5,
  },
  typography: {
    fontSerif: '"LXGW WenKai", "Noto Serif SC", "Songti SC", Georgia, serif',
    fontSans: 'Inter, "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    wordSizeScale: 1.0,
    lineHeightBody: 1.65,
  },
  radius: {
    card: 18,
    button: 12,
    pill: 999,
  },
  motion: {
    durationFastMs: 140,
    durationBaseMs: 220,
    reducedMotion: false,
  },
};

export const GLASS_WARM_THEME: MoraThemeTokensV1 = {
  schemaVersion: 1,
  id: 'glass-warm',
  name: '暖书卷毛玻璃',
  description: '离屏模糊意境壁纸叠暖宣纸毛玻璃，自动求解 WCAG ≥ 4.5:1 蒙版',
  mode: 'wallpaper-glass',
  colors: {
    bgCanvas: '#231E19',
    bgCard: 'rgba(250, 246, 239, 0.78)',
    bgCardElevated: 'rgba(255, 252, 247, 0.90)',
    borderSubtle: 'rgba(255, 255, 255, 0.45)',
    textPrimary: '#1C1917',
    textSecondary: '#4A433C',
    textMuted: '#6E6459',
    accentPrimary: '#2A5549',
    statusGood: '#256B4B',
    statusHard: '#9E6310',
    statusAgain: '#A52F2F',
    statusNew: '#3E6584',
    inkDefault: '#1C1917',
  },
  glass: {
    enabled: true,
    blurSigma: 18,
    minScrimAlpha: 0.36,
    maxScrimAlpha: 0.86,
    autoContrastFloor: 4.5,
  },
  typography: {
    fontSerif: '"LXGW WenKai", "Noto Serif SC", "Songti SC", Georgia, serif',
    fontSans: 'Inter, "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    wordSizeScale: 1.0,
    lineHeightBody: 1.65,
  },
  radius: {
    card: 22,
    button: 14,
    pill: 999,
  },
  motion: {
    durationFastMs: 160,
    durationBaseMs: 240,
    reducedMotion: false,
  },
};

export const GLASS_DUSK_THEME: MoraThemeTokensV1 = {
  schemaVersion: 1,
  id: 'glass-dusk',
  name: '暮色书房毛玻璃',
  description: '深蓝夜色与雨窗书房壁纸配暗调磨砂蒙版，柔光通透不刺眼',
  mode: 'wallpaper-glass',
  colors: {
    bgCanvas: '#12161B',
    bgCard: 'rgba(20, 24, 30, 0.74)',
    bgCardElevated: 'rgba(28, 34, 42, 0.88)',
    borderSubtle: 'rgba(255, 255, 255, 0.14)',
    textPrimary: '#F3EFE7',
    textSecondary: '#C1C6CE',
    textMuted: '#8E96A3',
    accentPrimary: '#84C1AE',
    statusGood: '#63C995',
    statusHard: '#E5AE58',
    statusAgain: '#E87777',
    statusNew: '#77B1E3',
    inkDefault: '#F0ECE3',
  },
  glass: {
    enabled: true,
    blurSigma: 18,
    minScrimAlpha: 0.36,
    maxScrimAlpha: 0.86,
    autoContrastFloor: 4.5,
  },
  typography: {
    fontSerif: '"LXGW WenKai", "Noto Serif SC", "Songti SC", Georgia, serif',
    fontSans: 'Inter, "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    wordSizeScale: 1.0,
    lineHeightBody: 1.65,
  },
  radius: {
    card: 22,
    button: 14,
    pill: 999,
  },
  motion: {
    durationFastMs: 160,
    durationBaseMs: 240,
    reducedMotion: false,
  },
};

export const PRESET_THEMES: readonly MoraThemeTokensV1[] = [
  PAPER_LIGHT_THEME,
  DARK_FOCUS_THEME,
  GLASS_WARM_THEME,
  GLASS_DUSK_THEME,
] as const;

export function getPresetThemeById(id: string): MoraThemeTokensV1 | undefined {
  return PRESET_THEMES.find((theme) => theme.id === id);
}
