import {
  AlphaType,
  Blur,
  Canvas,
  Circle,
  ColorType,
  LinearGradient,
  RadialGradient,
  Rect,
  type SkImage,
  Skia,
  Image as SkiaImageView,
  TileMode,
  vec,
} from '@shopify/react-native-skia';
import { File } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useMobileThemeStore, useMoraThemeRaw } from './ThemeProvider.tsx';
import {
  findMobileWallpaperPreset,
  sampleRgbaPixelsLuma,
  transparentMatchColor,
} from './wallpaperPresets.ts';

/** Design System v2 §3: downsampled CPU bake width for custom album wallpapers */
const OFFSCREEN_BAKE_WIDTH = 360;
const DEFAULT_BLUR_SIGMA = 18;

interface CachedCustomWallpaper {
  image: SkImage;
  isBaked: boolean;
}

const customCache = new Map<string, CachedCustomWallpaper>();
const MAX_CACHE_ENTRIES = 6;

function cacheCustomImage(key: string, entry: CachedCustomWallpaper): void {
  if (customCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = customCache.keys().next().value;
    if (oldestKey) customCache.delete(oldestKey);
  }
  customCache.set(key, entry);
}

async function loadAndBakeCustomWallpaper(
  uri: string,
  heightPx: number,
  sigma: number,
): Promise<{ image: SkImage | null; pixels: Uint8Array | null; isBaked: boolean }> {
  let decoded: SkImage | null = null;
  try {
    const file = new File(uri);
    if (!file.exists) {
      console.warn('[MobileWallpaperBackdrop] Custom wallpaper file does not exist:', uri);
      return { image: null, pixels: null, isBaked: false };
    }
    const rawBytes = await file.bytes();
    const skData = Skia.Data.fromBytes(rawBytes);
    decoded = Skia.Image.MakeImageFromEncoded(skData);
    if (!decoded) {
      console.warn('[MobileWallpaperBackdrop] Failed to decode custom wallpaper:', uri);
      return { image: null, pixels: null, isBaked: false };
    }
  } catch (err) {
    console.warn('[MobileWallpaperBackdrop] Failed to read custom wallpaper:', err);
    return { image: null, pixels: null, isBaked: false };
  }

  try {
    const w = OFFSCREEN_BAKE_WIDTH;
    const h = Math.max(360, Math.min(960, Math.round(heightPx)));
    // Prefer CPU raster surface (`Make`) over GPU `MakeOffscreen`, which can return null or fail across Android EGL contexts.
    const surface = Skia.Surface.Make(w, h);
    if (!surface) {
      console.warn(
        '[MobileWallpaperBackdrop] CPU Skia.Surface.Make returned null; falling back to declarative Blur.',
      );
      return { image: decoded, pixels: null, isBaked: false };
    }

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
    const read = snapshot.readPixels(0, 0, {
      width: w,
      height: h,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    });
    const pixels = read instanceof Uint8Array ? read : null;

    return { image: snapshot, pixels, isBaked: true };
  } catch (err) {
    console.warn(
      '[MobileWallpaperBackdrop] CPU wallpaper bake failed; falling back to declarative Blur:',
      err,
    );
    return { image: decoded, pixels: null, isBaked: false };
  }
}

/**
 * Full-bleed Skia wallpaper backdrop for `wallpaper-glass` themes:
 * - Built-in presets render directly via declarative `<LinearGradient>` + `<RadialGradient>`
 *   primitives (zero offscreen surface / EGL failure risk).
 * - Custom album wallpapers bake via CPU `Skia.Surface.Make` and fall back to declarative
 *   `<SkiaImageView><Blur /></SkiaImageView>` with warning logs if baking fails.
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
  const customCacheKey = customWallpaperUri ? `${customWallpaperUri}:${targetH}:${sigma}` : null;

  const [customEntry, setCustomEntry] = useState<{
    key: string;
    data: CachedCustomWallpaper;
  } | null>(() => {
    if (!customCacheKey) return null;
    const cached = customCache.get(customCacheKey);
    return cached ? { key: customCacheKey, data: cached } : null;
  });

  useEffect(() => {
    if (!isGlass || !customWallpaperUri || !customCacheKey) return;
    const cached = customCache.get(customCacheKey);
    if (cached) {
      setCustomEntry({ key: customCacheKey, data: cached });
      return;
    }

    let cancelled = false;
    void loadAndBakeCustomWallpaper(customWallpaperUri, targetH, sigma).then(
      ({ image, pixels, isBaked }) => {
        if (cancelled) return;
        if (pixels) {
          setCustomWallpaperSample(sampleRgbaPixelsLuma(pixels));
        }
        if (image) {
          const entry: CachedCustomWallpaper = { image, isBaked };
          if (isBaked) {
            cacheCustomImage(customCacheKey, entry);
          }
          setCustomEntry({ key: customCacheKey, data: entry });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [isGlass, customWallpaperUri, customCacheKey, targetH, sigma, setCustomWallpaperSample]);

  const preset = useMemo(() => findMobileWallpaperPreset(wallpaperId), [wallpaperId]);
  const activeCustom =
    customCacheKey && customEntry?.key === customCacheKey ? customEntry.data : null;

  const presetBlobs = useMemo(() => {
    if (width <= 0 || height <= 0) return [];
    const maxDim = Math.max(width, height);
    return preset.blobs.map((blob, index) => ({
      key: `${preset.id}-${index}`,
      cx: blob.cxRatio * width,
      cy: blob.cyRatio * height,
      r: blob.radiusRatio * maxDim,
      colors: [blob.color, transparentMatchColor(blob.color)],
    }));
  }, [preset, width, height]);

  if (!isGlass) return null;

  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: rawTheme.colors.bgCanvas }]}
    >
      {width > 0 && height > 0 && (
        <Canvas style={StyleSheet.absoluteFill}>
          {activeCustom ? (
            <SkiaImageView
              image={activeCustom.image}
              x={0}
              y={0}
              width={width}
              height={height}
              fit="cover"
            >
              {!activeCustom.isBaked && <Blur blur={sigma} mode="clamp" />}
            </SkiaImageView>
          ) : (
            <>
              <Rect x={0} y={0} width={width} height={height}>
                <LinearGradient
                  start={vec(0, 0)}
                  end={vec(width, height)}
                  colors={preset.baseColors}
                  positions={preset.basePositions}
                />
              </Rect>
              {presetBlobs.map((blob) => (
                <Circle key={blob.key} cx={blob.cx} cy={blob.cy} r={blob.r}>
                  <RadialGradient
                    c={vec(blob.cx, blob.cy)}
                    r={blob.r}
                    colors={blob.colors}
                    positions={[0, 1]}
                  />
                </Circle>
              ))}
            </>
          )}
        </Canvas>
      )}
    </View>
  );
}
