import {
  createDictationSession,
  diffSpelling,
  getCurrentDictationEntry,
  getDictationSummary,
  reduceDictationSession,
} from '@mora/core/machine';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { Easing, FadeInUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DictationCanvasSlot } from '../../modules/mora-native/src/index.ts';
import { MoraIcon } from '../components/MoraIcon.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { MoraSegmentedControl } from '../components/MoraSegmentedControl.tsx';
import type { MobileWordCard } from '../data/starterWords.ts';
import { makeSoftTint, triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { selectMobileHomePlan, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

const LINE_SPACING_DP = 56;
const DICTATION_GROUP_SIZE = 8;

type InputMode = 'handwrite' | 'keyboard';
type DictationSource = 'active' | 'review' | 'starred';

const SOURCE_OPTIONS: readonly { value: DictationSource; label: string }[] = [
  { value: 'active', label: '在学' },
  { value: 'review', label: '待复习' },
  { value: 'starred', label: '生词本' },
];

function pickBatch(pool: readonly MobileWordCard[], batchOffset: number): MobileWordCard[] {
  if (pool.length <= DICTATION_GROUP_SIZE) return [...pool];
  const start = (batchOffset * DICTATION_GROUP_SIZE) % pool.length;
  const out: MobileWordCard[] = [];
  for (let i = 0; i < DICTATION_GROUP_SIZE; i++) {
    const item = pool[(start + i) % pool.length];
    if (item) out.push(item);
  }
  return out;
}

/**
 * Fullscreen Dictation Board (Handwrite + Keyboard Modes):
 * - Fixes cohort reset bug: locks session snapshot so background sync (`cardsById`)
 *   never wipes canvas or resets progress mid-session.
 * - Handwrite mode: native Kotlin `DictationCanvasSlot` (`collapsable={false}`, zero OCR).
 * - Keyboard mode: `TextInput` + `@mora/core/machine` `diffSpelling` character-by-character highlight.
 */
export default function DictationScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const completeChimeRef = useRef(false);
  const autoAppliedDiffRef = useRef(false);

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
  const btnSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.button });

  const [inputMode, setInputMode] = useState<InputMode>('handwrite');
  const [source, setSource] = useState<DictationSource>('active');
  const [batchIndex, setBatchIndex] = useState(0);
  const [clearCounter, setClearCounter] = useState(0);
  const [strokeCount, setStrokeCount] = useState(0);
  const [allowFingerDraw, setAllowFingerDraw] = useState(layout.tier === 'compact');
  const [typedByWordId, setTypedByWordId] = useState<Record<string, string>>({});

  // Locked snapshot cohort — only changes on mount, batchIndex, or source change (never on sync!)
  const [cohort, setCohort] = useState<MobileWordCard[]>(() =>
    pickBatch(
      study.words.filter((w) => study.cardsById[w.id]?.is_mastered !== 1),
      0,
    ),
  );
  const [session, setSession] = useState(() => createDictationSession(cohort.map((w) => w.id)));

  const loadSnapshotBatch = useCallback(async (src: DictationSource, offset: number) => {
    const latest = useMobileStudyStore.getState();
    let pool: MobileWordCard[] = [];
    if (src === 'review') {
      const plan = selectMobileHomePlan(latest);
      const ids = plan.queue.map((i) => i.card.word_id);
      pool = ids.length > 0 ? await latest.hydrateWordsBatch(ids) : [];
    } else if (src === 'starred') {
      const ids = Object.values(latest.cardsById)
        .filter((c) => c.is_starred === 1)
        .map((c) => c.word_id);
      pool = ids.length > 0 ? await latest.hydrateWordsBatch(ids) : [];
    } else {
      const active = latest.words.filter((w) => latest.cardsById[w.id]?.is_mastered !== 1);
      pool = active.length > 0 ? active : latest.words;
    }

    const nextCohort = pickBatch(pool, offset);
    setCohort(nextCohort);
    setSession(createDictationSession(nextCohort.map((w) => w.id)));
    setTypedByWordId({});
    setClearCounter((c) => c + 1);
    setStrokeCount(0);
    autoAppliedDiffRef.current = false;
  }, []);

  // Trigger snapshot refresh ONLY when user switches source or requests a new batch
  useEffect(() => {
    void loadSnapshotBatch(source, batchIndex);
  }, [source, batchIndex, loadSnapshotBatch]);

  useEffect(() => {
    if (layout.tier === 'compact') setAllowFingerDraw(true);
  }, [layout.tier]);

  const cohortById = useMemo(() => {
    const map: Record<string, MobileWordCard> = {};
    for (const w of cohort) map[w.id] = w;
    return map;
  }, [cohort]);

  const currentEntry = getCurrentDictationEntry(session);
  const currentWord = currentEntry ? (cohortById[currentEntry.wordId] ?? null) : null;

  const speakCurrentWord = useCallback(() => {
    if (!currentWord) return;
    void study.speakWord(currentWord);
  }, [currentWord, study]);

  useEffect(() => {
    if (session.phase === 'writing' && currentWord) {
      void study.speakWord(currentWord);
    }
  }, [session.phase, currentWord, study.speakWord]);

  useEffect(() => {
    if (session.phase === 'completed' && !completeChimeRef.current) {
      completeChimeRef.current = true;
      triggerMobileFeedback('complete');
    } else if (session.phase !== 'completed') {
      completeChimeRef.current = false;
    }
  }, [session.phase]);

  useEffect(() => {
    return () => study.stopSpeech();
  }, [study.stopSpeech]);

  const dispatch = (action: Parameters<typeof reduceDictationSession>[1]) => {
    const res = reduceDictationSession(session, action);
    let nextState = res.state;

    // Auto-grade suggestions using pure diffSpelling when entering check in keyboard mode
    if (action.type === 'ENTER_CHECK' && inputMode === 'keyboard' && !autoAppliedDiffRef.current) {
      autoAppliedDiffRef.current = true;
      for (const item of nextState.items) {
        const w = cohortById[item.wordId];
        if (!w) continue;
        const typed = typedByWordId[item.wordId] ?? '';
        const diff = diffSpelling(typed, w.word);
        const autoMark = diff.isExactMatch ? 'correct' : 'wrong';
        nextState = reduceDictationSession(nextState, {
          type: 'MARK_RESULT',
          wordId: item.wordId,
          mark: autoMark,
        }).state;
      }
    }

    setSession(nextState);
    for (const eff of res.effects) {
      if (eff.type === 'boost_wrong_words') {
        void study.applyDictationBoost(eff.wordIds);
      }
    }
  };

  const summary = getDictationSummary(session);
  const isChecking = session.phase === 'checking';
  const showSideBySide = inputMode === 'handwrite' && (layout.tier !== 'compact' || isChecking);
  const boardMinHeight = Math.max(360, session.items.length * LINE_SPACING_DP + 40);

  if (cohort.length === 0) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={styles.topBar}>
          <MoraPressable
            feedback="tap"
            noRipple
            accessibilityLabel="返回"
            onPress={() => router.back()}
            style={styles.topIconBtn}
          >
            <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
          </MoraPressable>
          <Text style={[styles.pageTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
            听写
          </Text>
          <View style={styles.topSpacer} />
        </View>
        <View style={styles.sourceSwitchWrap}>
          <MoraSegmentedControl options={SOURCE_OPTIONS} value={source} onChange={setSource} />
        </View>
        <View style={styles.summaryCenter}>
          <Text style={[styles.summaryHeadline, fontSemiBold, { color: theme.colors.textPrimary }]}>
            当前词单暂无可听写词条
          </Text>
          <Text style={[styles.summaryHint, fontRegular, { color: theme.colors.textSecondary }]}>
            可切换到其他词单，或先下载词书开始学习
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (session.phase === 'completed') {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={styles.topBar}>
          <MoraPressable
            feedback="tap"
            noRipple
            accessibilityLabel="返回"
            onPress={() => router.back()}
            style={styles.topIconBtn}
          >
            <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
          </MoraPressable>
          <Text style={[styles.pageTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
            听写完成
          </Text>
          <View style={styles.topSpacer} />
        </View>

        <Animated.View
          entering={
            motion.reduced ? undefined : FadeInUp.duration(220).easing(Easing.out(Easing.cubic))
          }
          style={styles.summaryCenter}
        >
          <Text style={[styles.summaryHeadline, fontSemiBold, { color: theme.colors.textPrimary }]}>
            本组核查完成
          </Text>
          <View style={styles.summaryRow}>
            <View style={[styles.summaryTile, cardSurface]}>
              <Text style={[styles.summaryLabel, fontMedium, { color: theme.colors.textMuted }]}>
                拼写正确
              </Text>
              <Text style={[styles.summaryVal, fontSemiBold, { color: theme.colors.statusGood }]}>
                {summary.correctCount}
              </Text>
            </View>
            <View style={[styles.summaryTile, cardSurface]}>
              <Text style={[styles.summaryLabel, fontMedium, { color: theme.colors.textMuted }]}>
                待加强
              </Text>
              <Text style={[styles.summaryVal, fontSemiBold, { color: theme.colors.statusAgain }]}>
                {summary.wrongCount}
              </Text>
            </View>
          </View>
          <Text style={[styles.summaryHint, fontRegular, { color: theme.colors.textSecondary }]}>
            {summary.wrongCount > 0
              ? `已将 ${summary.wrongCount} 个待加强词加入近期优先复习`
              : '这组词拼写都很扎实'}
          </Text>
        </Animated.View>

        <View style={styles.bottomBar}>
          <MoraPressable
            feedback="tap"
            onPress={() => router.back()}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              返回
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
          </MoraPressable>
          <MoraPressable
            feedback="select"
            onPress={() => setBatchIndex((n) => n + 1)}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              再听一组
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
          </MoraPressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.topBar}>
        <View style={styles.topGroup}>
          <MoraPressable
            feedback="tap"
            noRipple
            accessibilityLabel="返回"
            onPress={() => {
              study.stopSpeech();
              router.back();
            }}
            style={styles.topIconBtn}
          >
            <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
          </MoraPressable>
          <Text style={[styles.progressText, fontRegular, { color: theme.colors.textMuted }]}>
            {isChecking
              ? `对照核查 · ${session.items.length} 词`
              : `${session.currentIndex + 1} / ${session.items.length}`}
          </Text>
        </View>

        <View style={styles.topGroup}>
          {!isChecking && (
            <MoraPressable
              feedback="toggle"
              noRipple
              accessibilityLabel={inputMode === 'handwrite' ? '切换键盘默写' : '切换手写画板'}
              onPress={() => setInputMode((m) => (m === 'handwrite' ? 'keyboard' : 'handwrite'))}
              style={styles.modeBtn}
            >
              <MoraIcon
                name={inputMode === 'handwrite' ? 'keyboard' : 'pen-line'}
                size={16}
                color={theme.colors.accentPrimary}
              />
              <Text style={[styles.topBtnText, fontMedium, { color: theme.colors.accentPrimary }]}>
                {inputMode === 'handwrite' ? '键盘' : '手写'}
              </Text>
            </MoraPressable>
          )}
          <MoraPressable
            feedback="toggle"
            noRipple
            onPress={study.toggleAccentMode}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, fontMedium, { color: theme.colors.textSecondary }]}>
              {study.accentMode === 'us' ? '美音' : '英音'}
            </Text>
          </MoraPressable>
          {inputMode === 'handwrite' && !isChecking && (
            <MoraPressable
              feedback="tap"
              noRipple
              accessibilityLabel="清空"
              onPress={() => {
                setClearCounter((n) => n + 1);
                setStrokeCount(0);
              }}
              style={styles.topIconBtn}
            >
              <MoraIcon name="rotate-ccw" size={16} color={theme.colors.textSecondary} />
            </MoraPressable>
          )}
        </View>
      </View>

      {!isChecking && (
        <View style={styles.sourceSwitchWrap}>
          <MoraSegmentedControl options={SOURCE_OPTIONS} value={source} onChange={setSource} />
        </View>
      )}

      {/* Keyboard Mode */}
      {inputMode === 'keyboard' ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.keyboardScroll}>
          {!isChecking && currentWord ? (
            <View style={[styles.kbCard, cardSurface]}>
              <Text style={[styles.kbEyebrow, fontRegular, { color: theme.colors.textMuted }]}>
                第 {session.currentIndex + 1} / {session.items.length} 词
              </Text>

              <MoraPressable
                feedback="tap"
                onPress={speakCurrentWord}
                style={[
                  styles.speakPill,
                  styles.inlineIconRow,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <MoraIcon name="volume-2" size={18} color={theme.colors.accentPrimary} />
                <Text
                  style={[
                    styles.speakPillText,
                    fontSemiBold,
                    { color: theme.colors.accentPrimary },
                  ]}
                >
                  播放发音
                </Text>
              </MoraPressable>

              <MoraPressable
                feedback="soft"
                noRipple
                onPress={() => dispatch({ type: 'TOGGLE_MEANING_HINT' })}
              >
                <Text
                  style={[styles.hintToggleText, fontMedium, { color: theme.colors.textSecondary }]}
                >
                  {session.showMeaningHint ? '隐藏中文释义' : '提示中文释义'}
                </Text>
              </MoraPressable>

              {session.showMeaningHint && (
                <Text
                  style={[
                    styles.hintMeaning,
                    fontRegular,
                    { color: theme.colors.textPrimary, textAlign: 'center' },
                  ]}
                >
                  {currentWord.defs.map((d) => `${d.pos} ${d.zh}`).join('  ')}
                </Text>
              )}

              <TextInput
                value={typedByWordId[currentWord.id] ?? ''}
                onChangeText={(txt) =>
                  setTypedByWordId((prev) => ({ ...prev, [currentWord.id]: txt }))
                }
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="键入听到的英文单词或短语"
                placeholderTextColor={theme.colors.textMuted}
                onSubmitEditing={() => {
                  if (session.currentIndex < session.items.length - 1) {
                    dispatch({ type: 'NEXT_WORD' });
                  } else {
                    dispatch({ type: 'ENTER_CHECK' });
                  }
                }}
                style={[
                  styles.kbInput,
                  fontMedium,
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCardElevated,
                    borderColor: semantics.dividerSubtle,
                    borderRadius: theme.radius.button,
                  },
                ]}
              />

              <View style={styles.compactNavRow}>
                <MoraPressable
                  feedback="tap"
                  disabled={session.currentIndex === 0}
                  onPress={() => dispatch({ type: 'PREV_WORD' })}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                      opacity: session.currentIndex === 0 ? 0.45 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[styles.stepBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                  >
                    上一词
                  </Text>
                </MoraPressable>
                {session.currentIndex < session.items.length - 1 ? (
                  <MoraPressable
                    feedback="tap"
                    onPress={() => dispatch({ type: 'NEXT_WORD' })}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.stepBtnText,
                        fontMedium,
                        { color: theme.colors.accentPrimary },
                      ]}
                    >
                      下一词
                    </Text>
                  </MoraPressable>
                ) : (
                  <MoraPressable
                    feedback="select"
                    onPress={() => dispatch({ type: 'ENTER_CHECK' })}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.stepBtnText, fontMedium, { color: theme.colors.statusGood }]}
                    >
                      核对拼写
                    </Text>
                  </MoraPressable>
                )}
              </View>
            </View>
          ) : (
            <View style={[styles.kbCheckCard, cardSurface]}>
              <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
                <Text
                  style={[styles.paneTitle, fontSemiBold, { color: theme.colors.textSecondary }]}
                >
                  自动拼写比对
                </Text>
                <Text style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}>
                  对 {summary.correctCount} · 错 {summary.wrongCount}
                </Text>
              </View>
              {session.items.map((item) => {
                const w = cohortById[item.wordId];
                if (!w) return null;
                const typed = typedByWordId[item.wordId] ?? '';
                const diff = diffSpelling(typed, w.word);
                const isRight = item.mark === 'correct';
                const isWrong = item.mark === 'wrong';

                return (
                  <View
                    key={item.wordId}
                    style={[styles.kbCheckRow, { borderBottomColor: semantics.dividerSubtle }]}
                  >
                    <View style={styles.kbCheckTop}>
                      <MoraPressable
                        feedback="tap"
                        noRipple
                        onPress={() => void study.speakWord(w)}
                        style={{ flex: 1, gap: 4 }}
                      >
                        <Text
                          style={[
                            styles.checkSpelling,
                            fontSemiBold,
                            { color: theme.colors.textPrimary },
                          ]}
                        >
                          {item.lineNumber}. {w.word}
                        </Text>
                        <Text style={styles.diffLine}>
                          {diff.segments.length === 0 ? (
                            <Text style={{ color: theme.colors.statusAgain }}>（未输入）</Text>
                          ) : (
                            diff.segments.map((seg, sIdx) => {
                              const key = `${item.wordId}-${sIdx}`;
                              if (seg.kind === 'match') {
                                return (
                                  <Text key={key} style={{ color: theme.colors.statusGood }}>
                                    {seg.expected}
                                  </Text>
                                );
                              }
                              if (seg.kind === 'missing') {
                                return (
                                  <Text
                                    key={key}
                                    style={{
                                      color: theme.colors.statusAgain,
                                      textDecorationLine: 'underline',
                                    }}
                                  >
                                    {seg.expected}
                                  </Text>
                                );
                              }
                              if (seg.kind === 'wrong') {
                                return (
                                  <Text key={key} style={{ color: theme.colors.statusAgain }}>
                                    {seg.actual}
                                  </Text>
                                );
                              }
                              return (
                                <Text
                                  key={key}
                                  style={{
                                    color: theme.colors.statusHard,
                                    textDecorationLine: 'line-through',
                                  }}
                                >
                                  {seg.actual}
                                </Text>
                              );
                            })
                          )}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[styles.checkDef, fontRegular, { color: theme.colors.textMuted }]}
                        >
                          {w.defs[0]?.zh ?? ''}
                        </Text>
                      </MoraPressable>
                      <View style={styles.kbMarkPair}>
                        <MoraPressable
                          feedback="correct"
                          onPress={() =>
                            dispatch({ type: 'MARK_RESULT', wordId: item.wordId, mark: 'correct' })
                          }
                          style={[
                            styles.markChip,
                            {
                              backgroundColor: isRight
                                ? makeSoftTint(theme.colors.statusGood, motion.isDarkSurface, 0.04)
                                : semantics.trackSubtle,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.markBtnText,
                              fontMedium,
                              {
                                color: isRight ? theme.colors.statusGood : theme.colors.textMuted,
                              },
                            ]}
                          >
                            对
                          </Text>
                        </MoraPressable>
                        <MoraPressable
                          feedback="wrong"
                          onPress={() =>
                            dispatch({ type: 'MARK_RESULT', wordId: item.wordId, mark: 'wrong' })
                          }
                          style={[
                            styles.markChip,
                            {
                              backgroundColor: isWrong
                                ? makeSoftTint(theme.colors.statusAgain, motion.isDarkSurface, 0.04)
                                : semantics.trackSubtle,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.markBtnText,
                              fontMedium,
                              {
                                color: isWrong ? theme.colors.statusAgain : theme.colors.textMuted,
                              },
                            ]}
                          >
                            错
                          </Text>
                        </MoraPressable>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      ) : (
        /* Handwrite Mode */
        <>
          {!showSideBySide && currentWord && (
            <View style={[styles.compactControlCard, cardSurface]}>
              <View style={styles.compactControlTop}>
                <MoraPressable
                  feedback="tap"
                  onPress={speakCurrentWord}
                  style={[
                    styles.speakPill,
                    styles.inlineIconRow,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <MoraIcon name="volume-2" size={15} color={theme.colors.accentPrimary} />
                  <Text
                    style={[
                      styles.speakPillText,
                      fontSemiBold,
                      { color: theme.colors.accentPrimary },
                    ]}
                  >
                    第 {session.currentIndex + 1} 词 · 重播发音
                  </Text>
                </MoraPressable>

                <MoraPressable
                  feedback="soft"
                  noRipple
                  onPress={() => dispatch({ type: 'TOGGLE_MEANING_HINT' })}
                  style={styles.hintToggleBtn}
                >
                  <Text
                    style={[
                      styles.hintToggleText,
                      fontMedium,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {session.showMeaningHint ? '隐藏释义' : '提示释义'}
                  </Text>
                </MoraPressable>
              </View>

              {session.showMeaningHint && (
                <Text
                  numberOfLines={2}
                  style={[styles.hintMeaning, { color: theme.colors.textPrimary }]}
                >
                  {currentWord.defs.map((d) => `${d.pos} ${d.zh}`).join('  ')}
                </Text>
              )}

              <View style={styles.compactNavRow}>
                <MoraPressable
                  feedback="tap"
                  disabled={session.currentIndex === 0}
                  onPress={() => dispatch({ type: 'PREV_WORD' })}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                      opacity: session.currentIndex === 0 ? 0.45 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.stepBtnText, { color: theme.colors.textPrimary }]}>
                    上一词
                  </Text>
                </MoraPressable>

                {session.currentIndex < session.items.length - 1 ? (
                  <MoraPressable
                    feedback="tap"
                    onPress={() => dispatch({ type: 'NEXT_WORD' })}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text style={[styles.stepBtnText, { color: theme.colors.accentPrimary }]}>
                      下一词
                    </Text>
                  </MoraPressable>
                ) : (
                  <MoraPressable
                    feedback="select"
                    onPress={() => dispatch({ type: 'ENTER_CHECK' })}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text style={[styles.stepBtnText, { color: theme.colors.statusGood }]}>
                      对照核查
                    </Text>
                  </MoraPressable>
                )}
              </View>
            </View>
          )}

          <View style={[styles.splitContainer, showSideBySide ? styles.splitRow : styles.splitCol]}>
            <View
              style={[
                styles.canvasPane,
                showSideBySide ? styles.left60 : styles.fullPane,
                cardSurface,
              ]}
            >
              <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
                <Text
                  style={[styles.paneTitle, fontSemiBold, { color: theme.colors.textSecondary }]}
                >
                  {isChecking ? '原笔迹（已锁定）' : '手写默写纸'}
                </Text>
                <MoraPressable
                  feedback="toggle"
                  noRipple
                  onPress={() => setAllowFingerDraw((v) => !v)}
                >
                  <Text style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}>
                    {allowFingerDraw ? '笔/指' : '仅笔'}
                    {strokeCount > 0 ? ` · ${strokeCount} 笔` : ''}
                  </Text>
                </MoraPressable>
              </View>

              <ScrollView
                style={styles.canvasScroll}
                contentContainerStyle={{ minHeight: boardMinHeight }}
              >
                <View style={[styles.ruledSurface, { minHeight: boardMinHeight }]}>
                  <View pointerEvents="none" style={styles.lineIndexRail}>
                    {session.items.map((item, idx) => {
                      const isActiveLine = !isChecking && idx === session.currentIndex;
                      return (
                        <View
                          key={item.wordId}
                          style={[styles.lineIndexRow, { height: LINE_SPACING_DP }]}
                        >
                          <Text
                            style={[
                              styles.lineIndexNum,
                              isActiveLine ? fontSemiBold : fontRegular,
                              {
                                color: isActiveLine
                                  ? theme.colors.accentPrimary
                                  : theme.colors.textMuted,
                              },
                            ]}
                          >
                            {item.lineNumber}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  <DictationCanvasSlot
                    style={styles.inkSlot}
                    clearTrigger={`dictation-${source}-${batchIndex}-${clearCounter}`}
                    readOnly={isChecking}
                    allowFingerDraw={allowFingerDraw}
                    penColor={theme.colors.inkDefault}
                    strokeWidth={2.5}
                    showRuledLines={true}
                    lineSpacing={LINE_SPACING_DP}
                    lineColor={semantics.dividerSubtle}
                    onInkChange={(e) => setStrokeCount(e.nativeEvent.strokeCount)}
                  />
                </View>
              </ScrollView>
            </View>

            {showSideBySide && (
              <View style={[styles.right40, cardSurface]}>
                {!isChecking && currentWord ? (
                  <View style={styles.writingSidePane}>
                    <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
                      <Text
                        style={[
                          styles.paneTitle,
                          fontSemiBold,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        当前播报
                      </Text>
                      <Text
                        style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}
                      >
                        第 {session.currentIndex + 1} / {session.items.length} 行
                      </Text>
                    </View>
                    <View style={styles.writingSideBody}>
                      <Text
                        style={[
                          styles.bigLineNum,
                          fontSemiBold,
                          { color: theme.colors.textPrimary },
                        ]}
                      >
                        #{session.currentIndex + 1}
                      </Text>
                      <MoraPressable
                        feedback="tap"
                        onPress={speakCurrentWord}
                        style={[
                          styles.sidePrimaryAction,
                          styles.inlineIconRow,
                          {
                            backgroundColor: theme.colors.bgCardElevated,
                            borderRadius: theme.radius.button,
                          },
                        ]}
                      >
                        <MoraIcon name="volume-2" size={16} color={theme.colors.accentPrimary} />
                        <Text
                          style={[
                            styles.sideActionText,
                            fontSemiBold,
                            { color: theme.colors.accentPrimary },
                          ]}
                        >
                          重播当前单词
                        </Text>
                      </MoraPressable>
                      <MoraPressable
                        feedback="soft"
                        onPress={() => dispatch({ type: 'TOGGLE_MEANING_HINT' })}
                        style={[
                          styles.sideSecondaryAction,
                          {
                            backgroundColor: semantics.trackSubtle,
                            borderRadius: theme.radius.button,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.sideSubActionText,
                            fontMedium,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {session.showMeaningHint ? '隐藏中文释义' : '提示中文释义'}
                        </Text>
                      </MoraPressable>
                      {session.showMeaningHint && (
                        <View
                          style={[
                            styles.meaningBox,
                            {
                              backgroundColor: theme.colors.bgCardElevated,
                              borderRadius: theme.radius.button,
                            },
                          ]}
                        >
                          {currentWord.defs.map((d) => (
                            <Text
                              key={`${d.pos}-${d.zh}`}
                              style={[
                                styles.hintMeaning,
                                fontRegular,
                                { color: theme.colors.textPrimary },
                              ]}
                            >
                              <Text style={{ color: theme.colors.textMuted }}>{d.pos} </Text>
                              {d.zh}
                            </Text>
                          ))}
                        </View>
                      )}
                    </View>
                    <View style={styles.writingSideFoot}>
                      <View style={styles.compactNavRow}>
                        <MoraPressable
                          feedback="tap"
                          disabled={session.currentIndex === 0}
                          onPress={() => dispatch({ type: 'PREV_WORD' })}
                          style={[
                            styles.stepBtn,
                            {
                              backgroundColor: theme.colors.bgCardElevated,
                              borderRadius: theme.radius.button,
                              opacity: session.currentIndex === 0 ? 0.45 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.stepBtnText,
                              fontMedium,
                              { color: theme.colors.textPrimary },
                            ]}
                          >
                            上一词
                          </Text>
                        </MoraPressable>
                        <MoraPressable
                          feedback="tap"
                          disabled={session.currentIndex === session.items.length - 1}
                          onPress={() => dispatch({ type: 'NEXT_WORD' })}
                          style={[
                            styles.stepBtn,
                            {
                              backgroundColor: theme.colors.bgCardElevated,
                              borderRadius: theme.radius.button,
                              opacity: session.currentIndex === session.items.length - 1 ? 0.45 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.stepBtnText,
                              fontMedium,
                              { color: theme.colors.accentPrimary },
                            ]}
                          >
                            下一词
                          </Text>
                        </MoraPressable>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.checkingPane}>
                    <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
                      <Text
                        style={[
                          styles.paneTitle,
                          fontSemiBold,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        标准拼写
                      </Text>
                      <Text
                        style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}
                      >
                        对 {summary.correctCount} · 错 {summary.wrongCount}
                      </Text>
                    </View>
                    <ScrollView contentContainerStyle={styles.checkListContent}>
                      {session.items.map((item) => {
                        const w = cohortById[item.wordId];
                        if (!w) return null;
                        const isRight = item.mark === 'correct';
                        const isWrong = item.mark === 'wrong';
                        return (
                          <View
                            key={item.wordId}
                            style={[
                              styles.checkRow,
                              { borderBottomColor: semantics.dividerSubtle },
                            ]}
                          >
                            <MoraPressable
                              feedback="tap"
                              noRipple
                              scaleTo={0.985}
                              onPress={() => void study.speakWord(w)}
                              style={styles.checkWordBlock}
                            >
                              <Text
                                style={[
                                  styles.checkSpelling,
                                  fontSemiBold,
                                  { color: theme.colors.textPrimary },
                                ]}
                              >
                                {item.lineNumber}. {w.word}
                              </Text>
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.checkDef,
                                  fontRegular,
                                  { color: theme.colors.textSecondary },
                                ]}
                              >
                                {w.defs[0]?.zh ?? ''}
                              </Text>
                            </MoraPressable>
                            <View style={styles.markBtnPair}>
                              <MoraPressable
                                feedback="correct"
                                scaleTo={0.94}
                                onPress={() =>
                                  dispatch({
                                    type: 'MARK_RESULT',
                                    wordId: item.wordId,
                                    mark: 'correct',
                                  })
                                }
                                style={[
                                  styles.markBtn,
                                  {
                                    backgroundColor: isRight
                                      ? makeSoftTint(
                                          theme.colors.statusGood,
                                          motion.isDarkSurface,
                                          0.04,
                                        )
                                      : semantics.trackSubtle,
                                    borderRadius: theme.radius.button,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.markBtnText,
                                    isRight ? fontSemiBold : fontRegular,
                                    {
                                      color: isRight
                                        ? theme.colors.statusGood
                                        : theme.colors.textMuted,
                                    },
                                  ]}
                                >
                                  对
                                </Text>
                              </MoraPressable>
                              <MoraPressable
                                feedback="wrong"
                                scaleTo={0.94}
                                onPress={() =>
                                  dispatch({
                                    type: 'MARK_RESULT',
                                    wordId: item.wordId,
                                    mark: 'wrong',
                                  })
                                }
                                style={[
                                  styles.markBtn,
                                  {
                                    backgroundColor: isWrong
                                      ? makeSoftTint(
                                          theme.colors.statusAgain,
                                          motion.isDarkSurface,
                                          0.04,
                                        )
                                      : semantics.trackSubtle,
                                    borderRadius: theme.radius.button,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.markBtnText,
                                    isWrong ? fontSemiBold : fontRegular,
                                    {
                                      color: isWrong
                                        ? theme.colors.statusAgain
                                        : theme.colors.textMuted,
                                    },
                                  ]}
                                >
                                  错
                                </Text>
                              </MoraPressable>
                            </View>
                          </View>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}
              </View>
            )}
          </View>
        </>
      )}

      <View style={styles.bottomBar}>
        {!isChecking ? (
          <MoraPressable
            feedback="select"
            onPress={() => dispatch({ type: 'ENTER_CHECK' })}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              进入对照核查
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.accentPrimary }]} />
          </MoraPressable>
        ) : (
          <>
            <MoraPressable
              feedback="tap"
              onPress={() => dispatch({ type: 'BACK_TO_WRITE' })}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                返回继续写
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
            </MoraPressable>
            <MoraPressable
              feedback="select"
              onPress={() => dispatch({ type: 'FINISH', nowMs: Date.now() })}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                完成核查
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
          </>
        )}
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
  topGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  topBtn: { paddingHorizontal: 8, paddingVertical: 8 },
  topBtnText: { fontSize: 13 },
  topSpacer: { width: 40 },
  pageTitle: { fontSize: 16 },
  progressText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  sourceSwitchWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    alignItems: 'center',
  },
  keyboardScroll: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexGrow: 1,
  },
  kbCard: {
    padding: 24,
    alignItems: 'center',
    gap: 16,
  },
  kbEyebrow: { fontSize: 12, fontVariant: ['tabular-nums'] },
  kbInput: {
    width: '100%',
    height: 48,
    paddingHorizontal: 16,
    fontSize: 18,
    textAlign: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  kbCheckCard: { overflow: 'hidden' },
  kbCheckRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  kbCheckTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  diffLine: { fontSize: 15, letterSpacing: 0.4 },
  kbMarkPair: { flexDirection: 'row', gap: 6 },
  markChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  inlineIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  compactControlCard: {
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 12,
    gap: 10,
  },
  compactControlTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  speakPill: { paddingHorizontal: 14, paddingVertical: 10 },
  speakPillText: { fontSize: 14, fontVariant: ['tabular-nums'] },
  hintToggleBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  hintToggleText: { fontSize: 13 },
  hintMeaning: { fontSize: 14, lineHeight: 20 },
  compactNavRow: { width: '100%', flexDirection: 'row', gap: 8 },
  stepBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  stepBtnText: { fontSize: 14 },
  splitContainer: { flex: 1, paddingHorizontal: 16, gap: 12 },
  splitRow: { flexDirection: 'row' },
  splitCol: { flexDirection: 'column' },
  canvasPane: { overflow: 'hidden' },
  fullPane: { flex: 1 },
  left60: { flex: 6 },
  right40: { flex: 4, overflow: 'hidden' },
  paneHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  paneTitle: { fontSize: 13 },
  paneMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  canvasScroll: { flex: 1 },
  ruledSurface: { flex: 1, flexDirection: 'row' },
  lineIndexRail: { width: 28, paddingLeft: 8 },
  lineIndexRow: { justifyContent: 'flex-end', paddingBottom: 6 },
  lineIndexNum: { fontSize: 11, fontVariant: ['tabular-nums'] },
  inkSlot: { flex: 1 },
  writingSidePane: { flex: 1, justifyContent: 'space-between' },
  writingSideBody: {
    flex: 1,
    padding: 16,
    gap: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigLineNum: { fontSize: 32, fontVariant: ['tabular-nums'] },
  sidePrimaryAction: { width: '100%', paddingVertical: 12, alignItems: 'center' },
  sideActionText: { fontSize: 15 },
  sideSecondaryAction: { width: '100%', paddingVertical: 10, alignItems: 'center' },
  sideSubActionText: { fontSize: 13 },
  meaningBox: { width: '100%', padding: 12, gap: 4 },
  writingSideFoot: { padding: 12, gap: 8 },
  checkingPane: { flex: 1 },
  checkListContent: { paddingHorizontal: 12, paddingBottom: 16 },
  checkRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  checkWordBlock: { gap: 4 },
  checkSpelling: { fontSize: 15 },
  checkDef: { fontSize: 12, lineHeight: 17 },
  markBtnPair: { flexDirection: 'row', gap: 8 },
  markBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  markBtnText: { fontSize: 13 },
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    gap: 6,
  },
  bottomBtnText: { fontSize: 15 },
  accentDash: { width: 18, height: 3, borderRadius: 2 },
  summaryCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 20,
  },
  summaryHeadline: { fontSize: 22 },
  summaryRow: { flexDirection: 'row', gap: 16, width: '100%', maxWidth: 360 },
  summaryTile: { flex: 1, padding: 20, alignItems: 'center', gap: 8 },
  summaryLabel: { fontSize: 13 },
  summaryVal: { fontSize: 32, fontVariant: ['tabular-nums'] },
  summaryHint: { fontSize: 14, textAlign: 'center' },
});
