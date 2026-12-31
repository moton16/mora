import { parseGitHubReleaseUpdate, type UpdateCheckResult } from '@mora/core/catalog';
import { type PdfWordListLayout, renderWordListPdfHtml } from '@mora/core/export';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  KeyRound,
  Play,
  Printer,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MORA_TUTOR_SKILL_MD } from '../data/moraTutorSkill.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { loadWordbookItemIds } from '../platform/desktopRepo.ts';
import {
  describeTauriError,
  isTauriRuntime,
  type TauriAppVersion,
  type TauriLocalDictInfo,
  type TauriMcpStatus,
  type TauriStorageUsage,
  tauriBackupUserDb,
  tauriCheckForUpdates,
  tauriClearTtsCache,
  tauriExportSkillFile,
  tauriGetAppVersion,
  tauriGetMcpStatus,
  tauriGetOrCreateMcpToken,
  tauriGetStorageUsage,
  tauriImportLocalDict,
  tauriListLocalDicts,
  tauriOpenDataDir,
  tauriOpenExternalUrl,
  tauriPickFolder,
  tauriPickOpenFile,
  tauriPickSaveFile,
  tauriRemoveLocalDict,
  tauriResetMcpToken,
  tauriRestoreUserDb,
  tauriSaveTextFile,
  tauriStartLocalMcpHttp,
  tauriStopLocalMcpHttp,
} from '../platform/tauriBridge.ts';

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatTime(ms: number | null): string {
  if (!ms) return '暂无';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// 1. About, Backup/Restore, Storage, Updates & Free PDF Export
// ---------------------------------------------------------------------------
const PDF_LAYOUT_OPTIONS: readonly { id: PdfWordListLayout; label: string }[] = [
  { id: 'bilingual', label: '中英对照' },
  { id: 'en-only', label: '仅英文自测' },
  { id: 'zh-only', label: '仅中文默写' },
  { id: 'two-column', label: '紧凑双栏' },
] as const;

export function AboutMaintenanceSubPage({ onBack }: { onBack: () => void }) {
  const study = useMoraStudyStore();
  const [appVer, setAppVer] = useState<TauriAppVersion | null>(null);
  const [storage, setStorage] = useState<TauriStorageUsage | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateFeedback, setUpdateFeedback] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [maintBusy, setMaintBusy] = useState(false);
  const [maintFeedback, setMaintFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const [pdfLayout, setPdfLayout] = useState<PdfWordListLayout>('bilingual');
  const [pdfScope, setPdfScope] = useState<'active-book' | 'starred' | 'learned'>('active-book');
  const [pdfPreviewHtml, setPdfPreviewHtml] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const loadInfo = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [ver, usage] = await Promise.all([
      tauriGetAppVersion().catch(() => null),
      tauriGetStorageUsage().catch(() => null),
    ]);
    if (ver) setAppVer(ver);
    if (usage) setStorage(usage);
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateFeedback(null);
    setUpdateResult(null);
    try {
      const current = appVer?.version ?? '0.1.0-alpha.4';
      if (!isTauriRuntime()) {
        setUpdateFeedback({ kind: 'ok', text: `当前为网页预览模式（版本 ${current}）` });
        return;
      }
      const raw = await tauriCheckForUpdates();
      const parsed = parseGitHubReleaseUpdate(raw, current);
      if (!parsed) {
        setUpdateFeedback({ kind: 'ok', text: `当前已是最新版本（${current}）` });
        return;
      }
      setUpdateResult(parsed);
      setUpdateFeedback({
        kind: 'ok',
        text: parsed.hasUpdate
          ? `发现新版本 ${parsed.latestVersion}（当前 ${current}）`
          : `当前已是最新版本（${current}）`,
      });
    } catch (err) {
      setUpdateFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleBackup = async () => {
    if (!isTauriRuntime()) {
      setMaintFeedback({ kind: 'error', text: '请在桌面端执行离线备份' });
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = await tauriPickSaveFile(`mora-backup-${stamp}.db`, [
      { name: 'SQLite 数据库备份', extensions: ['db', 'sqlite'] },
    ]);
    if (!dest) return;
    setMaintBusy(true);
    setMaintFeedback(null);
    try {
      const res = await tauriBackupUserDb(dest);
      setMaintFeedback({
        kind: 'ok',
        text: `备份成功：${res.cardCount} 张词卡、${res.reviewLogCount} 条复习记录（${formatSize(res.fileSizeBytes)}）`,
      });
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setMaintBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!isTauriRuntime()) {
      setMaintFeedback({ kind: 'error', text: '请在桌面端执行恢复' });
      return;
    }
    const src = await tauriPickOpenFile([
      { name: 'SQLite 数据库备份', extensions: ['db', 'sqlite'] },
    ]);
    if (!src) return;
    setMaintBusy(true);
    setMaintFeedback(null);
    try {
      const res = await tauriRestoreUserDb(src);
      await study.reloadOfflineAssets('已从备份恢复学习数据');
      await loadInfo();
      setMaintFeedback({
        kind: 'ok',
        text: `已恢复 ${res.cardCount} 张词卡，原库已自动备份至 ${res.backupPath}`,
      });
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setMaintBusy(false);
    }
  };

  const handleClearTtsCache = async () => {
    if (!isTauriRuntime()) return;
    setMaintBusy(true);
    try {
      const res = await tauriClearTtsCache();
      await loadInfo();
      setMaintFeedback({
        kind: 'ok',
        text: `已清理 ${res.deletedFiles} 个缓存文件，释放 ${formatSize(res.freedBytes)}`,
      });
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setMaintBusy(false);
    }
  };

  const handleSwitchDataDir = async () => {
    const picked = await tauriPickFolder();
    if (!picked) return;
    setMaintBusy(true);
    setMaintFeedback(null);
    try {
      await study.changeDataDir(picked);
      await loadInfo();
      setMaintFeedback({ kind: 'ok', text: `已切换数据目录至 ${picked}` });
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setMaintBusy(false);
    }
  };

  const buildPdfHtml = async (): Promise<string> => {
    let ids: string[] = [];
    if (pdfScope === 'starred') {
      ids = Object.values(study.cardsById)
        .filter((c) => c.is_starred === 1)
        .map((c) => c.word_id);
    } else if (pdfScope === 'learned') {
      ids = Object.values(study.cardsById)
        .filter((c) => c.state !== 0 || c.reps > 0)
        .slice(0, 400)
        .map((c) => c.word_id);
    } else if (study.runtimeMode === 'tauri-db' && study.userDb && study.activeBookId) {
      ids = await loadWordbookItemIds(study.wordsDb, study.userDb, study.activeBookId, 400);
    } else {
      ids = study.words.map((w) => w.id);
    }
    const hydrated = await study.hydrateWordIds(ids.slice(0, 400));
    const entries = hydrated.map((w) => ({
      word: w.word,
      phonetic: w.phoneticUs || w.phoneticUk,
      meaning: w.defs.map((d) => `${d.pos} ${d.zh}`).join('；'),
      exampleEn: w.exampleEn,
      exampleZh: w.exampleZh,
      entryType: w.entryType,
      freqStars: w.freqStars ?? undefined,
      pos: w.primaryPos,
      note: study.notesById[w.id] || undefined,
    }));
    const bookName = study.wordbooks.find((b) => b.id === study.activeBookId)?.name ?? 'Mora 词单';
    return renderWordListPdfHtml(entries, {
      title:
        pdfScope === 'starred'
          ? 'Mora 生词本词单'
          : pdfScope === 'learned'
            ? 'Mora 已学词单'
            : `${bookName} 词单`,
      layout: pdfLayout,
      showPhonetic: true,
      showExamples: pdfLayout === 'bilingual',
      showStars: true,
      showNotes: false,
      generatedDate: new Date().toISOString().slice(0, 10),
    });
  };

  const handlePreviewPdf = async () => {
    setPdfBusy(true);
    try {
      const html = await buildPdfHtml();
      setPdfPreviewHtml(html);
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setPdfBusy(false);
    }
  };

  const handleExportHtml = async () => {
    setPdfBusy(true);
    try {
      const html = await buildPdfHtml();
      if (isTauriRuntime()) {
        const dest = await tauriPickSaveFile(`mora-wordlist-${pdfScope}.html`, [
          { name: '可打印 HTML 词单', extensions: ['html'] },
        ]);
        if (!dest) return;
        const saved = await tauriSaveTextFile(dest, html);
        setMaintFeedback({
          kind: 'ok',
          text: `已导出可打印词单至 ${saved.path}（${formatSize(saved.bytes)}），浏览器打开即可打印为 PDF`,
        });
      } else {
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mora-wordlist-${pdfScope}.html`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setMaintFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="mora-page-container">
      <header className="mora-page-header is-subpage">
        <button type="button" className="mora-icon-btn" onClick={onBack} aria-label="返回设置">
          <ArrowLeft size={18} strokeWidth={1.7} />
        </button>
        <h1 className="mora-page-title">关于与数据维护</h1>
      </header>

      <div className="mora-settings-stack">
        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <div>
              <h2 className="mora-tool-section-title">
                {appVer?.productName ?? 'Mora（词拍）'} · v{appVer?.version ?? '0.1.0-alpha.4'}
              </h2>
              <p className="mora-tool-hint">
                {appVer ? `${appVer.platform} / ${appVer.arch}` : '桌面预览环境'} · 离线优先学习软件
              </p>
            </div>
            <button
              type="button"
              className="mora-subtle-btn"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdates()}
            >
              <RefreshCw size={13} strokeWidth={1.7} className={checkingUpdate ? 'is-spin' : ''} />
              <span>{checkingUpdate ? '检查中…' : '检查更新'}</span>
            </button>
          </div>
          {updateFeedback && (
            <div className={`mora-import-feedback is-${updateFeedback.kind}`}>
              <div>{updateFeedback.text}</div>
              {updateResult?.hasUpdate && updateResult.releaseUrl && (
                <button
                  type="button"
                  className="mora-subtle-btn"
                  style={{ marginTop: 8 }}
                  onClick={() => void tauriOpenExternalUrl(updateResult.releaseUrl)}
                >
                  <ExternalLink size={13} strokeWidth={1.7} />
                  <span>前往下载页面</span>
                </button>
              )}
            </div>
          )}
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <div className="mora-sync-status-title-row">
              <HardDrive size={16} strokeWidth={1.7} className="mora-list-icon" />
              <h2 className="mora-tool-section-title">数据目录与存储空间</h2>
            </div>
            <div className="mora-catalog-audio-btns">
              {isTauriRuntime() && (
                <>
                  <button
                    type="button"
                    className="mora-subtle-btn"
                    onClick={() => void tauriOpenDataDir().catch(() => undefined)}
                  >
                    <FolderOpen size={13} strokeWidth={1.7} />
                    <span>打开目录</span>
                  </button>
                  <button
                    type="button"
                    className="mora-subtle-btn"
                    disabled={maintBusy}
                    onClick={() => void handleSwitchDataDir()}
                  >
                    <span>切换目录</span>
                  </button>
                </>
              )}
            </div>
          </div>
          <p className="mora-tool-hint">当前目录：{study.dataDirPath ?? '未绑定本地目录'}</p>
          {storage && (
            <div className="mora-audit-grid">
              <div className="mora-audit-item">
                <span>内置词典</span>
                <strong>{formatSize(storage.wordsDbBytes)}</strong>
              </div>
              <div className="mora-audit-item">
                <span>学习记录库</span>
                <strong>{formatSize(storage.userDbBytes + storage.userDbWalBytes)}</strong>
              </div>
              <div className="mora-audit-item">
                <span>离线语音包</span>
                <strong>{formatSize(storage.audioPacksTotalBytes)}</strong>
              </div>
              <div className="mora-audit-item">
                <span>扩展词典</span>
                <strong>{formatSize(storage.dictsTotalBytes)}</strong>
              </div>
              <div className="mora-audit-item">
                <span>语音缓存（{storage.ttsCacheFiles}）</span>
                <strong>{formatSize(storage.ttsCacheBytes)}</strong>
              </div>
              <div className="mora-audit-item">
                <span>磁盘可用</span>
                <strong>
                  {storage.freeBytes !== null ? formatSize(storage.freeBytes) : '未知'}
                </strong>
              </div>
            </div>
          )}
          <div className="mora-sync-actions">
            <button
              type="button"
              className="mora-subtle-btn"
              disabled={maintBusy || !isTauriRuntime()}
              onClick={() => void handleClearTtsCache()}
            >
              <Trash2 size={13} strokeWidth={1.7} />
              <span>清理语音缓存</span>
            </button>
          </div>
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">离线备份与恢复</h2>
            <span className="mora-list-meta">仅包含个人进度与笔记</span>
          </div>
          <p className="mora-tool-hint">
            恢复前会自动把当前记录另存一份备份，确保不会误覆盖已有进度。
          </p>
          <div className="mora-sync-actions">
            <button
              type="button"
              className="mora-primary-btn"
              disabled={maintBusy}
              onClick={() => void handleBackup()}
            >
              <Download size={14} strokeWidth={1.7} />
              <span>备份学习数据</span>
            </button>
            <button
              type="button"
              className="mora-subtle-btn"
              disabled={maintBusy}
              onClick={() => void handleRestore()}
            >
              <RotateCcw size={14} strokeWidth={1.7} />
              <span>从备份恢复</span>
            </button>
          </div>
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">免费导出 PDF 词单</h2>
            <span className="mora-list-meta">A4 排版 · 可离线打印</span>
          </div>
          <div className="mora-setting-row mora-setting-row--stackable">
            <span className="mora-row-label">导出范围</span>
            <div className="mora-seg-control mora-seg-control--wrap">
              {(
                [
                  { id: 'active-book', label: '当前词书' },
                  { id: 'starred', label: '生词本' },
                  { id: 'learned', label: '已学词' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={pdfScope === s.id ? 'is-active' : ''}
                  onClick={() => setPdfScope(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mora-setting-row mora-setting-row--stackable">
            <span className="mora-row-label">排版样式</span>
            <div className="mora-seg-control mora-seg-control--wrap">
              {PDF_LAYOUT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={pdfLayout === opt.id ? 'is-active' : ''}
                  onClick={() => setPdfLayout(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mora-sync-actions">
            <button
              type="button"
              className="mora-subtle-btn"
              disabled={pdfBusy}
              onClick={() => void handlePreviewPdf()}
            >
              <Printer size={14} strokeWidth={1.7} />
              <span>预览并打印 PDF</span>
            </button>
            <button
              type="button"
              className="mora-primary-btn"
              disabled={pdfBusy}
              onClick={() => void handleExportHtml()}
            >
              <Download size={14} strokeWidth={1.7} />
              <span>导出 .html 词单</span>
            </button>
          </div>
        </section>

        {maintFeedback && (
          <p
            className={`mora-status-feedback ${maintFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
          >
            {maintFeedback.text}
          </p>
        )}
      </div>

      {pdfPreviewHtml && (
        <div className="mora-modal-backdrop">
          <button
            type="button"
            className="mora-modal-scrim"
            onClick={() => setPdfPreviewHtml(null)}
            aria-label="关闭预览"
          />
          <div
            className="mora-modal-card mora-pdf-preview-modal"
            role="dialog"
            aria-modal="true"
            aria-label="PDF 词单预览"
          >
            <div className="mora-modal-header">
              <strong>词单打印预览</strong>
              <div className="mora-catalog-audio-btns">
                <button
                  type="button"
                  className="mora-primary-btn"
                  onClick={() => {
                    const frame = document.getElementById(
                      'mora-pdf-iframe',
                    ) as HTMLIFrameElement | null;
                    frame?.contentWindow?.print();
                  }}
                >
                  <Printer size={13} strokeWidth={1.7} />
                  <span>打印 / 存为 PDF</span>
                </button>
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => setPdfPreviewHtml(null)}
                >
                  关闭
                </button>
              </div>
            </div>
            <iframe
              id="mora-pdf-iframe"
              title="PDF 词单预览"
              srcDoc={pdfPreviewHtml}
              className="mora-pdf-iframe"
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. AI 助手与开放接口（MCP） — explicitly technical secondary settings page
// ---------------------------------------------------------------------------
type McpClientId = 'claude' | 'cursor' | 'antigravity' | 'openclaw' | 'generic';

const MCP_CLIENTS: readonly { id: McpClientId; label: string }[] = [
  { id: 'claude', label: 'Claude Desktop' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'openclaw', label: 'OpenClaw' },
  { id: 'generic', label: '通用 MCP' },
] as const;

export function McpAssistantSubPage({ onBack }: { onBack: () => void }) {
  const study = useMoraStudyStore();
  const [status, setStatus] = useState<TauriMcpStatus | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [portInput, setPortInput] = useState('38417');
  const [clientTab, setClientTab] = useState<McpClientId>('claude');
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const st = await tauriGetMcpStatus().catch(() => null);
    if (st) {
      setStatus(st);
      if (st.httpPort) setPortInput(String(st.httpPort));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const dataDir = status?.dataDir ?? study.dataDirPath ?? 'D:\\MoraData';
  const serverPath = status?.discoveredServer?.path ?? '<mora-mcp-script-or-exe>';
  const isExe = status?.discoveredServer?.kind === 'exe';

  const configSnippet = useMemo(() => {
    if (status?.httpRunning && status.httpUrl) {
      return JSON.stringify(
        {
          mcpServers: {
            mora: {
              url: status.httpUrl,
              headers: {
                Authorization: `Bearer ${token ?? '<YOUR_MCP_TOKEN>'}`,
              },
            },
          },
        },
        null,
        2,
      );
    }
    const baseEntry = isExe
      ? { command: serverPath, args: ['--stdio', '--data-dir', dataDir] }
      : { command: 'node', args: [serverPath, '--stdio', '--data-dir', dataDir] };

    if (clientTab === 'openclaw') {
      return JSON.stringify({ servers: { mora: { transport: 'stdio', ...baseEntry } } }, null, 2);
    }
    return JSON.stringify({ mcpServers: { mora: baseEntry } }, null, 2);
  }, [status, token, isExe, serverPath, dataDir, clientTab]);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setFeedback({ kind: 'error', text: '复制失败，请手动选中复制。' });
    }
  };

  const handleRevealToken = async () => {
    if (!isTauriRuntime()) return;
    try {
      const res = await tauriGetOrCreateMcpToken();
      setToken(res.token);
      setShowToken(true);
      await refresh();
    } catch (err) {
      setFeedback({ kind: 'error', text: describeTauriError(err) });
    }
  };

  const handleResetToken = async () => {
    if (!isTauriRuntime()) return;
    setBusy(true);
    try {
      const res = await tauriResetMcpToken();
      setToken(res.token);
      setShowToken(true);
      setFeedback({
        kind: 'ok',
        text: '已重置 MCP Token（已存入系统凭据库），请更新外部客户端配置。',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHttp = async () => {
    if (!isTauriRuntime()) {
      setFeedback({ kind: 'error', text: '请在桌面端启动本地 HTTP MCP 服务。' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (status?.httpRunning) {
        const next = await tauriStopLocalMcpHttp();
        setStatus(next);
        setFeedback({ kind: 'ok', text: '已停止本地 HTTP MCP 服务。' });
      } else {
        const port = Number(portInput) || 38417;
        const next = await tauriStartLocalMcpHttp(port);
        setStatus(next);
        const tok = await tauriGetOrCreateMcpToken().catch(() => null);
        if (tok) setToken(tok.token);
        setFeedback({
          kind: 'ok',
          text: `已启动本地 HTTP MCP：${next.httpUrl ?? `http://127.0.0.1:${port}/mcp`}`,
        });
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportSkill = async () => {
    try {
      if (isTauriRuntime()) {
        const dest = await tauriPickSaveFile('SKILL.md', [
          { name: 'Markdown Skill', extensions: ['md'] },
        ]);
        if (!dest) return;
        const saved = await tauriExportSkillFile(dest, MORA_TUTOR_SKILL_MD);
        setFeedback({ kind: 'ok', text: `已导出 mora-tutor/SKILL.md 至 ${saved.path}` });
      } else {
        await copyText('skill', MORA_TUTOR_SKILL_MD);
        setFeedback({ kind: 'ok', text: '已复制 SKILL.md 内容到剪贴板。' });
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: describeTauriError(err) });
    }
  };

  return (
    <div className="mora-page-container">
      <header className="mora-page-header is-subpage">
        <button type="button" className="mora-icon-btn" onClick={onBack} aria-label="返回设置">
          <ArrowLeft size={18} strokeWidth={1.7} />
        </button>
        <h1 className="mora-page-title">AI 助手与开放接口（MCP）</h1>
      </header>

      <div className="mora-settings-stack">
        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">本地数据与连接状态</h2>
            <div className="mora-catalog-audio-btns">
              <button type="button" className="mora-subtle-btn" onClick={() => void refresh()}>
                <RefreshCw size={13} strokeWidth={1.7} />
                <span>刷新</span>
              </button>
              {isTauriRuntime() && (
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => void tauriOpenDataDir().catch(() => undefined)}
                >
                  <FolderOpen size={13} strokeWidth={1.7} />
                  <span>打开目录</span>
                </button>
              )}
            </div>
          </div>

          <div className="mora-audit-grid mora-mcp-status-grid">
            <div className="mora-audit-item">
              <span>数据目录</span>
              <strong>{dataDir}</strong>
            </div>
            <div className="mora-audit-item">
              <span>AI 写入记录</span>
              <strong>
                {status ? `${status.auditLogCount} 条` : `${study.auditLogs.length} 条`}
              </strong>
            </div>
            <div className="mora-audit-item">
              <span>最近写入时间</span>
              <strong>{formatTime(status?.lastAuditAtMs ?? null)}</strong>
            </div>
            <div className="mora-audit-item">
              <span>巩固短文</span>
              <strong>
                {status ? `${status.articleCount} 篇` : `${study.articles.length} 篇`}
              </strong>
            </div>
            <div className="mora-audit-item">
              <span>MCP 可执行体</span>
              <strong>
                {status?.discoveredServer
                  ? status.discoveredServer.kind === 'exe'
                    ? '内置 exe 已就绪'
                    : status.discoveredServer.nodeAvailable
                      ? 'Node 单文件已就绪'
                      : '未检测到 Node.js'
                  : '未发现（可手动指定路径）'}
              </strong>
            </div>
            <div className="mora-audit-item">
              <span>HTTP 服务</span>
              <strong>{status?.httpRunning ? `运行中 (${status.httpPort})` : '未启动'}</strong>
            </div>
          </div>
          {status?.httpLastError && (
            <p className="mora-status-feedback is-error">{status.httpLastError}</p>
          )}
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">本地 HTTP MCP 托管（可选）</h2>
            <span className="mora-list-meta mora-nowrap">仅监听 127.0.0.1</span>
          </div>
          <p className="mora-tool-hint">
            Bearer Token 驻留在 Windows 凭据库中，不写入明文配置。关闭 Mora 时托管进程会自动停止。
          </p>
          <div className="mora-inline-form-row mora-mcp-port-row">
            <label className="mora-form-field mora-mcp-port-field">
              <span className="mora-form-label">端口</span>
              <input
                type="number"
                min={1024}
                max={65535}
                className="mora-text-input"
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                disabled={status?.httpRunning}
              />
            </label>
            <button
              type="button"
              className="mora-primary-btn"
              disabled={busy}
              onClick={() => void handleToggleHttp()}
            >
              {status?.httpRunning ? (
                <Square size={13} strokeWidth={1.8} />
              ) : (
                <Play size={13} strokeWidth={1.8} />
              )}
              <span>{status?.httpRunning ? '停止 HTTP 服务' : '启动 HTTP 服务'}</span>
            </button>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">
              <KeyRound size={14} strokeWidth={1.7} className="mora-inline-icon" />
              访问 Token：
              {showToken && token ? token : status?.hasToken ? '••••••••••••••••' : '尚未生成'}
            </span>
            <div className="mora-catalog-audio-btns">
              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => (showToken ? setShowToken(false) : void handleRevealToken())}
              >
                {showToken ? '隐藏' : '查看'}
              </button>
              {token && (
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => void copyText('token', token)}
                >
                  <Copy size={13} strokeWidth={1.7} />
                  <span>{copiedId === 'token' ? '已复制' : '复制'}</span>
                </button>
              )}
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={busy}
                onClick={() => void handleResetToken()}
              >
                重置
              </button>
            </div>
          </div>
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">一键复制客户端配置（JSON）</h2>
            <button
              type="button"
              className="mora-subtle-btn"
              onClick={() => void copyText('cfg', configSnippet)}
            >
              {copiedId === 'cfg' ? (
                <Check size={13} strokeWidth={2} />
              ) : (
                <Copy size={13} strokeWidth={1.7} />
              )}
              <span>{copiedId === 'cfg' ? '已复制' : '复制配置'}</span>
            </button>
          </div>

          <div className="mora-seg-control mora-catalog-source-seg">
            {MCP_CLIENTS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={clientTab === c.id ? 'is-active' : ''}
                onClick={() => setClientTab(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>

          <pre className="mora-article-code">
            <code>{configSnippet}</code>
          </pre>

          <div className="mora-sync-actions">
            <button
              type="button"
              className="mora-primary-btn"
              onClick={() => void handleExportSkill()}
            >
              <Download size={14} strokeWidth={1.7} />
              <span>导出 mora-tutor/SKILL.md</span>
            </button>
          </div>
        </section>

        {feedback && (
          <p className={`mora-status-feedback ${feedback.kind === 'ok' ? 'is-good' : 'is-error'}`}>
            {feedback.text}
          </p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. 本地扩展词典（BYOD）
// ---------------------------------------------------------------------------
const FORMAT_LABELS: Record<TauriLocalDictInfo['format'], string> = {
  mora_json: 'Mora JSON',
  dsl: 'ABBYY DSL',
  stardict: 'StarDict',
  mdx: 'MDict (.mdx)',
};

export function LocalDictsSubPage({ onBack }: { onBack: () => void }) {
  const [dicts, setDicts] = useState<TauriLocalDictInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const loadDicts = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const list = await tauriListLocalDicts().catch(() => []);
    setDicts(list);
  }, []);

  useEffect(() => {
    void loadDicts();
  }, [loadDicts]);

  const handleImport = async () => {
    if (!isTauriRuntime()) {
      setFeedback({ kind: 'error', text: '请在桌面端导入本地扩展词典。' });
      return;
    }
    const picked = await tauriPickOpenFile([
      { name: '本地词典', extensions: ['json', 'dsl', 'ifo', 'mdx'] },
    ]);
    if (!picked) return;
    setBusy(true);
    setFeedback(null);
    try {
      const info = await tauriImportLocalDict(picked);
      await loadDicts();
      setFeedback({
        kind: 'ok',
        text: `已导入「${info.name}」（${FORMAT_LABELS[info.format]}，${info.entryCount.toLocaleString()} 条${info.lookupSupported ? '' : '，当前仅索引元信息'}）`,
      });
    } catch (err) {
      const msg = describeTauriError(err);
      setFeedback({
        kind: 'error',
        text: msg.includes('ENCRYPTED_UNSUPPORTED')
          ? '该词典文件已加密或含 DRM 保护，Mora 仅支持未加密的公开或自备词典文件。'
          : msg,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (id: string, name: string) => {
    setBusy(true);
    try {
      await tauriRemoveLocalDict(id);
      await loadDicts();
      setFeedback({ kind: 'ok', text: `已移除「${name}」` });
    } catch (err) {
      setFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mora-page-container">
      <header className="mora-page-header is-subpage">
        <button type="button" className="mora-icon-btn" onClick={onBack} aria-label="返回设置">
          <ArrowLeft size={18} strokeWidth={1.7} />
        </button>
        <h1 className="mora-page-title">本地扩展词典</h1>
      </header>

      <div className="mora-settings-stack">
        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">导入本地词典（BYOD）</h2>
            <button
              type="button"
              className="mora-primary-btn"
              disabled={busy}
              onClick={() => void handleImport()}
            >
              <Upload size={14} strokeWidth={1.7} />
              <span>{busy ? '导入中…' : '选择词典文件'}</span>
            </button>
          </div>
          <p className="mora-tool-hint">
            支持导入你自行准备的 .mora-dict.json、未加密 StarDict（选 .ifo 文件）、.dsl 及未加密
            .mdx。Mora 不内置任何版权商业词典，也不会绕过加密或 DRM；导入后可在全局查词
            <span className="mora-desktop-only-hint">（Ctrl+K）</span>中联合检索。
          </p>
          {feedback && (
            <p
              className={`mora-status-feedback ${feedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
            >
              {feedback.text}
            </p>
          )}
        </section>

        <section className="mora-surface-card mora-tool-section-card">
          <div className="mora-tool-section-head">
            <h2 className="mora-tool-section-title">已导入词典</h2>
            <span className="mora-list-meta">{dicts.length} 本</span>
          </div>
          {dicts.length === 0 ? (
            <p className="mora-empty-hint">尚未导入任何本地扩展词典。</p>
          ) : (
            <div className="mora-catalog-list">
              {dicts.map((d) => (
                <div key={d.id} className="mora-catalog-item">
                  <div className="mora-catalog-item-head">
                    <div>
                      <div className="mora-catalog-item-title-row">
                        <strong>{d.name}</strong>
                        <span className="mora-entry-badge">{FORMAT_LABELS[d.format]}</span>
                      </div>
                      <p className="mora-catalog-item-desc">
                        {d.entryCount.toLocaleString()} 条 · {formatSize(d.fileSizeBytes)} · 导入于{' '}
                        {formatTime(d.importedAtMs)}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="mora-subtle-btn"
                      disabled={busy}
                      onClick={() => void handleRemove(d.id, d.name)}
                    >
                      <Trash2 size={13} strokeWidth={1.7} />
                      <span>移除</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
