import type { FreqStars, WordEntryType } from '../domain/entry.ts';

export type PdfWordListLayout = 'bilingual' | 'en-only' | 'zh-only' | 'two-column';

export interface PdfWordListEntry {
  word: string;
  phonetic?: string;
  meaning: string;
  exampleEn?: string;
  exampleZh?: string;
  entryType?: WordEntryType;
  freqStars?: FreqStars;
  pos?: string;
  note?: string;
}

export interface PdfWordListOptions {
  title: string;
  subtitle?: string;
  layout: PdfWordListLayout;
  showPhonetic?: boolean;
  showExamples?: boolean;
  showStars?: boolean;
  showNotes?: boolean;
  footerText?: string;
  generatedDate?: string;
}

const LAYOUT_LABELS: Readonly<Record<PdfWordListLayout, string>> = {
  bilingual: '中英对照',
  'en-only': '仅英文自测',
  'zh-only': '仅中文默写',
  'two-column': '紧凑双栏',
};

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderStarsMeter(stars?: FreqStars): string {
  if (!stars) return '';
  const clamped = Math.max(1, Math.min(5, Math.round(stars)));
  let dots = '';
  for (let i = 1; i <= 5; i++) {
    dots += `<span class="freq-dot${i <= clamped ? ' is-on' : ''}"></span>`;
  }
  return `<span class="freq-meter" aria-label="频度 ${clamped} / 5">${dots}</span>`;
}

function renderEntryHtml(
  entry: PdfWordListEntry,
  index: number,
  options: Required<
    Pick<PdfWordListOptions, 'layout' | 'showPhonetic' | 'showExamples' | 'showStars' | 'showNotes'>
  >,
): string {
  const num = `<span class="idx">${index + 1}.</span>`;
  const word = escapeHtml(entry.word);
  const meaning = escapeHtml(entry.meaning);
  const phonetic =
    options.showPhonetic && entry.phonetic
      ? `<span class="phonetic">${escapeHtml(entry.phonetic)}</span>`
      : '';
  const pos = entry.pos ? `<span class="pos">${escapeHtml(entry.pos)}</span>` : '';
  const phraseBadge = entry.entryType === 'phrase' ? '<span class="badge-phrase">短语</span>' : '';
  const stars = options.showStars ? renderStarsMeter(entry.freqStars) : '';

  const exampleHtml =
    options.showExamples && (entry.exampleEn || entry.exampleZh) && options.layout !== 'zh-only'
      ? `<div class="example">
          ${entry.exampleEn ? `<div class="ex-en">${escapeHtml(entry.exampleEn)}</div>` : ''}
          ${options.layout !== 'en-only' && entry.exampleZh ? `<div class="ex-zh">${escapeHtml(entry.exampleZh)}</div>` : ''}
        </div>`
      : '';

  const noteHtml =
    options.showNotes && entry.note && options.layout !== 'en-only' && options.layout !== 'zh-only'
      ? `<div class="note">笔记：${escapeHtml(entry.note)}</div>`
      : '';

  if (options.layout === 'en-only') {
    return `<article class="entry entry-self-test">
      <div class="entry-head">
        ${num}
        <span class="word">${word}</span>
        ${phraseBadge}
        ${phonetic}
        ${stars}
      </div>
      <div class="write-line" aria-hidden="true"></div>
      ${exampleHtml}
    </article>`;
  }

  if (options.layout === 'zh-only') {
    return `<article class="entry entry-self-test">
      <div class="entry-head entry-zh-head">
        ${num}
        ${phraseBadge}
        ${pos}
        <span class="meaning">${meaning}</span>
        ${stars}
      </div>
      <div class="write-line" aria-hidden="true"></div>
    </article>`;
  }

  return `<article class="entry">
    <div class="entry-head">
      ${num}
      <span class="word">${word}</span>
      ${phraseBadge}
      ${phonetic}
      ${stars}
    </div>
    <div class="entry-meaning">${pos}${meaning}</div>
    ${exampleHtml}
    ${noteHtml}
  </article>`;
}

/**
 * Renders a standalone, print-ready A4 HTML document for exporting word lists to PDF
 * across desktop (WebView print) and mobile (`expo-print`) with zero external dependencies.
 */
