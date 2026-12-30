import {
  DEFAULT_THEME_ID,
  deriveThemeSemantics,
  type GlassScrimSolution,
  type MoraThemeSemantics,
  type MoraThemeTokensV1,
  PAPER_LIGHT_THEME,
  PRESET_THEMES,
  parseThemeJson,
  solveGlassScrim,
  type WallpaperLumaSample,
} from '@mora/core/theme';
import type React from 'react';
import { createContext, useContext, useMemo } from 'react';
import { create } from 'zustand';
import { findMobileWallpaperPreset, MOBILE_WALLPAPER_PRESETS } from './wallpaperPresets.ts';

export interface PersistedThemePrefs {
  activeThemeId?: string;
  wallpaperId?: string;
  customWallpaperUri?: string | null;
  customWallpaperSample?: WallpaperLumaSample | null;
  manualGlassAlpha?: number | null;
  customThemesJson?: string[];
}

type ThemePersistListener = (snapshot: {
  activeThemeId: string;
  wallpaperId: string;
  customWallpaperUri: string | null;
  customWallpaperSample: WallpaperLumaSample | null;
  manualGlassAlpha: number | null;
  customThemesJson: string[];
}) => void;

let themePersistListener: ThemePersistListener | null = null;

export function registerThemePersistListener(listener: ThemePersistListener | null): void {
  themePersistListener = listener;
}

const PRESET_THEME_IDS = new Set(PRESET_THEMES.map((t) => t.id));

function normalizeThemeId(id: string): string {
  if (id === 'xuanzhi') return 'paper-light';
  if (id === 'songyan') return 'dark-focus';
  if (id === 'nuanwu') return 'glass-warm';
  if (id === 'muse') return 'glass-dusk';
  return id;
}

interface MobileThemeStoreState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  wallpaperId: string;
  customWallpaperUri: string | null;
  customWallpaperSample: WallpaperLumaSample | null;
  manualGlassAlpha: number | null;
  setThemeById: (id: string) => void;
  setWallpaperId: (id: string) => void;
  setCustomWallpaper: (uri: string) => void;
  setCustomWallpaperSample: (sample: WallpaperLumaSample) => void;
  clearCustomWallpaper: () => void;
  setManualGlassAlpha: (alpha: number | null) => void;
  hydrateThemePrefs: (prefs: PersistedThemePrefs) => void;
  importCustomTheme: (rawJson: string) => { ok: boolean; errors?: string[]; warnings?: string[] };
  removeCustomTheme: (id: string) => void;
}

function emitThemePersist(state: MobileThemeStoreState): void {
  if (!themePersistListener) return;
  const customThemesJson = state.themes
    .filter((t) => !PRESET_THEME_IDS.has(t.id))
    .map((t) => JSON.stringify(t));
  themePersistListener({
    activeThemeId: state.activeThemeId,
    wallpaperId: state.wallpaperId,
    customWallpaperUri: state.customWallpaperUri,
    customWallpaperSample: state.customWallpaperSample,
    manualGlassAlpha: state.manualGlassAlpha,
    customThemesJson,
  });
}

