import { buildWeakWordsArticlePrompt, type WeakWordPromptEntry } from '@mora/core/article';
import type { GlobalWordId } from '@mora/core/domain';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AuditHistoryDrawer } from '../../components/AuditHistoryDrawer.tsx';
import { MoraIcon } from '../../components/MoraIcon.tsx';
import { MoraToast } from '../../components/MoraMotionParts.tsx';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { MoraSegmentedControl } from '../../components/MoraSegmentedControl.tsx';
import { WordbookManagerSheet } from '../../components/WordbookManagerSheet.tsx';
import { WordSearchSheet } from '../../components/WordSearchSheet.tsx';
import type { MobileArticleItem } from '../../data/starterWords.ts';
import {
  loadMobileContentList,
  type MobileContentListItem,
  type MobileContentListKind,
} from '../../db/mobileRepo.ts';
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

const CONTENT_TABS: readonly { key: MobileContentListKind; label: string }[] = [
  { key: 'book', label: '在学词书' },
  { key: 'learned', label: '全部已学' },
  { key: 'starred', label: '生词本' },
  { key: 'mastered', label: '熟词本' },
  { key: 'sentences', label: '句库' },
  { key: 'notes', label: '全部笔记' },
];

const ARTICLE_TYPE_OPTIONS: readonly {
  value: MobileArticleItem['articleType'];
  label: string;
}[] = [
  { value: 'story', label: '短文' },
  { value: 'dialogue', label: '对话' },
  { value: 'confusion_guide', label: '辨析' },
  { value: 'quiz', label: '测验' },
];

