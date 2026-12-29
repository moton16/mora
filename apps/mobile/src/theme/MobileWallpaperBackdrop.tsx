import {
  Canvas,
  type SkImage,
  Skia,
  Image as SkiaImageView,
  TileMode,
} from '@shopify/react-native-skia';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useMobileThemeStore, useMoraThemeRaw } from './ThemeProvider.tsx';
import {
  findMobileWallpaperPreset,
  type MobileWallpaperPreset,
  sampleRgbaPixelsLuma,
} from './wallpaperPresets.ts';

/** Design System v2 §3: offscreen pre-baked blurred wallpaper at 360px width, sigma=18 */
const OFFSCREEN_BAKE_WIDTH = 360;
const DEFAULT_BLUR_SIGMA = 18;

const bakedCache = new Map<string, SkImage>();
const MAX_CACHE_ENTRIES = 6;

function cacheBakedImage(key: string, img: SkImage): void {
  if (bakedCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = bakedCache.keys().next().value;
    if (oldestKey) bakedCache.delete(oldestKey);
  }
  bakedCache.set(key, img);
}

function bakePresetWallpaperOffscreen(
  preset: MobileWallpaperPreset,
  heightPx: number,
  sigma: number,
): SkImage | null {
  try {
    const w = OFFSCREEN_BAKE_WIDTH;
    const h = Math.max(360, Math.min(960, Math.round(heightPx)));
    const surface = Skia.Surface.MakeOffscreen(w, h) ?? Skia.Surface.Make(w, h);
    if (!surface) return null;

    const canvas = surface.getCanvas();
    const blurFilter = Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, null);

    // Base diagonal gradient layer
    const bgPaint = Skia.Paint();
    bgPaint.setShader(
      Skia.Shader.MakeLinearGradient(
        Skia.Point(0, 0),
        Skia.Point(w, h),
        preset.baseColors.map((c) => Skia.Color(c)),
        [0, 0.5, 1],
        TileMode.Clamp,
      ),
    );
    canvas.drawRect(Skia.XYWHRect(0, 0, w, h), bgPaint);

    // Radial soft blobs with offscreen Gaussian blur baked directly into the texture
    const maxDim = Math.max(w, h);
    for (const blob of preset.blobs) {
      const blobPaint = Skia.Paint();
      blobPaint.setImageFilter(blurFilter);
      const cx = blob.cxRatio * w;
      const cy = blob.cyRatio * h;
      const radius = blob.radiusRatio * maxDim;
      blobPaint.setShader(
        Skia.Shader.MakeRadialGradient(
          Skia.Point(cx, cy),
          radius,
          [Skia.Color(blob.color), Skia.Color('rgba(0,0,0,0)')],
          [0, 1],
          TileMode.Clamp,
        ),
      );
      canvas.drawCircle(cx, cy, radius, blobPaint);
    }

    surface.flush();
    return surface.makeImageSnapshot();
  } catch {
    return null;
  }
}

async function bakeCustomImageOffscreen(
  uri: string,
  heightPx: number,
  sigma: number,
): Promise<{ image: SkImage | null; pixels: Uint8Array | null }> {
  try {
    const file = new File(uri);
    if (!file.exists) return { image: null, pixels: null };
    const rawBytes = await file.bytes();
    const skData = Skia.Data.fromBytes(rawBytes);
    const decoded = Skia.Image.MakeImageFromEncoded(skData);
    if (!decoded) return { image: null, pixels: null };

    const w = OFFSCREEN_BAKE_WIDTH;
    const h = Math.max(360, Math.min(960, Math.round(heightPx)));
    const surface = Skia.Surface.MakeOffscreen(w, h) ?? Skia.Surface.Make(w, h);
    if (!surface) return { image: null, pixels: null };

    const canvas = surface.getCanvas();
    const srcW = decoded.width();
    const srcH = decoded.height();
    const scale = Math.max(w / Math.max(1, srcW), h / Math.max(1, srcH));
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = (w - drawW) / 2;
    const dy = (h - drawH) / 2;

    const paint = Skia.Paint();
    paint.setImageFilter(Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, null));

    canvas.drawImageRect(
      decoded,
      Skia.XYWHRect(0, 0, srcW, srcH),
      Skia.XYWHRect(dx, dy, drawW, drawH),
      paint,
    );
    surface.flush();

    const snapshot = surface.makeImageSnapshot();
    const read = snapshot.readPixels(0, 0);
    const pixels =
      read instanceof Uint8Array
        ? read
        : read
          ? new Uint8Array(read.buffer, read.byteOffset, read.byteLength)
          : null;

    return { image: snapshot, pixels };
  } catch {
    return { image: null, pixels: null };
  }
}

/**
 * Full-bleed Skia offscreen-baked blurred wallpaper backdrop.
 * Only mounts in `wallpaper-glass` themes so pure solid themes pay zero GPU cost.
 * Renders a pre-baked 360px texture (Gaussian sigma=18) for 60/120fps scrolling.
 */
export function MobileWallpaperBackdrop() {
  const rawTheme = useMoraThemeRaw();
  const wallpaperId = useMobileThemeStore((s) => s.wallpaperId);
  const customWallpaperUri = useMobileThemeStore((s) => s.customWallpaperUri);
  const setCustomWallpaperSample = useMobileThemeStore((s) => s.setCustomWallpaperSample);
  const { width, height } = useWindowDimensions();

  const isGlass = rawTheme.mode === 'wallpaper-glass' && rawTheme.glass.enabled;
  const sigma = rawTheme.glass.blurSigma > 0 ? rawTheme.glass.blurSigma : DEFAULT_BLUR_SIGMA;
  const targetH = Math.round(OFFSCREEN_BAKE_WIDTH * (Math.max(1, height) / Math.max(1, width)));
  const cacheKey = `${customWallpaperUri ?? `preset:${wallpaperId}`}:${targetH}:${sigma}`;

  const [bakedImage, setBakedImage] = useState<SkImage | null>(
    () => bakedCache.get(cacheKey) ?? null,
  );

  useEffect(() => {
    if (!isGlass) return;
    const cached = bakedCache.get(cacheKey);
    if (cached) {
      setBakedImage(cached);
      return;
    }

    let cancelled = false;
    if (customWallpaperUri) {
      void bakeCustomImageOffscreen(customWallpaperUri, targetH, sigma).then(
        ({ image, pixels }) => {
          if (cancelled) return;
          if (pixels) {
            setCustomWallpaperSample(sampleRgbaPixelsLuma(pixels));
          }
          if (image) {
            cacheBakedImage(cacheKey, image);
            setBakedImage(image);
          }
        },
      );
    } else {
      const preset = findMobileWallpaperPreset(wallpaperId);
      const image = bakePresetWallpaperOffscreen(preset, targetH, sigma);
      if (image) {
        cacheBakedImage(cacheKey, image);
        setBakedImage(image);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [
    isGlass,
    cacheKey,
    customWallpaperUri,
    wallpaperId,
    targetH,
    sigma,
    setCustomWallpaperSample,
  ]);

  if (!isGlass) return null;

  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: rawTheme.colors.bgCanvas }]}
    >
      {bakedImage && (
        <Canvas style={{ width, height }}>
          <SkiaImageView image={bakedImage} x={0} y={0} width={width} height={height} fit="cover" />
        </Canvas>
      )}
    </View>
  );
}
