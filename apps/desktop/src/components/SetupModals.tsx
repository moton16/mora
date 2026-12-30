import {
  CATALOG_SOURCE_PRESETS,
  type CatalogSourceConfig,
  type CatalogSourcePresetId,
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  getCatalogSourceHint,
  getRecommendedCatalogSources,
  resolveCatalogAssetUrl,
  resolveWordbookPackages,
} from '@mora/core/catalog';
import { estimateCompletionDate, WORD_ORDERS, type WordOrder } from '@mora/core/fsrs';
import { Check, Download, FolderOpen, RefreshCw, Square, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import {
  describeTauriError,
  isTauriRuntime,
  listenDownloadProgress,
  type TauriDownloadProgressEvent,
  tauriCancelDownload,
  tauriDownloadOfflineAsset,
  tauriOpenDataDir,
  tauriPickFolder,
} from '../platform/tauriBridge.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

const ORDER_LABELS: Record<WordOrder, string> = {
  freq: '按考频',
  ord: '按词表正序',
  random: '乱序',
};

const CATALOG_SOURCE_STORAGE_KEY = 'mora.catalogSource.v1';

function loadRecommendedDefaultSource(): CatalogSourceConfig {
  try {
    const raw = window.localStorage.getItem(CATALOG_SOURCE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CatalogSourceConfig>;
      if (
        parsed.sourceId === 'github_direct' ||
        parsed.sourceId === 'mirror_ghfast' ||
        parsed.sourceId === 'mirror_ghproxy' ||
        parsed.sourceId === 'custom'
      ) {
        return {
          sourceId: parsed.sourceId,
          customBaseUrl: typeof parsed.customBaseUrl === 'string' ? parsed.customBaseUrl : '',
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  const rec = getRecommendedCatalogSources({ locale: navigator.language });
  if (rec[0]) {
    return { sourceId: rec[0].id, customBaseUrl: '' };
  }
  return DEFAULT_CATALOG_SOURCE;
}

/**
 * Clean native startup screen when `needsSetup` is true (e.g. no D: drive)
 * or when Tauri startup failed (never falls back to fake `web-preview` data!).
 */
export function DataDirSetupScreen() {
  const study = useMoraStudyStore();
  const [selectedDir, setSelectedDir] = useState(study.dataDirInfo?.dataDir ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isErrorMode = study.runtimeMode === 'tauri-error';

  const handlePick = async () => {
    setError(null);
    try {
      const picked = await tauriPickFolder();
      if (picked) setSelectedDir(picked);
    } catch (err) {
      setError(describeTauriError(err));
    }
  };

  const handleConfirm = async () => {
    const target = selectedDir.trim();
    if (!target) {
      setError('请先选择一个用于存放词库与学习记录的文件夹');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await study.changeDataDir(target);
    } catch (err) {
      setError(describeTauriError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mora-setup-shell">
      <div className="mora-surface-card mora-setup-card">
        <span className="mora-section-eyebrow">{isErrorMode ? '启动异常' : '首次设置'}</span>
        <h1 className="mora-setup-title">
          {isErrorMode ? '暂时无法打开本地学习数据' : '选择数据存放位置'}
        </h1>
        <p className="mora-setup-desc">
          {isErrorMode
            ? `启动时发生错误：${study.startupError ?? '未知错误'}。你可以重试、切换数据目录，或稍后在设置中从备份恢复。`
            : '词库、离线语音包和个人学习记录都保存在你本机的文件夹里，断网也能完整使用。建议放在空间充足的非系统盘（例如 D:\\MoraData 或 E:\\MoraData）。'}
        </p>

        <div className="mora-setup-path-row">
          <input
            type="text"
            className="mora-text-input"
            value={selectedDir}
            onChange={(e) => setSelectedDir(e.target.value)}
            placeholder="例如 D:\MoraData 或 E:\MoraData"
            readOnly={isTauriRuntime()}
          />
          <button type="button" className="mora-subtle-btn" onClick={() => void handlePick()}>
            <FolderOpen size={15} strokeWidth={1.7} />
            <span>选择文件夹</span>
          </button>
        </div>

        {error && <p className="mora-status-feedback is-error">{error}</p>}

        <div className="mora-setup-actions">
          {isErrorMode && (
            <button
              type="button"
              className="mora-subtle-btn"
              disabled={busy}
              onClick={() => void study.retryBootstrap()}
            >
              <RefreshCw size={14} strokeWidth={1.7} />
              <span>重试启动</span>
            </button>
          )}
          {study.dataDirPath && (
            <button
              type="button"
              className="mora-subtle-btn"
              onClick={() => void tauriOpenDataDir().catch(() => undefined)}
            >
              打开当前目录
            </button>
          )}
          <button
            type="button"
            className="mora-primary-btn"
            disabled={busy || !selectedDir.trim()}
            onClick={() => void handleConfirm()}
          >
            <span>{busy ? '正在应用…' : isErrorMode ? '切换目录并重新打开' : '使用此目录'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Restrained 3-step onboarding modal shown once on real Tauri DB when `!onboardingCompleted`.
 */
export function OnboardingModal() {
  const study = useMoraStudyStore();
  const dailyNewGoal = useMoraUiStore((s) => s.dailyNewGoal);
  const freeStudyMode = useMoraUiStore((s) => s.freeStudyMode);
  const wordOrder = useMoraUiStore((s) => s.wordOrder);
  const setStudyPlan = useMoraUiStore((s) => s.setStudyPlan);
  const setActiveBookId = useMoraUiStore((s) => s.setActiveBookId);
  const setOnboardingCompleted = useMoraUiStore((s) => s.setOnboardingCompleted);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [source, setSource] = useState<CatalogSourceConfig>(loadRecommendedDefaultSource);
  const [selectedBookId, setSelectedBookId] = useState(
    study.activeBookId || DEFAULT_RESOURCE_CATALOG.wordbooks[0]?.id || 'kaoyan-cet6',
  );
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [progress, setProgress] = useState<TauriDownloadProgressEvent | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let dispose: (() => void) | null = null;
    void listenDownloadProgress((ev) => setProgress(ev)).then((unlisten) => {
      dispose = unlisten;
    });
    return () => {
      dispose?.();
    };
  }, []);

  const hasWordsDb = Boolean(study.wordsDb);
  const bookOptions =
    study.wordbooks.length > 0
      ? study.wordbooks.map((b) => ({
          id: b.id,
          name: b.name,
          total: b.total,
          source: b.source ?? 'ECDICT 开源词频',
          license: b.license ?? 'MIT',
          year: b.year,
          inclusionRule: b.inclusionRule ?? '',
          entryType: b.entryType,
        }))
      : DEFAULT_RESOURCE_CATALOG.wordbooks.map((b) => ({
          id: b.id,
          name: b.name,
          total: b.wordCount,
          source: b.source ?? 'ECDICT 开源词频',
          license: b.license ?? 'MIT',
          year: b.year,
          inclusionRule: b.inclusionRule ?? b.description,
          entryType: b.entryType,
        }));

  const currentBookMeta = bookOptions.find((b) => b.id === selectedBookId) ?? bookOptions[0];
  const etaDate = useMemo(
    () =>
      estimateCompletionDate(currentBookMeta?.total ?? 0, dailyNewGoal, undefined, {
        freeStudyMode,
      }),
    [currentBookMeta?.total, dailyNewGoal, freeStudyMode],
  );

  const handleDownloadWordsDb = async () => {
    const resolved = resolveWordbookPackages(DEFAULT_RESOURCE_CATALOG, selectedBookId);
    if (!resolved) return;
    setDownloadBusy(true);
    setProgress(null);
    setFeedback(null);
    try {
      const url = resolveCatalogAssetUrl(source, resolved.dictionaryPack.fileName);
      await tauriDownloadOfflineAsset({
        kind: 'words_db',
        id: resolved.dictionaryPack.id,
        url,
        expectedSha256: resolved.dictionaryPack.sha256,
        expectedSizeBytes: resolved.dictionaryPack.sizeBytes,
      });
      await study.reloadOfflineAssets();
      setActiveBookId(selectedBookId);
      await study.selectWordbook(selectedBookId);
      setFeedback({ kind: 'ok', text: '离线词典已下载就绪，可进入下一步设定计划。' });
    } catch (err) {
      const msg = describeTauriError(err);
      setFeedback({
        kind: 'error',
        text: msg.includes('DOWNLOAD_CANCELLED') ? '已取消下载' : msg,
      });
    } finally {
      setDownloadBusy(false);
      setProgress(null);
    }
  };

  const handleFinish = () => {
    setActiveBookId(selectedBookId);
    void study.selectWordbook(selectedBookId);
    setOnboardingCompleted(true);
  };

  return (
    <div className="mora-modal-backdrop">
      <div
        className="mora-modal-card mora-onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-label="开始使用 Mora"
      >
        <div className="mora-onboarding-steps" role="img" aria-label={`第 ${step} 步，共 3 步`}>
          {[1, 2, 3].map((n) => (
            <span key={n} className={`mora-onboarding-step-dot ${step >= n ? 'is-active' : ''}`} />
          ))}
        </div>

        {step === 1 && (
          <div className="mora-onboarding-body">
            <h2 className="mora-setup-title">选择你的第一本词书</h2>
            <p className="mora-modal-desc">所有内置词书均公开标注来源与收录范围，可随时切换。</p>

            <div className="mora-onboarding-book-list">
              {bookOptions.map((book) => {
                const active = selectedBookId === book.id;
                return (
                  <button
                    key={book.id}
                    type="button"
                    className={`mora-onboarding-book-item ${active ? 'is-active' : ''}`}
                    onClick={() => setSelectedBookId(book.id)}
                  >
                    <div className="mora-onboarding-book-head">
                      <strong>{book.name}</strong>
                      {book.entryType === 'phrase' && (
                        <span className="mora-entry-badge">短语</span>
                      )}
                      <span className="mora-list-meta">{book.total.toLocaleString()} 词</span>
                    </div>
                    <span className="mora-onboarding-book-meta">
                      {book.source} · {book.license}
                      {book.year ? ` · ${book.year}` : ''}
                    </span>
                    {book.inclusionRule && (
                      <span className="mora-onboarding-book-meta">{book.inclusionRule}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {!hasWordsDb && (
              <div className="mora-onboarding-dl-box">
                <div className="mora-seg-control mora-catalog-source-seg">
                  {CATALOG_SOURCE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={source.sourceId === p.id ? 'is-active' : ''}
                      onClick={() =>
                        setSource({ sourceId: p.id as CatalogSourcePresetId, customBaseUrl: '' })
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <p className="mora-tool-hint">{getCatalogSourceHint(source.sourceId)}</p>
                {progress && (
                  <div className="mora-catalog-progress-track">
                    <div
                      className="mora-catalog-progress-fill"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                )}
                <div className="mora-sync-actions">
                  {downloadBusy ? (
                    <button
                      type="button"
                      className="mora-subtle-btn"
                      onClick={() => void tauriCancelDownload().catch(() => undefined)}
                    >
                      <Square size={13} strokeWidth={1.7} />
                      <span>取消下载</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="mora-primary-btn"
                      onClick={() => void handleDownloadWordsDb()}
                    >
                      <Download size={14} strokeWidth={1.7} />
                      <span>
                        下载词书（
                        {formatResourceSize(
                          DEFAULT_RESOURCE_CATALOG.dictionaryPacks[0]?.sizeBytes ?? 0,
                        )}
                        ）
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {feedback && (
              <p
                className={`mora-status-feedback ${feedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {feedback.text}
              </p>
            )}

            <div className="mora-onboarding-foot">
              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => setOnboardingCompleted(true)}
              >
                跳过引导
              </button>
              <button type="button" className="mora-primary-btn" onClick={() => setStep(2)}>
                下一步
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="mora-onboarding-body">
            <h2 className="mora-setup-title">设定学习计划</h2>
            <p className="mora-modal-desc">随时可以从首页词书菜单里调整节奏与选词顺序。</p>

            <div className="mora-plan-card">
              <div className="mora-setting-row mora-plan-row">
                <span className="mora-row-label">不设计划，我要自由学</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={freeStudyMode}
                  className={`mora-switch ${freeStudyMode ? 'is-on' : ''}`}
                  onClick={() => setStudyPlan({ freeStudyMode: !freeStudyMode })}
                >
                  <span className="mora-switch-thumb" />
                </button>
              </div>

              {!freeStudyMode && (
                <div className="mora-plan-slider-block">
                  <div className="mora-alpha-head">
                    <span>每日新学词数</span>
                    <strong>{dailyNewGoal} 词</strong>
                  </div>
                  <input
                    type="range"
                    className="mora-range-input"
                    min={5}
                    max={100}
                    step={5}
                    value={dailyNewGoal}
                    onChange={(e) => setStudyPlan({ dailyNewGoal: Number(e.target.value) })}
                    aria-label="每日新学词数"
                  />
                  <p className="mora-tool-hint">
                    {etaDate
                      ? `按每天 ${dailyNewGoal} 词计算，预计 ${etaDate} 学完「${currentBookMeta?.name ?? '当前词书'}」。`
                      : '自由学模式下不设每日硬上限，随时按需学习。'}
                  </p>
                </div>
              )}

              <div className="mora-setting-row mora-plan-row mora-setting-row--stackable">
                <span className="mora-row-label">选词顺序</span>
                <div className="mora-seg-control mora-seg-control--wrap">
                  {WORD_ORDERS.map((ord) => (
                    <button
                      key={ord}
                      type="button"
                      className={wordOrder === ord ? 'is-active' : ''}
                      onClick={() => setStudyPlan({ wordOrder: ord })}
                    >
                      {ORDER_LABELS[ord]}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="mora-onboarding-foot">
              <button type="button" className="mora-subtle-btn" onClick={() => setStep(1)}>
                上一步
              </button>
              <button type="button" className="mora-primary-btn" onClick={() => setStep(3)}>
                下一步
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="mora-onboarding-body">
            <h2 className="mora-setup-title">一切就绪</h2>
            <div className="mora-onboarding-summary">
              <div className="mora-memory-row">
                <span>在学词书</span>
                <strong>{currentBookMeta?.name ?? '未选择'}</strong>
              </div>
              <div className="mora-memory-row">
                <span>学习节奏</span>
                <strong>{freeStudyMode ? '自由学' : `每日新学 ${dailyNewGoal} 词`}</strong>
              </div>
              <div className="mora-memory-row">
                <span>选词顺序</span>
                <strong>{ORDER_LABELS[wordOrder]}</strong>
              </div>
            </div>
            <p className="mora-modal-desc">离线语音包和 AI 助手协作都可以在「设置」中按需开启。</p>
            <div className="mora-onboarding-foot">
              <button type="button" className="mora-subtle-btn" onClick={() => setStep(2)}>
                上一步
              </button>
              <button type="button" className="mora-primary-btn" onClick={handleFinish}>
                <Check size={14} strokeWidth={2} />
                <span>开始学习</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Study Plan quick modal accessible from Home wordbook dropdown ("调整学习计划").
 */
export function StudyPlanModal({ onClose }: { onClose: () => void }) {
  const study = useMoraStudyStore();
  const dailyNewGoal = useMoraUiStore((s) => s.dailyNewGoal);
  const dailyReviewCap = useMoraUiStore((s) => s.dailyReviewCap);
  const freeStudyMode = useMoraUiStore((s) => s.freeStudyMode);
  const wordOrder = useMoraUiStore((s) => s.wordOrder);
  const setStudyPlan = useMoraUiStore((s) => s.setStudyPlan);

  const currentBook =
    study.wordbooks.find((b) => b.id === study.activeBookId) ?? study.wordbooks[0];
  const remain = Math.max(0, (currentBook?.total ?? 0) - (currentBook?.learned ?? 0));
  const etaDate = estimateCompletionDate(remain, dailyNewGoal, undefined, { freeStudyMode });

  return (
    <div className="mora-modal-backdrop">
      <button
        type="button"
        className="mora-modal-scrim"
        onClick={onClose}
        aria-label="关闭学习计划"
      />
      <div className="mora-modal-card" role="dialog" aria-modal="true" aria-label="调整学习计划">
        <div className="mora-modal-header">
          <strong>调整学习计划</strong>
          <button type="button" className="mora-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        <div className="mora-plan-card">
          <div className="mora-setting-row mora-plan-row">
            <span className="mora-row-label">不设计划，我要自由学</span>
            <button
              type="button"
              role="switch"
              aria-checked={freeStudyMode}
              className={`mora-switch ${freeStudyMode ? 'is-on' : ''}`}
              onClick={() => setStudyPlan({ freeStudyMode: !freeStudyMode })}
            >
              <span className="mora-switch-thumb" />
            </button>
          </div>

          {!freeStudyMode && (
            <>
              <div className="mora-plan-slider-block">
                <div className="mora-alpha-head">
                  <span>每日新学目标</span>
                  <strong>{dailyNewGoal} 词</strong>
                </div>
                <input
                  type="range"
                  className="mora-range-input"
                  min={5}
                  max={100}
                  step={5}
                  value={dailyNewGoal}
                  onChange={(e) => setStudyPlan({ dailyNewGoal: Number(e.target.value) })}
                  aria-label="每日新学目标"
                />
                <p className="mora-tool-hint">
                  {currentBook
                    ? etaDate
                      ? `剩余 ${remain.toLocaleString()} 词，预计 ${etaDate} 学完`
                      : `剩余 ${remain.toLocaleString()} 词`
                    : '未选择词书'}
                </p>
              </div>

              <div className="mora-plan-slider-block">
                <div className="mora-alpha-head">
                  <span>每日复习上限</span>
                  <strong>{dailyReviewCap} 词</strong>
                </div>
                <input
                  type="range"
                  className="mora-range-input"
                  min={20}
                  max={300}
                  step={10}
                  value={dailyReviewCap}
                  onChange={(e) => setStudyPlan({ dailyReviewCap: Number(e.target.value) })}
                  aria-label="每日复习上限"
                />
              </div>
            </>
          )}

          <div className="mora-setting-row mora-plan-row mora-setting-row--stackable">
            <span className="mora-row-label">选词顺序</span>
            <div className="mora-seg-control mora-seg-control--wrap">
              {WORD_ORDERS.map((ord) => (
                <button
                  key={ord}
                  type="button"
                  className={wordOrder === ord ? 'is-active' : ''}
                  onClick={() => setStudyPlan({ wordOrder: ord })}
                >
                  {ORDER_LABELS[ord]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
