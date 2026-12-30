import type React from 'react';
import { useEffect, useRef } from 'react';
import { StyleSheet, Text, type TextStyle, View, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  FadeOutDown,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { makeSoftTint } from '../feedback/mobileFeedback.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

/**
 * 3-dot Learn stage indicator with subtle pop when a dot lights up.
 */
export function MoraStageDots({ filled }: { filled: number }) {
  return (
    <View style={styles.dotsRow}>
      {[1, 2, 3].map((idx) => (
        <StageDot key={idx} active={idx <= filled} />
      ))}
    </View>
  );
}

function StageDot({ active }: { active: boolean }) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const motion = useMoraMotion();
  const scale = useSharedValue(1);
  const prevActive = useRef(active);

  useEffect(() => {
    if (active && !prevActive.current && !motion.reduced) {
      scale.value = withSequence(
        withTiming(1.38, { duration: 90, easing: Easing.out(Easing.quad) }),
        withTiming(1, { duration: 110, easing: Easing.out(Easing.cubic) }),
      );
    }
    prevActive.current = active;
  }, [active, motion.reduced, scale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View
      style={[
        styles.stageDot,
        {
          backgroundColor: active ? theme.colors.statusGood : semantics.trackSubtle,
        },
        animStyle,
      ]}
    />
  );
}

export type OutcomeTone = 'good' | 'hard' | 'again';

/**
 * Restrained semantic outcome pill displayed right under the headword after reveal
 * so users immediately know how their response was recorded (zero bloat, high clarity).
 */
export function MoraOutcomeBadge({ tone, label }: { tone: OutcomeTone; label: string }) {
  const theme = useMoraTheme();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const toneColor =
    tone === 'good'
      ? theme.colors.statusGood
      : tone === 'hard'
        ? theme.colors.statusHard
        : theme.colors.statusAgain;

  return (
    <Animated.View
      entering={
        motion.reduced ? undefined : FadeInDown.duration(160).easing(Easing.out(Easing.cubic))
      }
      style={[
        styles.outcomePill,
        {
          backgroundColor: makeSoftTint(toneColor, motion.isDarkSurface, 0.02),
          borderRadius: theme.radius.pill,
        },
      ]}
    >
      <View style={[styles.outcomeDot, { backgroundColor: toneColor }]} />
      <Text
        style={[
          styles.outcomeText,
          { color: toneColor, fontFamily: fonts.sansMedium },
          fonts.sansMedium ? undefined : styles.mediumFallback,
        ]}
      >
        {label}
      </Text>
    </Animated.View>
  );
}

/**
 * Subtle animated toast bar that enters and leaves cleanly without snapping.
 */
export function MoraToast({
  message,
  bottomOffset = 92,
}: {
  message: string | null;
  bottomOffset?: number;
}) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();

  if (!message) return null;

  return (
    <Animated.View
      pointerEvents="none"
      entering={
        motion.reduced ? undefined : FadeInDown.duration(150).easing(Easing.out(Easing.cubic))
      }
      exiting={
        motion.reduced ? undefined : FadeOutDown.duration(120).easing(Easing.in(Easing.quad))
      }
      style={[
        styles.toast,
        {
          bottom: bottomOffset,
          backgroundColor: theme.colors.textPrimary,
        },
      ]}
    >
      <Text
        style={[
          styles.toastText,
          { color: semantics.toastText, fontFamily: fonts.sansMedium },
          fonts.sansMedium ? undefined : styles.mediumFallback,
        ]}
      >
        {message}
      </Text>
    </Animated.View>
  );
}

/**
 * Animated thin horizontal progress bar (matches Design System v2 4px hairline bar).
 */
export function MoraAnimatedProgressBar({
  percent,
  widthStyle,
}: {
  percent: number;
  widthStyle?: ViewStyle;
}) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const motion = useMoraMotion();
  const clamped = Math.max(0, Math.min(100, percent));
  const progress = useSharedValue(clamped);

  useEffect(() => {
    progress.value = withTiming(clamped, {
      duration: motion.reduced ? 0 : motion.baseMs,
      easing: Easing.out(Easing.cubic),
    });
  }, [clamped, motion.reduced, motion.baseMs, progress]);

  const fillStyle = useAnimatedStyle(() => ({
    width: `${progress.value}%`,
  }));

  return (
    <View style={[styles.progressTrack, widthStyle, { backgroundColor: semantics.trackSubtle }]}>
      <Animated.View
        style={[styles.progressFill, { backgroundColor: theme.colors.accentPrimary }, fillStyle]}
      />
    </View>
  );
}

/**
 * Animated 7-day cadence vertical bar.
 */
export function MoraAnimatedCadenceBar({
  heightPct,
  isToday,
}: {
  heightPct: number;
  isToday: boolean;
}) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const motion = useMoraMotion();
  const clamped = Math.max(20, Math.min(100, heightPct));
  const h = useSharedValue(clamped);

  useEffect(() => {
    h.value = withTiming(clamped, {
      duration: motion.reduced ? 0 : motion.baseMs,
      easing: Easing.out(Easing.cubic),
    });
  }, [clamped, motion.reduced, motion.baseMs, h]);

  const barStyle = useAnimatedStyle(() => ({
    height: `${h.value}%`,
  }));

  return (
    <Animated.View
      style={[
        styles.cadenceBar,
        {
          backgroundColor: isToday ? theme.colors.accentPrimary : semantics.trackSubtle,
        },
        barStyle,
      ]}
    />
  );
}

