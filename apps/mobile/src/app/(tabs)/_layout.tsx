import { Slot, usePathname, useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { useBreakpoint } from '../../layout/useBreakpoint.ts';
import { useMoraMotion } from '../../motion/useMoraMotion.ts';
import { useMoraTheme } from '../../theme/ThemeProvider.tsx';

const TABS = [
  { key: 'home', href: '/' as const, label: '首页' },
  { key: 'content', href: '/content' as const, label: '内容' },
  { key: 'settings', href: '/settings' as const, label: '设置' },
];

/**
 * Design System v2 §3 responsive navigation shell:
 * - compact (< 640dp) & medium (640-1023dp): 60dp bottom 3-tab bar
 * - expanded (>= 1024dp): 68dp borderless left narrow rail
 * Note: learn & review routes live outside (tabs) so navigation hides completely during study.
 */
export default function TabsLayout() {
  const theme = useMoraTheme();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const pathname = usePathname();
  const router = useRouter();

  const activeKey = pathname.startsWith('/content')
    ? 'content'
    : pathname.startsWith('/settings')
      ? 'settings'
      : 'home';

  if (layout.hasRail) {
    return (
      <SafeAreaView style={[styles.rootRow, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={[styles.rail, { backgroundColor: theme.colors.bgCard }]}>
          <View style={styles.brandDotWrap}>
            <View style={[styles.brandBar, { backgroundColor: theme.colors.textPrimary }]} />
            <View style={[styles.brandDot, { backgroundColor: theme.colors.accentPrimary }]} />
          </View>
          <View style={styles.railItems}>
            {TABS.map((tab) => {
              const active = activeKey === tab.key;
              return (
                <MoraPressable
                  key={tab.key}
                  feedback="tap"
                  scaleTo={0.95}
                  onPress={() => {
                    if (!active) router.replace(tab.href);
                  }}
                  style={[
                    styles.railBtn,
                    active && { backgroundColor: theme.colors.bgCardElevated },
                  ]}
                >
                  <Text
                    style={[
                      styles.navLabel,
                      {
                        color: active ? theme.colors.accentPrimary : theme.colors.textMuted,
                        fontWeight: active ? '600' : '500',
                      },
                    ]}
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
            borderTopColor: theme.colors.borderSubtle,
          },
        ]}
      >
        {TABS.map((tab) => {
          const active = activeKey === tab.key;
          return (
            <MoraPressable
              key={tab.key}
              feedback="tap"
              scaleTo={0.96}
              noRipple
              onPress={() => {
                if (!active) router.replace(tab.href);
              }}
              style={styles.bottomBtn}
            >
              <Text
                style={[
                  styles.navLabel,
                  {
                    color: active ? theme.colors.accentPrimary : theme.colors.textMuted,
                    fontWeight: active ? '600' : '500',
                  },
                ]}
              >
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
  brandDotWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
  },
  brandBar: { width: 4, height: 18, borderRadius: 2 },
  brandDot: { width: 6, height: 6, borderRadius: 3 },
  railItems: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
  },
  railBtn: {
    width: 52,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomBar: {
    height: 60,
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  navLabel: {
    fontSize: 13,
  },
  activeBar: {
    width: 18,
    height: 3,
    borderRadius: 2,
  },
});
