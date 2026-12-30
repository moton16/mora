import { describe, expect, it } from 'vitest';
import {
  auditThemeContrast,
  contrastRatio,
  DARK_FOCUS_THEME,
  deriveThemeSemantics,
  exportThemeJson,
  formatRgba,
  GLASS_DUSK_THEME,
  GLASS_WARM_THEME,
  MoraThemeTokensV1Schema,
  PAPER_LIGHT_THEME,
  PRESET_THEMES,
  parseThemeJson,
  pickContrastColor,
  solveGlassScrim,
} from './index.ts';

describe('Mora Theme Token v1 & WCAG Contrast Engine', () => {
  it('validates all built-in presets against schema and full WCAG AA contrast (including muted & status)', () => {
    expect(PRESET_THEMES.length).toBeGreaterThanOrEqual(4);

    for (const preset of PRESET_THEMES) {
      const parsed = MoraThemeTokensV1Schema.safeParse(preset);
      expect(parsed.success, `preset ${preset.id} schema failed`).toBe(true);

      const audit = auditThemeContrast(preset);
      expect(audit.items.length).toBe(7);
      expect(
        audit.passed,
        `preset ${preset.id} contrast failed: ${audit.warnings.join('; ')}`,
      ).toBe(true);
    }
  });

  it('computes accurate WCAG 2.1 contrast ratios for known reference pairs', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 1);
    expect(contrastRatio('#1E1A16', '#FCFBF8')).toBeGreaterThan(15);
    expect(contrastRatio('#EFECE6', '#1C1F24')).toBeGreaterThan(13);
    expect(contrastRatio('#6A6156', '#FCFBF8')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#945E0F', '#FCFBF8')).toBeGreaterThanOrEqual(4.5);
  });

  it('solves minimum glass scrim alpha >= 4.5:1 across bright, dark, and high-contrast wallpapers', () => {
    const brightWallpaper = solveGlassScrim({ avgLuma: 0.78, p10Luma: 0.48, p90Luma: 0.94 });
    expect(brightWallpaper.polarity).toBe('light-scrim');
    expect(brightWallpaper.meetsFloor).toBe(true);
    expect(brightWallpaper.worstCaseContrast).toBeGreaterThanOrEqual(4.5);

    const darkWallpaper = solveGlassScrim({ avgLuma: 0.14, p10Luma: 0.04, p90Luma: 0.32 });
    expect(darkWallpaper.polarity).toBe('dark-scrim');
    expect(darkWallpaper.meetsFloor).toBe(true);
    expect(darkWallpaper.worstCaseContrast).toBeGreaterThanOrEqual(4.5);

    const highContrastLight = solveGlassScrim({ avgLuma: 0.45, p10Luma: 0.03, p90Luma: 0.92 });
    expect(highContrastLight.polarity).toBe('light-scrim');
    expect(highContrastLight.meetsFloor).toBe(true);
    expect(highContrastLight.worstCaseContrast).toBeGreaterThanOrEqual(4.5);

    const highContrastDark = solveGlassScrim({ avgLuma: 0.35, p10Luma: 0.02, p90Luma: 0.94 });
    expect(highContrastDark.polarity).toBe('dark-scrim');
    expect(highContrastDark.meetsFloor).toBe(true);
    expect(highContrastDark.worstCaseContrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrastDark.scrimAlpha).toBeGreaterThan(0.7);
  });

  it('parses exported theme JSON cleanly and rejects invalid color/schema payloads', () => {
    const serialized = exportThemeJson(PAPER_LIGHT_THEME);
    const ok = parseThemeJson(serialized);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.theme.id).toBe('paper-light');
      expect(ok.audit.passed).toBe(true);
    }

    const badJson = parseThemeJson('{ not valid json');
    expect(badJson.ok).toBe(false);

    const badColor = parseThemeJson(
      JSON.stringify({
        ...PAPER_LIGHT_THEME,
        id: 'Bad Uppercase ID',
        colors: { ...PAPER_LIGHT_THEME.colors, bgCanvas: 'javascript:alert(1)' },
      }),
    );
    expect(badColor.ok).toBe(false);
    if (!badColor.ok) {
      expect(badColor.errors.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('derives WCAG AA onAccent and textPrimary-based neutral semantics across all 4 built-in themes', () => {
    expect(pickContrastColor('#2A5C4E')).toBe('#FFFFFF');
    expect(pickContrastColor('#7CB9A6')).toBe('#141619');
    expect(pickContrastColor('#265447', '#FCFBF8', '#1C1917')).toBe('#FCFBF8');

    const warmSolution = solveGlassScrim(
      { avgLuma: 0.62, p10Luma: 0.3, p90Luma: 0.87 },
      { preferredPolarity: 'light-scrim' },
    );
    const duskSolution = solveGlassScrim(
      { avgLuma: 0.12, p10Luma: 0.03, p90Luma: 0.29 },
      { preferredPolarity: 'dark-scrim' },
    );

    const cases = [
      {
        theme: PAPER_LIGHT_THEME,
        solution: null,
        expectedOnAccent: '#FFFFFF',
        expectedDark: false,
        expectedGlass: false,
        expectedTrackAlpha: 0.12,
        expectedSwitchOffAlpha: 0.16,
        expectedSegTrackAlpha: 0.06,
        expectedDividerAlpha: 0.08,
        expectedTextPrimary: PAPER_LIGHT_THEME.colors.textPrimary,
      },
      {
        theme: DARK_FOCUS_THEME,
        solution: null,
        expectedOnAccent: '#141619',
        expectedDark: true,
        expectedGlass: false,
        expectedTrackAlpha: 0.16,
        expectedSwitchOffAlpha: 0.22,
        expectedSegTrackAlpha: 0.12,
        expectedDividerAlpha: 0.12,
        expectedTextPrimary: DARK_FOCUS_THEME.colors.textPrimary,
      },
      {
        theme: GLASS_WARM_THEME,
        solution: warmSolution,
        expectedOnAccent: '#FFFFFF',
        expectedDark: false,
        expectedGlass: true,
        expectedTrackAlpha: 0.12,
        expectedSwitchOffAlpha: 0.16,
        expectedSegTrackAlpha: 0.06,
        expectedDividerAlpha: 0.08,
        expectedTextPrimary: warmSolution.textPrimaryHex,
      },
      {
        theme: GLASS_DUSK_THEME,
        solution: duskSolution,
        expectedOnAccent: '#141619',
        expectedDark: true,
        expectedGlass: true,
        expectedTrackAlpha: 0.16,
        expectedSwitchOffAlpha: 0.22,
        expectedSegTrackAlpha: 0.12,
        expectedDividerAlpha: 0.12,
        expectedTextPrimary: duskSolution.textPrimaryHex,
      },
    ];

    for (const entry of cases) {
      const sem = deriveThemeSemantics(entry.theme, entry.solution);
      expect(sem.onAccent, entry.theme.id).toBe(entry.expectedOnAccent);
      expect(
        contrastRatio(sem.onAccent, entry.theme.colors.accentPrimary),
        `${entry.theme.id} onAccent contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(sem.switchThumb).toBe('#FFFFFF');
      expect(sem.isDarkSurface).toBe(entry.expectedDark);
      expect(sem.isGlassSurface).toBe(entry.expectedGlass);
      expect(sem.trackSubtle).toBe(formatRgba(entry.expectedTextPrimary, entry.expectedTrackAlpha));
      expect(sem.trackSubtle).not.toBe(entry.theme.colors.borderSubtle);
      expect(sem.trackSwitchOff).toBe(
        formatRgba(entry.expectedTextPrimary, entry.expectedSwitchOffAlpha),
      );
      expect(sem.segmentedTrack).toBe(
        formatRgba(entry.expectedTextPrimary, entry.expectedSegTrackAlpha),
      );
      expect(sem.dividerSubtle).toBe(
        formatRgba(entry.expectedTextPrimary, entry.expectedDividerAlpha),
      );
      expect(sem.toastText).toBe(entry.expectedDark ? '#141619' : '#FCFBF8');
      if (entry.expectedGlass) {
        expect(sem.segmentedActiveBg).toBe(
          entry.expectedDark ? 'rgba(34, 42, 56, 0.92)' : 'rgba(255, 253, 249, 0.92)',
        );
      } else {
        expect(sem.segmentedActiveBg).toBe(entry.theme.colors.bgCard);
      }
    }
  });
});
