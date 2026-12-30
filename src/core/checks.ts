/**
 * Conservative semantic diagnostics for CSS / SCSS / Less.
 * Every check obeys "say nothing rather than guess", supports inline ignore comments
 * (`/* opencss-ignore *\/`, `/* opencss-ignore-next-line *\/`, `// opencss-ignore`),
 * and respects per-rule severity overrides (`opencss.diagnostics.severity`).
 */
import type { AtRule, Declaration, Rule, Statement, Stylesheet } from './ast';
import { contrastRatio, parseColor, wcagRating } from './color';
import { AT_RULES, closestInSet, closestProperty, KNOWN_PROPERTIES, PROPERTIES, SHORTHAND_LONGHANDS } from './data';
import type { Index } from './index';
import type { Comment } from './lexer';
import { STARFALL_DIRECTIVE_MAP } from './starfall';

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
  | 'important-usage'
  | 'invalid-hex-color'
  | 'ineffective-property'
  | 'unknown-at-rule'
  | 'unknown-pseudo'
  | 'unknown-custom-property'
  | 'unused-symbol'
  | 'unused-custom-property';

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
  'invalid-hex-color',
  'ineffective-property',
  'unknown-at-rule',
  'unknown-pseudo',
  'unknown-custom-property',
  'unused-symbol',
  'unused-custom-property',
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
  'invalid-hex-color': 'warning',
  'ineffective-property': 'hint',
  'unknown-at-rule': 'warning',
  'unknown-pseudo': 'warning',
  'unknown-custom-property': 'hint',
  'unused-symbol': 'hint',
  'unused-custom-property': 'off',
};

export interface Problem {
  code: ProblemCode;
  severity: Exclude<Severity, 'off'>;
  message: string;
  start: number;
  end: number;
  suggestion?: string;
  unnecessary?: boolean;
}

export type UnusedCheckKind = 'keyframes' | 'scss-mixin' | 'scss-function' | 'scss-placeholder' | 'sf-macro' | 'custom-property';

export interface CheckOptions {
  problems?: boolean;
  severityOverrides?: Readonly<Record<string, Severity>>;
  /** True once workspace indexing has finished (gates conservative workspace-wide checks). */
  workspaceIndexed?: boolean;
  /** Optional O(1) workspace reference check (Bloom-filter backed) for dead-code detection. */
  isSymbolUsed?: (kind: UnusedCheckKind, name: string) => boolean;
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
  'ease-in-out', 'step-start', 'step-end', 'inherit', 'initial', 'unset', 'revert', 'revert-layer',
  'auto', 'scroll', 'view',
]);

const KNOWN_AT_RULES = new Set<string>([
  ...AT_RULES.keys(),
  // Additional W3C / CSS at-rules
  'charset', 'namespace', 'page', 'counter-style', 'font-feature-values', 'font-palette-values',
  'position-try', 'view-transition', 'document', 'viewport', 'color-profile', 'nest',
  'top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right',
  'left-top', 'left-middle', 'left-bottom', 'right-top', 'right-middle', 'right-bottom',
  'styleset', 'swash', 'ornaments', 'annotation', 'stylistic', 'character-variant',
  // SCSS / Less / PostCSS / Tailwind
  'use', 'forward', 'mixin', 'include', 'function', 'return', 'extend', 'error', 'warn', 'debug',
  'at-root', 'if', 'else', 'each', 'for', 'while', 'content', 'plugin', 'reference', 'value',
  'tailwind', 'apply', 'config', 'theme', 'utility', 'variant', 'custom-variant', 'source',
  'screen', 'responsive', 'variants', 'custom-media', 'custom-selector', 'define-mixin',
]);

