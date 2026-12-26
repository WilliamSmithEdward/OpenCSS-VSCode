/**
 * Conservative semantic diagnostics for CSS / SCSS / Less.
 * Every check obeys "say nothing rather than guess", supports inline ignore comments
 * (`/* opencss-ignore *\/`, `/* opencss-ignore-next-line *\/`, `// opencss-ignore`),
 * and respects per-rule severity overrides (`opencss.diagnostics.severity`).
 */
import type { Declaration, Statement, Stylesheet } from './ast';
import { contrastRatio, parseColor, wcagRating } from './color';
import { closestProperty, KNOWN_PROPERTIES, PROPERTIES, SHORTHAND_LONGHANDS } from './data';
import type { Index } from './index';
import type { Comment } from './lexer';

export type Severity = 'error' | 'warning' | 'info' | 'hint' | 'off';

export type ProblemCode =
  | 'unknown-property'
  | 'duplicate-property'
  | 'empty-ruleset'
  | 'zero-unit'
  | 'shorthand-override'
  | 'deprecated-property'
  | 'unknown-keyframe'
  | 'low-contrast'
  | 'important-usage';

export const DIAGNOSTIC_CODES: readonly ProblemCode[] = [
  'unknown-property',
  'duplicate-property',
  'empty-ruleset',
  'zero-unit',
  'shorthand-override',
  'deprecated-property',
  'unknown-keyframe',
  'low-contrast',
  'important-usage',
] as const;

const DEFAULT_SEVERITY: Readonly<Record<ProblemCode, Severity>> = {
  'unknown-property': 'warning',
  'duplicate-property': 'warning',
  'empty-ruleset': 'hint',
  'zero-unit': 'hint',
  'shorthand-override': 'warning',
  'deprecated-property': 'hint',
  'unknown-keyframe': 'info',
  'low-contrast': 'info',
  'important-usage': 'off',
};

export interface Problem {
  code: ProblemCode;
  severity: Exclude<Severity, 'off'>;
  message: string;
  start: number;
  end: number;
  suggestion?: string;
}

export interface CheckOptions {
  problems?: boolean;
  severityOverrides?: Readonly<Record<string, Severity>>;
}

const DESCRIPTOR_ONLY_AT_RULES = new Set([
  'font-palette-values', 'counter-style', 'font-feature-values',
  'styleset', 'swash', 'ornaments', 'annotation', 'stylistic', 'character-variant',
]);
/** Properties where duplicate declarations are commonly intentional fallbacks. */
const FALLBACK_OK_PROPS = new Set([
  'background', 'background-image', 'background-color', 'color', 'display',
  'height', 'min-height', 'max-height', 'width', 'min-width', 'max-width',
  'font-size', 'src', 'cursor', 'position', 'overflow', 'border-color',
]);

