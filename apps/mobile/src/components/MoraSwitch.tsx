import { useEffect } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, {
  Easing,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

interface MoraSwitchProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  accessibilityLabel?: string;
}

/**
 * Calm sliding toggle matching Desktop `.mora-switch` (Reanimated v4, 140ms).
 */
export function MoraSwitch({ value, onValueChange, accessibilityLabel }: MoraSwitchProps) {
  const theme = useMoraTheme();
  const motion = useMoraMotion();
  const progress = useSharedValue(value ? 1 : 0);

  useEffect(() => {
    progress.value = withTiming(value ? 1 : 0, {
      duration: motion.reduced ? 0 : motion.fastMs,
      easing: Easing.out(Easing.cubic),
    });
  }, [value, motion.reduced, motion.fastMs, progress]);

  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      progress.value,
      [0, 1],
      [theme.colors.borderSubtle, theme.colors.accentPrimary],
    ),
  }));

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.value * 18 }],
  }));

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      onPress={() => {
        triggerMobileFeedback('toggle');
        onValueChange(!value);
      }}
    >
      <Animated.View style={[styles.track, trackStyle]}>
        <Animated.View
          style={[styles.thumb, { backgroundColor: theme.colors.bgCard }, thumbStyle]}
        />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: 42,
    height: 24,
    borderRadius: 999,
    padding: 3,
    justifyContent: 'center',
  },
  thumb: {
    width: 18,
    height: 18,
    borderRadius: 9,
    elevation: 1,
  },
});
