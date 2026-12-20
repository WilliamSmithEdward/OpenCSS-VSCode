/**
 * External CSS tool output parsers (Stylelint JSON reporter) and safe CLI argument splitting.
 */

export interface ExternalDiagnostic {
  file: string;
  line: number;      // 1-based
  column: number;    // 1-based
  endLine?: number;
  endColumn?: number;
  severity: 'error' | 'warning';
  rule: string;
  message: string;
}

export function splitCommandArgs(cmd: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: string | undefined;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
      } else if (ch === quote) {
        quote = undefined;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        args.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) args.push(cur);
  return args;
}

/** Parses `stylelint --formatter json` stdout into structured diagnostics. */
export function parseStylelintJson(raw: string): ExternalDiagnostic[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const MAX_STYLELINT_WARNINGS = 5000;
  const out: ExternalDiagnostic[] = [];
  for (const entry of parsed) {
    if (out.length >= MAX_STYLELINT_WARNINGS) break;
    if (!entry || typeof entry !== 'object') continue;
    const source = typeof (entry as { source?: unknown }).source === 'string'
      ? (entry as { source: string }).source
      : '';
    const warnings = (entry as { warnings?: unknown }).warnings;
    if (!Array.isArray(warnings)) continue;
    for (const w of warnings) {
      if (out.length >= MAX_STYLELINT_WARNINGS) break;
      if (!w || typeof w !== 'object') continue;
      const rec = w as Record<string, unknown>;
      out.push({
        file: source,
        line: typeof rec.line === 'number' && rec.line >= 1 ? rec.line : 1,
        column: typeof rec.column === 'number' && rec.column >= 1 ? rec.column : 1,
        endLine: typeof rec.endLine === 'number' ? rec.endLine : undefined,
        endColumn: typeof rec.endColumn === 'number' ? rec.endColumn : undefined,
        severity: rec.severity === 'warning' ? 'warning' : 'error',
        rule: typeof rec.rule === 'string' ? rec.rule : 'stylelint',
        message: typeof rec.text === 'string' ? rec.text : 'Stylelint issue',
      });
    }
  }
  return out;
}

/**
 * Parses `starfall check` CLI output lines of the form:
 * `[rel/path/file.tsx:42] Unknown token "foo". Did you mean "bar"?`
 */
export function parseStarfallCheckOutput(raw: string): ExternalDiagnostic[] {
  const out: ExternalDiagnostic[] = [];
  const MAX_STARFALL_DIAGS = 5000;
  for (const line of raw.split(/\r?\n/)) {
    if (out.length >= MAX_STARFALL_DIAGS) break;
    const m = /^\[([^:\]]+):(\d+)\]\s*(.+)$/.exec(line.trim());
    if (!m) continue;
    const file = m[1].trim();
    if (file === 'template') continue;
    const lineNum = Math.max(1, parseInt(m[2], 10) || 1);
    out.push({
      file,
      line: lineNum,
      column: 1,
      severity: 'warning',
      rule: 'starfall-check',
      message: m[3].trim(),
    });
  }
  return out;
}
