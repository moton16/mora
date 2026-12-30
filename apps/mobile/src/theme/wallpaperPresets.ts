import { parseColorToRgba, type WallpaperLumaSample } from '@mora/core/theme';

export interface MobileWallpaperPreset {
  id: string;
  name: string;
  sample: WallpaperLumaSample;
  /** Diagonal base gradient stops (top-left -> middle -> bottom-right) */
  baseColors: [string, string, string];
  /** Relative stop positions matching Desktop `applyTheme.ts` */
  basePositions: [number, number, number];
  /** Soft radial light/shadow blobs rendered declaratively via Skia RadialGradient */
  blobs: ReadonlyArray<{
    cxRatio: number;
    cyRatio: number;
    radiusRatio: number;
    color: string;
  }>;
}

export const MOBILE_WALLPAPER_PRESETS: readonly MobileWallpaperPreset[] = [
  {
    id: 'mist-mountain',
    name: '晨雾',
    sample: { avgLuma: 0.62, p10Luma: 0.3, p90Luma: 0.87 },
    baseColors: ['#DCE2DC', '#CFC9BC', '#8B9B92'],
    basePositions: [0, 0.48, 1],
    blobs: [
      { cxRatio: 0.2, cyRatio: 0.22, radiusRatio: 0.56, color: 'rgba(242, 236, 224, 0.94)' },
      { cxRatio: 0.82, cyRatio: 0.28, radiusRatio: 0.58, color: 'rgba(188, 206, 198, 0.88)' },
      { cxRatio: 0.5, cyRatio: 0.88, radiusRatio: 0.64, color: 'rgba(126, 146, 138, 0.82)' },
    ],
  },
  {
    id: 'bamboo-courtyard',
    name: '竹影',
    sample: { avgLuma: 0.34, p10Luma: 0.09, p90Luma: 0.64 },
    baseColors: ['#6B847A', '#3F5850', '#263632'],
    basePositions: [0, 0.54, 1],
    blobs: [
      { cxRatio: 0.26, cyRatio: 0.18, radiusRatio: 0.5, color: 'rgba(170, 198, 184, 0.84)' },
      { cxRatio: 0.78, cyRatio: 0.76, radiusRatio: 0.58, color: 'rgba(62, 92, 82, 0.92)' },
    ],
  },
  {
    id: 'dusk-study',
    name: '暮蓝',
    sample: { avgLuma: 0.12, p10Luma: 0.03, p90Luma: 0.29 },
    baseColors: ['#1B2432', '#151C27', '#231F20'],
    basePositions: [0, 0.52, 1],
    blobs: [
      { cxRatio: 0.76, cyRatio: 0.24, radiusRatio: 0.48, color: 'rgba(176, 132, 92, 0.36)' },
      { cxRatio: 0.22, cyRatio: 0.76, radiusRatio: 0.6, color: 'rgba(44, 68, 96, 0.88)' },
    ],
  },
  {
    id: 'autumn-window',
    name: '秋光',
    sample: { avgLuma: 0.44, p10Luma: 0.04, p90Luma: 0.88 },
    baseColors: ['#C99A70', '#634030', '#261B16'],
    basePositions: [0, 0.6, 1],
    blobs: [
      { cxRatio: 0.74, cyRatio: 0.2, radiusRatio: 0.48, color: 'rgba(246, 224, 188, 0.92)' },
      { cxRatio: 0.2, cyRatio: 0.8, radiusRatio: 0.54, color: 'rgba(48, 34, 28, 0.92)' },
    ],
  },
] as const;

/**
 * Returns the same RGB channels with alpha 0 so Skia radial gradients fade cleanly
 * without interpolating through muddy dark gray on light mist presets.
 */
export function transparentMatchColor(color: string): string {
  const { r, g, b } = parseColorToRgba(color);
  return `rgba(${r}, ${g}, ${b}, 0)`;
}

export function findMobileWallpaperPreset(id: string): MobileWallpaperPreset {
  const found = MOBILE_WALLPAPER_PRESETS.find((p) => p.id === id);
  if (found) return found;
  const first = MOBILE_WALLPAPER_PRESETS[0];
  if (!first) throw new Error('MOBILE_WALLPAPER_PRESETS cannot be empty');
  return first;
}

function srgbByteToLinear(channel: number): number {
  const s = Math.max(0, Math.min(255, channel)) / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * Computes WCAG relative luminance summary (`avgLuma`, `p10Luma`, `p90Luma`)
 * from an RGBA8888 pixel buffer sampled from an offscreen baked wallpaper.
 * Strides across pixels to stay fast (< 2ms on mobile JS thread).
 */
export function sampleRgbaPixelsLuma(
  rgba: Uint8Array | Uint8ClampedArray,
  maxSamples = 2048,
): WallpaperLumaSample {
  const totalPixels = Math.floor(rgba.length / 4);
  if (totalPixels === 0) {
    return { avgLuma: 0.5, p10Luma: 0.2, p90Luma: 0.8 };
  }

  const stride = Math.max(1, Math.floor(totalPixels / maxSamples));
  const lumas: number[] = [];
  let sum = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const base = p * 4;
    const r = srgbByteToLinear(rgba[base] ?? 0);
    const g = srgbByteToLinear(rgba[base + 1] ?? 0);
    const b = srgbByteToLinear(rgba[base + 2] ?? 0);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumas.push(luma);
    sum += luma;
  }

  lumas.sort((a, b) => a - b);
  const n = lumas.length;
  const p10 = lumas[Math.min(n - 1, Math.floor(n * 0.1))] ?? 0.2;
  const p90 = lumas[Math.min(n - 1, Math.floor(n * 0.9))] ?? 0.8;

  return {
    avgLuma: Math.round((sum / n) * 1000) / 1000,
    p10Luma: Math.round(p10 * 1000) / 1000,
    p90Luma: Math.round(p90 * 1000) / 1000,
  };
}