const ZERO_LENGTH_RE = /(?:^|[\s,(])0(?:px|em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|in|pt|pc|dvh|svh|lvh|cqw|cqh)\b/gi;
const ANIMATION_KEYWORDS = new Set([
  'none', 'normal', 'reverse', 'alternate', 'alternate-reverse', 'forwards', 'backwards',
  'both', 'running', 'paused', 'infinite', 'linear', 'ease', 'ease-in', 'ease-out',
  'ease-in-out', 'step-start', 'step-end', 'inherit', 'initial', 'unset', 'revert',
]);

function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

function lineOf(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function buildIgnoreMap(comments: readonly Comment[], starts: number[]): Map<number, Set<string>> {
  const map = new Map<number, Set<string>>();
  for (const c of comments) {
    // Bound scanned slice and avoid overlapping whitespace quantifiers (ReDoS-safe).
    const head = c.text.length > 256 ? c.text.slice(0, 256) : c.text;
    const nextLineMatch = /opencss-ignore-next-line(?:[ \t]+([a-z0-9,-][a-z0-9, \t-]*))?/i.exec(head);
    const sameLineMatch = !nextLineMatch ? /opencss-ignore(?:[ \t]+([a-z0-9,-][a-z0-9, \t-]*))?/i.exec(head) : null;
    const match = nextLineMatch ?? sameLineMatch;
    if (!match) continue;
    const targetLine = lineOf(starts, c.start) + (nextLineMatch ? 1 : 0);
    let set = map.get(targetLine);
    if (!set) {
      set = new Set();
      map.set(targetLine, set);
    }
    if (match[1]) {
      for (const code of match[1].split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        set.add(code);
      }
    } else {
      set.add('*');
    }
  }
  return map;
}

export function checkDoc(
  ast: Stylesheet,
  src: string,
  comments: readonly Comment[],
  index: Index,
  options: CheckOptions = {},
): Problem[] {
  if (options.problems === false) return [];
  const hasIgnoreComments = comments.some((c) => c.text.toLowerCase().includes('opencss-ignore'));
  const starts = hasIgnoreComments ? buildLineStarts(src) : undefined;
  const ignores = starts ? buildIgnoreMap(comments, starts) : undefined;
  const overrides = options.severityOverrides ?? {};
  const hasKeyframes = index.hasKind('keyframes');
  const out: Problem[] = [];

  const emit = (code: ProblemCode, message: string, start: number, end: number, suggestion?: string): void => {
    const sev = overrides[code] ?? DEFAULT_SEVERITY[code];
    if (sev === 'off') return;
    if (ignores && starts) {
      const ln = lineOf(starts, start);
      const ignored = ignores.get(ln);
      if (ignored && (ignored.has('*') || ignored.has(code))) return;
    }
    out.push({ code, severity: sev, message, start, end, suggestion });
  };

  function checkBlock(stmts: readonly Statement[], parentAt?: string, nestedPropPrefix?: string, depth = 0): void {
    if (depth > 128) return;
    const seenProps = new Map<string, Declaration>();
    let fgColor: { decl: Declaration; color: NonNullable<ReturnType<typeof parseColor>> } | undefined;
    let bgColor: { decl: Declaration; color: NonNullable<ReturnType<typeof parseColor>> } | undefined;

    for (const stmt of stmts) {
      if (stmt.kind === 'Rule') {
        if (stmt.body.length === 0) {
          if (ast.dialect !== 'starfall') {
            emit('empty-ruleset', `Empty ruleset '${stmt.selector}'`, stmt.selectorSpan.start, stmt.selectorSpan.end);
          }
        } else {
          checkBlock(stmt.body, parentAt, undefined, depth + 1);
        }
        continue;
      }

      if (stmt.kind === 'AtRule') {
        if (stmt.body) {
          checkBlock(stmt.body, stmt.name, undefined, depth + 1);
        }
        continue;
      }

      // Declaration
      const rawProp = stmt.property;
      const prop = nestedPropPrefix ? `${nestedPropPrefix}-${rawProp.toLowerCase()}` : rawProp.toLowerCase();

      // Skip custom properties, SCSS $vars, Less @vars, interpolated properties, vendor prefixes,
      // legacy IE *prop/_prop hacks, and selector-like tokens (`&`)
      const isCustom = rawProp.startsWith('--');
      const isPreprocVar = rawProp.startsWith('$') || rawProp.startsWith('@');
      const hasInterp = rawProp.includes('#{') || rawProp.includes('@{');
      const isVendor = prop.startsWith('-') && !isCustom;
      const isLegacyHack = rawProp.startsWith('_') || rawProp.startsWith('*') || rawProp.startsWith('&');

      if (stmt.nestedBody) {
        checkBlock(stmt.nestedBody, parentAt, prop, depth + 1);
        continue;
      }

      if (!isCustom && !isPreprocVar && !hasInterp && !isVendor && !isLegacyHack && !(parentAt && (DESCRIPTOR_ONLY_AT_RULES.has(parentAt) || (ast.dialect === 'starfall' && parentAt === 'theme')))) {
        if (!KNOWN_PROPERTIES.has(prop)) {
          const suggestion = closestProperty(prop);
          const hint = suggestion ? ` Did you mean '${suggestion}'?` : '';
          emit('unknown-property', `Unknown CSS property '${rawProp}'.${hint}`, stmt.propertySpan.start, stmt.propertySpan.end, suggestion);
        } else {
          const info = PROPERTIES.get(prop);
          if (info?.deprecated) {
            emit('deprecated-property', `Property '${rawProp}' is deprecated. ${info.description}`, stmt.propertySpan.start, stmt.propertySpan.end);
          }
        }
      }

      // Duplicate property check (skip intentional fallback properties & variables)
      if (!isPreprocVar && !hasInterp && !FALLBACK_OK_PROPS.has(prop)) {
        const prev = seenProps.get(prop);
        if (prev) {
          emit('duplicate-property', `Duplicate property '${rawProp}' in the same rule`, stmt.propertySpan.start, stmt.propertySpan.end);
        }
      }

      // Shorthand overriding earlier longhand in the same rule
      if (!isCustom && !isPreprocVar && Object.hasOwn(SHORTHAND_LONGHANDS, prop)) {
        const longhands = SHORTHAND_LONGHANDS[prop];
        for (const lh of longhands) {
          if (seenProps.has(lh)) {
            emit(
              'shorthand-override',
              `Shorthand '${rawProp}' overrides earlier '${lh}' in the same rule`,
              stmt.propertySpan.start,
              stmt.propertySpan.end,
            );
            break;
          }
        }
      }

      seenProps.set(prop, stmt);

      // Redundant unit on zero (skip custom properties, @property, calc/min/max/clamp, and Starfall pipe expressions)
      if (!isCustom && !isPreprocVar && parentAt !== 'property' && stmt.value && !/\b(?:calc|min|max|clamp)\(/i.test(stmt.value) && !(ast.dialect === 'starfall' && stmt.value.includes('|'))) {
        ZERO_LENGTH_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = ZERO_LENGTH_RE.exec(stmt.value)) !== null) {
          const lead = m[0].startsWith('0') ? 0 : 1;
          const start = stmt.valueSpan.start + m.index + lead;
          const end = stmt.valueSpan.start + m.index + m[0].length;
          emit('zero-unit', `Redundant unit on zero value '${m[0].slice(lead)}' (use '0')`, start, end, '0');
        }
      }

      // !important usage (off by default unless user enables it)
      if (stmt.important && stmt.importantSpan) {
        emit('important-usage', 'Avoid !important where cascade layers or specificity can be used', stmt.importantSpan.start, stmt.importantSpan.end);
      }

      // Conservative unknown @keyframes check (only when workspace has at least one @keyframes)
      if ((prop === 'animation-name' || prop === 'animation') && hasKeyframes && stmt.value && !stmt.value.includes('var(') && !stmt.value.includes('$') && !stmt.value.includes('@')) {
        if (prop === 'animation-name') {
          for (const part of stmt.value.split(',')) {
            const name = part.trim();
            if (!name || ANIMATION_KEYWORDS.has(name.toLowerCase())) continue;
            if (index.find('keyframes', name).length === 0) {
              const idx = stmt.value.indexOf(name);
              const start = stmt.valueSpan.start + Math.max(0, idx);
              emit('unknown-keyframe', `No @keyframes '${name}' found in workspace`, start, start + name.length);
            }
          }
        }
      }

      // Collect static or var()-resolved foreground/background color pair for WCAG contrast check
      if ((prop === 'color' || prop === 'background-color') && stmt.value) {
        let parsed = parseColor(stmt.value);
        if (!parsed) {
          const vm = /^var\(\s*(--[a-zA-Z0-9_-]+)/.exec(stmt.value.trim());
          if (vm) {
            const res = index.resolveCustomProperty(vm[1]);
            if (res.resolvedValue) parsed = parseColor(res.resolvedValue);
          }
        }
        if (parsed) {
          if (prop === 'color' && parsed.a > 0.01) fgColor = { decl: stmt, color: parsed };
          else if (prop === 'background-color' && parsed.a >= 0.99) bgColor = { decl: stmt, color: parsed };
        }
      }
    }

    if (fgColor && bgColor) {
      const ratio = contrastRatio(fgColor.color, bgColor.color);
      if (ratio < 4.5) {
        const rating = wcagRating(ratio);
        emit(
          'low-contrast',
          `Low WCAG 2.1 contrast ratio ${ratio.toFixed(2)}:1 (${rating}) between 'color' and 'background-color' (AA requires 4.5:1)`,
          fgColor.decl.valueSpan.start,
          fgColor.decl.valueSpan.end,
        );
      }
    }
  }

  checkBlock(ast.body);
  return out;
}
