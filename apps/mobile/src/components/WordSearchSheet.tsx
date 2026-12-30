import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { type MobileSearchResultItem, searchMobileWords } from '../db/mobileRepo.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraIcon } from './MoraIcon.tsx';
import { MoraPressable } from './MoraPressable.tsx';

interface WordSearchSheetProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Global word & phrase search modal:
 * Searches built-in `words.db`, custom `c:*` words, and imported BYOD `.mora-dict.json` packs.
 * Supports pronunciation, star/unstar, undo mastered, and adding to custom wordbooks.
 */
export function WordSearchSheet({ open, onClose }: WordSearchSheetProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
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

  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MobileSearchResultItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [pickBookForWordId, setPickBookForWordId] = useState<string | null>(null);

  const customBooks = study.wordbooks.filter((b) => b.isCustom);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      return;
    }
    let alive = true;
    setBusy(true);
    const timer = setTimeout(() => {
      void searchMobileWords(study.wordsDb, study.userDb, trimmed, 40)
        .then((rows) => {
          if (alive) setResults(rows);
        })
        .catch(() => {
          if (alive) setResults([]);
        })
        .finally(() => {
          if (alive) setBusy(false);
        });
    }, 180);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, query, study.wordsDb, study.userDb]);

  const byodHits = query.trim() ? study.lookupByodDict(query.trim()) : [];

  if (!open) return null;

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, sheetSurface]}>
          <View style={[styles.header, { borderBottomColor: semantics.dividerSubtle }]}>
            <View
              style={[
                styles.inputWrap,
                {
                  backgroundColor: theme.colors.bgCard,
                  borderRadius: theme.radius.button,
                  borderColor: semantics.dividerSubtle,
                },
              ]}
            >
              <MoraIcon name="search" size={16} color={theme.colors.textMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="搜索单词、短语或中文释义…"
                placeholderTextColor={theme.colors.textMuted}
                style={[styles.input, fontRegular, { color: theme.colors.textPrimary }]}
              />
              {query.length > 0 && (
                <MoraPressable
                  feedback="tap"
                  noRipple
                  accessibilityLabel="清空"
                  onPress={() => setQuery('')}
                >
                  <MoraIcon name="x" size={16} color={theme.colors.textMuted} />
                </MoraPressable>
              )}
            </View>
            <MoraPressable feedback="tap" noRipple onPress={onClose} style={styles.cancelBtn}>
              <Text style={[styles.cancelText, fontMedium, { color: theme.colors.textSecondary }]}>
                关闭
              </Text>
            </MoraPressable>
          </View>

          <ScrollView contentContainerStyle={styles.list}>
            {query.trim().length === 0 && (
              <Text style={[styles.emptyHint, fontRegular, { color: theme.colors.textMuted }]}>
                支持查询内置词库、自定义词条与已导入的本地词典
              </Text>
            )}

            {busy && (
              <Text style={[styles.emptyHint, fontRegular, { color: theme.colors.textMuted }]}>
                正在查询…
              </Text>
            )}

            {!busy && query.trim().length > 0 && results.length === 0 && byodHits.length === 0 && (
              <Text style={[styles.emptyHint, fontRegular, { color: theme.colors.textMuted }]}>
                未找到匹配词条，可在「内容 → 词本管理」粘贴添加自定义词
              </Text>
            )}

            {byodHits.map((hit) => (
              <View
                key={`byod-${hit.dictName}-${hit.entry.word}-${hit.entry.defs[0]?.def ?? ''}`}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: theme.colors.bgCard,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <View style={styles.itemHead}>
                  <Text style={[styles.word, fontSemiBold, { color: theme.colors.textPrimary }]}>
                    {hit.entry.word}
                  </Text>
                  <Text
                    style={[styles.metaTag, fontRegular, { color: theme.colors.accentPrimary }]}
                  >
                    扩展词典 · {hit.dictName}
                  </Text>
                </View>
                <Text style={[styles.meaning, fontRegular, { color: theme.colors.textSecondary }]}>
                  {hit.entry.defs.map((d) => `${d.pos ? `${d.pos} ` : ''}${d.def}`).join('；')}
                </Text>
              </View>
            ))}

            {results.map((item) => {
              const card = study.cardsById[item.id];
              const isStarred = card?.is_starred === 1;
              const isMastered = card?.is_mastered === 1;
              const pickingBook = pickBookForWordId === item.id;

              return (
                <View
                  key={item.id}
                  style={[
                    styles.itemCard,
                    {
                      backgroundColor: theme.colors.bgCard,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <View style={styles.itemHead}>
                    <MoraPressable
                      feedback="tap"
                      noRipple
                      onPress={() => void study.speakText(item.word)}
                      style={styles.wordTap}
                    >
                      <Text
                        style={[styles.word, fontSemiBold, { color: theme.colors.textPrimary }]}
                      >
                        {item.word}
                      </Text>
                      {item.entryType === 'phrase' && (
                        <Text
                          style={[
                            styles.badge,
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
                      {item.isCustom && (
                        <Text
                          style={[
                            styles.badge,
                            fontMedium,
                            {
                              color: theme.colors.textSecondary,
                              backgroundColor: theme.colors.bgCardElevated,
                            },
                          ]}
                        >
                          自定义
                        </Text>
                      )}
                    </MoraPressable>
                    <View style={styles.actionRow}>
                      <MoraPressable
                        feedback="tap"
                        noRipple
                        accessibilityLabel="朗读"
                        onPress={() => void study.speakText(item.word)}
                        style={styles.iconBtn}
                      >
                        <MoraIcon name="volume-2" size={16} color={theme.colors.textSecondary} />
                      </MoraPressable>
                      <MoraPressable
                        feedback="select"
                        noRipple
                        accessibilityLabel={isStarred ? '取消收藏' : '收藏'}
                        onPress={() => void study.toggleStarWord(item.id)}
                        style={styles.iconBtn}
                      >
                        <MoraIcon
                          name="star"
                          size={16}
                          color={isStarred ? theme.colors.statusHard : theme.colors.textMuted}
                        />
                      </MoraPressable>
                      {customBooks.length > 0 && (
                        <MoraPressable
                          feedback="tap"
                          noRipple
                          accessibilityLabel="加入词本"
                          onPress={() => setPickBookForWordId(pickingBook ? null : item.id)}
                          style={styles.iconBtn}
                        >
                          <MoraIcon
                            name="list-plus"
                            size={16}
                            color={
                              pickingBook ? theme.colors.accentPrimary : theme.colors.textMuted
                            }
                          />
                        </MoraPressable>
                      )}
                    </View>
                  </View>

                  {item.phonetic.length > 0 && (
                    <Text style={[styles.phonetic, fontRegular, { color: theme.colors.textMuted }]}>
                      {item.phonetic}
                    </Text>
                  )}

                  <Text
                    numberOfLines={2}
                    style={[styles.meaning, fontRegular, { color: theme.colors.textSecondary }]}
                  >
                    {item.meaningZh}
                  </Text>

                  {isMastered && (
                    <MoraPressable
                      feedback="tap"
                      onPress={() => void study.undoMasteredWord(item.id)}
                      style={styles.undoRow}
                    >
                      <MoraIcon name="undo-2" size={13} color={theme.colors.accentPrimary} />
                      <Text
                        style={[styles.undoText, fontMedium, { color: theme.colors.accentPrimary }]}
                      >
                        已标熟 · 点此撤销
                      </Text>
                    </MoraPressable>
                  )}

                  {pickingBook && (
                    <View style={styles.bookPickRow}>
                      {customBooks.map((cb) => (
                        <MoraPressable
                          key={cb.id}
                          feedback="select"
                          onPress={() => {
                            void study.addWordToWordbook(cb.id, item.id);
                            setPickBookForWordId(null);
                          }}
                          style={[
                            styles.bookPickChip,
                            {
                              backgroundColor: theme.colors.bgCardElevated,
                              borderRadius: theme.radius.pill,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.bookPickText,
                              fontMedium,
                              { color: theme.colors.accentPrimary },
                            ]}
                          >
                            + {cb.name}
                          </Text>
                        </MoraPressable>
                      ))}
                    </View>
                  )}
                </View>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'flex-end',
  },
  sheet: {
    height: '82%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 40,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  cancelBtn: {
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  cancelText: { fontSize: 14 },
  list: {
    padding: 16,
    gap: 12,
  },
  emptyHint: {
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 24,
  },
  itemCard: {
    padding: 14,
    gap: 6,
  },
  itemHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  wordTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  word: { fontSize: 16 },
  badge: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  metaTag: { fontSize: 11 },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phonetic: { fontSize: 12 },
  meaning: { fontSize: 13, lineHeight: 19 },
  undoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 4,
  },
  undoText: { fontSize: 12 },
  bookPickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 6,
  },
  bookPickChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  bookPickText: { fontSize: 12 },
});