export default function ContentScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();

  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [bookManagerOpen, setBookManagerOpen] = useState(false);

  // Real searchable content list state
  const [activeTab, setActiveTab] = useState<MobileContentListKind>('book');
  const [listQuery, setListQuery] = useState('');
  const [listItems, setListItems] = useState<MobileContentListItem[]>([]);
  const [listLoading, setListLoading] = useState(false);

  // Weak-words prompt & Markdown article import modals
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [promptWordCount, setPromptWordCount] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importType, setImportType] = useState<MobileArticleItem['articleType']>('story');
  const [importMd, setImportMd] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importBusy, setImportBusy] = useState(false);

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
  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 2200);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  const activeAuditCount = useMemo(
    () => study.auditLogs.filter((a) => a.revertStatus !== 'full').length,
    [study.auditLogs],
  );

  const customWordbooks = useMemo(
    () => study.wordbooks.filter((b) => b.isCustom),
    [study.wordbooks],
  );

  const refreshContentList = useCallback(async () => {
    setListLoading(true);
    try {
      const rows = await loadMobileContentList(
        study.wordsDb,
        study.userDb,
        activeTab,
        listQuery,
        study.cardsById,
        study.activeBookId,
      );
      setListItems(rows);
    } catch {
      setListItems([]);
    } finally {
      setListLoading(false);
    }
  }, [study.wordsDb, study.userDb, activeTab, listQuery, study.cardsById, study.activeBookId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshContentList();
    }, 120);
    return () => clearTimeout(timer);
  }, [refreshContentList]);

  const handleOpenWeakPrompt = async () => {
    const candidates = Object.values(study.cardsById)
      .filter((c) => c.is_mastered === 0 && (c.lapses > 0 || c.is_starred === 1 || c.reps > 0))
      .sort(
        (a, b) => b.lapses - a.lapses || b.is_starred - a.is_starred || b.updated_at - a.updated_at,
      )
      .slice(0, 12);

    const targetIds =
      candidates.length > 0
        ? candidates.map((c) => c.word_id)
        : study.words.slice(0, 10).map((w) => w.id);

    const hydrated = await study.hydrateWordsBatch(targetIds);
    const wordMap = new Map(hydrated.map((w) => [w.id, w]));

    const entries: WeakWordPromptEntry[] = [];
    for (const wid of targetIds) {
      const w = wordMap.get(wid) ?? study.wordsById[wid];
      if (!w) continue;
      entries.push({
        wordId: w.id,
        word: w.word,
        meaning: w.defs[0]?.zh ?? '',
        phonetic: w.phoneticUs || w.phoneticUk || undefined,
        lapses: study.cardsById[wid]?.lapses ?? 0,
      });
    }

    const prompt = buildWeakWordsArticlePrompt(entries, {
      articleType: 'story',
      targetWordCount: Math.max(1, Math.min(12, entries.length || 1)),
    });
    setPromptWordCount(entries.length);
    setPromptText(prompt);
    setPromptOpen(true);
  };

  const handleSharePrompt = async () => {
    try {
      await Share.share({
        title: 'Mora 易忘词巩固短文提示词',
        message: promptText,
      });
    } catch {
      study.showToast('未能打开系统分享面板，可长按文本框全选复制');
    }
  };

  const handleImportArticle = async () => {
    setImportBusy(true);
    setImportErrors([]);
    setImportWarnings([]);
    try {
      const res = await study.importArticleMarkdown({
        title: importTitle.trim() || undefined,
        contentMd: importMd,
        articleType: importType,
      });
      if (!res.ok) {
        setImportErrors(res.errors ?? ['短文格式校验未通过']);
        setImportWarnings(res.warnings ?? []);
        return;
      }
      setImportTitle('');
      setImportMd('');
      setImportOpen(false);
    } finally {
      setImportBusy(false);
    }
  };

  const handleSpeakItem = async (item: MobileContentListItem) => {
    if (activeTab === 'sentences') {
      await study.speakText(item.title, study.accentMode);
      return;
    }
    const hydrated = await study.ensureWordHydrated(item.wordId);
    if (hydrated) {
      await study.speakWord(hydrated);
    } else {
      await study.speakText(item.title, study.accentMode);
    }
  };

  const handleToggleStarItem = async (wordId: GlobalWordId) => {
    await study.toggleStarWord(wordId);
    void refreshContentList();
  };

  const handleUndoMasteredItem = async (wordId: GlobalWordId) => {
    await study.undoMasteredWord(wordId);
    void refreshContentList();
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
            <View style={styles.headerActions}>
              <MoraPressable
                feedback="tap"
                accessibilityLabel="查词"
                onPress={() => setSearchOpen(true)}
                style={[styles.iconPillBtn, pillSurface]}
              >
                <MoraIcon name="search" size={16} color={theme.colors.textSecondary} />
              </MoraPressable>
              <MoraPressable
                feedback="tap"
                accessibilityLabel="管理自建词本"
                onPress={() => setBookManagerOpen(true)}
                style={[styles.iconPillBtn, pillSurface]}
              >
                <MoraIcon name="folder-plus" size={16} color={theme.colors.textSecondary} />
              </MoraPressable>
              <MoraPressable
                feedback="tap"
                onPress={() => setHistoryOpen(true)}
                style={[styles.historyBtn, pillSurface]}
              >
                <MoraIcon name="history" size={15} color={theme.colors.textSecondary} />
                <Text
                  style={[styles.historyBtnText, fontMedium, { color: theme.colors.textSecondary }]}
                >
                  记录{activeAuditCount > 0 ? ` ${activeAuditCount}` : ''}
                </Text>
              </MoraPressable>
            </View>
          </View>

          <View style={styles.toolRow}>
            <MoraPressable
              feedback="select"
              scaleTo={0.98}
              onPress={() => router.push('/walkman')}
              style={[styles.toolCard, cardSurface]}
            >
              <View style={[styles.toolIconBox, { backgroundColor: theme.colors.bgCardElevated }]}>
                <MoraIcon name="headphones" size={18} color={theme.colors.textPrimary} />
              </View>
              <View style={styles.toolTextWrap}>
                <Text style={[styles.toolTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  随身听
                </Text>
                <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}>
                  选词连播，磨耳巩固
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
                  手写或键盘拼写核查
                </Text>
              </View>
            </MoraPressable>
          </View>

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

          {/* Custom Wordbooks */}
          <View style={[styles.sectionCard, cardSurface]}>
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.sectionEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
                自建词本
              </Text>
              <MoraPressable
                feedback="tap"
                noRipple
                onPress={() => setBookManagerOpen(true)}
                style={styles.inlineActionRow}
              >
                <MoraIcon name="plus" size={14} color={theme.colors.accentPrimary} />
                <Text style={[styles.openHint, fontMedium, { color: theme.colors.accentPrimary }]}>
                  新建或导入
                </Text>
              </MoraPressable>
            </View>

            {customWordbooks.length === 0 ? (
              <Text style={[styles.emptyCopy, fontRegular, { color: theme.colors.textMuted }]}>
                还没有自建词本。可以粘贴词单、导入文本文件，或把生词本一键转为词书。
              </Text>
            ) : (
              customWordbooks.map((book, idx) => (
                <View
                  key={book.id}
                  style={[
                    styles.customBookRow,
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: semantics.dividerSubtle,
                      paddingTop: 12,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      style={[styles.wordText, fontSemiBold, { color: theme.colors.textPrimary }]}
                    >
                      {book.name}
                    </Text>
                    <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}>
                      已学 {book.learned} / {book.total} 词
                    </Text>
                  </View>
                  <MoraPressable
                    feedback="select"
                    onPress={() => {
                      void study.selectWordbook(book.id).then(() => {
                        study.startLearn();
                        router.push('/learn');
                      });
                    }}
                    style={[
                      styles.smallActionPill,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.pill,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.smallActionText,
                        fontMedium,
                        { color: theme.colors.accentPrimary },
                      ]}
                    >
                      学习
                    </Text>
                  </MoraPressable>
                </View>
              ))
            )}
          </View>

          {/* Consolidation Articles (No fake sample article!) */}
          <View style={[styles.sectionCard, cardSurface]}>
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.sectionEyebrow, fontMedium, { color: theme.colors.textMuted }]}>
                巩固短文
              </Text>
              <Text style={[styles.sectionCount, fontRegular, { color: theme.colors.textMuted }]}>
                {study.articles.length} 篇
              </Text>
            </View>

            <View style={styles.articleToolbar}>
              <MoraPressable
                feedback="tap"
                onPress={() => void handleOpenWeakPrompt()}
                style={[
                  styles.secondaryToolbarBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <MoraIcon name="copy" size={14} color={theme.colors.textPrimary} />
                <Text
                  style={[styles.toolbarBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  复制易忘词提示词
                </Text>
              </MoraPressable>
              <MoraPressable
                feedback="tap"
                onPress={() => {
                  setImportErrors([]);
                  setImportWarnings([]);
                  setImportOpen(true);
                }}
                style={[
                  styles.secondaryToolbarBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <MoraIcon name="file-text" size={14} color={theme.colors.textPrimary} />
                <Text
                  style={[styles.toolbarBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  粘贴导入短文
                </Text>
              </MoraPressable>
            </View>

            {study.articles.length === 0 ? (
              <Text style={[styles.emptyCopy, fontRegular, { color: theme.colors.textMuted }]}>
                暂无巩固短文。可复制易忘词提示词交给外部助手生成后粘贴导入，或在电脑端同步后自动显示。
              </Text>
            ) : (
              study.articles.slice(0, 8).map((art, idx) => (
                <MoraPressable
                  key={art.id}
                  feedback="tap"
                  scaleTo={0.99}
                  noRipple
                  onPress={() => router.push({ pathname: '/article', params: { id: art.id } })}
                  style={[
                    styles.articleRow,
                    {
                      borderTopWidth: idx > 0 ? StyleSheet.hairlineWidth : 0,
                      borderTopColor: semantics.dividerSubtle,
                      paddingTop: idx > 0 ? 12 : 4,
                    },
                  ]}
                >
                  <View style={styles.articleRowTop}>
                    <View style={styles.articleMetaLeft}>
                      {!art.isRead && (
                        <View
                          style={[
                            styles.unreadDot,
                            { backgroundColor: theme.colors.accentPrimary },
                          ]}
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
              ))
            )}
          </View>

          {/* Real Searchable Lists */}
          <View style={[styles.sectionCard, cardSurface]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.tabScrollRow}
            >
              {CONTENT_TABS.map((tab) => {
                const active = activeTab === tab.key;
                return (
                  <MoraPressable
                    key={tab.key}
                    feedback="select"
                    noRipple
                    onPress={() => setActiveTab(tab.key)}
                    style={[
                      styles.tabChip,
                      {
                        backgroundColor: active
                          ? theme.colors.accentPrimary
                          : theme.colors.bgCardElevated,
                        borderRadius: theme.radius.pill,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.tabChipText,
                        active ? fontSemiBold : fontMedium,
                        {
                          color: active ? semantics.onAccent : theme.colors.textSecondary,
                        },
                      ]}
                    >
                      {tab.label}
                    </Text>
                  </MoraPressable>
                );
              })}
            </ScrollView>

            <View
              style={[
                styles.searchInputWrap,
                {
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            >
              <MoraIcon name="search" size={15} color={theme.colors.textMuted} />
              <TextInput
                value={listQuery}
                onChangeText={setListQuery}
                placeholder="筛选当前列表…"
                placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.searchInput, fontRegular, { color: theme.colors.textPrimary }]}
              />
              {listQuery.length > 0 && (
                <Pressable onPress={() => setListQuery('')} hitSlop={8}>
                  <MoraIcon name="x" size={14} color={theme.colors.textMuted} />
                </Pressable>
              )}
            </View>

            {listLoading ? (
              <Text style={[styles.emptyCopy, fontRegular, { color: theme.colors.textMuted }]}>
                正在加载…
              </Text>
            ) : listItems.length === 0 ? (
              <Text style={[styles.emptyCopy, fontRegular, { color: theme.colors.textMuted }]}>
                当前分类暂无匹配记录
              </Text>
            ) : (
              listItems.slice(0, 60).map((item, idx) => (
                <View
                  key={item.key}
                  style={[
                    styles.listItemRow,
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: semantics.dividerSubtle,
                      paddingTop: 12,
                    },
                  ]}
                >
                  <Pressable onPress={() => void handleSpeakItem(item)} style={styles.listItemMain}>
                    <View style={styles.listItemTitleRow}>
                      <Text
                        numberOfLines={activeTab === 'sentences' ? 2 : 1}
                        style={[styles.wordText, fontSemiBold, { color: theme.colors.textPrimary }]}
                      >
                        {item.title}
                      </Text>
                      {item.entryType === 'phrase' && (
                        <Text
                          style={[
                            styles.miniBadge,
                            fontMedium,
                            {
                              color: theme.colors.accentPrimary,
                              backgroundColor: theme.colors.bgCardElevated,
                            },
                          ]}
                        >
                          短语
                        </Text>
                      )}
                      {activeTab === 'notes' && item.meta && (
                        <Text
                          style={[
                            styles.miniBadge,
                            fontMedium,
                            {
                              color:
                                item.origin === 'user'
                                  ? theme.colors.textSecondary
                                  : theme.colors.accentPrimary,
                              backgroundColor: theme.colors.bgCardElevated,
                            },
                          ]}
                        >
                          {item.meta}
                        </Text>
                      )}
                    </View>
                    {item.subtitle.length > 0 && (
                      <Text
                        numberOfLines={activeTab === 'notes' ? 3 : 2}
                        style={[styles.wordDef, fontRegular, { color: theme.colors.textSecondary }]}
                      >
                        {item.subtitle}
                      </Text>
                    )}
                    {activeTab === 'sentences' && item.meta && (
                      <Text
                        style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}
                      >
                        来源：{item.meta}
                      </Text>
                    )}
                  </Pressable>

                  <View style={styles.listItemActions}>
                    <Pressable
                      accessibilityLabel="朗读"
                      onPress={() => void handleSpeakItem(item)}
                      hitSlop={8}
                      style={styles.rowIconBtn}
                    >
                      <MoraIcon name="volume-2" size={15} color={theme.colors.textSecondary} />
                    </Pressable>
                    {activeTab === 'mastered' ? (
                      <MoraPressable
                        feedback="tap"
                        onPress={() => void handleUndoMasteredItem(item.wordId)}
                        style={[
                          styles.smallActionPill,
                          {
                            backgroundColor: theme.colors.bgCardElevated,
                            borderRadius: theme.radius.pill,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.smallActionText,
                            fontMedium,
                            { color: theme.colors.statusHard },
                          ]}
                        >
                          取消标熟
                        </Text>
                      </MoraPressable>
                    ) : activeTab !== 'notes' && activeTab !== 'sentences' ? (
                      <Pressable
                        accessibilityLabel={item.isStarred ? '取消收藏' : '收藏'}
                        onPress={() => void handleToggleStarItem(item.wordId)}
                        hitSlop={8}
                        style={styles.rowIconBtn}
                      >
                        <MoraIcon
                          name="star"
                          size={15}
                          color={item.isStarred ? theme.colors.statusHard : theme.colors.textMuted}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ))
            )}
          </View>
        </View>
      </ScrollView>

      {/* Weak-Words Prompt Modal */}
      <Modal
        visible={promptOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPromptOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPromptOpen(false)} />
          <View style={[styles.modalCard, sheetSurface]}>
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.modalTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                易忘词短文提示词
              </Text>
              <Pressable onPress={() => setPromptOpen(false)} hitSlop={8}>
                <MoraIcon name="x" size={18} color={theme.colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={[styles.toolSub, fontRegular, { color: theme.colors.textMuted }]}>
              已整理 {promptWordCount} 个目标词。可分享给任意助手，或长按下方内容全选复制。
            </Text>
            <TextInput
              multiline
              editable
              selectTextOnFocus
              value={promptText}
              onChangeText={() => undefined}
              style={[
                styles.promptBox,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />
            <View style={styles.articleToolbar}>
              <MoraPressable
                feedback="tap"
                onPress={() => void handleSharePrompt()}
                style={[
                  styles.primaryModalBtn,
                  {
                    backgroundColor: theme.colors.accentPrimary,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <MoraIcon name="share" size={15} color={semantics.onAccent} />
                <Text
                  style={[styles.primaryModalBtnText, fontSemiBold, { color: semantics.onAccent }]}
                >
                  分享 / 复制
                </Text>
              </MoraPressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Paste Markdown Article Import Modal */}
      <Modal
        visible={importOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImportOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setImportOpen(false)} />
          <View style={[styles.modalCard, sheetSurface]}>
            <View style={styles.sectionHeadRow}>
              <Text style={[styles.modalTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                粘贴导入巩固短文
              </Text>
              <Pressable onPress={() => setImportOpen(false)} hitSlop={8}>
                <MoraIcon name="x" size={18} color={theme.colors.textSecondary} />
              </Pressable>
            </View>

            <MoraSegmentedControl
              options={ARTICLE_TYPE_OPTIONS}
              value={importType}
              onChange={setImportType}
            />

            <TextInput
              value={importTitle}
              onChangeText={setImportTitle}
              placeholder="标题（留空则自动读取正文一级标题）"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.singleInput,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />

            <TextInput
              multiline
              value={importMd}
              onChangeText={setImportMd}
              placeholder="粘贴含 [单词](mora://w/...) 链接的 Markdown 短文…"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.promptBox,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />

            {importErrors.map((err) => (
              <Text
                key={err}
                style={[styles.validationText, fontRegular, { color: theme.colors.statusAgain }]}
              >
                {err}
              </Text>
            ))}
            {importWarnings.map((warn) => (
              <Text
                key={warn}
                style={[styles.validationText, fontRegular, { color: theme.colors.statusHard }]}
              >
                {warn}
              </Text>
            ))}

            <MoraPressable
              feedback="select"
              disabled={importBusy}
              onPress={() => void handleImportArticle()}
              style={[
                styles.primaryModalBtn,
                {
                  backgroundColor: theme.colors.accentPrimary,
                  borderRadius: theme.radius.button,
                  opacity: importBusy ? 0.6 : 1,
                },
              ]}
            >
              <Text
                style={[styles.primaryModalBtnText, fontSemiBold, { color: semantics.onAccent }]}
              >
                {importBusy ? '校验中…' : '校验并保存'}
              </Text>
            </MoraPressable>
          </View>
        </View>
      </Modal>

      <WordSearchSheet open={searchOpen} onClose={() => setSearchOpen(false)} />
      <WordbookManagerSheet
        open={bookManagerOpen}
        onClose={() => {
          setBookManagerOpen(false);
          void refreshContentList();
        }}
      />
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pageTitle: {
    fontSize: 22,
  },
  iconPillBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 36,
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
  sectionCard: {
    padding: 16,
    gap: 12,
  },
  sectionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inlineActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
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
  emptyCopy: {
    fontSize: 13,
    lineHeight: 20,
  },
  customBookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  smallActionPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  smallActionText: {
    fontSize: 12,
  },
  articleToolbar: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryToolbarBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 10,
  },
  toolbarBtnText: {
    fontSize: 13,
  },
  articleRow: {
    gap: 6,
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
  tabScrollRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  tabChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  tabChipText: {
    fontSize: 13,
  },
  searchInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 40,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 8,
  },
  listItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  listItemMain: {
    flex: 1,
    gap: 3,
  },
  listItemTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  miniBadge: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  listItemActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowIconBtn: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordText: {
    fontSize: 15,
  },
  wordDef: {
    fontSize: 13,
    lineHeight: 19,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    padding: 18,
    gap: 12,
    maxHeight: '84%',
  },
  modalTitle: {
    fontSize: 17,
  },
  singleInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  promptBox: {
    minHeight: 170,
    maxHeight: 260,
    padding: 12,
    fontSize: 13,
    lineHeight: 19,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: 'top',
  },
  validationText: {
    fontSize: 12,
    lineHeight: 18,
  },
  primaryModalBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
  },
  primaryModalBtnText: {
    fontSize: 14,
  },
});
