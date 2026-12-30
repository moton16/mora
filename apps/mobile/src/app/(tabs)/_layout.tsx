import { Slot, usePathname, useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BrandMark } from '../../components/BrandMark.tsx';
import { MoraIcon, type MoraIconName } from '../../components/MoraIcon.tsx';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { useBreakpoint } from '../../layout/useBreakpoint.ts';
import { useMoraMotion } from '../../motion/useMoraMotion.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../../theme/ThemeProvider.tsx';

const TABS: readonly {
  key: string;
  href: '/' | '/content' | '/settings';
  label: string;
  icon: MoraIconName;
}[] = [
  { key: 'home', href: '/', label: '首页', icon: 'house' },
  { key: 'content', href: '/content', label: '内容', icon: 'book-open' },
  { key: 'settings', href: '/settings', label: '设置', icon: 'settings' },
];

/**
 * Design System v2 §3 responsive navigation shell:
 * - compact (< 640dp) & medium (640-1023dp): 60dp bottom 3-tab bar with hairline Lucide icons
 * - expanded (>= 1024dp): 68dp left narrow rail (soft border only in glass mode)
 * Note: learn & review routes live outside (tabs) so navigation hides completely during study.
 */
export default function TabsLayout() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const pathname = usePathname();
  const router = useRouter();

  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const activeKey = pathname.startsWith('/content')
    ? 'content'
    : pathname.startsWith('/settings')
      ? 'settings'
      : 'home';

  if (layout.hasRail) {
    return (
      <SafeAreaView style={[styles.rootRow, { backgroundColor: theme.colors.bgCanvas }]}>
        <View
          style={[
            styles.rail,
            {
              backgroundColor: theme.colors.bgCard,
              borderRightWidth: semantics.isGlassSurface ? 1 : 0,
              borderRightColor: theme.colors.borderSubtle,
            },
          ]}
        >
          <View style={styles.brandMarkWrap}>
            <BrandMark size={22} color={theme.colors.textPrimary} />
          </View>
          <View style={styles.railItems}>
            {TABS.map((tab) => {
              const active = activeKey === tab.key;
              const tint = active ? theme.colors.accentPrimary : theme.colors.textMuted;
              return (
                <MoraPressable
                  key={tab.key}
                  feedback="tap"
                  scaleTo={0.95}
                  accessibilityLabel={tab.label}
                  onPress={() => {
                    if (!active) router.replace(tab.href);
                  }}
                  style={[
                    styles.railBtn,
                    active && { backgroundColor: theme.colors.bgCardElevated },
                  ]}
                >
                  <MoraIcon name={tab.icon} size={20} color={tint} />
                  <Text
                    style={[styles.navLabel, active ? fontSemiBold : fontMedium, { color: tint }]}
                  >
                    {tab.label}
                  </Text>
                </MoraPressable>
              );
            })}
          </View>
        </View>
        <View style={styles.contentWrap}>
          <Slot />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.rootCol, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.contentWrap}>
        <Slot />
      </View>
      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: theme.colors.bgCard,
            borderTopWidth: semantics.isGlassSurface ? 1 : StyleSheet.hairlineWidth,
            borderTopColor: semantics.isGlassSurface
              ? theme.colors.borderSubtle
              : semantics.dividerSubtle,
          },
        ]}
      >
        {TABS.map((tab) => {
          const active = activeKey === tab.key;
          const tint = active ? theme.colors.accentPrimary : theme.colors.textMuted;
          return (
            <MoraPressable
              key={tab.key}
              feedback="tap"
              scaleTo={0.96}
              noRipple
              accessibilityLabel={tab.label}
              onPress={() => {
                if (!active) router.replace(tab.href);
              }}
              style={styles.bottomBtn}
            >
              <MoraIcon name={tab.icon} size={20} color={tint} />
              <Text style={[styles.navLabel, active ? fontSemiBold : fontMedium, { color: tint }]}>
                {tab.label}
              </Text>
              {active && (
                <Animated.View
                  entering={motion.reduced ? undefined : FadeIn.duration(140)}
                  style={[styles.activeBar, { backgroundColor: theme.colors.accentPrimary }]}
                />
              )}
            </MoraPressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  rootCol: { flex: 1 },
  rootRow: { flex: 1, flexDirection: 'row' },
  contentWrap: { flex: 1 },
  rail: {
    width: 68,
    alignItems: 'center',
    paddingVertical: 20,
    gap: 24,
  },
  brandMarkWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railItems: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
  },
  railBtn: {
    width: 52,
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  bottomBar: {
    height: 60,
    flexDirection: 'row',
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingBottom: 4,
  },
  navLabel: {
    fontSize: 11,
    lineHeight: 14,
  },
  activeBar: {
    position: 'absolute',
    bottom: 4,
    width: 18,
    height: 3,
    borderRadius: 2,
  },
});
