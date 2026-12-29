import { REVIEW_RATING } from '@mora/core/fsrs';
import { getCurrentReviewEntry, isReviewSpoilerAllowed } from '@mora/core/machine';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FloatingScratchpadOverlay } from '../components/FloatingScratchpadOverlay.tsx';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { selectLiveMemoryStats, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

/**
 * Design System v2 Review Screen:
 * - Zero spoilers while `isReviewSpoilerAllowed(session) === false`
 * - Example hint automatically downgrades Good -> Hard in `@mora/core/machine`
 * - Equal-width, equal-weight 3-button rating bar (18x3 accent dash only, no solid green CTA)
 * - Delayed commit with symmetric `下一词 | 记错了` regret channel
 * - Floating overlay right scratchpad drawer (`collapsable={false}`)
 */
export default function ReviewScreen() {
  const theme = useMoraTheme();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [scratchOpen, setScratchOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const session = study.reviewSession;
  const currentEntry = getCurrentReviewEntry(session);
  const current =
    (currentEntry ? study.words.find((w) => w.id === currentEntry.wordId) : null) ?? study.words[0];

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 1800);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  if (session.status === 'completed' || !currentEntry || !current) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={styles.centerBox}>
          <Text style={[styles.summaryTitle, { color: theme.colors.textPrimary }]}>
            本组复习已完成
          </Text>
          <Text style={[styles.summarySub, { color: theme.colors.textSecondary }]}>
            已完成 {session.committedWordIds.length} 个词的记忆更新
          </Text>
        </View>
        <View style={styles.bottomBar}>
          <Pressable
            onPress={() => router.back()}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
              返回首页
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
          </Pressable>
          <Pressable
            onPress={() => study.startReview()}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
              继续复习
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const revealed = isReviewSpoilerAllowed(session);
  const hintOpened = session.usedExampleHint;
  const pendingRating = session.pendingCommit?.effectiveRating ?? null;
  const doneCount = session.committedWordIds.length + session.masteredWordIds.length;
  const phonetic = study.accentMode === 'us' ? current.phoneticUs : current.phoneticUk;
  const memStats = selectLiveMemoryStats(study, current);

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.topBar}>
        <View style={styles.topLeft}>
          <Pressable onPress={() => router.back()} style={styles.topBtn}>
            <Text style={[styles.topBtnText, { color: theme.colors.textPrimary }]}>返回</Text>
          </Pressable>
          <Text style={[styles.progressText, { color: theme.colors.textMuted }]}>
            {Math.min(doneCount + 1, session.totalInitialCount)} / {session.totalInitialCount}
          </Text>
        </View>
        <View style={styles.topRight}>
          <Pressable
            onPress={() => void study.dispatchReview({ type: 'MARK_MASTERED', nowMs: Date.now() })}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, { color: theme.colors.textSecondary }]}>熟</Text>
          </Pressable>
          <Pressable onPress={() => setScratchOpen((v) => !v)} style={styles.topBtn}>
            <Text
              style={[
                styles.topBtnText,
                {
                  color: scratchOpen ? theme.colors.accentPrimary : theme.colors.textSecondary,
                },
              ]}
            >
              草稿
            </Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[styles.canvas, !revealed && styles.canvasFrontCenter]}
      >
        <View style={styles.canvasInner}>
          <Text style={[styles.headword, { color: theme.colors.textPrimary }]}>
            {revealed && study.showSyllablesOnReveal ? current.syllables : current.word}
          </Text>

          <Pressable
            onPress={() => void study.speakWord(current)}
            onLongPress={study.toggleAccentMode}
            style={[
              styles.phoneticPill,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.pill },
            ]}
          >
            <Text style={[styles.accentTag, { color: theme.colors.accentPrimary }]}>
              {study.accentMode === 'us' ? '美' : '英'}
            </Text>
            <Text style={[styles.phoneticText, { color: theme.colors.textSecondary }]}>
              {phonetic || '朗读'}
            </Text>
          </Pressable>

          {!revealed && (
            <View style={styles.frontBody}>
              {hintOpened ? (
                <Pressable
                  onPress={() => void study.speakExample(current)}
                  style={[
                    styles.exampleCard,
                    { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
                  ]}
                >
                  <Text style={[styles.exampleEn, { color: theme.colors.textPrimary }]}>
                    {current.exampleEn}
                  </Text>
                  <Text style={[styles.hintNote, { color: theme.colors.statusHard }]}>
                    看过例句，认识将记为模糊
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => void study.dispatchReview({ type: 'REQUEST_EXAMPLE_HINT' })}
                  style={[
                    styles.hintBtn,
                    { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.pill },
                  ]}
                >
                  <Text style={[styles.hintBtnText, { color: theme.colors.textSecondary }]}>
                    提示一句例句
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {revealed && (
            <View style={styles.revealStack}>
              <View style={styles.defBlock}>
                {current.defs.map((d) => (
                  <Text
                    key={`${d.pos}-${d.zh}`}
                    style={[styles.defLine, { color: theme.colors.textPrimary }]}
                  >
                    <Text style={{ color: theme.colors.textMuted }}>{d.pos} </Text>
                    {d.zh}
                  </Text>
                ))}
              </View>

              <View
                style={[
                  styles.exampleCard,
                  { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
                ]}
              >
                {(current.examples && current.examples.length > 0
                  ? current.examples
                  : [{ id: current.exampleId, en: current.exampleEn, zh: current.exampleZh }]
                ).map((ex, idx) => (
                  <Pressable
                    key={`${ex.id ?? idx}-${ex.en.slice(0, 16)}`}
                    onPress={() => void study.speakExample(current, ex)}
                    style={
                      idx > 0
                        ? [styles.exampleDivider, { borderTopColor: theme.colors.borderSubtle }]
                        : styles.exampleEntry
                    }
                  >
                    <Text style={[styles.exampleEn, { color: theme.colors.textPrimary }]}>
                      {ex.en}
                    </Text>
                    <Text style={[styles.exampleZh, { color: theme.colors.textSecondary }]}>
                      {ex.zh}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {current.etymology.chain.length > 0 && (
                <View
                  style={[
                    styles.exampleCard,
                    { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
                  ]}
                >
                  <View style={styles.auxHead}>
                    <Text style={[styles.etymTitle, { color: theme.colors.textMuted }]}>
                      词根演变
                    </Text>
                    <Pressable onPress={() => setInfoOpen((v) => !v)}>
                      <Text style={[styles.infoToggle, { color: theme.colors.textMuted }]}>
                        记忆详情
                      </Text>
                    </Pressable>
                  </View>
                  <Text style={[styles.exampleZh, { color: theme.colors.textPrimary }]}>
                    {current.etymology.chain}
                  </Text>
                  {infoOpen && (
                    <View style={[styles.memBox, { borderTopColor: theme.colors.borderSubtle }]}>
                      <Text style={[styles.memLine, { color: theme.colors.textSecondary }]}>
                        记忆稳定度 {memStats.stabilityDays} 天 · 当前回忆率{' '}
                        {memStats.retrievabilityPct}% · 预计下次复习 {memStats.nextIntervalDays}{' '}
                        天后
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
          )}
        </View>
      </ScrollView>

      <View style={styles.bottomBar}>
        {!revealed ? (
          <>
            <Pressable
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Again,
                  nowMs: Date.now(),
                })
              }
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                忘记了
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
            </Pressable>
            <Pressable
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Hard,
                  nowMs: Date.now(),
                })
              }
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>模糊</Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
            </Pressable>
            <Pressable
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Good,
                  nowMs: Date.now(),
                })
              }
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                {hintOpened ? '靠例句想起' : '认识'}
              </Text>
              <View
                style={[
                  styles.accentDash,
                  {
                    backgroundColor: hintOpened ? theme.colors.statusHard : theme.colors.statusGood,
                  },
                ]}
              />
            </Pressable>
          </>
        ) : (
          <>
            <Pressable
              onPress={() => {
                setInfoOpen(false);
                void study.dispatchReview({ type: 'CONFIRM_NEXT', nowMs: Date.now() });
              }}
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                下一词
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </Pressable>
            {pendingRating !== REVIEW_RATING.Again && (
              <Pressable
                onPress={() =>
                  void study.dispatchReview({ type: 'OOPS_FORGOT', nowMs: Date.now() })
                }
                style={[
                  styles.bottomBtn,
                  { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
                ]}
              >
                <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                  记错了
                </Text>
                <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
              </Pressable>
            )}
          </>
        )}
      </View>

      <FloatingScratchpadOverlay
        open={scratchOpen}
        onClose={() => setScratchOpen(false)}
        clearTrigger={`${current.id}-${doneCount}`}
        allowFingerDraw={layout.tier === 'compact'}
      />

      {study.toast && (
        <View style={[styles.toast, { backgroundColor: theme.colors.textPrimary }]}>
          <Text style={[styles.toastText, { color: theme.colors.bgCard }]}>{study.toast}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    height: 48,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  topBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  topBtnText: { fontSize: 14, fontWeight: '500' },
  progressText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  canvas: {
    paddingHorizontal: 20,
    paddingVertical: 16,
    alignItems: 'center',
  },
  canvasFrontCenter: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  canvasInner: {
    width: '100%',
    maxWidth: 600,
    alignItems: 'center',
    gap: 16,
  },
  headword: { fontSize: 38, fontWeight: '600', letterSpacing: -0.5 },
  phoneticPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  accentTag: { fontSize: 12, fontWeight: '600' },
  phoneticText: { fontSize: 14 },
  frontBody: { width: '100%', alignItems: 'center', marginTop: 12 },
  exampleCard: { width: '100%', padding: 16, gap: 12 },
  exampleEntry: { gap: 4 },
  exampleDivider: { gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  exampleEn: { fontSize: 15, lineHeight: 23 },
  exampleZh: { fontSize: 14, lineHeight: 21 },
  hintNote: { fontSize: 12, fontWeight: '500' },
  hintBtn: { paddingHorizontal: 16, paddingVertical: 10 },
  hintBtnText: { fontSize: 13, fontWeight: '500' },
  revealStack: { width: '100%', gap: 12 },
  defBlock: { width: '100%', gap: 6, paddingHorizontal: 4 },
  defLine: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  auxHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  etymTitle: { fontSize: 12, fontWeight: '500' },
  infoToggle: { fontSize: 12, fontWeight: '500' },
  memBox: { paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  memLine: { fontSize: 12, fontVariant: ['tabular-nums'] },
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    gap: 6,
  },
  bottomBtnText: { fontSize: 15, fontWeight: '500' },
  accentDash: { width: 18, height: 3, borderRadius: 2 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summaryTitle: { fontSize: 22, fontWeight: '600' },
  summarySub: { fontSize: 14 },
  toast: {
    position: 'absolute',
    bottom: 92,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
  },
  toastText: { fontSize: 13, fontWeight: '500' },
});