const KNOWN_PSEUDOS = new Set<string>([
  // Standard pseudo-classes
  'hover', 'active', 'focus', 'focus-visible', 'focus-within', 'visited', 'link', 'any-link', 'local-link',
  'target', 'target-within', 'checked', 'indeterminate', 'default', 'disabled', 'enabled', 'read-only', 'read-write',
  'placeholder-shown', 'autofill', 'required', 'optional', 'valid', 'invalid', 'user-valid', 'user-invalid',
  'in-range', 'out-of-range', 'blank', 'root', 'empty', 'scope', 'defined', 'open', 'closed', 'popover-open',
  'modal', 'fullscreen', 'picture-in-picture', 'playing', 'paused', 'seeking', 'buffering', 'stalled', 'muted', 'volume-locked',
  'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type',
  'nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type', 'nth-col', 'nth-last-col',
  'not', 'is', 'where', 'has', 'matches', 'dir', 'lang', 'host', 'host-context', 'state', 'heading',
  'first', 'left', 'right', 'past', 'current', 'future', 'active-view-transition', 'active-view-transition-type',
  // Standard pseudo-elements
  'before', 'after', 'first-line', 'first-letter', 'placeholder', 'selection', 'target-text', 'spelling-error',
  'grammar-error', 'highlight', 'backdrop', 'marker', 'file-selector-button', 'cue', 'cue-region',
  'part', 'slotted', 'details-content', 'picker', 'picker-icon', 'checkmark', 'scroll-button', 'scroll-marker',
  'scroll-marker-group', 'column', 'view-transition', 'view-transition-group', 'view-transition-image-pair',
  'view-transition-old', 'view-transition-new', 'search-text',
  // CSS Modules / Vue / Svelte / PostCSS
  'global', 'local', 'export', 'import', 'deep', 'v-deep', 'v-slotted', 'v-global',
]);

