import { parseColorToRgba, solveGlassScrim } from '@mora/core/theme';
import { describe, expect, it } from 'vitest';
import {
  MOBILE_WALLPAPER_PRESETS,
  sampleRgbaPixelsLuma,
  transparentMatchColor,
} from './wallpaperPresets.ts';

describe('Mobile wallpaper presets & WCAG luma sampler', () => {
  it('computes accurate relative luminance quantiles for light/dark/high-contrast RGBA buffers', () => {
    // 50% pure black + 50% pure white
    const rgba = new Uint8Array(100 * 4);
    for (let i = 0; i < 100; i++) {
      const v = i < 50 ? 0 : 255;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    const sample = sampleRgbaPixelsLuma(rgba);
    expect(sample.avgLuma).toBeCloseTo(0.5, 2);
    expect(sample.p10Luma).toBeCloseTo(0, 2);
    expect(sample.p90Luma).toBeCloseTo(1, 2);

    const solved = solveGlassScrim(sample, { contrastFloor: 4.5 });
    expect(solved.worstCaseContrast).toBeGreaterThanOrEqual(4.5);
    expect(solved.meetsFloor).toBe(true);
  });

  it('all preset wallpapers satisfy WCAG AA >= 4.5:1 glass scrim solution and valid Skia stops', () => {
    for (const preset of MOBILE_WALLPAPER_PRESETS) {
      const solved = solveGlassScrim(preset.sample, { contrastFloor: 4.5 });
      expect(solved.worstCaseContrast).toBeGreaterThanOrEqual(4.5);
      expect(solved.meetsFloor).toBe(true);

      expect(preset.basePositions[0]).toBe(0);
      expect(preset.basePositions[1]).toBeGreaterThan(0);
      expect(preset.basePositions[1]).toBeLessThan(1);
      expect(preset.basePositions[2]).toBe(1);

      for (const color of preset.baseColors) {
        expect(() => parseColorToRgba(color)).not.toThrow();
      }
      for (const blob of preset.blobs) {
        const parsed = parseColorToRgba(blob.color);
        expect(transparentMatchColor(blob.color)).toBe(
          `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, 0)`,
        );
      }
    }
  });
});
