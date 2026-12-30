import { describe, expect, it } from 'vitest';
import { type PdfWordListLayout, renderWordListPdfHtml } from './index.ts';

describe('@mora/core/export PDF word list HTML templates', () => {
  const sampleEntries = [
    {
      word: 'deposit',
      phonetic: '/dɪˈpɒzɪt/',
      pos: 'n.',
      meaning: '押金；沉积物',
      exampleEn: 'Rivers deposit silt along the valley.',
      exampleZh: '河流在山谷间沉积淤泥。',
      freqStars: 4 as const,
      entryType: 'word' as const,
      note: '易与 deport 混淆',
    },
    {
      word: 'break down',
      phonetic: '/breɪk daʊn/',
      meaning: '出故障；分解',
      entryType: 'phrase' as const,
      freqStars: 5 as const,
    },
  ];

  it('renders all 4 A4 print layouts with phrase badge and frequency dots', () => {
    const layouts: PdfWordListLayout[] = ['bilingual', 'en-only', 'zh-only', 'two-column'];
    for (const layout of layouts) {
      const html = renderWordListPdfHtml(sampleEntries, {
        title: '考研核心词单',
        layout,
        showNotes: true,
        generatedDate: '2026-12-30',
      });
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('size: A4 portrait');
      expect(html).toContain(`layout-${layout}`);
      expect(html).toContain('badge-phrase');
      expect(html).toContain('freq-dot is-on');

      if (layout === 'en-only') {
        expect(html).toContain('deposit');
        expect(html).not.toContain('押金；沉积物');
      } else if (layout === 'zh-only') {
        expect(html).toContain('押金；沉积物');
        expect(html).not.toContain('>deposit<');
      } else {
        expect(html).toContain('deposit');
        expect(html).toContain('押金；沉积物');
      }
    }
  });

  it('escapes all HTML special characters to prevent injection', () => {
    const html = renderWordListPdfHtml(
      [
        {
          word: '<script>alert(1)</script>',
          meaning: '测试 & "引号" \'单引\'',
          note: '<img src=x onerror=alert(2)>',
        },
      ],
      {
        title: '<b>XSS Title</b>',
        subtitle: '<script>bad()</script>',
        layout: 'bilingual',
        showNotes: true,
      },
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&amp; &quot;引号&quot; &#39;单引&#39;');
    expect(html).toContain('&lt;b&gt;XSS Title&lt;/b&gt;');
  });
});
