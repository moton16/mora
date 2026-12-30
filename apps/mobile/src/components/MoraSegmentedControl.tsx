import type React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraPressable } from './MoraPressable.tsx';

export interface MoraSegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface MoraSegmentedControlProps<T extends string> {
  options: readonly MoraSegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
}

/**
 * Recessed segmented control aligned with Desktop `.mora-seg-control`.
 * Uses semantic low-alpha track fills and avoids Android muddy shadows in glass mode.
 */
export function MoraSegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: MoraSegmentedControlProps<T>): React.ReactElement {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();

  return (
    <View
      accessibilityRole="tablist"
      style={[styles.track, { backgroundColor: semantics.segmentedTrack }]}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <MoraPressable
            key={option.value}
            feedback="select"
            noRipple
            scaleTo={0.97}
            pressedOpacity={0.82}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (option.value !== value) {
                onChange(option.value);
              }
            }}
            style={[
              styles.option,
              active && [
                styles.activeOption,
                {
                  backgroundColor: semantics.segmentedActiveBg,
                  shadowOpacity: semantics.isDarkSurface ? 0.24 : 0.08,
                  elevation: semantics.isGlassSurface ? 0 : 1,
                },
              ],
            ]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.label,
                active
                  ? {
                      color: theme.colors.textPrimary,
                      fontFamily: fonts.sansMedium,
                      fontWeight: fonts.sansMedium ? undefined : '500',
                    }
                  : {
                      color: theme.colors.textSecondary,
                      fontFamily: fonts.sansRegular,
                      fontWeight: fonts.sansRegular ? undefined : '400',
                    },
              ]}
            >
              {option.label}
            </Text>
          </MoraPressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: 10,
    gap: 2,
  },
  option: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeOption: {
    shadowColor: '#000000',
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  label: {
    fontSize: 13,
    textAlign: 'center',
  },
});
