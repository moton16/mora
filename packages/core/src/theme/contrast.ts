import type { GlassScrimSolution, MoraThemeTokensV1, WallpaperLumaSample } from './schema.ts';

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface ContrastAuditItem {
  pair: string;
  ratio: number;
  threshold: number;
  pass: boolean;
}

export interface ThemeContrastAudit {
  passed: boolean;
  items: ContrastAuditItem[];
  warnings: string[];
}

export function parseColorToRgba(input: string): RgbaColor {
  const trimmed = input.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) {
        throw new Error(`Invalid hex color: ${input}`);
      }
      return { r, g, b, a };
    }
    throw new Error(`Unsupported hex color length: ${input}`);
  }

  const match = trimmed.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/,
  );
  if (!match) {
    throw new Error(`Invalid color format: ${input}`);
  }
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] !== undefined ? Number(match[4]) : 1;
  if (r > 255 || g > 255 || b > 255 || a < 0 || a > 1) {
    throw new Error(`Color channel out of bounds: ${input}`);
  }
  return { r, g, b, a };
}

function linearizeChannel(channel255: number): number {
  const u = Math.min(255, Math.max(0, channel255)) / 255;
  return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.1 relative luminance (0..1) */
export function relativeLuminance(rgb: Pick<RgbaColor, 'r' | 'g' | 'b'>): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

/** Alpha-composite foreground over opaque background */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = Math.min(1, Math.max(0, fg.a));
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
    a: 1,
  };
}