export function renderWordListPdfHtml(
  entries: readonly PdfWordListEntry[],
  options: PdfWordListOptions,
): string {
  const showPhonetic = options.showPhonetic ?? true;
  const showExamples = options.showExamples ?? options.layout === 'bilingual';
  const showStars = options.showStars ?? true;
  const showNotes = options.showNotes ?? false;
  const layout = options.layout;
  const title = escapeHtml(options.title);
  const subtitle = options.subtitle ? escapeHtml(options.subtitle) : '';
  const footerText = escapeHtml(options.footerText ?? 'Mora（词拍）离线词单');
  const dateLabel = escapeHtml(options.generatedDate ?? new Date().toISOString().slice(0, 10));
  const layoutLabel = LAYOUT_LABELS[layout];

  const bodyItems =
    entries.length > 0
      ? entries
          .map((entry, idx) =>
            renderEntryHtml(entry, idx, {
              layout,
              showPhonetic,
              showExamples,
              showStars,
              showNotes,
            }),
          )
          .join('\n')
      : '<p class="empty">当前词单暂无可导出的词条。</p>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 14mm 14mm 16mm 14mm;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #1c1d1f;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 10pt;
      line-height: 1.5;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      max-width: 182mm;
      margin: 0 auto;
      padding: 4mm 0 8mm;
    }
    .doc-header {
      border-bottom: 1.5pt solid #1c1d1f;
      padding-bottom: 3.5mm;
      margin-bottom: 5mm;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12pt;
    }
    .doc-title {
      margin: 0;
      font-size: 16pt;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .doc-subtitle {
      margin: 2pt 0 0;
      font-size: 9pt;
      color: #52555a;
    }
    .doc-meta {
      text-align: right;
      font-size: 8.5pt;
      color: #52555a;
      white-space: nowrap;
    }
    .entries.layout-two-column {
      column-count: 2;
      column-gap: 9mm;
      column-rule: 0.5pt solid #dcdfe4;
    }
    .entry {
      break-inside: avoid;
      page-break-inside: avoid;
      padding: 2.6mm 0 2.8mm;
      border-bottom: 0.5pt solid #e5e7eb;
    }
    .layout-two-column .entry {
      padding: 2mm 0 2.2mm;
      font-size: 9pt;
    }
    .entry-head {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 4pt;
    }
    .idx {
      font-size: 8.5pt;
      color: #6b7078;
      min-width: 16pt;
      font-variant-numeric: tabular-nums;
    }
    .word {
      font-size: 11.5pt;
      font-weight: 700;
      color: #111315;
    }
    .layout-two-column .word {
      font-size: 10pt;
    }
    .phonetic {
      font-size: 8.8pt;
      color: #52555a;
      font-family: "Lucida Sans Unicode", "Segoe UI", sans-serif;
    }
    .badge-phrase {
      display: inline-block;
      padding: 0.5pt 4pt;
      border: 0.6pt solid #6b7078;
      border-radius: 3pt;
      font-size: 7.5pt;
      color: #3a3d42;
      line-height: 1.3;
    }
    .pos {
      display: inline-block;
      margin-right: 4pt;
      font-size: 8.5pt;
      font-weight: 600;
      color: #3a3d42;
    }
    .freq-meter {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 2pt;
    }
    .freq-dot {
      display: inline-block;
      width: 4pt;
      height: 4pt;
      border-radius: 50%;
      background: #d8dce2;
    }
    .freq-dot.is-on {
      background: #2f5d50;
    }
    .entry-meaning {
      margin-top: 1.5pt;
      padding-left: 20pt;
      color: #27292e;
    }
    .entry-zh-head .meaning {
      font-size: 10.2pt;
      color: #1c1d1f;
    }
    .write-line {
      margin-top: 5.5mm;
      margin-left: 20pt;
      border-bottom: 0.6pt dashed #8c929c;
      height: 1pt;
    }
    .example {
      margin-top: 1.8pt;
      padding-left: 20pt;
      font-size: 8.7pt;
      color: #46494f;
    }
    .ex-zh {
      color: #62676f;
    }
    .note {
      margin-top: 1.5pt;
      padding-left: 20pt;
      font-size: 8.4pt;
      color: #2f5d50;
    }
    .empty {
      padding: 16mm 0;
      text-align: center;
      color: #6b7078;
    }
    .doc-footer {
      margin-top: 6mm;
      padding-top: 2.5mm;
      border-top: 0.5pt solid #dcdfe4;
      display: flex;
      justify-content: space-between;
      font-size: 8pt;
      color: #6b7078;
    }
    @media print {
      .sheet {
        max-width: none;
        padding: 0;
      }
      .doc-footer {
        position: fixed;
        bottom: 0;
        left: 0;
        right: 0;
        margin-top: 0;
      }
    }
  </style>
</head>
<body>
  <main class="sheet">
    <header class="doc-header">
      <div>
        <h1 class="doc-title">${title}</h1>
        ${subtitle ? `<p class="doc-subtitle">${subtitle}</p>` : ''}
      </div>
      <div class="doc-meta">
        <div>${layoutLabel} · 共 ${entries.length} 词</div>
        <div>${dateLabel}</div>
      </div>
    </header>
    <section class="entries layout-${layout}">
      ${bodyItems}
    </section>
    <footer class="doc-footer">
      <span>${footerText}</span>
      <span>${layoutLabel}</span>
    </footer>
  </main>
</body>
</html>`;
}
