import {
  type ArticleBlock,
  type ArticleInlineSegment,
  type ParsedQuizItem,
  parseArticleMarkdown,
} from '@mora/core/article';
import type { GlobalWordId } from '@mora/core/domain';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MoraIcon } from '../components/MoraIcon.tsx';
import {
  type ChoiceVisualState,
  choiceTextColor,
  MoraChoiceFeedbackBox,
} from '../components/MoraMotionParts.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import type { MobileArticleItem, MobileWordCard } from '../data/starterWords.ts';
import { triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

function articleTypeLabel(t: MobileArticleItem['articleType']): string {
  if (t === 'dialogue') return '情境对话';
  if (t === 'confusion_guide') return '易混词辨析';
  if (t === 'quiz') return '专项测验';
  return '巩固短文';
}

function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

/**
 * Native Consolidation Article Reader + Interactive `mora-quiz` Screen:
 * - Reads real `agent_articles` from `user.db` (falls back to built-in sample only when empty)
 * - Supports `[surface](mora://w/<word_id>)` tap-to-lookup with on-demand DB hydration
 * - Phone / Medium: floating Bottom Sheet word card (never sinks to bottom of scroll)
 * - Tablet Landscape (`expanded >= 1024dp`): 62/38 split with fixed right word detail column
 * - Interactive `mora-quiz` multiple-choice blocks with instant feedback & word lookup inside explanations
 */
export default function ArticleReaderScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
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
  const serifSemiBold = fonts.serifSemiBold
    ? { fontFamily: fonts.serifSemiBold }
    : { fontWeight: '600' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });
  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  const article: MobileArticleItem | null = useMemo(() => {
    const requestedId = typeof params.id === 'string' ? params.id : null;
    if (requestedId) {
      const hit = study.articles.find((a) => a.id === requestedId);
      if (hit) return hit;
    }
    return study.articles[0] ?? null;
  }, [params.id, study.articles]);

  const parsed = useMemo(
    () =>
      article ? parseArticleMarkdown(article.contentMd) : { blocks: [], annotatedWordIds: [] },
    [article],
  );
  const [selectedWordId, setSelectedWordId] = useState<string | null>(null);
  const [lookupWord, setLookupWord] = useState<MobileWordCard | null>(null);
  const [lookupMissingLabel, setLookupMissingLabel] = useState<string | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});

  useEffect(() => {
    if (article && !article.isSample && !article.isRead) {
      void study.markArticleRead(article.id);
    }
  }, [article, study.markArticleRead]);

  // Pre-hydrate target words for tablet right sidebar list
  useEffect(() => {
    if (!article) return;
    const ids = new Set([...article.targetWordIds, ...parsed.annotatedWordIds]);
    for (const wid of ids) {
      if (!study.wordsById[wid]) {
        void study.ensureWordHydrated(wid);
      }
    }
  }, [article, parsed.annotatedWordIds, study.wordsById, study.ensureWordHydrated]);

  const handleTapWord = async (wordId: GlobalWordId | string, surface?: string) => {
    triggerMobileFeedback('tap');
    setSelectedWordId(wordId);
    setLookupMissingLabel(null);
    const hydrated = await study.ensureWordHydrated(wordId);
    if (hydrated) {
      setLookupWord(hydrated);
      return;
    }
    setLookupWord(null);
    setLookupMissingLabel(surface ?? wordId);
  };

  const renderInlineSegments = (segments: readonly ArticleInlineSegment[], interactive = true) =>
    segments.map((seg) => {
      if (seg.kind === 'word') {
        const active = interactive && selectedWordId === seg.wordId;
        return (
          <Text
            key={seg.id}
            onPress={interactive ? () => void handleTapWord(seg.wordId, seg.text) : undefined}
            style={[
              interactive ? styles.inlineWord : styles.inlineBold,
              fontSemiBold,
              {
                color: interactive ? theme.colors.accentPrimary : theme.colors.textPrimary,
                backgroundColor: active ? theme.colors.bgCardElevated : 'transparent',
              },
            ]}
          >
            {seg.text}
          </Text>
        );
      }
      if (seg.kind === 'bold') {
        return (
          <Text key={seg.id} style={[styles.inlineBold, fontSemiBold]}>
            {seg.text}
          </Text>
        );
      }
      if (seg.kind === 'code') {
        return (
          <Text
            key={seg.id}
            style={[
              styles.inlineCode,
              {
                backgroundColor: theme.colors.bgCardElevated,
                color: theme.colors.textPrimary,
              },
            ]}
          >
            {seg.text}
          </Text>
        );
      }
      return <Text key={seg.id}>{seg.text}</Text>;
    });

  const renderQuizCard = (items: readonly ParsedQuizItem[], blockId: string) => {
    const answeredCount = items.filter((q) => quizAnswers[q.id] !== undefined).length;
    const correctCount = items.filter((q) => quizAnswers[q.id] === q.answerIndex).length;

    return (
      <View key={blockId} style={[styles.quizCard, cardSurface]}>
        <View style={styles.quizHeadRow}>
          <Text style={[styles.quizTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
            巩固小测
          </Text>
          <View style={styles.quizHeadRight}>
            <Text style={[styles.quizScore, fontRegular, { color: theme.colors.textMuted }]}>
              {answeredCount > 0 ? `答对 ${correctCount} / ${items.length}` : `${items.length} 题`}
            </Text>
            {answeredCount > 0 && (
              <MoraPressable
                feedback="tap"
                noRipple
                onPress={() =>
                  setQuizAnswers((prev) => {
                    const next = { ...prev };
                    for (const q of items) delete next[q.id];
                    return next;
                  })
                }
                style={styles.inlineIconRow}
              >
                <MoraIcon name="rotate-ccw" size={14} color={theme.colors.accentPrimary} />
                <Text
                  style={[styles.quizResetText, fontMedium, { color: theme.colors.accentPrimary }]}
                >
                  重做
                </Text>
              </MoraPressable>
            )}
          </View>
        </View>

        {items.map((q) => {
          const picked = quizAnswers[q.id];
          const answered = picked !== undefined;
          return (
            <View key={q.id} style={[styles.quizItem, { borderTopColor: semantics.dividerSubtle }]}>
              <Text style={[styles.quizStem, fontMedium, { color: theme.colors.textPrimary }]}>
                <Text style={[fontRegular, { color: theme.colors.textMuted }]}>
                  Q{q.index + 1}.{' '}
                </Text>
                {renderInlineSegments(q.stemSegments)}
              </Text>

              <View style={styles.quizOptionList}>
                {q.options.map((opt) => {
                  const isPicked = picked === opt.index;
                  const isCorrectOpt = opt.index === q.answerIndex;
                  let visualState: ChoiceVisualState = 'idle';
                  let dashColor = 'transparent';
                  if (answered) {
                    if (isCorrectOpt) {
                      visualState = 'correct';
                      dashColor = theme.colors.statusGood;
                    } else if (isPicked) {
                      visualState = 'wrong';
                      dashColor = theme.colors.statusAgain;
                    } else {
                      visualState = 'dim';
                    }
                  }

                  return (
                    <MoraChoiceFeedbackBox
                      key={`${q.id}-opt-${opt.index}`}
                      state={visualState}
                      baseBg={semantics.trackSubtle}
                      radius={theme.radius.button}
                      style={{ overflow: 'hidden' }}
                    >
                      <MoraPressable
                        disabled={answered}
                        scaleTo={0.986}
                        onPress={() => {
                          triggerMobileFeedback(isCorrectOpt ? 'correct' : 'wrong');
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: opt.index }));
                        }}
                        style={styles.quizOptBtn}
                      >
                        <Text
                          style={[
                            styles.quizOptLetter,
                            fontSemiBold,
                            { color: theme.colors.textMuted },
                          ]}
                        >
                          {opt.label}
                        </Text>
                        <Text
                          style={[
                            styles.quizOptText,
                            fontRegular,
                            { color: choiceTextColor(visualState, theme.colors) },
                          ]}
                        >
                          {renderInlineSegments(opt.segments, answered)}
                        </Text>
                        <View style={[styles.quizOptDash, { backgroundColor: dashColor }]} />
                      </MoraPressable>
                    </MoraChoiceFeedbackBox>
                  );
                })}
              </View>

              {answered && (
                <Animated.View
                  entering={motion.reduced ? undefined : FadeIn.duration(150)}
                  style={[
                    styles.quizExplainBox,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.quizExplainBadge,
                      fontSemiBold,
                      {
                        color:
                          picked === q.answerIndex
                            ? theme.colors.statusGood
                            : theme.colors.statusAgain,
                      },
                    ]}
                  >
                    {picked === q.answerIndex
                      ? '回答正确'
                      : `正确答案：${q.options[q.answerIndex]?.label ?? 'A'}`}
                  </Text>
                  {q.explanationSegments.length > 0 && (
                    <Text
                      style={[
                        styles.quizExplainText,
                        fontRegular,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      {renderInlineSegments(q.explanationSegments)}
                    </Text>
                  )}
                </Animated.View>
              )}
            </View>
          );
        })}
      </View>
    );
  };

  const renderBlock = (block: ArticleBlock) => {
    switch (block.kind) {
      case 'heading':
        return (
          <Text
            key={block.id}
            style={[
              block.level === 1 ? styles.h1 : block.level === 2 ? styles.h2 : styles.h3,
              fontSemiBold,
              { color: theme.colors.textPrimary },
            ]}
          >
            {renderInlineSegments(block.segments)}
          </Text>
        );
      case 'paragraph':
        return (
          <Text
            key={block.id}
            style={[styles.paragraph, fontRegular, { color: theme.colors.textPrimary }]}
          >
            {renderInlineSegments(block.segments)}
          </Text>
        );
      case 'blockquote':
        return (
          <View
            key={block.id}
            style={[
              styles.quoteBox,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderLeftColor: theme.colors.accentPrimary,
              },
            ]}
          >
            <Text style={[styles.quoteText, { color: theme.colors.textSecondary }]}>
              {renderInlineSegments(block.segments)}
            </Text>
          </View>
        );
      case 'list':
        return (
          <View key={block.id} style={styles.listBlock}>
            {block.items.map((segs, idx) => (
              <View key={segs[0]?.id ?? block.id} style={styles.listRow}>
                <Text style={[styles.listBullet, { color: theme.colors.textMuted }]}>
                  {block.ordered ? `${idx + 1}.` : '·'}
                </Text>
                <Text style={[styles.listText, { color: theme.colors.textPrimary }]}>
                  {renderInlineSegments(segs)}
                </Text>
              </View>
            ))}
          </View>
        );
      case 'code':
        return (
          <View
            key={block.id}
            style={[
              styles.codeBlock,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.codeText, { color: theme.colors.textSecondary }]}>
              {block.code}
            </Text>
          </View>
        );
      case 'quiz':
        return renderQuizCard(block.items, block.id);
    }
  };

  const renderLookupDetailBody = (word: MobileWordCard) => {
    const card = study.cardsById[word.id];
    const isStarred = card?.is_starred === 1;
    const isMastered = card?.is_mastered === 1;
    const phonetic = study.accentMode === 'us' ? word.phoneticUs : word.phoneticUk;

    return (
      <View style={styles.lookupBody}>
        <View style={styles.lookupHeadRow}>
          <View style={styles.lookupWordGroup}>
            <Text style={[styles.lookupWord, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {word.word}
            </Text>
            {phonetic.length > 0 && (
              <Text style={[styles.lookupPhonetic, fontRegular, { color: theme.colors.textMuted }]}>
                {phonetic}
              </Text>
            )}
          </View>

          <View style={styles.lookupActions}>
            <MoraPressable
              feedback="tap"
              onPress={() => void study.speakWord(word)}
              style={[
                styles.lookupPillBtn,
                styles.inlineIconRow,
                { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.pill },
              ]}
            >
              <MoraIcon name="volume-2" size={14} color={theme.colors.accentPrimary} />
              <Text
                style={[styles.lookupPillText, fontMedium, { color: theme.colors.accentPrimary }]}
              >
                朗读
              </Text>
            </MoraPressable>
            <MoraPressable
              feedback="select"
              accessibilityLabel={isStarred ? '取消收藏' : '收藏'}
              onPress={() => void study.toggleStarWord(word.id)}
              style={[
                styles.lookupPillBtn,
                styles.inlineIconRow,
                { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.pill },
              ]}
            >
              <MoraIcon
                name="star"
                size={14}
                color={isStarred ? theme.colors.statusHard : theme.colors.textSecondary}
              />
            </MoraPressable>
            <MoraPressable
              feedback="select"
              onPress={() => void study.toggleMasterDerivation(word.id)}
              style={[
                styles.lookupPillBtn,
                { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.pill },
              ]}
            >
              <Text
                style={[
                  styles.lookupPillText,
                  fontMedium,
                  { color: isMastered ? theme.colors.statusGood : theme.colors.textSecondary },
                ]}
              >
                {isMastered ? '已熟' : '标熟'}
              </Text>
            </MoraPressable>
          </View>
        </View>

        <View style={styles.lookupDefs}>
          {word.defs.map((d) => (
            <Text
              key={`${d.pos}-${d.zh}`}
              style={[styles.lookupDefLine, fontMedium, { color: theme.colors.textPrimary }]}
            >
              <Text style={[fontRegular, { color: theme.colors.textMuted }]}>{d.pos} </Text>
              {d.zh}
            </Text>
          ))}
        </View>

        {word.etymology.chain.length > 0 && (
          <View
            style={[
              styles.lookupSubCard,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.lookupSubEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
              词根演变
            </Text>
            <Text
              style={[styles.lookupSubText, fontRegular, { color: theme.colors.textSecondary }]}
            >
              {word.etymology.chain}
            </Text>
          </View>
        )}

        {word.exampleEn.length > 0 && (
          <Pressable
            onPress={() => void study.speakExample(word)}
            style={[
              styles.lookupSubCard,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.lookupSubEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
              例句（点按朗读）
            </Text>
            <Text style={[styles.lookupSubText, fontRegular, { color: theme.colors.textPrimary }]}>
              {word.exampleEn}
            </Text>
            <Text
              style={[styles.lookupSubText, fontRegular, { color: theme.colors.textSecondary }]}
            >
              {word.exampleZh}
            </Text>
          </Pressable>
        )}
      </View>
    );
  };

  const targetIds = useMemo(
    () =>
      article ? Array.from(new Set([...article.targetWordIds, ...parsed.annotatedWordIds])) : [],
    [article, parsed.annotatedWordIds],
  );
  const isTabletSplit = layout.tier === 'expanded';

  if (!article) {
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
          <Text style={[styles.topTitle, fontMedium, { color: theme.colors.textSecondary }]}>
            巩固短文
          </Text>
          <View style={styles.topIconBtn} />
        </View>
        <View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 }}
        >
          <Text style={[styles.h2, fontSemiBold, { color: theme.colors.textPrimary }]}>
            暂无巩固短文
          </Text>
          <Text
            style={[
              styles.emptyHint,
              fontRegular,
              { color: theme.colors.textMuted, textAlign: 'center' },
            ]}
          >
            请在「内容」页粘贴导入短文，或通过云同步接收电脑端生成的短文。
          </Text>
          <MoraPressable
            feedback="select"
            onPress={() => router.replace('/(tabs)/content')}
            style={[
              styles.lookupPillBtn,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.pill },
            ]}
          >
            <Text
              style={[styles.lookupPillText, fontMedium, { color: theme.colors.accentPrimary }]}
            >
              前往我的内容
            </Text>
          </MoraPressable>
        </View>
      </SafeAreaView>
    );
  }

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
        <Text
          numberOfLines={1}
          style={[styles.topTitle, fontMedium, { color: theme.colors.textSecondary }]}
        >
          {articleTypeLabel(article.articleType)}
        </Text>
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
      </View>

      <View style={[styles.mainWrap, isTabletSplit && styles.mainWrapSplit]}>
        <ScrollView
          style={isTabletSplit ? styles.leftReader62 : styles.fullScroll}
          contentContainerStyle={styles.readerContent}
        >
          <View style={styles.articleHeader}>
            <Text style={[styles.articleMeta, fontRegular, { color: theme.colors.textMuted }]}>
              {formatDateTime(article.createdAt)} · 串联 {targetIds.length} 个目标词
              {article.isSample ? ' · 内置示例' : ''}
            </Text>
            <Text style={[styles.articleTitle, serifSemiBold, { color: theme.colors.textPrimary }]}>
              {article.title}
            </Text>
            <Text style={[styles.articleHint, fontRegular, { color: theme.colors.textMuted }]}>
              点按文中高亮词条即可查阅释义与发音
            </Text>
          </View>

          <View style={[styles.articleBodyCard, cardSurface]}>
            {parsed.blocks.filter((b) => b.kind !== 'quiz').map((b) => renderBlock(b))}
          </View>

          {parsed.blocks.filter((b) => b.kind === 'quiz').map((b) => renderBlock(b))}
        </ScrollView>

        {/* Tablet Landscape Right Sidebar (38%) */}
        {isTabletSplit && (
          <View style={[styles.rightSidebar38, cardSurface]}>
            <View style={[styles.sidebarHead, { borderBottomColor: semantics.dividerSubtle }]}>
              <Text
                style={[styles.sidebarTitle, fontSemiBold, { color: theme.colors.textPrimary }]}
              >
                {lookupWord ? '词条详情' : '本篇目标词'}
              </Text>
              {lookupWord && (
                <Pressable
                  onPress={() => {
                    setLookupWord(null);
                    setSelectedWordId(null);
                  }}
                >
                  <Text
                    style={[styles.sidebarAction, fontMedium, { color: theme.colors.textMuted }]}
                  >
                    查看词表
                  </Text>
                </Pressable>
              )}
            </View>

            <ScrollView contentContainerStyle={styles.sidebarContent}>
              {lookupWord ? (
                renderLookupDetailBody(lookupWord)
              ) : lookupMissingLabel ? (
                <Text style={[styles.emptyHint, fontRegular, { color: theme.colors.textMuted }]}>
                  未在离线词库中找到「{lookupMissingLabel}」的详细释义
                </Text>
              ) : (
                <View style={styles.targetList}>
                  {targetIds.map((wid, idx) => {
                    const w = study.wordsById[wid];
                    return (
                      <Pressable
                        key={wid}
                        onPress={() => void handleTapWord(wid, w?.word)}
                        style={[
                          styles.targetRow,
                          idx > 0 && {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: semantics.dividerSubtle,
                            paddingTop: 12,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.targetWord,
                            fontSemiBold,
                            { color: theme.colors.textPrimary },
                          ]}
                        >
                          {w?.word ?? wid}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.targetDef,
                            fontRegular,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {w?.defs[0]?.zh ?? '点按查询'}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </ScrollView>
          </View>
        )}
      </View>

      {/* Phone / Portrait Floating Bottom Sheet for Word Lookup */}
      {!isTabletSplit && (
        <Modal
          visible={Boolean(lookupWord || lookupMissingLabel)}
          transparent
          animationType="fade"
          onRequestClose={() => {
            setLookupWord(null);
            setLookupMissingLabel(null);
            setSelectedWordId(null);
          }}
        >
          <View style={styles.sheetBackdrop}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => {
                setLookupWord(null);
                setLookupMissingLabel(null);
                setSelectedWordId(null);
              }}
            />
            <View
              style={[
                styles.bottomSheet,
                sheetSurface,
                {
                  borderBottomLeftRadius: 0,
                  borderBottomRightRadius: 0,
                },
              ]}
            >
              <View style={styles.sheetHandleRow}>
                <View style={[styles.sheetHandle, { backgroundColor: semantics.trackSubtle }]} />
                <Pressable
                  accessibilityLabel="关闭"
                  onPress={() => {
                    setLookupWord(null);
                    setLookupMissingLabel(null);
                    setSelectedWordId(null);
                  }}
                  style={styles.closeIconBtn}
                >
                  <MoraIcon name="x" size={18} color={theme.colors.textSecondary} />
                </Pressable>
              </View>

              <ScrollView contentContainerStyle={styles.sheetBodyScroll}>
                {lookupWord ? (
                  renderLookupDetailBody(lookupWord)
                ) : (
                  <Text style={[styles.emptyHint, fontRegular, { color: theme.colors.textMuted }]}>
                    未在离线词库中找到「{lookupMissingLabel}」的详细释义
                  </Text>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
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
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  topBtnText: {
    fontSize: 14,
  },
  topTitle: {
    fontSize: 14,
  },
  inlineIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  closeIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainWrap: {
    flex: 1,
  },
  mainWrapSplit: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    paddingBottom: 16,
    gap: 16,
  },
  fullScroll: { flex: 1 },
  leftReader62: { flex: 62 },
  rightSidebar38: {
    flex: 38,
    overflow: 'hidden',
  },
  readerContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 32,
    gap: 16,
  },
  articleHeader: {
    gap: 8,
  },
  articleMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  articleTitle: {
    fontSize: 22,
    lineHeight: 30,
  },
  articleHint: {
    fontSize: 12,
  },
  articleBodyCard: {
    padding: 20,
    gap: 16,
  },
  h1: { fontSize: 20, lineHeight: 28 },
  h2: { fontSize: 17, lineHeight: 25 },
  h3: { fontSize: 15, lineHeight: 22 },
  paragraph: {
    fontSize: 16,
    lineHeight: 27,
  },
  inlineWord: {
    textDecorationLine: 'underline',
  },
  inlineBold: {},
  inlineCode: {
    fontSize: 14,
  },
  quoteBox: {
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
  },
  quoteText: {
    fontSize: 15,
    lineHeight: 24,
  },
  listBlock: {
    gap: 8,
  },
  listRow: {
    flexDirection: 'row',
    gap: 8,
  },
  listBullet: {
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  listText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 24,
  },
  codeBlock: {
    padding: 12,
  },
  codeText: {
    fontSize: 13,
    lineHeight: 20,
  },
  quizCard: {
    padding: 20,
    gap: 16,
  },
  quizHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  quizTitle: {
    fontSize: 16,
  },
  quizHeadRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  quizScore: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  quizResetText: {
    fontSize: 13,
  },
  quizItem: {
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  quizStem: {
    fontSize: 15,
    lineHeight: 23,
  },
  quizOptionList: {
    gap: 8,
  },
  quizOptBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  quizOptLetter: {
    fontSize: 13,
    width: 18,
  },
  quizOptText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  quizOptDash: {
    width: 14,
    height: 3,
    borderRadius: 2,
  },
  quizExplainBox: {
    padding: 12,
    gap: 6,
  },
  quizExplainBadge: {
    fontSize: 12,
  },
  quizExplainText: {
    fontSize: 13,
    lineHeight: 20,
  },
  sidebarHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sidebarTitle: {
    fontSize: 15,
  },
  sidebarAction: {
    fontSize: 13,
  },
  sidebarContent: {
    padding: 16,
  },
  targetList: {
    gap: 12,
  },
  targetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  targetWord: {
    fontSize: 15,
  },
  targetDef: {
    flex: 1,
    fontSize: 13,
    textAlign: 'right',
  },
  lookupBody: {
    gap: 14,
  },
  lookupHeadRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  lookupWordGroup: {
    flex: 1,
    gap: 4,
  },
  lookupWord: {
    fontSize: 24,
  },
  lookupPhonetic: {
    fontSize: 13,
  },
  lookupActions: {
    flexDirection: 'row',
    gap: 8,
  },
  lookupPillBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  lookupPillText: {
    fontSize: 13,
  },
  lookupDefs: {
    gap: 6,
  },
  lookupDefLine: {
    fontSize: 15,
    lineHeight: 23,
  },
  lookupSubCard: {
    padding: 12,
    gap: 6,
  },
  lookupSubEyebrow: {
    fontSize: 12,
  },
  lookupSubText: {
    fontSize: 14,
    lineHeight: 21,
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 20,
    paddingVertical: 16,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
    justifyContent: 'flex-end',
  },
  bottomSheet: {
    maxHeight: '68%',
    paddingBottom: 24,
  },
  sheetHandleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  sheetBodyScroll: {
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
});
