import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MoraIcon } from '../components/MoraIcon.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { MoraSegmentedControl } from '../components/MoraSegmentedControl.tsx';
import type { MobileWordCard } from '../data/starterWords.ts';
import { loadMobileContentList } from '../db/mobileRepo.ts';
import { selectMobileHomePlan, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

const SPEED_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '0.75', label: '0.75x' },
  { value: '1', label: '1.0x' },
  { value: '1.25', label: '1.25x' },
  { value: '1.5', label: '1.5x' },
];

type WalkmanListSource = 'review' | 'new' | 'starred' | string;

/**
 * Standalone Walkman Screen (Stage 3):
 * - Zero FSRS side effects (pure listening/previewing)
 * - Choose list: 今日复习 / 新学队列 / 生词本 / custom wordbooks
 * - Adjustable speed & auto-advance loop
 * - Smoothly uses `.mpack` when installed, falling back to `expo-speech` TTS with zero rejection
 */
export default function WalkmanScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const router = useRouter();
  const study = useMobileStudyStore();

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });
  const pillSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.pill });

  const [sourceId, setSourceId] = useState<WalkmanListSource>('new');
  const [speed, setSpeed] = useState<number>(1.0);
  const [playing, setPlaying] = useState(false);
  const [playlist, setPlaylist] = useState<MobileWordCard[]>([]);
  const [index, setIndex] = useState(0);
  const [repeatLoop, setRepeatLoop] = useState(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const customBooks = useMemo(() => study.wordbooks.filter((b) => b.isCustom), [study.wordbooks]);

  const sourceOptions = useMemo(() => {
    const base: Array<{ value: string; label: string }> = [
      { value: 'new', label: '新学队列' },
      { value: 'review', label: '今日复习' },
      { value: 'starred', label: '生词本' },
    ];
    for (const cb of customBooks) {
      base.push({ value: cb.id, label: cb.name });
    }
    return base;
  }, [customBooks]);

  const loadPlaylist = useCallback(
    async (src: WalkmanListSource) => {
      let next: MobileWordCard[] = [];
      if (src === 'new') {
        next = study.words.filter((w) => study.cardsById[w.id]?.is_mastered !== 1).slice(0, 40);
      } else if (src === 'review') {
        const plan = selectMobileHomePlan(study);
        const ids = plan.queue.map((i) => i.card.word_id);
        next = ids.length > 0 ? await study.hydrateWordsBatch(ids) : [];
      } else if (src === 'starred') {
        const ids = Object.values(study.cardsById)
          .filter((c) => c.is_starred === 1)
          .map((c) => c.word_id);
        next = ids.length > 0 ? await study.hydrateWordsBatch(ids) : [];
      } else {
        const items = await loadMobileContentList(
          study.wordsDb,
          study.userDb,
          'book',
          '',
          study.cardsById,
          src,
        );
        const ids = items.map((i) => i.wordId);
        next = ids.length > 0 ? await study.hydrateWordsBatch(ids) : [];
      }
      setPlaylist(next);
      setIndex(0);
    },
    [study],
  );

  useEffect(() => {
    void loadPlaylist(sourceId);
  }, [sourceId, loadPlaylist]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
      study.stopSpeech();
    };
  }, [clearTimer, study.stopSpeech]);

  const current = playlist[index] ?? null;

  useEffect(() => {
    clearTimer();
    if (!playing || !current) return;

    void study.speakWord(current, study.accentMode);
    const delayMs = Math.max(1400, Math.round(3200 / speed));
    timerRef.current = setTimeout(() => {
      setIndex((prev) => {
        if (prev + 1 < playlist.length) return prev + 1;
        if (repeatLoop && playlist.length > 0) return 0;
        setPlaying(false);
        return prev;
      });
    }, delayMs);

    return () => {
      clearTimer();
    };
  }, [
    playing,
    current,
    speed,
    playlist.length,
    repeatLoop,
    clearTimer,
    study.speakWord,
    study.accentMode,
  ]);

  const handleTogglePlay = () => {
    if (playlist.length === 0) return;
    if (playing) {
      clearTimer();
      study.stopSpeech();
      setPlaying(false);
    } else {
      setPlaying(true);
    }
  };

  const handlePrev = () => {
    if (playlist.length === 0) return;
    clearTimer();
    setIndex((prev) => (prev - 1 + playlist.length) % playlist.length);
  };

  const handleNext = () => {
    if (playlist.length === 0) return;
    clearTimer();
    setIndex((prev) => (prev + 1) % playlist.length);
  };

  const phonetic = current
    ? study.accentMode === 'us'
      ? current.phoneticUs
      : current.phoneticUk
    : '';

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.topBar}>
        <MoraPressable
          feedback="tap"
          noRipple
          accessibilityLabel="返回"
          onPress={() => {
            setPlaying(false);
            clearTimer();
            study.stopSpeech();
            router.back();
          }}
          style={styles.iconBtn}
        >
          <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
        </MoraPressable>
        <Text style={[styles.topTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
          随身听
        </Text>
        <MoraPressable
          feedback="toggle"
          noRipple
          onPress={study.toggleAccentMode}
          style={styles.accentBtn}
        >
          <Text style={[styles.accentText, fontMedium, { color: theme.colors.accentPrimary }]}>
            {study.accentMode === 'us' ? '美音' : '英音'}
          </Text>
        </MoraPressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.sourceBar}
      >
        {sourceOptions.map((opt) => {
          const active = sourceId === opt.value;
          return (
            <MoraPressable
              key={opt.value}
              feedback="tap"
              onPress={() => {
                setPlaying(false);
                clearTimer();
                study.stopSpeech();
                setSourceId(opt.value);
              }}
              style={[
                styles.sourceChip,
                {
                  backgroundColor: active ? theme.colors.accentPrimary : theme.colors.bgCard,
                  borderRadius: theme.radius.pill,
                },
              ]}
            >
              <Text
                style={[
                  styles.sourceChipText,
                  fontMedium,
                  { color: active ? semantics.onAccent : theme.colors.textSecondary },
                ]}
              >
                {opt.label}
              </Text>
            </MoraPressable>
          );
        })}
      </ScrollView>

      <View style={styles.centerStage}>
        {current ? (
          <View style={[styles.playerCard, cardSurface]}>
            <Text style={[styles.progressLabel, fontRegular, { color: theme.colors.textMuted }]}>
              {index + 1} / {playlist.length}
              {study.installedPacks.length === 0 ? ' · 系统语音朗读' : ' · 离线语音'}
            </Text>

            <MoraPressable
              feedback="tap"
              noRipple
              onPress={() => void study.speakWord(current, study.accentMode)}
            >
              <Text
                style={[
                  styles.wordText,
                  fontSemiBold,
                  {
                    color: theme.colors.textPrimary,
                    fontSize: Math.round(36 * study.wordSizeScale),
                  },
                ]}
              >
                {current.word}
              </Text>
            </MoraPressable>

            {phonetic.length > 0 && (
              <Text style={[styles.phoneticText, fontRegular, { color: theme.colors.textMuted }]}>
                {phonetic}
              </Text>
            )}

            <View style={styles.defBlock}>
              {current.defs.slice(0, 3).map((d) => (
                <Text
                  key={`${d.pos}-${d.zh}`}
                  style={[styles.defText, fontMedium, { color: theme.colors.textSecondary }]}
                >
                  <Text style={[fontRegular, { color: theme.colors.textMuted }]}>{d.pos} </Text>
                  {d.zh}
                </Text>
              ))}
            </View>

            {current.exampleEn.length > 0 && (
              <MoraPressable
                feedback="tap"
                noRipple
                onPress={() => void study.speakExample(current)}
                style={[
                  styles.exampleBox,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.exampleEn, fontRegular, { color: theme.colors.textPrimary }]}>
                  {current.exampleEn}
                </Text>
                <Text style={[styles.exampleZh, fontRegular, { color: theme.colors.textMuted }]}>
                  {current.exampleZh}
                </Text>
              </MoraPressable>
            )}
          </View>
        ) : (
          <View style={[styles.emptyCard, cardSurface]}>
            <MoraIcon name="headphones" size={28} color={theme.colors.textMuted} />
            <Text style={[styles.emptyTitle, fontMedium, { color: theme.colors.textSecondary }]}>
              当前词单暂无可播放词条
            </Text>
            <Text style={[styles.emptySub, fontRegular, { color: theme.colors.textMuted }]}>
              可切换其他词单，或在首页开始新学后再回来收听。
            </Text>
          </View>
        )}
      </View>

      <View style={styles.controlsArea}>
        <View style={styles.speedRow}>
          <Text style={[styles.speedLabel, fontRegular, { color: theme.colors.textMuted }]}>
            语速
          </Text>
          <MoraSegmentedControl
            options={SPEED_OPTIONS}
            value={String(speed)}
            onChange={(v) => setSpeed(Number(v))}
          />
          <MoraPressable
            feedback="toggle"
            noRipple
            onPress={() => setRepeatLoop((v) => !v)}
            style={[
              styles.loopChip,
              pillSurface,
              repeatLoop && { backgroundColor: theme.colors.bgCardElevated },
            ]}
          >
            <Text
              style={[
                styles.loopText,
                fontMedium,
                { color: repeatLoop ? theme.colors.accentPrimary : theme.colors.textMuted },
              ]}
            >
              {repeatLoop ? '循环' : '单遍'}
            </Text>
          </MoraPressable>
        </View>

        <View style={styles.transportRow}>
          <MoraPressable
            feedback="tap"
            onPress={handlePrev}
            disabled={playlist.length === 0}
            style={[styles.transportBtn, pillSurface]}
          >
            <MoraIcon name="skip-back" size={22} color={theme.colors.textPrimary} />
          </MoraPressable>
          <MoraPressable
            feedback="select"
            onPress={handleTogglePlay}
            disabled={playlist.length === 0}
            style={[
              styles.playMainBtn,
              {
                backgroundColor: theme.colors.accentPrimary,
                opacity: playlist.length === 0 ? 0.45 : 1,
              },
            ]}
          >
            <MoraIcon name={playing ? 'pause' : 'play'} size={24} color={semantics.onAccent} />
          </MoraPressable>
          <MoraPressable
            feedback="tap"
            onPress={handleNext}
            disabled={playlist.length === 0}
            style={[styles.transportBtn, pillSurface]}
          >
            <MoraIcon name="skip-forward" size={22} color={theme.colors.textPrimary} />
          </MoraPressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    height: 48,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: { fontSize: 17 },
  accentBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  accentText: { fontSize: 14 },
  sourceBar: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    gap: 8,
    alignItems: 'center',
  },
  sourceChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    height: 36,
    justifyContent: 'center',
  },
  sourceChipText: { fontSize: 13 },
  centerStage: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  playerCard: {
    padding: 24,
    alignItems: 'center',
    gap: 14,
  },
  progressLabel: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  wordText: {
    letterSpacing: -0.5,
    textAlign: 'center',
  },
  phoneticText: { fontSize: 14 },
  defBlock: { width: '100%', gap: 6, marginTop: 4 },
  defText: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  exampleBox: {
    width: '100%',
    padding: 12,
    gap: 4,
    marginTop: 4,
  },
  exampleEn: { fontSize: 14, lineHeight: 21 },
  exampleZh: { fontSize: 12, lineHeight: 18 },
  emptyCard: {
    padding: 32,
    alignItems: 'center',
    gap: 12,
  },
  emptyTitle: { fontSize: 16 },
  emptySub: { fontSize: 13, textAlign: 'center', lineHeight: 20 },
  controlsArea: {
    paddingHorizontal: 20,
    paddingBottom: 24,
    paddingTop: 12,
    gap: 20,
  },
  speedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  speedLabel: { fontSize: 12 },
  loopChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  loopText: { fontSize: 12 },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 28,
  },
  transportBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playMainBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