export type ChoiceVisualState = 'idle' | 'correct' | 'wrong' | 'dim';

/**
 * Animated feedback wrapper for multiple-choice options (Learn Stage 1 & Article Quiz):
 * - Correct: gentle soft green surface + subtle scale pop (160ms)
 * - Wrong: gentle soft red surface + restrained 5px horizontal shake (160ms)
 * - Dim: quietly fades unselected items to 0.48 so the outcome reads at a glance
 */
export function MoraChoiceFeedbackBox({
  state,
  baseBg,
  radius,
  style,
  children,
}: {
  state: ChoiceVisualState;
  baseBg: string;
  radius: number;
  style?: ViewStyle;
  children: React.ReactNode;
}) {
  const theme = useMoraTheme();
  const motion = useMoraMotion();
  const shakeX = useSharedValue(0);
  const popScale = useSharedValue(1);
  const prevState = useRef<ChoiceVisualState>(state);

  useEffect(() => {
    if (state === prevState.current) return;
    prevState.current = state;
    if (motion.reduced) return;

    if (state === 'wrong') {
      shakeX.value = withSequence(
        withTiming(-5, { duration: 40, easing: Easing.out(Easing.quad) }),
        withTiming(5, { duration: 45, easing: Easing.inOut(Easing.quad) }),
        withTiming(-3, { duration: 40, easing: Easing.inOut(Easing.quad) }),
        withTiming(0, { duration: 35, easing: Easing.out(Easing.quad) }),
      );
    } else if (state === 'correct') {
      popScale.value = withSequence(
        withTiming(1.018, { duration: 80, easing: Easing.out(Easing.quad) }),
        withTiming(1, { duration: 90, easing: Easing.out(Easing.cubic) }),
      );
    }
  }, [state, motion.reduced, shakeX, popScale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: shakeX.value }, { scale: popScale.value }],
  }));

  const bgColor =
    state === 'correct'
      ? makeSoftTint(theme.colors.statusGood, motion.isDarkSurface, 0.04)
      : state === 'wrong'
        ? makeSoftTint(theme.colors.statusAgain, motion.isDarkSurface, 0.04)
        : baseBg;

  const borderColor =
    state === 'correct'
      ? makeSoftTint(theme.colors.statusGood, motion.isDarkSurface, 0.16)
      : state === 'wrong'
        ? makeSoftTint(theme.colors.statusAgain, motion.isDarkSurface, 0.16)
        : 'transparent';

  return (
    <Animated.View
      style={[
        style,
        {
          backgroundColor: bgColor,
          borderRadius: radius,
          borderWidth: state === 'correct' || state === 'wrong' ? 1 : 0,
          borderColor,
          opacity: state === 'dim' ? 0.48 : 1,
        },
        animStyle,
      ]}
    >
      {children}
    </Animated.View>
  );
}

/**
 * Animated pronunciation pulse wrapper: gently pulses when `pulseKey` increments so the user
 * receives immediate visual confirmation that speech playback was triggered.
 */
export function MoraSpeakPulse({
  pulseKey,
  style,
  children,
}: {
  pulseKey: number;
  style?: ViewStyle;
  children: React.ReactNode;
}) {
  const motion = useMoraMotion();
  const scale = useSharedValue(1);
  const lastPulse = useRef(pulseKey);

  useEffect(() => {
    if (pulseKey === lastPulse.current) return;
    lastPulse.current = pulseKey;
    if (motion.reduced) return;

    scale.value = withSequence(
      withTiming(1.045, { duration: 100, easing: Easing.out(Easing.quad) }),
      withTiming(1, { duration: 140, easing: Easing.out(Easing.cubic) }),
    );
  }, [pulseKey, motion.reduced, scale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return <Animated.View style={[style, animStyle]}>{children}</Animated.View>;
}

/**
 * Helper to resolve semantic text color for choice rows.
 */
export function choiceTextColor(
  state: ChoiceVisualState,
  colors: { textPrimary: string; statusGood: string; statusAgain: string },
): TextStyle['color'] {
  if (state === 'correct') return colors.statusGood;
  if (state === 'wrong') return colors.statusAgain;
  return colors.textPrimary;
}

const styles = StyleSheet.create({
  dotsRow: { flexDirection: 'row', gap: 8 },
  stageDot: { width: 8, height: 8, borderRadius: 4 },
  outcomePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  outcomeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  outcomeText: {
    fontSize: 13,
  },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    elevation: 6,
  },
  toastText: { fontSize: 13 },
  mediumFallback: { fontWeight: '500' },
  progressTrack: {
    width: 180,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  cadenceBar: {
    width: 8,
    borderRadius: 4,
  },
});