export function contrastRatioFromLuma(l1: number, l2: number): number {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function contrastRatio(foreground: string, background: string, backdrop?: string): number {
  const bgRaw = parseColorToRgba(background);
  const effectiveBg =
    bgRaw.a < 1 && backdrop ? compositeOver(bgRaw, parseColorToRgba(backdrop)) : bgRaw;
  const fgRaw = parseColorToRgba(foreground);
  const effectiveFg = fgRaw.a < 1 ? compositeOver(fgRaw, effectiveBg) : fgRaw;
  return contrastRatioFromLuma(relativeLuminance(effectiveFg), relativeLuminance(effectiveBg));
}

export function formatRgba(hex: string, alpha: number): string {
  const { r, g, b } = parseColorToRgba(hex);
  const clamped = Math.round(Math.min(1, Math.max(0, alpha)) * 100) / 100;
  return `rgba(${r}, ${g}, ${b}, ${clamped})`;
}

export interface MoraThemeSemantics {
  /** WCAG AA (>= 4.5:1) foreground text/icon color on top of `colors.accentPrimary`. */
  onAccent: string;
  /** Neutral low-alpha track fill for progress bars, inactive 7-day cadence bars, stage dots & empty status dots (derived from effective textPrimary). */
  trackSubtle: string;
  /** Neutral off-state track fill for toggle switches (~16% textPrimary light / ~22% dark). */
  trackSwitchOff: string;
  /** Recessed neutral background for segmented controls (~6% textPrimary light / ~12% dark). */
  segmentedTrack: string;
  /** Elevated active pill background inside segmented controls. */
  segmentedActiveBg: string;
  /** Solid opaque thumb fill for toggle switches (`#FFFFFF`). */
  switchThumb: string;
  /** Opaque foreground text color for inverted `MoraToast` (rendered on `textPrimary` surface). */
  toastText: string;
  /** Crisp hairline divider for inner list rows (based on effective textPrimary low-alpha so glass mode never renders harsh white lines). */
  dividerSubtle: string;
  /** True when effective surface polarity is dark (`mode === 'dark'` or glass `dark-scrim`). */
  isDarkSurface: boolean;
  /** True when glass wallpaper mode is active (`mode === 'wallpaper-glass' && glass.enabled`). */
  isGlassSurface: boolean;
}

/**
 * Picks whichever candidate (light or dark) achieves higher WCAG 2.1 contrast over `background`.
 */
export function pickContrastColor(
  background: string,
  lightCandidate = '#FFFFFF',
  darkCandidate = '#141619',
): string {
  const lightRatio = contrastRatio(lightCandidate, background);
  const darkRatio = contrastRatio(darkCandidate, background);
  return lightRatio >= darkRatio ? lightCandidate : darkCandidate;
}

/**
 * Derives cross-platform neutral & contrast-safe semantic UI tokens from a theme and optional
 * glass scrim solution so solid and wallpaper-glass surfaces never leak hardcoded white/gray chrome.
 */
export function deriveThemeSemantics(
  theme: MoraThemeTokensV1,
  glassSolution?: GlassScrimSolution | null,
): MoraThemeSemantics {
  const isGlassSurface = theme.mode === 'wallpaper-glass' && theme.glass.enabled;
  const isDarkSurface =
    theme.mode === 'dark' || (isGlassSurface && glassSolution?.polarity === 'dark-scrim');
  const effectiveTextPrimary =
    isGlassSurface && glassSolution ? glassSolution.textPrimaryHex : theme.colors.textPrimary;

  return {
    onAccent: pickContrastColor(theme.colors.accentPrimary),
    trackSubtle: formatRgba(effectiveTextPrimary, isDarkSurface ? 0.16 : 0.12),
    trackSwitchOff: formatRgba(effectiveTextPrimary, isDarkSurface ? 0.22 : 0.16),
    segmentedTrack: formatRgba(effectiveTextPrimary, isDarkSurface ? 0.12 : 0.06),
    segmentedActiveBg: isGlassSurface
      ? isDarkSurface
        ? 'rgba(34, 42, 56, 0.92)'
        : 'rgba(255, 253, 249, 0.92)'
      : theme.colors.bgCard,
    switchThumb: '#FFFFFF',
    toastText: isDarkSurface ? '#141619' : '#FCFBF8',
    dividerSubtle: formatRgba(effectiveTextPrimary, isDarkSurface ? 0.12 : 0.08),
    isDarkSurface,
    isGlassSurface,
  };
}

export interface SolveGlassOptions {
  minAlpha?: number;
  maxAlpha?: number;
  contrastFloor?: number;
  preferredPolarity?: 'auto' | 'light-scrim' | 'dark-scrim';
}

const LIGHT_SCRIM_PRESET = {
  polarity: 'light-scrim' as const,
  scrimHex: '#FCF9F4',
  elevatedHex: '#FFFDF9',
  textPrimaryHex: '#1C1917',
  textSecondaryHex: '#474038',
  textMutedHex: '#5E554B',
  borderSubtleRgba: 'rgba(255, 255, 255, 0.48)',
};

const DARK_SCRIM_PRESET = {
  polarity: 'dark-scrim' as const,
  scrimHex: '#141922',
  elevatedHex: '#1D2430',
  textPrimaryHex: '#F2EFE9',
  textSecondaryHex: '#C5CAD2',
  textMutedHex: '#98A1AF',
  borderSubtleRgba: 'rgba(255, 255, 255, 0.14)',
};

function solveSinglePolarity(
  preset: typeof LIGHT_SCRIM_PRESET | typeof DARK_SCRIM_PRESET,
  worstBgLuma: number,
  minAlpha: number,
  maxAlpha: number,
  floor: number,
): GlassScrimSolution {
  const scrimLuma = relativeLuminance(parseColorToRgba(preset.scrimHex));
  const textLuma = relativeLuminance(parseColorToRgba(preset.textPrimaryHex));

  let chosenAlpha = maxAlpha;
  let chosenContrast = 1;
  let meetsFloor = false;

  const startStep = Math.round(minAlpha * 50);
  const endStep = Math.round(maxAlpha * 50);

  for (let step = startStep; step <= endStep; step++) {
    const alpha = Math.min(maxAlpha, step / 50);
    const effectiveLuma = (1 - alpha) * worstBgLuma + alpha * scrimLuma;
    const ratio = contrastRatioFromLuma(textLuma, effectiveLuma);
    chosenAlpha = alpha;
    chosenContrast = ratio;
    if (ratio >= floor) {
      meetsFloor = true;
      break;
    }
  }

  const elevatedAlpha = Math.min(0.94, chosenAlpha + 0.12);
  return {
    polarity: preset.polarity,
    scrimAlpha: Math.round(chosenAlpha * 100) / 100,
    scrimHex: preset.scrimHex,
    scrimRgba: formatRgba(preset.scrimHex, chosenAlpha),
    elevatedRgba: formatRgba(preset.elevatedHex, elevatedAlpha),
    textPrimaryHex: preset.textPrimaryHex,
    textSecondaryHex: preset.textSecondaryHex,
    textMutedHex: preset.textMutedHex,
    borderSubtleRgba: preset.borderSubtleRgba,
    worstCaseContrast: Math.round(chosenContrast * 100) / 100,
    meetsFloor,
  };
}

/**
 * Analytically solves the minimum translucent scrim alpha that preserves WCAG contrast
 * even over the extreme p10 (darkest) or p90 (brightest) local patch of a wallpaper.
 */
export function solveGlassScrim(
  sample: WallpaperLumaSample,
  options: SolveGlassOptions = {},
): GlassScrimSolution {
  const minAlpha = options.minAlpha ?? 0.32;
  const maxAlpha = options.maxAlpha ?? 0.86;
  const floor = options.contrastFloor ?? 4.5;
  const preferred = options.preferredPolarity ?? 'auto';

  const lightCandidate = solveSinglePolarity(
    LIGHT_SCRIM_PRESET,
    sample.p10Luma,
    minAlpha,
    maxAlpha,
    floor,
  );
  const darkCandidate = solveSinglePolarity(
    DARK_SCRIM_PRESET,
    sample.p90Luma,
    minAlpha,
    maxAlpha,
    floor,
  );

  if (preferred === 'light-scrim') return lightCandidate;
  if (preferred === 'dark-scrim') return darkCandidate;

  const natural = sample.avgLuma >= 0.42 ? lightCandidate : darkCandidate;
  const alternate = natural === lightCandidate ? darkCandidate : lightCandidate;

  if (natural.meetsFloor) return natural;
  if (alternate.meetsFloor) return alternate;
  return natural.worstCaseContrast >= alternate.worstCaseContrast ? natural : alternate;
}

export function auditThemeContrast(theme: MoraThemeTokensV1): ThemeContrastAudit {
  const floor = theme.glass.autoContrastFloor;
  const bg = theme.colors.bgCard;
  const canvas = theme.colors.bgCanvas;

  const checks: Array<{ pair: string; fg: string; threshold: number }> = [
    { pair: 'textPrimary / bgCard', fg: theme.colors.textPrimary, threshold: floor },
    { pair: 'textSecondary / bgCard', fg: theme.colors.textSecondary, threshold: floor },
    { pair: 'textMuted / bgCard', fg: theme.colors.textMuted, threshold: floor },
    { pair: 'accentPrimary / bgCard', fg: theme.colors.accentPrimary, threshold: floor },
    { pair: 'statusGood / bgCard', fg: theme.colors.statusGood, threshold: floor },
    { pair: 'statusHard / bgCard', fg: theme.colors.statusHard, threshold: floor },
    { pair: 'statusAgain / bgCard', fg: theme.colors.statusAgain, threshold: floor },
  ];

  const items: ContrastAuditItem[] = checks.map(({ pair, fg, threshold }) => {
    const ratio = contrastRatio(fg, bg, canvas);
    const rounded = Math.round(ratio * 100) / 100;
    return {
      pair,
      ratio: rounded,
      threshold,
      pass: ratio >= threshold,
    };
  });

  const warnings = items
    .filter((item) => !item.pass)
    .map(
      (item) =>
        `${item.pair} contrast ${item.ratio}:1 is below required ${item.threshold.toFixed(1)}:1`,
    );

  return {
    passed: warnings.length === 0,
    items,
    warnings,
  };
}
