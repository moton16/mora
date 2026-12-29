import type React from 'react';
import { useCallback } from 'react';
import {
  type GestureResponderEvent,
  Platform,
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {
  type FeedbackEvent,
  makeSoftTint,
  triggerMobileFeedback,
} from '../feedback/mobileFeedback.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

export interface MoraPressableProps extends Omit<PressableProps, 'style' | 'children'> {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Scale factor while pressed; kept subtle (default 0.976) to preserve calm paper ergonomics */
  scaleTo?: number;
  /** Opacity while pressed (default 0.86) */
  pressedOpacity?: number;
  /** Optional sensory feedback event triggered on press */
  feedback?: FeedbackEvent | false;
  /** Disable subtle Android ink ripple (e.g. for inline transparent text buttons) */
  noRipple?: boolean;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Restrained touch target for Mora Mobile (Reanimated v4 UI thread):
 * - Immediate 70ms physical micro-press (`scale` + subtle opacity) + low-contrast Android ripple
 * - Zero layout shift, respects `reducedMotion`, never blocks rapid taps
 */
export function MoraPressable({
  children,
  style,
  scaleTo = 0.976,
  pressedOpacity = 0.86,
  feedback = false,
  noRipple = false,
  disabled,
  onPressIn,
  onPressOut,
  onPress,
  android_ripple,
  ...rest
}: MoraPressableProps) {
  const theme = useMoraTheme();
  const motion = useMoraMotion();
  const pressed = useSharedValue(0);

  const animatedStyle = useAnimatedStyle(() => {
    const p = pressed.value;
    if (motion.reduced) {
      return {
        opacity: 1 - p * (1 - pressedOpacity),
      };
    }
    return {
      transform: [{ scale: 1 - p * (1 - scaleTo) }],
      opacity: 1 - p * (1 - pressedOpacity),
    };
  }, [motion.reduced, scaleTo, pressedOpacity]);

  const handlePressIn = useCallback(
    (e: GestureResponderEvent) => {
      pressed.value = withTiming(1, {
        duration: motion.reduced ? 0 : 70,
        easing: Easing.out(Easing.quad),
      });
      onPressIn?.(e);
    },
    [motion.reduced, onPressIn, pressed],
  );

  const handlePressOut = useCallback(
    (e: GestureResponderEvent) => {
      pressed.value = withTiming(0, {
        duration: motion.reduced ? 0 : 120,
        easing: Easing.out(Easing.cubic),
      });
      onPressOut?.(e);
    },
    [motion.reduced, onPressOut, pressed],
  );

  const handlePress = useCallback(
    (e: GestureResponderEvent) => {
      if (feedback) {
        triggerMobileFeedback(feedback);
      }
      onPress?.(e);
    },
    [feedback, onPress],
  );

  const rippleConfig =
    Platform.OS === 'android' && !noRipple && !disabled
      ? (android_ripple ?? {
          color: makeSoftTint(theme.colors.textPrimary, motion.isDarkSurface, -0.04),
          borderless: false,
        })
      : undefined;

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      android_ripple={rippleConfig}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={handlePress}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}