export const useMobileThemeStore = create<MobileThemeStoreState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId: DEFAULT_THEME_ID,
  wallpaperId: MOBILE_WALLPAPER_PRESETS[0]?.id ?? 'mist-mountain',
  customWallpaperUri: null,
  customWallpaperSample: null,
  manualGlassAlpha: null,

  setThemeById: (id) => {
    const normalized = normalizeThemeId(id);
    const found = get().themes.find((t) => t.id === normalized);
    if (!found) return;
    const nextWallpaper =
      found.id === 'glass-dusk'
        ? 'dusk-study'
        : found.id === 'glass-warm'
          ? 'mist-mountain'
          : get().wallpaperId;
    set({
      activeThemeId: found.id,
      wallpaperId: nextWallpaper,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
  },

  setWallpaperId: (id) => {
    set({
      wallpaperId: id,
      customWallpaperUri: null,
      customWallpaperSample: null,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
  },

  setCustomWallpaper: (uri) => {
    set({
      customWallpaperUri: uri,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
  },

  setCustomWallpaperSample: (sample) => {
    set({ customWallpaperSample: sample });
    emitThemePersist(get());
  },

  clearCustomWallpaper: () => {
    set({
      customWallpaperUri: null,
      customWallpaperSample: null,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
  },

  setManualGlassAlpha: (alpha) => {
    set({ manualGlassAlpha: alpha });
    emitThemePersist(get());
  },

  hydrateThemePrefs: (prefs) => {
    const loadedCustom: MoraThemeTokensV1[] = [];
    if (Array.isArray(prefs.customThemesJson)) {
      for (const raw of prefs.customThemesJson) {
        const parsed = parseThemeJson(raw);
        if (parsed.ok && !PRESET_THEME_IDS.has(parsed.theme.id)) {
          loadedCustom.push(parsed.theme);
        }
      }
    }
    const nextThemes = [...PRESET_THEMES, ...loadedCustom];
    const targetId = prefs.activeThemeId
      ? normalizeThemeId(prefs.activeThemeId)
      : get().activeThemeId;
    const resolvedId = nextThemes.some((t) => t.id === targetId) ? targetId : DEFAULT_THEME_ID;
    const nextWallpaper =
      typeof prefs.wallpaperId === 'string' &&
      prefs.wallpaperId.length > 0 &&
      prefs.wallpaperId !== 'none'
        ? prefs.wallpaperId
        : get().wallpaperId;

    set({
      themes: nextThemes,
      activeThemeId: resolvedId,
      wallpaperId: nextWallpaper,
      customWallpaperUri:
        typeof prefs.customWallpaperUri === 'string' && prefs.customWallpaperUri.length > 0
          ? prefs.customWallpaperUri
          : null,
      customWallpaperSample: prefs.customWallpaperSample ?? null,
      manualGlassAlpha:
        typeof prefs.manualGlassAlpha === 'number' && Number.isFinite(prefs.manualGlassAlpha)
          ? prefs.manualGlassAlpha
          : null,
    });
  },

  importCustomTheme: (rawJson) => {
    const parsed = parseThemeJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const filtered = get().themes.filter((t) => t.id !== parsed.theme.id);
    set({
      themes: [...filtered, parsed.theme],
      activeThemeId: parsed.theme.id,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
    return {
      ok: true,
      warnings: parsed.audit.warnings,
    };
  },

  removeCustomTheme: (id) => {
    if (PRESET_THEME_IDS.has(id)) return;
    const nextThemes = get().themes.filter((t) => t.id !== id);
    const nextActive = get().activeThemeId === id ? DEFAULT_THEME_ID : get().activeThemeId;
    set({
      themes: nextThemes,
      activeThemeId: nextActive,
      manualGlassAlpha: null,
    });
    emitThemePersist(get());
  },
}));

export interface MoraFontFamilies {
  loaded: boolean;
  sansRegular?: string;
  sansMedium?: string;
  sansSemiBold?: string;
  serifRegular?: string;
  serifMedium?: string;
  serifSemiBold?: string;
}

const UNLOADED_FONTS: MoraFontFamilies = { loaded: false };
const LOADED_FONTS: MoraFontFamilies = {
  loaded: true,
  sansRegular: 'Inter_400Regular',
  sansMedium: 'Inter_500Medium',
  sansSemiBold: 'Inter_600SemiBold',
  serifRegular: 'Newsreader_400Regular',
  serifMedium: 'Newsreader_500Medium',
  serifSemiBold: 'Newsreader_600SemiBold',
};

interface ResolvedThemeContextValue {
  rawTheme: MoraThemeTokensV1;
  effectiveTheme: MoraThemeTokensV1;
  glassSolution: GlassScrimSolution | null;
  semantics: MoraThemeSemantics;
  fonts: MoraFontFamilies;
}

const ThemeContext = createContext<ResolvedThemeContextValue>({
  rawTheme: PAPER_LIGHT_THEME,
  effectiveTheme: PAPER_LIGHT_THEME,
  glassSolution: null,
  semantics: deriveThemeSemantics(PAPER_LIGHT_THEME, null),
  fonts: UNLOADED_FONTS,
});

/**
 * Lightweight native RN ThemeProvider (C2 decision: native StyleSheet + Zustand).
 * In `wallpaper-glass` mode, automatically runs `@mora/core/theme`'s `solveGlassScrim`
 * against the active wallpaper luminance sample and exposes transparent canvas + WCAG-safe
 * frosted card colors to all downstream screens.
 */
export function ThemeProvider({
  children,
  fontsLoaded = false,
}: {
  children: React.ReactNode;
  fontsLoaded?: boolean;
}) {
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);
  const wallpaperId = useMobileThemeStore((s) => s.wallpaperId);
  const customWallpaperUri = useMobileThemeStore((s) => s.customWallpaperUri);
  const customWallpaperSample = useMobileThemeStore((s) => s.customWallpaperSample);
  const manualGlassAlpha = useMobileThemeStore((s) => s.manualGlassAlpha);

  const themeState = useMemo(() => {
    const rawTheme = themes.find((t) => t.id === activeThemeId) ?? PAPER_LIGHT_THEME;
    const isGlass = rawTheme.mode === 'wallpaper-glass' && rawTheme.glass.enabled;
    if (!isGlass) {
      return {
        rawTheme,
        effectiveTheme: rawTheme,
        glassSolution: null,
        semantics: deriveThemeSemantics(rawTheme, null),
      };
    }

    const preset = findMobileWallpaperPreset(wallpaperId);
    const sample =
      customWallpaperUri && customWallpaperSample ? customWallpaperSample : preset.sample;
    const preferredPolarity =
      rawTheme.id === 'glass-dusk'
        ? 'dark-scrim'
        : rawTheme.id === 'glass-warm'
          ? 'light-scrim'
          : 'auto';

    const glassSolution = solveGlassScrim(sample, {
      minAlpha: manualGlassAlpha ?? rawTheme.glass.minScrimAlpha,
      maxAlpha: manualGlassAlpha ?? rawTheme.glass.maxScrimAlpha,
      contrastFloor: rawTheme.glass.autoContrastFloor,
      preferredPolarity,
    });

    const effectiveTheme: MoraThemeTokensV1 = {
      ...rawTheme,
      colors: {
        ...rawTheme.colors,
        bgCanvas: 'transparent',
        bgCard: glassSolution.scrimRgba,
        bgCardElevated: glassSolution.elevatedRgba,
        borderSubtle: glassSolution.borderSubtleRgba,
        textPrimary: glassSolution.textPrimaryHex,
        textSecondary: glassSolution.textSecondaryHex,
        textMuted: glassSolution.textMutedHex,
      },
    };

    const semantics = deriveThemeSemantics(rawTheme, glassSolution);
    return { rawTheme, effectiveTheme, glassSolution, semantics };
  }, [
    themes,
    activeThemeId,
    wallpaperId,
    customWallpaperUri,
    customWallpaperSample,
    manualGlassAlpha,
  ]);

  const value = useMemo<ResolvedThemeContextValue>(
    () => ({
      ...themeState,
      fonts: fontsLoaded ? LOADED_FONTS : UNLOADED_FONTS,
    }),
    [themeState, fontsLoaded],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useMoraTheme(): MoraThemeTokensV1 {
  return useContext(ThemeContext).effectiveTheme;
}

export function useMoraThemeRaw(): MoraThemeTokensV1 {
  return useContext(ThemeContext).rawTheme;
}

export function useMoraGlassSolution(): GlassScrimSolution | null {
  return useContext(ThemeContext).glassSolution;
}

export function useMoraThemeSemantics(): MoraThemeSemantics {
  return useContext(ThemeContext).semantics;
}

export function useMoraFonts(): MoraFontFamilies {
  return useContext(ThemeContext).fonts;
}
