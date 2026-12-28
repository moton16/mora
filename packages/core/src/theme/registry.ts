import { auditThemeContrast, type ThemeContrastAudit } from './contrast.ts';
import { type MoraThemeTokensV1, MoraThemeTokensV1Schema } from './schema.ts';

export type ParseThemeResult =
  | { ok: true; theme: MoraThemeTokensV1; audit: ThemeContrastAudit }
  | { ok: false; errors: string[] };

export function parseThemeJson(rawJson: string): ParseThemeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      errors: [`JSON 语法解析失败: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const result = MoraThemeTokensV1Schema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      errors: result.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
        return `${path}: ${issue.message}`;
      }),
    };
  }

  const audit = auditThemeContrast(result.data);
  return {
    ok: true,
    theme: result.data,
    audit,
  };
}

export function exportThemeJson(theme: MoraThemeTokensV1): string {
  return JSON.stringify(theme, null, 2);
}
