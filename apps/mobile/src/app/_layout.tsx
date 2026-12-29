import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { MobileWallpaperBackdrop } from '../theme/MobileWallpaperBackdrop.tsx';
import {
  ThemeProvider,
  useMoraGlassSolution,
  useMoraTheme,
  useMoraThemeRaw,
} from '../theme/ThemeProvider.tsx';

function RootNavigator() {
  const theme = useMoraTheme();
  const rawTheme = useMoraThemeRaw();
  const glassSolution = useMoraGlassSolution();
  const bootstrap = useMobileStudyStore((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const isLightStatusContent = rawTheme.mode === 'dark' || glassSolution?.polarity === 'dark-scrim';
  const isGlass = rawTheme.mode === 'wallpaper-glass' && rawTheme.glass.enabled;

  return (
    <View style={{ flex: 1, backgroundColor: rawTheme.colors.bgCanvas }}>
      <MobileWallpaperBackdrop />
      <StatusBar style={isLightStatusContent ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: isGlass ? 'transparent' : theme.colors.bgCanvas },
          animation: 'fade',
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="learn" />
        <Stack.Screen name="review" />
        <Stack.Screen name="dictation" />
        <Stack.Screen name="article" />
        <Stack.Screen name="stats" />
      </Stack>
    </View>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <RootNavigator />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
