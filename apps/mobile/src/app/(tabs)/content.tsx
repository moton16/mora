import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { MoraAudio } from '../../../modules/mora-native/src/index.ts';
import { resolveMpackUriFromWordsDb } from '../../audio/audioResolver.ts';
import { AuditHistoryDrawer } from '../../components/AuditHistoryDrawer.tsx';
import { MoraIcon } from '../../components/MoraIcon.tsx';
import { MoraToast } from '../../components/MoraMotionParts.tsx';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { type MobileArticleItem, SAMPLE_MOBILE_ARTICLE } from '../../data/starterWords.ts';
import { useBreakpoint } from '../../layout/useBreakpoint.ts';
import { useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../../theme/ThemeProvider.tsx';

function articleTypeLabel(t: MobileArticleItem['articleType']): string {
  if (t === 'dialogue') return '情境对话';
  if (t === 'confusion_guide') return '易混词辨析';
  if (t === 'quiz') return '专项测验';
  return '巩固短文';
}

function formatShortDate(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

export default function ContentScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [walkmanPlaying, setWalkmanPlaying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };
  const serifMedium = fonts.serifMedium
    ? { fontFamily: fonts.serifMedium }
    : { fontWeight: '500' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });
  const pillSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.pill });
  const noticeSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.button });

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 2200);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  const displayedArticles = useMemo<MobileArticleItem[]>(
    () => (study.articles.length > 0 ? study.articles : [SAMPLE_MOBILE_ARTICLE]),
    [study.articles],
  );

  const activeAuditCount = useMemo(
    () => study.auditLogs.filter((a) => a.revertStatus !== 'full').length,
    [study.auditLogs],
  );

  const toggleWalkman = async () => {
    if (walkmanPlaying) {
      await MoraAudio.stopWalkman();
      setWalkmanPlaying(false);
      setStatusMsg('随身听已暂停');
      return;
    }

    const tracks = [];
    for (const w of study.words.slice(0, 20)) {
      if (study.cardsById[w.id]?.is_mastered === 1) continue;
      if (w.numericId === null) continue;
      const wordUri = await resolveMpackUriFromWordsDb(
        study.wordsDb,
        'word',
        w.numericId,
        study.accentMode,
      );
      if (!wordUri) continue;
      const exUri = w.exampleId
        ? await resolveMpackUriFromWordsDb(study.wordsDb, 'example', w.exampleId, 'us')
        : null;
      tracks.push({
        wordId: w.id,
        wordUri,
        exampleUri: exUri,
        title: w.word,
        subtitle: w.defs[0]?.zh ?? '',
      });
    }

    if (tracks.length === 0) {
      setStatusMsg('尚未下载离线语音包，请在「设置 → 词书与离线语音」下载后开启随身听');
      return;
    }
    await MoraAudio.startWalkman(tracks, {
      pauseAfterWordMs: 1200,
      pauseAfterItemMs: 1800,
      repeatAll: true,
    });
    setWalkmanPlaying(true);
    setStatusMsg(`正在循环播报 ${tracks.length} 个词`);
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.container,
          layout.tier === 'expanded' && styles.containerWide,
        ]}
      >
        <View style={[styles.inner, layout.tier === 'expanded' && { maxWidth: 840 }]}>
          <View style={styles.headerRow}>
            <Text style={[styles.pageTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
              我的内容
            </Text>
            <MoraPressable
              feedback="tap"
              onPress={() => setHistoryOpen(true)}
              style={[styles.historyBtn, pillSurface]}
            >
              <MoraIcon name="history" size={15} color={theme.colors.textSecondary} />
              <Text
                style={[styles.historyBtnText, fontMedium, { color: theme.colors.textSecondary }]}
              >
                整理记录
                {activeAuditCount > 0 ? ` (${activeAuditCount})` : ''}
              </Text>
            </MoraPressable>
          </View>

          <View style={styles.toolRow}>
            <MoraPressable
              feedback="select"
              scaleTo={0.98}
              onPress={() => void toggleWalkman()}
              style={[styles.toolCard, cardSurface]}
            >
              <View style={[styles.toolIconBox, { backgroundColor: theme.colors.bgCardElevated }]}>
                <MoraIcon
                  name="headphones"
                  size={18}
                  color={walkmanPlaying ? theme.colors.accentPrimary : theme.colors.textPrimary}
                />
              </View>
              <View style={styles.toolTextWrap}>
                <Text style={[styles.toolTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  {walkmanPlaying ? '停止随身听' : '随身听'}
                </Text>
                <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}>
                  回顾 {study.words.length} 词
                </Text>
              </View>
            </MoraPressable>

            <MoraPressable
              feedback="select"
              scaleTo={0.98}
              onPress={() => router.push('/dictation')}
              style={[styles.toolCard, cardSurface]}
            >
              <View style={[styles.toolIconBox, { backgroundColor: theme.colors.bgCardElevated }]}>
                <MoraIcon name="pen-line" size={18} color={theme.colors.textPrimary} />
              </View>
              <View style={styles.toolTextWrap}>
                <Text style={[styles.toolTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  听写
                </Text>
                <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}>
                  听音默写，对照核查
                </Text>
              </View>
            </MoraPressable>
          </View>

          {statusMsg && (
            <View style={[styles.noticeCard, noticeSurface]}>
              <Text style={[styles.noticeText, fontRegular, { color: theme.colors.textSecondary }]}>
                {statusMsg}
              </Text>
            </View>
          )}

          <MoraPressable
            feedback="tap"
            scaleTo={0.988}
            onPress={() => router.push('/stats')}
            style={[styles.sectionCard, cardSurface]}
          >
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.sectionEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
                学习统计
              </Text>
              <MoraIcon name="chevron-right" size={15} color={theme.colors.textMuted} />
            </View>
            <Text style={[styles.statsTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
              学习日历与未来 14 天负荷预测
            </Text>
            <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textSecondary }]}>
              查看近 12 周打卡记录与每日预计复习量
            </Text>
          </MoraPressable>

          <View style={[styles.sectionCard, cardSurface]}>
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.sectionEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
                巩固短文
              </Text>
              <Text style={[styles.sectionCount, fontRegular, { color: theme.colors.textMuted }]}>
                {study.articles.length > 0 ? `${study.articles.length} 篇` : '内置示例'}
              </Text>
            </View>

            {displayedArticles.slice(0, 6).map((art, idx) => (
              <MoraPressable
                key={art.id}
                feedback="tap"
                scaleTo={0.99}
                noRipple
                onPress={() => router.push({ pathname: '/article', params: { id: art.id } })}
                style={[
                  styles.articleRow,
                  idx > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: semantics.dividerSubtle,
                    paddingTop: 12,
                  },
                ]}
              >
                <View style={styles.articleRowTop}>
                  <View style={styles.articleMetaLeft}>
                    {!art.isRead && !art.isSample && (
                      <View
                        style={[styles.unreadDot, { backgroundColor: theme.colors.accentPrimary }]}
                      />
                    )}
                    <Text
                      style={[styles.articleMeta, fontRegular, { color: theme.colors.textMuted }]}
                    >
                      {articleTypeLabel(art.articleType)} · {formatShortDate(art.createdAt)} ·{' '}
                      {art.targetWordIds.length} 词
                    </Text>
                  </View>
                  <Text
                    style={[styles.openHint, fontMedium, { color: theme.colors.accentPrimary }]}
                  >
                    阅读
                  </Text>
                </View>
                <Text
                  style={[styles.articleTitle, serifMedium, { color: theme.colors.textPrimary }]}
                >
                  {art.title}
                </Text>
              </MoraPressable>
            ))}
          </View>

          <View style={[styles.sectionCard, cardSurface]}>
            <Text style={[styles.sectionEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
              在学词表
            </Text>
            {study.words.slice(0, 8).map((w) => (
              <MoraPressable
                key={w.id}
                feedback="tap"
                scaleTo={0.99}
                noRipple
                onPress={() => void study.speakWord(w)}
                style={[styles.wordRow, { borderTopColor: semantics.dividerSubtle }]}
              >
                <Text style={[styles.wordText, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  {w.word}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.wordDef, fontRegular, { color: theme.colors.textSecondary }]}
                >
                  {w.defs[0]?.zh}
                </Text>
              </MoraPressable>
            ))}
          </View>
        </View>
      </ScrollView>

      <AuditHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        auditLogs={study.auditLogs}
        onRevertOp={study.revertAuditOp}
      />

      <MoraToast message={study.toast} bottomOffset={24} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  container: {
    padding: 20,
    paddingBottom: 32,
  },
  containerWide: {
    alignItems: 'center',
  },
  inner: {
    width: '100%',
    gap: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  pageTitle: {
    fontSize: 22,
  },
  historyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  historyBtnText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  toolRow: {
    flexDirection: 'row',
    gap: 12,
  },
  toolCard: {
    flex: 1,
    padding: 16,
    gap: 12,
  },
  toolIconBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolTextWrap: {
    gap: 4,
  },
  toolTitle: {
    fontSize: 16,
  },
  toolSub: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  noticeCard: {
    padding: 12,
  },
  noticeText: {
    fontSize: 13,
  },
  sectionCard: {
    padding: 16,
    gap: 12,
  },
  sectionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionEyebrow: {
    fontSize: 12,
  },
  sectionCount: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  statsTitle: {
    fontSize: 16,
    lineHeight: 22,
  },
  articleRow: {
    gap: 8,
  },
  articleRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  articleMetaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  unreadDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  articleMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  openHint: {
    fontSize: 12,
  },
  articleTitle: {
    fontSize: 16,
    lineHeight: 22,
  },
  wordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  wordText: {
    fontSize: 15,
  },
  wordDef: {
    flex: 1,
    fontSize: 13,
    textAlign: 'right',
  },
});
