import {
  createDictationSession,
  getCurrentDictationEntry,
  getDictationSummary,
  reduceDictationSession,
} from '@mora/core/machine';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, FadeInUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DictationCanvasSlot } from '../../modules/mora-native/src/index.ts';
import { MoraIcon } from '../components/MoraIcon.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import type { MobileWordCard } from '../data/starterWords.ts';
import { makeSoftTint, triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

const LINE_SPACING_DP = 56;
const DICTATION_GROUP_SIZE = 8;

function pickDictationWords(
  words: readonly MobileWordCard[],
  cardsById: ReturnType<typeof useMobileStudyStore.getState>['cardsById'],
  batchOffset: number,
): MobileWordCard[] {
  const active = words.filter((w) => cardsById[w.id]?.is_mastered !== 1);
  const pool = active.length > 0 ? active : words;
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
 * Fullscreen Handwriting Dictation Board (Phase 2 Mobile & Tablet):
 * - Left 60% native Kotlin `DictationCanvasSlot` with ruled lines & stylus palm-rejection (`collapsable={false}`)
 * - Right 40% playback controls during writing -> standard spelling verification list during checking
 * - Zero OCR, zero ink persistence; missed words receive a 7-day priority boost upon completion.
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

  const [batchIndex, setBatchIndex] = useState(0);
  const [clearCounter, setClearCounter] = useState(0);
  const [strokeCount, setStrokeCount] = useState(0);
  const [allowFingerDraw, setAllowFingerDraw] = useState(layout.tier === 'compact');

  const cohort = useMemo(
    () => pickDictationWords(study.words, study.cardsById, batchIndex),
    [study.words, study.cardsById, batchIndex],
  );

  const [session, setSession] = useState(() => createDictationSession(cohort.map((w) => w.id)));

  const cohortById = useMemo(() => {
    const map: Record<string, MobileWordCard> = {};
    for (const w of cohort) map[w.id] = w;
    return map;
  }, [cohort]);

  useEffect(() => {
    setSession(createDictationSession(cohort.map((w) => w.id)));
    setClearCounter((c) => c + 1);
    setStrokeCount(0);
  }, [cohort]);

  useEffect(() => {
    if (layout.tier === 'compact') setAllowFingerDraw(true);
  }, [layout.tier]);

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
    setSession(res.state);
    for (const eff of res.effects) {
      if (eff.type === 'boost_wrong_words') {
        void study.applyDictationBoost(eff.wordIds);
      }
    }
  };

  const summary = getDictationSummary(session);
  const isChecking = session.phase === 'checking';
  const showSideBySide = layout.tier !== 'compact' || isChecking;
  const boardMinHeight = Math.max(360, session.items.length * LINE_SPACING_DP + 40);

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
              返回内容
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
          <MoraPressable
            feedback="toggle"
            noRipple
            onPress={study.toggleAccentMode}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, fontMedium, { color: theme.colors.accentPrimary }]}>
              {study.accentMode === 'us' ? '美音' : '英音'}
            </Text>
          </MoraPressable>
          {!isChecking && (
            <MoraPressable
              feedback="toggle"
              noRipple
              onPress={() => setAllowFingerDraw((v) => !v)}
              style={styles.topBtn}
            >
              <Text style={[styles.topBtnText, fontMedium, { color: theme.colors.textSecondary }]}>
                {allowFingerDraw ? '笔/指' : '仅笔'}
              </Text>
            </MoraPressable>
          )}
          {!isChecking && (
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

      {/* Compact writing control ribbon (gives full width to canvas below) */}
      {!showSideBySide && currentWord && (
        <View style={[styles.compactControlCard, cardSurface]}>
          <View style={styles.compactControlTop}>
            <MoraPressable
              feedback="tap"
              onPress={speakCurrentWord}
              style={[
                styles.speakPill,
                styles.inlineIconRow,
                { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.pill },
              ]}
            >
              <MoraIcon name="volume-2" size={15} color={theme.colors.accentPrimary} />
              <Text
                style={[styles.speakPillText, fontSemiBold, { color: theme.colors.accentPrimary }]}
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
                style={[styles.hintToggleText, fontMedium, { color: theme.colors.textSecondary }]}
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
              <Text style={[styles.stepBtnText, { color: theme.colors.textPrimary }]}>上一词</Text>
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

      {/* Main Split Area: Left 60% Native Ink Canvas / Right 40% Controls or Standard Spelling */}
      <View style={[styles.splitContainer, showSideBySide ? styles.splitRow : styles.splitCol]}>
        <View
          style={[styles.canvasPane, showSideBySide ? styles.left60 : styles.fullPane, cardSurface]}
        >
          <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
            <Text style={[styles.paneTitle, fontSemiBold, { color: theme.colors.textSecondary }]}>
              {isChecking ? '原笔迹（已锁定）' : '手写默写纸'}
            </Text>
            <Text style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}>
              {strokeCount > 0 ? `已写 ${strokeCount} 笔` : '按行号顺排书写'}
            </Text>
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
                      style={[
                        styles.lineIndexRow,
                        {
                          height: LINE_SPACING_DP,
                        },
                      ]}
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
                clearTrigger={`dictation-${batchIndex}-${clearCounter}`}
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
                    style={[styles.paneTitle, fontSemiBold, { color: theme.colors.textSecondary }]}
                  >
                    当前播报
                  </Text>
                  <Text style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}>
                    第 {session.currentIndex + 1} / {session.items.length} 行
                  </Text>
                </View>

                <View style={styles.writingSideBody}>
                  <Text
                    style={[styles.bigLineNum, fontSemiBold, { color: theme.colors.textPrimary }]}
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

                  <View style={styles.wordDotsGrid}>
                    {session.items.map((item, idx) => {
                      const active = idx === session.currentIndex;
                      return (
                        <MoraPressable
                          key={item.wordId}
                          feedback="tap"
                          scaleTo={0.94}
                          onPress={() => dispatch({ type: 'JUMP_WORD', index: idx })}
                          style={[
                            styles.wordDotChip,
                            {
                              backgroundColor: active
                                ? theme.colors.bgCardElevated
                                : semantics.trackSubtle,
                              borderRadius: theme.radius.pill,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.wordDotText,
                              active ? fontSemiBold : fontRegular,
                              {
                                color: active ? theme.colors.accentPrimary : theme.colors.textMuted,
                              },
                            ]}
                          >
                            {item.lineNumber}
                          </Text>
                        </MoraPressable>
                      );
                    })}
                  </View>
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

                  <MoraPressable
                    feedback="select"
                    onPress={() => dispatch({ type: 'ENTER_CHECK' })}
                    style={[
                      styles.enterCheckBtn,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.bottomBtnText,
                        fontMedium,
                        { color: theme.colors.textPrimary },
                      ]}
                    >
                      结束默写，对照拼写
                    </Text>
                    <View
                      style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]}
                    />
                  </MoraPressable>
                </View>
              </View>
            ) : (
              <View style={styles.checkingPane}>
                <View style={[styles.paneHead, { borderBottomColor: semantics.dividerSubtle }]}>
                  <Text
                    style={[styles.paneTitle, fontSemiBold, { color: theme.colors.textSecondary }]}
                  >
                    标准拼写
                  </Text>
                  <Text style={[styles.paneMeta, fontRegular, { color: theme.colors.textMuted }]}>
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
                        style={[styles.checkRow, { borderBottomColor: semantics.dividerSubtle }]}
                      >
                        <MoraPressable
                          feedback="tap"
                          noRipple
                          scaleTo={0.985}
                          onPress={() => void study.speakWord(w)}
                          style={styles.checkWordBlock}
                        >
                          <View style={styles.checkWordTop}>
                            <Text
                              style={[
                                styles.checkNum,
                                fontRegular,
                                { color: theme.colors.textMuted },
                              ]}
                            >
                              {item.lineNumber}.
                            </Text>
                            <Text
                              style={[
                                styles.checkSpelling,
                                fontSemiBold,
                                { color: theme.colors.textPrimary },
                              ]}
                            >
                              {w.word}
                            </Text>
                          </View>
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
                                  color: isRight ? theme.colors.statusGood : theme.colors.textMuted,
                                },
                              ]}
                            >
                              对
                            </Text>
                            <View
                              style={[
                                styles.markDash,
                                {
                                  backgroundColor: isRight
                                    ? theme.colors.statusGood
                                    : 'transparent',
                                },
                              ]}
                            />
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
                            <View
                              style={[
                                styles.markDash,
                                {
                                  backgroundColor: isWrong
                                    ? theme.colors.statusAgain
                                    : 'transparent',
                                },
                              ]}
                            />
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

      {/* Bottom Action Bar */}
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
  topGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBtn: {
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  topBtnText: {
    fontSize: 14,
  },
  inlineIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  topSpacer: { width: 40 },
  pageTitle: {
    fontSize: 16,
  },
  progressText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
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
  speakPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  speakPillText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  hintToggleBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  hintToggleText: {
    fontSize: 13,
  },
  hintMeaning: {
    fontSize: 14,
    lineHeight: 20,
  },
  compactNavRow: {
    flexDirection: 'row',
    gap: 8,
  },
  stepBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  stepBtnText: {
    fontSize: 14,
  },
  splitContainer: {
    flex: 1,
    paddingHorizontal: 16,
    gap: 12,
  },
  splitRow: {
    flexDirection: 'row',
  },
  splitCol: {
    flexDirection: 'column',
  },
  canvasPane: {
    overflow: 'hidden',
  },
  fullPane: {
    flex: 1,
  },
  left60: {
    flex: 6,
  },
  right40: {
    flex: 4,
    overflow: 'hidden',
  },
  paneHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  paneTitle: {
    fontSize: 13,
  },
  paneMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  canvasScroll: {
    flex: 1,
  },
  ruledSurface: {
    flex: 1,
    flexDirection: 'row',
  },
  lineIndexRail: {
    width: 28,
    paddingLeft: 8,
  },
  lineIndexRow: {
    justifyContent: 'flex-end',
    paddingBottom: 6,
  },
  lineIndexNum: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  inkSlot: {
    flex: 1,
  },
  writingSidePane: {
    flex: 1,
    justifyContent: 'space-between',
  },
  writingSideBody: {
    flex: 1,
    padding: 16,
    gap: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigLineNum: {
    fontSize: 32,
    fontVariant: ['tabular-nums'],
  },
  sidePrimaryAction: {
    width: '100%',
    paddingVertical: 12,
    alignItems: 'center',
  },
  sideActionText: {
    fontSize: 15,
  },
  sideSecondaryAction: {
    width: '100%',
    paddingVertical: 10,
    alignItems: 'center',
  },
  sideSubActionText: {
    fontSize: 13,
  },
  meaningBox: {
    width: '100%',
    padding: 12,
    gap: 4,
  },
  wordDotsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 8,
  },
  wordDotChip: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordDotText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  writingSideFoot: {
    padding: 12,
    gap: 8,
  },
  enterCheckBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 6,
  },
  checkingPane: {
    flex: 1,
  },
  checkListContent: {
    paddingHorizontal: 12,
    paddingBottom: 16,
  },
  checkRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  checkWordBlock: {
    gap: 4,
  },
  checkWordTop: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  checkNum: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  checkSpelling: {
    fontSize: 15,
  },
  checkDef: {
    fontSize: 12,
    lineHeight: 17,
  },
  markBtnPair: {
    flexDirection: 'row',
    gap: 8,
  },
  markBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    gap: 4,
  },
  markBtnText: {
    fontSize: 13,
  },
  markDash: {
    width: 14,
    height: 2,
    borderRadius: 1,
  },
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
  bottomBtnText: {
    fontSize: 15,
  },
  accentDash: {
    width: 18,
    height: 3,
    borderRadius: 2,
  },
  summaryCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 20,
  },
  summaryHeadline: {
    fontSize: 22,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 16,
    width: '100%',
    maxWidth: 360,
  },
  summaryTile: {
    flex: 1,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  summaryLabel: {
    fontSize: 13,
  },
  summaryVal: {
    fontSize: 32,
    fontVariant: ['tabular-nums'],
  },
  summaryHint: {
    fontSize: 14,
    textAlign: 'center',
  },
});
