import { z } from 'zod';

const COLOR_REGEX =
  /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\))$/;

export const HexOrRgbaSchema = z
  .string()
  .regex(COLOR_REGEX, 'Color must be #RRGGBB, #RRGGBBAA, rgb(...), or rgba(...)');

export const ThemeModeSchema = z.enum(['paper', 'dark', 'wallpaper-glass']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const MoraThemeTokensV1Schema = z.object({
  schemaVersion: z.literal(1),
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{1,39}$/, 'Theme id must match ^[a-z0-9][a-z0-9_-]{1,39}$'),
  name: z.string().min(1).max(32),
  description: z.string().max(120).optional(),
  mode: ThemeModeSchema,
  colors: z.object({
    bgCanvas: HexOrRgbaSchema,
    bgCard: HexOrRgbaSchema,
    bgCardElevated: HexOrRgbaSchema,
    borderSubtle: HexOrRgbaSchema,
    textPrimary: HexOrRgbaSchema,
    textSecondary: HexOrRgbaSchema,
    textMuted: HexOrRgbaSchema,
    accentPrimary: HexOrRgbaSchema,
    statusGood: HexOrRgbaSchema,
    statusHard: HexOrRgbaSchema,
    statusAgain: HexOrRgbaSchema,
    statusNew: HexOrRgbaSchema,
    inkDefault: HexOrRgbaSchema,
  }),
  glass: z.object({
    enabled: z.boolean(),
    blurSigma: z.number().min(0).max(40).default(18),
    minScrimAlpha: z.number().min(0).max(0.95).default(0.32),
    maxScrimAlpha: z.number().min(0).max(0.98).default(0.86),
    autoContrastFloor: z.number().min(3.0).max(7.0).default(4.5),
  }),
  typography: z.object({
    fontSerif: z.string().min(1),
    fontSans: z.string().min(1),
    fontMono: z.string().min(1),
    wordSizeScale: z.number().min(0.85).max(1.3).default(1.0),
    lineHeightBody: z.number().min(1.3).max(2.0).default(1.65),
  }),
  radius: z.object({
    card: z.number().min(0).max(32),
    button: z.number().min(0).max(24),
    pill: z.number().min(0).max(999),
  }),
  motion: z.object({
    durationFastMs: z.number().min(0).max(300).default(140),
    durationBaseMs: z.number().min(0).max(500).default(220),
    reducedMotion: z.boolean().default(false),
  }),
});

export type MoraThemeTokensV1 = z.infer<typeof MoraThemeTokensV1Schema>;

export interface WallpaperLumaSample {
  /** Weighted mean relative luminance in card bearing zone (0..1) */
  avgLuma: number;
  /** 10th percentile darkest luminance in card bearing zone (0..1) */
  p10Luma: number;
  /** 90th percentile brightest luminance in card bearing zone (0..1) */
  p90Luma: number;
}

export interface GlassScrimSolution {
  polarity: 'light-scrim' | 'dark-scrim';
  scrimAlpha: number;
  scrimHex: string;
  scrimRgba: string;
  elevatedRgba: string;
  textPrimaryHex: string;
  textSecondaryHex: string;
  textMutedHex: string;
  borderSubtleRgba: string;
  worstCaseContrast: number;
  meetsFloor: boolean;
}
