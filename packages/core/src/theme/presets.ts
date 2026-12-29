import type { MoraThemeTokensV1 } from './schema.ts';

export const DEFAULT_THEME_ID = 'paper-light' as const;

const COMMON_TYPOGRAPHY = {
  fontSerif:
    '"Newsreader Variable", "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif',
  fontSans:
    '"Inter Variable", "Noto Sans SC", "HarmonyOS Sans SC", "PingFang SC", "Hiragino Sans GB", "Segoe UI Variable Text", system-ui, sans-serif',
  fontMono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
  wordSizeScale: 1.0,
  lineHeightBody: 1.65,
} as const;

export const PAPER_LIGHT_THEME: MoraThemeTokensV1 = {
  schemaVersion: 1,
  id: 'paper-light',
  name: '宣纸',
  description: '柔和暖白纸面与沉静墨色，长时间阅读不刺眼',
  mode: 'paper',
  colors: {
    bgCanvas: '#F2EFE9',
    bgCard: '#FCFBF8',
    bgCardElevated: '#F5F2EB',
    borderSubtle: '#E6E0D6',
    textPrimary: '#1E1A16',
    textSecondary: '#524B42',
    textMuted: '#6A6156',
    accentPrimary: '#2A5C4E',
    statusGood: '#236D4E',
    statusHard: '#945E0F',
    statusAgain: '#A93333',
    statusNew: '#365F80',
    inkDefault: '#26221D',
  },
  glass: {
    enabled: false,
    blurSigma: 0,
    minScrimAlpha: 0,
    maxScrimAlpha: 0,
    autoContrastFloor: 4.5,
  },
  typography: { ...COMMON_TYPOGRAPHY },
  radius: {
    card: 20,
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
  name: '松烟',
  description: '低眩光暖炭灰与柔和象牙字色，适合夜间专注',
  mode: 'dark',
  colors: {
    bgCanvas: '#141619',
    bgCard: '#1C1F24',
    bgCardElevated: '#242830',
    borderSubtle: '#2C313A',
    textPrimary: '#EFECE6',
    textSecondary: '#B3B9C2',
    textMuted: '#919AA6',
    accentPrimary: '#7CB9A6',
    statusGood: '#5EC490',
    statusHard: '#E4B259',
    statusAgain: '#E67676',
    statusNew: '#76B2E3',
    inkDefault: '#ECE8DF',
  },
  glass: {
    enabled: false,
    blurSigma: 0,
    minScrimAlpha: 0,
    maxScrimAlpha: 0,
    autoContrastFloor: 4.5,
  },
  typography: { ...COMMON_TYPOGRAPHY },
  radius: {
    card: 20,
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
  name: '暖雾',
  description: '柔和光影壁纸与浅色磨砂卡片，通透且清晰',
  mode: 'wallpaper-glass',
  colors: {
    bgCanvas: '#E6DDD0',
    bgCard: 'rgba(252, 249, 244, 0.78)',
    bgCardElevated: 'rgba(255, 253, 249, 0.90)',
    borderSubtle: 'rgba(255, 255, 255, 0.48)',
    textPrimary: '#1C1917',
    textSecondary: '#474038',
    textMuted: '#5E554B',
    accentPrimary: '#265447',
    statusGood: '#226A4B',
    statusHard: '#8C580D',
    statusAgain: '#A12E2E',
    statusNew: '#335B7B',
    inkDefault: '#1C1917',
  },
  glass: {
    enabled: true,
    blurSigma: 20,
    minScrimAlpha: 0.36,
    maxScrimAlpha: 0.86,
    autoContrastFloor: 4.5,
  },
  typography: { ...COMMON_TYPOGRAPHY },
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
  name: '暮色',
  description: '夜蓝微光壁纸与深色磨砂卡片，安静不刺眼',
  mode: 'wallpaper-glass',
  colors: {
    bgCanvas: '#141922',
    bgCard: 'rgba(20, 25, 34, 0.74)',
    bgCardElevated: 'rgba(29, 36, 48, 0.88)',
    borderSubtle: 'rgba(255, 255, 255, 0.14)',
    textPrimary: '#F2EFE9',
    textSecondary: '#C5CAD2',
    textMuted: '#98A1AF',
    accentPrimary: '#84C4B0',
    statusGood: '#64CA96',
    statusHard: '#E7B55E',
    statusAgain: '#EA7A7A',
    statusNew: '#7BB5E6',
    inkDefault: '#F0ECE3',
  },
  glass: {
    enabled: true,
    blurSigma: 20,
    minScrimAlpha: 0.36,
    maxScrimAlpha: 0.86,
    autoContrastFloor: 4.5,
  },
  typography: { ...COMMON_TYPOGRAPHY },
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
