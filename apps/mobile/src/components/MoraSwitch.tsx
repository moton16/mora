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
import { useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

interface MoraSwitchProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  accessibilityLabel?: string;
}

/**
 * Calm sliding toggle matching Desktop `.mora-switch` (`44x26`, solid `#FFFFFF` thumb, 140ms).
 */
export function MoraSwitch({ value, onValueChange, accessibilityLabel }: MoraSwitchProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const motion = useMoraMotion();
  const progress = useSharedValue(value ? 1 : 0);

  useEffect(() => {
    progress.value = withTiming(value ? 1 : 0, {
      duration: motion.reduced ? 0 : motion.fastMs,
      easing: Easing.out(Easing.cubic),
    });
  }, [value, motion.reduced, motion.fastMs, progress]);

  const trackOff = semantics.trackSwitchOff;
  const trackOn = theme.colors.accentPrimary;

  const trackStyle = useAnimatedStyle(
    () => ({
      backgroundColor: interpolateColor(progress.value, [0, 1], [trackOff, trackOn]),
    }),
    [trackOff, trackOn],
  );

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
          style={[styles.thumb, { backgroundColor: semantics.switchThumb }, thumbStyle]}
        />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: 44,
    height: 26,
    borderRadius: 999,
    padding: 3,
    justifyContent: 'center',
  },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
});