const STATIC_POSITION_NOOP = new Set(['z-index', 'top', 'right', 'bottom', 'left', 'inset', 'inset-inline', 'inset-block', 'inset-inline-start', 'inset-inline-end', 'inset-block-start', 'inset-block-end']);
const INLINE_DISPLAY_NOOP = new Set(['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin-top', 'margin-bottom', 'margin-block', 'margin-block-start', 'margin-block-end']);
const NON_FLEX_GRID_NOOP = new Set(['flex-direction', 'flex-wrap', 'flex-flow', 'justify-content', 'align-items', 'align-content', 'gap', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows']);

const VAR_NO_FALLBACK_RE = /\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;
const HEX_TOKEN_RE = /(?:^|[\s,(/])#([a-zA-Z0-9_-]+)/g;
const PSEUDO_SCAN_RE = /(:{1,2})([a-zA-Z][a-zA-Z0-9_-]*)/g;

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

  const emit = (code: ProblemCode, message: string, start: number, end: number, suggestion?: string, unnecessary?: boolean): void => {
    const sev = overrides[code] ?? DEFAULT_SEVERITY[code];
    if (sev === 'off') return;
    if (ignores && starts) {
      const ln = lineOf(starts, start);
      const ignored = ignores.get(ln);
      if (ignored && (ignored.has('*') || ignored.has(code))) return;
    }
    out.push({ code, severity: sev, message, start, end, suggestion, unnecessary });
  };

  function maskBracketsAndStrings(raw: string): string {
    let masked = '';
    let bracket = 0;
    let inQuote: string | undefined;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inQuote) {
        if (ch === '\\' && i + 1 < raw.length) { masked += '  '; i++; continue; }
        if (ch === inQuote) inQuote = undefined;
        masked += ' ';
        continue;
      }
      if (ch === '"' || ch === "'") { inQuote = ch; masked += ' '; continue; }
      if (ch === '[') { bracket++; masked += ' '; continue; }
      if (ch === ']') { if (bracket > 0) bracket--; masked += ' '; continue; }
      masked += bracket > 0 ? ' ' : ch;
    }
    return masked;
  }

  function checkSelectorPseudos(rule: Rule): void {
    const raw = src.slice(rule.selectorSpan.start, rule.selectorSpan.end);
    if (!raw.includes(':') || raw.length > 8_192) return;
    // Mask [...] attribute selectors and quoted strings so colons inside strings/attrs are skipped
    const masked = maskBracketsAndStrings(raw);
    PSEUDO_SCAN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PSEUDO_SCAN_RE.exec(masked)) !== null) {
      const name = m[2].toLowerCase();
      // Skip vendor-prefixed pseudos (`-webkit-*`, `-moz-*`) and valid known pseudos
      if (name.startsWith('-') || KNOWN_PSEUDOS.has(name)) continue;
      // Skip SCSS/Less/Tailwind utility-like selectors or XML namespaces (e.g. `svg|a`)
      if (m.index > 0 && /[:\\]/.test(masked[m.index - 1])) continue;
      const start = rule.selectorSpan.start + m.index;
      const end = start + m[0].length;
      const suggestion = closestInSet(name, KNOWN_PSEUDOS);
      const hint = suggestion ? ` Did you mean '${m[1]}${suggestion}'?` : '';
      emit('unknown-pseudo', `Unknown CSS pseudo-${m[1] === '::' ? 'element' : 'class'} '${m[0]}'.${hint}`, start, end, suggestion ? `${m[1]}${suggestion}` : undefined);
    }
  }

  function checkAtRuleName(at: AtRule): void {
    const lower = at.name.toLowerCase();
    if (!lower || lower.startsWith('-')) return;
    if (ast.dialect === 'less' && !at.body) return; // Less @var declarations/usages
    if (KNOWN_AT_RULES.has(lower)) return;
    if (ast.dialect === 'starfall' && (STARFALL_DIRECTIVE_MAP.has(lower) || lower === 'blueprint' || lower === 'defaults')) return;
    const pool = ast.dialect === 'starfall'
      ? new Set<string>([...KNOWN_AT_RULES, ...STARFALL_DIRECTIVE_MAP.keys()])
      : KNOWN_AT_RULES;
    const suggestion = closestInSet(lower, pool);
    const hint = suggestion ? ` Did you mean '@${suggestion}'?` : '';
    emit('unknown-at-rule', `Unknown at-rule '@${at.name}'.${hint}`, at.nameSpan.start, at.nameSpan.end, suggestion ? `@${suggestion}` : undefined);
  }

  function extractAnimationKeyframes(value: string): string[] {
    // Strip function calls like cubic-bezier(...) / steps(...) / linear(...)
    const stripped = value.replace(/[a-zA-Z_-][a-zA-Z0-9_-]*\([^)]*\)/g, ' ');
    const names: string[] = [];
    for (const layer of stripped.split(',')) {
      for (const tok of layer.trim().split(/\s+/)) {
        if (!tok) continue;
        // Skip durations/numbers (e.g. `300ms`, `0.5s`, `2`, `-100ms`)
        if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:ms|s)?$/i.test(tok)) continue;
        if (ANIMATION_KEYWORDS.has(tok.toLowerCase())) continue;
        if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(tok)) names.push(tok);
      }
    }
    return names;
  }

  function checkHexColorsInValue(decl: Declaration): void {
    if (!decl.value || !decl.value.includes('#') || decl.value.length > 8_192) return;
    // Strip strings, url(...), and SCSS #{...} interpolations before scanning hex tokens
    const cleaned = decl.value
      .replace(/#\{[^}]*\}/g, (s) => ' '.repeat(s.length))
      .replace(/url\([^)]*\)/gi, (s) => ' '.repeat(s.length))
      .replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, (s) => ' '.repeat(s.length));
    HEX_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HEX_TOKEN_RE.exec(cleaned)) !== null) {
      const hex = m[1];
      const validHex = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex);
      if (validHex) continue;
      const hashOffset = m[0].indexOf('#');
      const start = decl.valueSpan.start + m.index + hashOffset;
      const end = start + 1 + hex.length;
      emit('invalid-hex-color', `Invalid hex color '#${hex}' (expected 3, 4, 6, or 8 hex digits)`, start, end);
    }
  }

  function checkBlock(stmts: readonly Statement[], parentAt?: string, nestedPropPrefix?: string, depth = 0): void {
    if (depth > 128) return;
    const seenProps = new Map<string, Declaration>();
    let fgColor: { decl: Declaration; color: NonNullable<ReturnType<typeof parseColor>> } | undefined;
    let bgColor: { decl: Declaration; color: NonNullable<ReturnType<typeof parseColor>> } | undefined;
    let hasAtHelper = false;

    for (const stmt of stmts) {
      if (stmt.kind === 'Rule') {
        checkSelectorPseudos(stmt);
        if (ast.dialect === 'scss' && options.isSymbolUsed && stmt.selector.includes('%')) {
          const maskedSel = maskBracketsAndStrings(stmt.selector);
          const phRe = /(?:^|[\s,>+~(])(%[a-zA-Z_-][a-zA-Z0-9_-]*)/g;
          let pm: RegExpExecArray | null;
          while ((pm = phRe.exec(maskedSel)) !== null) {
            const phName = pm[1];
            if (!options.isSymbolUsed('scss-placeholder', phName)) {
              const offsetInMatch = pm[0].lastIndexOf('%');
              const start = stmt.selectorSpan.start + pm.index + offsetInMatch;
              emit('unused-symbol', `SCSS placeholder '${phName}' appears unused in the workspace`, start, start + phName.length, undefined, true);
            }
          }
        }
        if (stmt.body.length === 0) {
          if (ast.dialect !== 'starfall') {
            emit('empty-ruleset', `Empty ruleset '${stmt.selector}'`, stmt.selectorSpan.start, stmt.selectorSpan.end, undefined, true);
          }
        } else {
          checkBlock(stmt.body, parentAt, undefined, depth + 1);
        }
        continue;
      }

      if (stmt.kind === 'AtRule') {
        checkAtRuleName(stmt);
        if (stmt.name === 'apply' || stmt.name === 'include' || stmt.name === 'parent' || stmt.name === 'extend') {
          hasAtHelper = true;
        }
        if (options.isSymbolUsed) {
          if (stmt.name === 'keyframes' || stmt.name === '-webkit-keyframes' || stmt.name === '-moz-keyframes') {
            const kfName = stmt.prelude.replace(/^['"]|['"]$/g, '').trim();
            if (kfName && !options.isSymbolUsed('keyframes', kfName)) {
              emit('unused-symbol', `@keyframes '${kfName}' appears unused in the workspace`, stmt.preludeSpan.start, stmt.preludeSpan.end, undefined, true);
            }
          } else if (stmt.name === 'mixin' || stmt.name === 'function' || (ast.dialect === 'starfall' && stmt.name === 'macro')) {
            const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(stmt.prelude);
            const kind: UnusedCheckKind = stmt.name === 'macro' ? 'sf-macro' : stmt.name === 'mixin' ? 'scss-mixin' : 'scss-function';
            if (m && !options.isSymbolUsed(kind, m[1])) {
              const idx = src.indexOf(m[1], stmt.preludeSpan.start);
              const start = idx >= 0 ? idx : stmt.preludeSpan.start;
              emit('unused-symbol', `@${stmt.name} '${m[1]}' appears unused in the workspace`, start, start + m[1].length, undefined, true);
            }
          }
        }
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

      // Unused custom property check (opt-in via `unused-custom-property`, off by default)
      if (isCustom && options.isSymbolUsed && !options.isSymbolUsed('custom-property', rawProp)) {
        emit('unused-custom-property', `Custom property '${rawProp}' appears unused in stylesheets`, stmt.propertySpan.start, stmt.propertySpan.end, undefined, true);
      }

      // Malformed hex color literals inside declaration values
      if (!isCustom && !isPreprocVar) {
        checkHexColorsInValue(stmt);
      }

      // Conservative unknown var(--missing) check (only when workspace is indexed and var() has no fallback)
      if (options.workspaceIndexed && stmt.value && stmt.value.includes('var(') && stmt.value.length <= 8_192) {
        VAR_NO_FALLBACK_RE.lastIndex = 0;
        let vm: RegExpExecArray | null;
        while ((vm = VAR_NO_FALLBACK_RE.exec(stmt.value)) !== null) {
          const varName = vm[1];
          // Skip runtime-injected StarfallCSS (`--sf-*`) and VS Code theme (`--vscode-*`) variables
          if (varName.startsWith('--sf-') || varName.startsWith('--vscode-')) continue;
          if (index.find('custom-property', varName).length === 0) {
            const idx = vm[0].indexOf(varName);
            const start = stmt.valueSpan.start + vm.index + idx;
            emit('unknown-custom-property', `No definition found for custom property '${varName}' (and no fallback provided)`, start, start + varName.length);
          }
        }
      }

      // Conservative unknown @keyframes check (supports both `animation-name` and `animation` shorthand)
      if ((prop === 'animation-name' || prop === 'animation') && hasKeyframes && stmt.value && !stmt.value.includes('var(') && !stmt.value.includes('$') && !stmt.value.includes('@')) {
        const names = prop === 'animation-name'
          ? stmt.value.split(',').map((s) => s.trim()).filter((n) => n && !ANIMATION_KEYWORDS.has(n.toLowerCase()))
          : extractAnimationKeyframes(stmt.value);
        for (const name of names) {
          if (index.find('keyframes', name).length === 0) {
            const idx = stmt.value.indexOf(name);
            const start = stmt.valueSpan.start + Math.max(0, idx);
            emit('unknown-keyframe', `No @keyframes '${name}' found in workspace`, start, start + name.length);
          }
        }
      }

      // Collect static, var()-resolved, or $token-resolved foreground/background color pair for WCAG contrast check
      if ((prop === 'color' || prop === 'background-color' || prop === 'background') && stmt.value) {
        const trimmedVal = stmt.value.trim();
        let parsed = parseColor(trimmedVal);
        if (!parsed) {
          const vm = /^var\(\s*(--[a-zA-Z0-9_-]+)/.exec(trimmedVal);
          if (vm) {
            const res = index.resolveCustomProperty(vm[1]);
            if (res.resolvedValue) parsed = parseColor(res.resolvedValue);
          } else if (/^\$[a-zA-Z0-9_.-]+$/.test(trimmedVal)) {
            const sym = index.find('scss-var', trimmedVal)[0];
            if (sym?.value) parsed = parseColor(sym.value);
          }
        }
        if (parsed) {
          if (prop === 'color' && parsed.a > 0.01) fgColor = { decl: stmt, color: parsed };
          else if ((prop === 'background-color' || prop === 'background') && parsed.a >= 0.99) bgColor = { decl: stmt, color: parsed };
        }
      }
    }

    // Conservative same-rule ineffective / no-op property checks (only when contradicting property is explicitly declared here)
    if (!hasAtHelper) {
      const posVal = seenProps.get('position')?.value.trim().toLowerCase();
      if (posVal === 'static') {
        for (const p of STATIC_POSITION_NOOP) {
          const d = seenProps.get(p);
          if (d) {
            emit('ineffective-property', `'${d.property}' has no effect when 'position: static' is set in the same rule`, d.propertySpan.start, d.propertySpan.end, undefined, true);
          }
        }
      }
      const dispVal = seenProps.get('display')?.value.trim().toLowerCase();
      if (dispVal === 'inline') {
        for (const p of INLINE_DISPLAY_NOOP) {
          const d = seenProps.get(p);
          if (d) {
            emit('ineffective-property', `'${d.property}' has no effect on 'display: inline' elements`, d.propertySpan.start, d.propertySpan.end, undefined, true);
          }
        }
      }
      if (dispVal === 'block' || dispVal === 'inline') {
        for (const p of NON_FLEX_GRID_NOOP) {
          const d = seenProps.get(p);
          if (d) {
            emit('ineffective-property', `'${d.property}' has no effect when 'display: ${dispVal}' is set in the same rule`, d.propertySpan.start, d.propertySpan.end, undefined, true);
          }
        }
      }
      const teDecl = seenProps.get('text-overflow');
      if (teDecl && teDecl.value.trim().toLowerCase() === 'ellipsis' && !seenProps.has('overflow') && !seenProps.has('overflow-x')) {
        emit('ineffective-property', `'text-overflow: ellipsis' requires 'overflow: hidden' (or 'clip'/'auto'/'scroll') to take effect`, teDecl.propertySpan.start, teDecl.propertySpan.end);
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
