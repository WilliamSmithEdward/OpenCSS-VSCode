/**
 * Quick fixes and refactorings for CSS / SCSS / Less:
 * - Fix misspelled property name
 * - Remove duplicate property / empty ruleset / redundant zero unit
 * - Sort properties in a rule or whole file (Concentric or Alphabetical)
 * - Convert px <-> rem
 * - Convert color formats (Hex, RGB, HSL, OKLCH)
 * - Extract color/value to CSS Custom Property in :root
 * - Combine margin-top/right/bottom/left -> margin (and padding-*)
 * - Organize @import / @use statements
 * - Ignore diagnostic with /* opencss-ignore-next-line <code> *\/
 */
import { pathAt, walk, type AtRule, type Declaration, type Rule, type Span, type Statement } from './ast';
import type { Problem } from './checks';
import { findColorsInValue, formatHex, formatHsl, formatOklch, formatRgb } from './color';
import { fixCalcSpacing } from './compile';
import { CONCENTRIC_RANK, SHORTHAND_LONGHANDS } from './data';
import type { Index } from './index';
import { lex, type Comment } from './lexer';
import type { Doc } from './service';
import { compareSpecificity, computeSelectorSpecificity, type Specificity } from './specificity';

export interface TextEdit {
  span: Span;
  newText: string;
}

export interface ActionItem {
  title: string;
  kind: 'quickfix' | 'refactor' | 'source';
  isPreferred?: boolean;
  edits: TextEdit[];
}

export type SortOrder = 'concentric' | 'alphabetical';

/** Longhand -> shorthands map and membership set used to prevent sorting from inverting shorthand/longhand cascade overrides. */
const SHORTHAND_OR_LONGHAND_PROPS = new Set<string>();
const LONGHAND_TO_SHORTHANDS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const map = new Map<string, Set<string>>();
  const add = (lh: string, sh: string): void => {
    SHORTHAND_OR_LONGHAND_PROPS.add(lh);
    SHORTHAND_OR_LONGHAND_PROPS.add(sh);
    let set = map.get(lh);
    if (!set) {
      set = new Set();
      map.set(lh, set);
    }
    set.add(sh);
  };
  for (const [sh, lhs] of Object.entries(SHORTHAND_LONGHANDS)) {
    for (const lh of lhs) add(lh, sh);
  }
  // Additional logical/directional shorthand overrides
  for (const lh of ['margin-inline', 'margin-inline-start', 'margin-inline-end', 'margin-block', 'margin-block-start', 'margin-block-end']) add(lh, 'margin');
  for (const lh of ['padding-inline', 'padding-inline-start', 'padding-inline-end', 'padding-block', 'padding-block-start', 'padding-block-end']) add(lh, 'padding');
  for (const lh of ['inset-inline', 'inset-inline-start', 'inset-inline-end', 'inset-block', 'inset-block-start', 'inset-block-end']) add(lh, 'inset');
  for (const side of ['top', 'right', 'bottom', 'left']) {
    for (const part of ['width', 'style', 'color']) {
      add(`border-${side}-${part}`, `border-${side}`);
      add(`border-${side}-${part}`, `border-${part}`);
      add(`border-${side}-${part}`, 'border');
    }
  }
  for (const lh of ['grid-template', 'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows']) {
    add(lh, 'grid');
  }
  for (const lh of ['grid-column-start', 'grid-column-end']) { add(lh, 'grid-column'); add(lh, 'grid-area'); }
  for (const lh of ['grid-row-start', 'grid-row-end']) { add(lh, 'grid-row'); add(lh, 'grid-area'); }
  add('grid-column', 'grid-area');
  add('grid-row', 'grid-area');
  for (const lh of ['flex-direction', 'flex-wrap']) add(lh, 'flex-flow');
  return map;
})();

function isShorthandOverriding(aProp: string, bProp: string): boolean {
  const aShorthands = LONGHAND_TO_SHORTHANDS.get(aProp);
  if (aShorthands?.has(bProp)) return true;
  const bShorthands = LONGHAND_TO_SHORTHANDS.get(bProp);
  return bShorthands?.has(aProp) ?? false;
}

function sortRank(prop: string, order: SortOrder): [number, string] {
  const lower = prop.toLowerCase();
  if (lower.startsWith('--') || lower.startsWith('$') || lower.startsWith('@')) {
    return [-2, lower]; // Custom properties & variables stay at the top
  }
  if (lower === 'all') {
    return [-1, lower]; // `all` reset must stay before every standard property in all sort orders
  }
  if (order === 'alphabetical') return [0, lower];
  const r = CONCENTRIC_RANK.get(lower);
  return [r !== undefined ? r : 9999, lower];
}

/**
 * Sorts a list of declarations by `order` while preserving:
 * - relative order among SCSS `$var` / Less `@var` declarations (`$b: $a;`)
 * - relative order between any shorthand and its longhands (preventing alphabetical/concentric reversals)
 */
function sortDeclarationsSafely<T extends { decl: Declaration; isPreprocVar: boolean }>(
  entries: readonly T[],
  order: SortOrder,
): T[] {
  const indexed = entries.map((item, origIdx) => ({
    item,
    origIdx,
    prop: item.decl.property.toLowerCase(),
  }));

  const sorted = [...indexed].sort((a, b) => {
    if (a.item.isPreprocVar && b.item.isPreprocVar) return a.origIdx - b.origIdx;
    const [ra, na] = sortRank(a.prop, order);
    const [rb, nb] = sortRank(b.prop, order);
    if (ra !== rb) return ra - rb;
    const cmp = na.localeCompare(nb);
    return cmp !== 0 ? cmp : a.origIdx - b.origIdx;
  });

  // Collect original cascade edges only among known shorthand/longhand properties (O(n) on huge :root token blocks)
  const relevant = indexed.filter((x) => SHORTHAND_OR_LONGHAND_PROPS.has(x.prop));
  const edges: [number, number][] = [];
  if (relevant.length >= 2 && relevant.length <= 256) {
    for (let i = 0; i < relevant.length; i++) {
      for (let j = i + 1; j < relevant.length; j++) {
        if (isShorthandOverriding(relevant[i].prop, relevant[j].prop)) {
          edges.push([relevant[i].origIdx, relevant[j].origIdx]);
        }
      }
    }
  }

  // Stabilize any inverted shorthand/longhand pair by relocating the earlier item right before the later one
  if (edges.length > 0) {
    for (let pass = 0; pass < sorted.length; pass++) {
      let moved = false;
      for (const [beforeOrig, afterOrig] of edges) {
        const posBefore = sorted.findIndex((x) => x.origIdx === beforeOrig);
        const posAfter = sorted.findIndex((x) => x.origIdx === afterOrig);
        if (posBefore > posAfter) {
          const [elem] = sorted.splice(posBefore, 1);
          sorted.splice(posAfter, 0, elem);
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  return sorted.map((x) => x.item);
}

/** Verifies sorting never drops or alters any non-whitespace, non-semicolon token or comment. */
function preservesTokensAndComments(before: string, after: string, dialect: Doc['dialect']): boolean {
  const countBag = (src: string): Map<string, number> => {
    const res = lex(src, dialect);
    const bag = new Map<string, number>();
    for (const t of res.tokens) {
      if (t.kind === 'eof' || t.kind === 'semicolon') continue;
      const key = `T:${t.kind}:${t.text}`;
      bag.set(key, (bag.get(key) ?? 0) + 1);
    }
    for (const c of res.comments) {
      const key = `C:${c.text.trim()}`;
      bag.set(key, (bag.get(key) ?? 0) + 1);
    }
    return bag;
  };
  const a = countBag(before);
  const b = countBag(after);
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

/** Sorts contiguous declarations inside a single rule or block, preserving inline/leading comments and shorthand overrides. */
export function sortRulePropertiesEdit(
  doc: Doc,
  stmts: readonly Statement[],
  order: SortOrder,
  bodySpan?: Span,
): TextEdit | undefined {
  const decls = stmts.filter((s): s is Declaration => s.kind === 'Declaration' && !s.nestedBody);
  if (decls.length < 2) return undefined;
  // Only sort if declarations are contiguous (no nested rules interleaved between them)
  const firstIdx = stmts.indexOf(decls[0]);
  const lastIdx = stmts.indexOf(decls[decls.length - 1]);
  if (lastIdx - firstIdx + 1 !== decls.length) return undefined;

  const regionStart = firstIdx > 0
    ? stmts[firstIdx - 1].end
    : bodySpan
      ? bodySpan.start + 1
      : Math.max(0, doc.src.lastIndexOf('{', decls[0].start) + 1);
  const regionEnd = lastIdx + 1 < stmts.length
    ? stmts[lastIdx + 1].start
    : bodySpan
      ? Math.max(decls[decls.length - 1].end, bodySpan.end - 1)
      : doc.src.length;
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';
  const items = attachComments(doc.src, decls, doc.comments, regionStart, regionEnd, false);
  const first = items[0];
  const last = items[items.length - 1];
  const origSpan = doc.src.slice(first.sliceStart, last.sliceEnd);
  const isSingleLine = !origSpan.includes('\n');
  const indent = lineIndentAt(doc.src, first.sliceStart);

  const rendered = items.map((it) => {
    const decl = it.stmt as Declaration;
    const isPreprocVar = decl.property.startsWith('$') || decl.property.startsWith('@');
    const body = doc.src.slice(decl.start, decl.end).trim();
    const withSemi = body.endsWith(';') ? body : `${body};`;
    const lead = it.leadingComments
      ? (isSingleLine && !it.leadingComments.includes('\n')
          ? `${it.leadingComments.trimEnd()} `
          : `${it.leadingComments.trimEnd()}${eol}${indent}`)
      : '';
    return {
      decl,
      isPreprocVar,
      text: `${lead}${withSemi}${it.trailingComment}`,
    };
  });

  const sorted = sortDeclarationsSafely(rendered, order);
  const newText = sorted.map((s) => s.text).join(isSingleLine ? ' ' : `${eol}${indent}`);
  if (newText === origSpan || !preservesTokensAndComments(origSpan, newText, doc.dialect)) return undefined;

  return {
    span: { start: first.sliceStart, end: last.sliceEnd },
    newText,
  };
}

/** Sorts properties across every rule and at-rule block in a document while preserving comments and rule order. */
export function sortAllProperties(doc: Doc, order: SortOrder): TextEdit[] {
  if (doc.errors.length > 0 || doc.ast.body.length === 0) return [];
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';
  const next = sortBlockRange(doc, doc.ast.body, 0, doc.src.length, order, eol, true, undefined, true, false, 0);
  if (next === doc.src || !preservesTokensAndComments(doc.src, next, doc.dialect)) return [];
  return [{ span: { start: 0, end: doc.src.length }, newText: next }];
}

const PSEUDO_CASCADE_RANK: Readonly<Record<string, number>> = {
  link: 10,
  visited: 20,
  hover: 30,
  focus: 40,
  'focus-visible': 50,
  'focus-within': 60,
  active: 70,
  checked: 80,
  selected: 81,
  open: 82,
  target: 83,
  disabled: 90,
  invalid: 91,
  empty: 92,
  before: 100,
  after: 110,
  placeholder: 115,
};

const STARFALL_STATE_RANK: Readonly<Record<string, number>> = {
  hover: 10,
  focus: 20,
  'focus-within': 25,
  active: 30,
  open: 40,
  closed: 42,
  selected: 44,
  pressed: 46,
  checked: 48,
  current: 50,
  busy: 55,
  loading: 56,
  disabled: 60,
  invalid: 65,
  first: 70,
  last: 72,
  odd: 74,
  even: 76,
  empty: 78,
  placeholder: 80,
};

const STARFALL_RESPONSIVE_RANK: Readonly<Record<string, number>> = {
  sm: 1, md: 2, lg: 3, xl: 4, '2xl': 5,
  'cq-xs': 11, 'cq-sm': 12, 'cq-md': 13, 'cq-lg': 14, 'cq-xl': 15, cq: 16,
};

const STARFALL_PREF_RANK: Readonly<Record<string, number>> = {
  light: 1, dark: 2, ltr: 3, rtl: 4, lang: 5,
  'motion-safe': 6, 'motion-reduce': 7, 'contrast-more': 8, 'contrast-less': 9,
  'forced-colors': 10, starting: 11, print: 12,
};

const CONTROL_FLOW_AT_RULES = new Set(['if', 'else', 'for', 'each', 'while', 'debug', 'warn', 'error', 'content', 'return']);
const BARRIER_AT_RULES = new Set(['apply', 'include', 'extend', 'parent']);
const COMPACT_AT_RULES = new Set([
  'charset', 'namespace', 'use', 'forward', 'reference', 'import',
  'default', 'require', 'contains', 'contrast-bg', 'contrast-ignore', 'contrast-role',
]);
const REGION_COMMENT_RE = /#\s*(?:end)?region\b/i;

function toPxForSort(num: number, unit: string): number {
  switch (unit.toLowerCase()) {
    case 'rem':
    case 'em': return num * 16;
    case 'ch': return num * 8;
    case 'vw': return num * 14.4;
    default: return num;
  }
}

function mediaSortBucket(prelude: string): { subTier: number; numeric: number } {
  const lower = prelude.toLowerCase();
  if (/\bprint\b/.test(lower)) return { subTier: 3, numeric: 0 };
  const minMatch = /(?:min-(?:width|inline-size)\s*:\s*|(?<!max-)(?:width|inline-size)\s*>=?\s*)(\d+(?:\.\d+)?)(px|rem|em|ch|vw)?/i.exec(lower);
  if (minMatch) return { subTier: 1, numeric: toPxForSort(parseFloat(minMatch[1]), minMatch[2] ?? 'px') };
  const rangeMin = /(\d+(?:\.\d+)?)(px|rem|em|ch|vw)?\s*<=?\s*(?:width|inline-size)/i.exec(lower);
  if (rangeMin) return { subTier: 1, numeric: toPxForSort(parseFloat(rangeMin[1]), rangeMin[2] ?? 'px') };
  const maxMatch = /(?:max-(?:width|inline-size)\s*:\s*|(?:width|inline-size)\s*<=?\s*)(\d+(?:\.\d+)?)(px|rem|em|ch|vw)?/i.exec(lower);
  if (maxMatch) return { subTier: 2, numeric: -toPxForSort(parseFloat(maxMatch[1]), maxMatch[2] ?? 'px') };
  const rangeMax = /(\d+(?:\.\d+)?)(px|rem|em|ch|vw)?\s*>=?\s*(?:width|inline-size)/i.exec(lower);
  if (rangeMax) return { subTier: 2, numeric: -toPxForSort(parseFloat(rangeMax[1]), rangeMax[2] ?? 'px') };
  return { subTier: 0, numeric: 0 };
}

function firstTopLevelSelector(selector: string): string {
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) return selector.slice(0, i).trim();
  }
  return selector.trim();
}

function stripPseudosAndParens(sel: string): string {
  let out = '';
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;
    if (ch === ':') {
      let j = i + 1;
      if (sel[j] === ':') j++;
      while (j < sel.length && /[a-zA-Z0-9_-]/.test(sel[j])) j++;
      if (sel[j] === '(') {
        let pDepth = 1;
        j++;
        while (j < sel.length && pDepth > 0) {
          if (sel[j] === '(') pDepth++;
          else if (sel[j] === ')') pDepth--;
          j++;
        }
      }
      i = j - 1;
      continue;
    }
    out += ch;
  }
  return out.trim();
}

function pseudoCascadeRank(sel: string): number {
  let maxRank = 0;
  const re = /(:{1,2})([a-zA-Z][a-zA-Z0-9_-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sel)) !== null) {
    const name = m[2].toLowerCase();
    const rank = Object.hasOwn(PSEUDO_CASCADE_RANK, name)
      ? PSEUDO_CASCADE_RANK[name]
      : m[1] === '::' ? 120 : 85;
    if (rank > maxRank) maxRank = rank;
  }
  return maxRank;
}

interface RuleSortKey {
  tier: number;
  subTier: number;
  numeric: number;
  group: string;
  variantKind: number;
  pseudoRank: number;
  spec: Specificity;
  alpha: string;
  preserveOrder: boolean;
}

function classifyRule(rule: Rule, dialect: Doc['dialect']): RuleSortKey {
  const full = rule.selector.replace(/\s+/g, ' ').trim();
  const primary = firstTopLevelSelector(full);
  const spec = computeSelectorSpecificity(full);
  const pRank = pseudoCascadeRank(primary);

  if (dialect === 'scss' && primary.startsWith('%')) {
    return { tier: 15, subTier: 5, numeric: 0, group: primary.toLowerCase(), variantKind: 0, pseudoRank: pRank, spec, alpha: full.toLowerCase(), preserveOrder: false };
  }

  // Root / Reset rules
  const lowerPrimary = primary.toLowerCase();
  const baseNoPseudo = stripPseudosAndParens(primary);
  if (lowerPrimary === ':root') {
    return { tier: 14, subTier: 0, numeric: 0, group: ':root', variantKind: 0, pseudoRank: 0, spec, alpha: lowerPrimary, preserveOrder: false };
  }
  if (lowerPrimary === ':host' || lowerPrimary.startsWith(':host(')) {
    return { tier: 14, subTier: 1, numeric: 0, group: ':host', variantKind: 0, pseudoRank: 0, spec, alpha: lowerPrimary, preserveOrder: false };
  }
  if (baseNoPseudo === '*') {
    return { tier: 14, subTier: 2, numeric: 0, group: '*', variantKind: 0, pseudoRank: pRank, spec, alpha: lowerPrimary, preserveOrder: false };
  }
  if (baseNoPseudo.toLowerCase() === 'html') {
    return { tier: 14, subTier: 3, numeric: 0, group: 'html', variantKind: 0, pseudoRank: pRank, spec, alpha: lowerPrimary, preserveOrder: false };
  }
  if (baseNoPseudo.toLowerCase() === 'body') {
    return { tier: 14, subTier: 4, numeric: 0, group: 'body', variantKind: 0, pseudoRank: pRank, spec, alpha: lowerPrimary, preserveOrder: false };
  }
  if (baseNoPseudo === '' && (lowerPrimary === '::backdrop' || lowerPrimary === '::selection')) {
    return { tier: 14, subTier: 5, numeric: 0, group: lowerPrimary, variantKind: 0, pseudoRank: pRank, spec, alpha: lowerPrimary, preserveOrder: false };
  }

  // Nested `&` selector (inside a parent rule)
  if (primary.startsWith('&')) {
    const rest = primary.slice(1);
    let variantKind = 0;
    if (rest === '' || rest.startsWith(':')) variantKind = 0;
    else if (rest.startsWith('--')) variantKind = 1;
    else if (rest.startsWith('.') || rest.startsWith('[')) variantKind = 2;
    else if (rest.startsWith('__')) variantKind = 3;
    else variantKind = 4;
    return { tier: 31, subTier: 0, numeric: 0, group: '&', variantKind, pseudoRank: pRank, spec, alpha: full.toLowerCase(), preserveOrder: false };
  }

  // Unwrap leading `:is(...)`, `:where(...)`, `:not(...)`, `:has(...)` when base selector is otherwise empty
  let effectiveBase = baseNoPseudo;
  if (!effectiveBase) {
    const fnMatch = /^:(?:is|where|not|has)\(([^)]+)\)/i.exec(primary);
    if (fnMatch) {
      effectiveBase = stripPseudosAndParens(firstTopLevelSelector(fnMatch[1]));
    }
  }

  const hasCombinator = /[\s>+~]/.test(effectiveBase);
  const firstCompound = effectiveBase.split(/[\s>+~]+/)[0] ?? effectiveBase;

  // Determine tier from base selector (ID > Class/Attr > Element)
  let tier = 20;
  let group = firstCompound.toLowerCase();
  let variantKind = 0;

  if (effectiveBase.includes('#')) {
    tier = 40;
    const idMatch = /#([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(firstCompound);
    const idName = idMatch ? idMatch[1].toLowerCase() : firstCompound.toLowerCase();
    group = idName.split('__')[0].split('--')[0];
    if (hasCombinator) variantKind = 4;
    else if (idName.includes('__')) variantKind = 3;
    else if (idName.includes('--')) variantKind = 1;
    else if (firstCompound.includes('.') || firstCompound.includes('[')) variantKind = 2;
  } else if (effectiveBase.includes('.') || effectiveBase.includes('[')) {
    tier = 31;
    const clsMatch = /\.([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(firstCompound);
    if (clsMatch) {
      const fullCls = clsMatch[1].toLowerCase();
      const elemIdx = fullCls.indexOf('__');
      const modIdx = fullCls.indexOf('--');
      if (elemIdx > 0) group = fullCls.slice(0, elemIdx);
      else if (modIdx > 0) group = fullCls.slice(0, modIdx);
      else group = fullCls;

      if (hasCombinator) variantKind = 4;
      else if (elemIdx > 0) variantKind = 3;
      else if (modIdx > 0) variantKind = 1;
      else if (firstCompound !== `.${clsMatch[1]}`) variantKind = 2;
    } else {
      group = firstCompound.toLowerCase();
      if (hasCombinator) variantKind = 4;
    }
  } else {
    tier = 20;
    group = firstCompound.toLowerCase() || lowerPrimary;
    if (hasCombinator) variantKind = 4;
  }

  return { tier, subTier: 0, numeric: 0, group, variantKind, pseudoRank: pRank, spec, alpha: full.toLowerCase(), preserveOrder: false };
}

function classifyStatement(
  stmt: Statement,
  dialect: Doc['dialect'],
  parentAt: string | undefined,
  templateDepth: ReadonlyMap<string, number>,
): RuleSortKey {
  if (stmt.kind === 'Declaration') {
    return { tier: 10, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  }
  if (stmt.kind === 'Rule') {
    return classifyRule(stmt, dialect);
  }

  const name = stmt.name.toLowerCase();
  const prelude = stmt.prelude.trim();
  const lowerPrelude = prelude.toLowerCase();

  // Starfall `@template` interior logical sectioning
  if (dialect === 'starfall' && parentAt === 'template') {
    if (name === 'vars' || name === 'default' || name === 'contains' || name === 'require' || name.startsWith('contrast-')) {
      return { tier: 5, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
    }
    if (name === 'block') {
      return { tier: 10, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
    }
    if (name === 'slot') {
      const slotName = lowerPrelude.replace(/^required\s+/, '').replace(/^@/, '');
      return { tier: 20, subTier: 0, numeric: 0, group: slotName, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: slotName, preserveOrder: false };
    }
    if (name === 'variant') {
      const isCompound = prelude.includes('+');
      return { tier: 30, subTier: isCompound ? 1 : 0, numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
    }
    if (name === 'state') {
      const rank = Object.hasOwn(STARFALL_STATE_RANK, lowerPrelude) ? STARFALL_STATE_RANK[lowerPrelude] : 99;
      return { tier: 40, subTier: rank, numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
    }
    if (Object.hasOwn(STARFALL_RESPONSIVE_RANK, name)) {
      return { tier: 50, subTier: STARFALL_RESPONSIVE_RANK[name], numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
    }
    if (Object.hasOwn(STARFALL_PREF_RANK, name)) {
      return { tier: 60, subTier: STARFALL_PREF_RANK[name], numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
    }
  }

  // Standard stylesheet & wrapper tiers
  if (name === 'charset') return { tier: 0, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'namespace') return { tier: 1, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'layer' && !stmt.body) return { tier: 2, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'use' || name === 'forward' || name === 'reference') return { tier: 3, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'import') return { tier: 4, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'property') return { tier: 11, subTier: 0, numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
  if (name === 'font-face' || name === 'font-palette-values' || name === 'font-feature-values' || name === 'counter-style' || name === 'position-try' || name === 'view-transition' || name === 'page') {
    return { tier: 12, subTier: 0, numeric: 0, group: name, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  }
  if (name === 'theme') {
    const subTier = !lowerPrelude ? 0 : lowerPrelude.startsWith('light') ? 1 : lowerPrelude.startsWith('dark') ? 2 : 3;
    return { tier: 13, subTier, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  }
  if (name === 'interface' || name === 'abstract' || name === 'mixin' || name === 'function' || name === 'macro') {
    const defRank = name === 'interface' ? 0 : name === 'abstract' ? 1 : name === 'function' ? 2 : name === 'mixin' ? 3 : 4;
    return { tier: 15, subTier: defRank, numeric: 0, group: lowerPrelude, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: lowerPrelude, preserveOrder: false };
  }
  if (name === 'template') {
    const tplName = /^([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(prelude)?.[1] ?? lowerPrelude;
    const depth = templateDepth.get(tplName) ?? 0;
    return { tier: 30, subTier: depth, numeric: 0, group: tplName.toLowerCase(), variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: tplName.toLowerCase(), preserveOrder: false };
  }
  if (name === 'layer') return { tier: 50, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'scope') return { tier: 51, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'container') {
    const b = mediaSortBucket(prelude);
    return { tier: 52, subTier: b.subTier, numeric: b.numeric, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: b.subTier === 0 };
  }
  if (name === 'supports') return { tier: 53, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'media') {
    const b = mediaSortBucket(prelude);
    return { tier: 54, subTier: b.subTier, numeric: b.numeric, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: b.subTier === 0 };
  }
  if (name === 'starting-style') return { tier: 55, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
  if (name === 'keyframes' || name === '-webkit-keyframes' || name === '-moz-keyframes') {
    const kfName = lowerPrelude.replace(/^['"]|['"]$/g, '');
    return { tier: 60, subTier: 0, numeric: 0, group: kfName, variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: kfName, preserveOrder: false };
  }
  return { tier: 70, subTier: 0, numeric: 0, group: '', variantKind: 0, pseudoRank: 0, spec: [0, 0, 0], alpha: '', preserveOrder: true };
}

function compareRuleKeys(a: RuleSortKey, b: RuleSortKey): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.subTier !== b.subTier) return a.subTier - b.subTier;
  if (a.numeric !== b.numeric) return a.numeric - b.numeric;
  if (a.preserveOrder && b.preserveOrder) return 0;
  if (a.group !== b.group) return a.group.localeCompare(b.group);
  if (a.variantKind !== b.variantKind) return a.variantKind - b.variantKind;
  if (a.pseudoRank !== b.pseudoRank) return a.pseudoRank - b.pseudoRank;
  const sp = compareSpecificity(a.spec, b.spec);
  if (sp !== 0) return sp;
  return a.alpha.localeCompare(b.alpha);
}

function computeStarfallTemplateDepths(stmts: readonly Statement[]): Map<string, number> {
  const parents = new Map<string, string[]>();
  for (const s of stmts) {
    if (s.kind !== 'AtRule' || s.name !== 'template') continue;
    const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)(?:\([^)]*\))?(?:\s+extends\s+([^{;]+?))?(?:\s+implements\b|$)/i.exec(s.prelude.trim());
    if (!m) continue;
    const name = m[1];
    const ext = m[2] ? m[2].split(',').map((p) => p.trim()).filter(Boolean) : [];
    parents.set(name, ext);
  }
  const depths = new Map<string, number>();
  const depthOf = (name: string, stack: Set<string>): number => {
    if (depths.has(name)) return depths.get(name)!;
    if (stack.has(name)) return 0;
    stack.add(name);
    let maxParent = -1;
    for (const p of parents.get(name) ?? []) {
      if (parents.has(p)) {
        const d = depthOf(p, stack);
        if (d > maxParent) maxParent = d;
      }
    }
    stack.delete(name);
    const res = maxParent + 1;
    depths.set(name, res);
    return res;
  };
  for (const name of parents.keys()) depthOf(name, new Set());
  return depths;
}

interface AttachedItem {
  stmt: Statement;
  sliceStart: number;
  sliceEnd: number;
  leadingComments: string;
  trailingComment: string;
  barrierBefore: boolean;
}

function isCompactStatement(stmt: Statement): boolean {
  if (stmt.kind === 'Declaration' && !stmt.nestedBody) return true;
  if (stmt.kind === 'AtRule' && !stmt.body) {
    return COMPACT_AT_RULES.has(stmt.name.toLowerCase()) || stmt.name.toLowerCase() === 'layer';
  }
  return false;
}

function hasBlankLineBetween(src: string, from: number, to: number): boolean {
  return /\r?\n[ \t]*\r?\n/.test(src.slice(from, to));
}

function sliceCommentsInRange(allComments: readonly Comment[], start: number, end: number): Comment[] {
  if (allComments.length === 0) return [];
  let lo = 0;
  let hi = allComments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (allComments[mid].start < start) lo = mid + 1;
    else hi = mid;
  }
  const out: Comment[] = [];
  for (let i = lo; i < allComments.length && allComments[i].start < end; i++) {
    if (allComments[i].end <= end) out.push(allComments[i]);
  }
  return out;
}

function attachComments(
  src: string,
  stmts: readonly Statement[],
  allComments: readonly Comment[],
  regionStart: number,
  regionEnd: number,
  isTopLevel: boolean,
): AttachedItem[] {
  const comments = sliceCommentsInRange(allComments, regionStart, regionEnd);
  const items: AttachedItem[] = [];
  let prevEnd = regionStart;
  let cIdx = 0;

  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i];
    while (cIdx < comments.length && comments[cIdx].end <= prevEnd) cIdx++;

    // Collect comments sitting between `prevEnd` and `stmt.start`
    const beforeComments: Comment[] = [];
    while (cIdx < comments.length && comments[cIdx].end <= stmt.start) {
      beforeComments.push(comments[cIdx++]);
    }

    let barrierBefore = false;
    let attachFromIdx = 0;

    if (isTopLevel && i === 0 && beforeComments.length > 0) {
      // Pin file-header / license comments separated by a blank line above the first statement
      let pinnedUntil = -1;
      for (let k = 0; k < beforeComments.length; k++) {
        const nextStart = k + 1 < beforeComments.length ? beforeComments[k + 1].start : stmt.start;
        if (beforeComments[k].text.startsWith('/*!') || hasBlankLineBetween(src, beforeComments[k].end, nextStart)) {
          pinnedUntil = k;
        }
      }
      attachFromIdx = pinnedUntil + 1;
    }

    // Never reorder across `#region` / `#endregion` folding markers
    for (let k = attachFromIdx; k < beforeComments.length; k++) {
      if (REGION_COMMENT_RE.test(beforeComments[k].text)) {
        barrierBefore = true;
        attachFromIdx = k + 1;
      }
    }

    const attached = beforeComments.slice(attachFromIdx);
    const sliceStart = attached.length > 0 ? attached[0].start : stmt.start;
    const leadingComments = attached.length > 0 ? src.slice(attached[0].start, stmt.start) : '';

    // Check for inline trailing comment on the same line after `stmt.end`
    let sliceEnd = stmt.end;
    let trailingComment = '';
    const nextStmtStart = i + 1 < stmts.length ? stmts[i + 1].start : regionEnd;
    let tIdx = cIdx;
    while (tIdx < comments.length && comments[tIdx].start < stmt.end) tIdx++;
    if (tIdx < comments.length && comments[tIdx].end <= nextStmtStart) {
      const gap = src.slice(stmt.end, comments[tIdx].start);
      if (/^[ \t]*$/.test(gap)) {
        sliceEnd = comments[tIdx].end;
        trailingComment = src.slice(stmt.end, sliceEnd);
        cIdx = tIdx + 1;
      }
    }

    items.push({ stmt, sliceStart, sliceEnd, leadingComments, trailingComment, barrierBefore });
    prevEnd = sliceEnd;
  }

  return items;
}

function lineIndentAt(src: string, offset: number): string {
  const ls = src.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  return src.slice(ls, offset).replace(/[^\t ]/g, '');
}

function sortBlockRange(
  doc: Doc,
  stmts: readonly Statement[],
  regionStart: number,
  regionEnd: number,
  order: SortOrder,
  eol: string,
  isTopLevel: boolean,
  parentAt: string | undefined,
  allowReorderDecls: boolean,
  allowReorderRules: boolean,
  depth: number,
): string {
  const rawSlice = doc.src.slice(regionStart, regionEnd);
  if (stmts.length === 0 || depth > 64) return rawSlice;

  const hasControlFlow = stmts.some((s) => s.kind === 'AtRule' && CONTROL_FLOW_AT_RULES.has(s.name.toLowerCase()));
  const canReorderDecls = allowReorderDecls && !hasControlFlow;
  const canReorderRules = allowReorderRules && !hasControlFlow;
  const items = attachComments(doc.src, stmts, doc.comments, regionStart, regionEnd, isTopLevel);
  const templateDepths = canReorderRules && doc.dialect === 'starfall' ? computeStarfallTemplateDepths(stmts) : new Map<string, number>();

  const transformNodeText = (stmt: Statement): string => {
    if (stmt.kind === 'Declaration') {
      if (!stmt.nestedBody || stmt.nestedBody.length === 0) {
        return doc.src.slice(stmt.start, stmt.end);
      }
      const openBrace = doc.src.indexOf('{', stmt.valueSpan.start);
      const closeBrace = doc.src.lastIndexOf('}', stmt.end);
      if (openBrace < 0 || closeBrace <= openBrace) return doc.src.slice(stmt.start, stmt.end);
      const inner = sortBlockRange(doc, stmt.nestedBody, openBrace + 1, closeBrace, order, eol, false, parentAt, true, allowReorderRules, depth + 1);
      return `${doc.src.slice(stmt.start, openBrace + 1)}${inner}${doc.src.slice(closeBrace, stmt.end)}`;
    }
    if (stmt.kind === 'Rule') {
      if (stmt.body.length === 0 || stmt.bodySpan.end <= stmt.bodySpan.start + 1) {
        return doc.src.slice(stmt.start, stmt.end);
      }
      const inner = sortBlockRange(doc, stmt.body, stmt.bodySpan.start + 1, stmt.bodySpan.end - 1, order, eol, false, parentAt, true, allowReorderRules, depth + 1);
      return `${doc.src.slice(stmt.start, stmt.bodySpan.start + 1)}${inner}${doc.src.slice(stmt.bodySpan.end - 1, stmt.end)}`;
    }
    if (!stmt.body || !stmt.bodySpan || stmt.body.length === 0 || stmt.bodySpan.end <= stmt.bodySpan.start + 1) {
      return doc.src.slice(stmt.start, stmt.end);
    }
    const lowerName = stmt.name.toLowerCase();
    const isKeyframes = lowerName === 'keyframes' || lowerName === '-webkit-keyframes' || lowerName === '-moz-keyframes';
    const inner = sortBlockRange(doc, stmt.body, stmt.bodySpan.start + 1, stmt.bodySpan.end - 1, order, eol, false, lowerName, true, allowReorderRules && !isKeyframes, depth + 1);
    return `${doc.src.slice(stmt.start, stmt.bodySpan.start + 1)}${inner}${doc.src.slice(stmt.bodySpan.end - 1, stmt.end)}`;
  };

  // Partition into contiguous sortable segments split by `#region` markers, `@apply`/`@include`/`@extend`/`@parent` barriers,
  // and mixed declaration-vs-rule boundaries inside blocks so cascade order is preserved.
  interface Segment {
    kind: 'decls' | 'rules' | 'barrier';
    items: AttachedItem[];
  }
  const segments: Segment[] = [];
  for (const item of items) {
    const isPlainDecl = item.stmt.kind === 'Declaration' && !item.stmt.nestedBody;
    const isBarrier = !isTopLevel && item.stmt.kind === 'AtRule' && BARRIER_AT_RULES.has(item.stmt.name.toLowerCase());
    const segKind: Segment['kind'] = isBarrier ? 'barrier' : (isPlainDecl && !isTopLevel) ? 'decls' : 'rules';
    const prev = segments[segments.length - 1];
    if (!prev || prev.kind !== segKind || segKind === 'barrier' || item.barrierBefore) {
      segments.push({ kind: segKind, items: [item] });
    } else {
      prev.items.push(item);
    }
  }

  let out = '';
  let cursor = regionStart;

  for (const seg of segments) {
    const first = seg.items[0];
    const last = seg.items[seg.items.length - 1];
    out += doc.src.slice(cursor, first.sliceStart);

    if (seg.kind === 'barrier' || seg.items.length === 1) {
      const only = seg.items[0];
      out += `${only.leadingComments}${transformNodeText(only.stmt)}${only.trailingComment}`;
    } else if (seg.kind === 'decls') {
      const origSpan = doc.src.slice(first.sliceStart, last.sliceEnd);
      const isSingleLine = !origSpan.includes('\n');
      const indent = lineIndentAt(doc.src, first.sliceStart);
      const rendered = seg.items.map((it) => {
        const decl = it.stmt as Declaration;
        const prop = decl.property;
        const isPreprocVar = prop.startsWith('$') || prop.startsWith('@');
        const body = transformNodeText(decl).trim();
        const withSemi = body.endsWith(';') ? body : `${body};`;
        const lead = it.leadingComments
          ? (isSingleLine && !it.leadingComments.includes('\n')
              ? `${it.leadingComments.trimEnd()} `
              : `${it.leadingComments.trimEnd()}${eol}${indent}`)
          : '';
        return {
          decl,
          isPreprocVar,
          text: `${lead}${withSemi}${it.trailingComment}`,
        };
      });
      const sorted = canReorderDecls ? sortDeclarationsSafely(rendered, order) : rendered;
      out += sorted.map((s) => s.text).join(isSingleLine ? ' ' : `${eol}${indent}`);
    } else if (!canReorderRules) {
      // Preserve exact original whitespace and order between statements while applying inner declaration transforms
      let segCursor = first.sliceStart;
      for (const it of seg.items) {
        out += doc.src.slice(segCursor, it.sliceStart);
        out += `${it.leadingComments}${transformNodeText(it.stmt)}${it.trailingComment}`;
        segCursor = it.sliceEnd;
      }
      out += doc.src.slice(segCursor, last.sliceEnd);
    } else {
      const origSpan = doc.src.slice(first.sliceStart, last.sliceEnd);
      const isSingleLine = !origSpan.includes('\n');
      const indent = lineIndentAt(doc.src, first.sliceStart);
      const rendered = seg.items.map((it) => {
        const key = classifyStatement(it.stmt, doc.dialect, parentAt, templateDepths);
        const lead = it.leadingComments
          ? (isSingleLine && !it.leadingComments.includes('\n')
              ? `${it.leadingComments.trim()} `
              : `${it.leadingComments.trim()}${eol}${indent}`)
          : '';
        return {
          stmt: it.stmt,
          key,
          compact: isCompactStatement(it.stmt),
          text: `${lead}${transformNodeText(it.stmt).trim()}${it.trailingComment}`,
        };
      });
      const sorted = [...rendered].sort((a, b) => compareRuleKeys(a.key, b.key));
      if (isSingleLine) {
        out += sorted.map((s) => s.text).join(' ');
      } else {
        let joined = '';
        for (let i = 0; i < sorted.length; i++) {
          if (i > 0) {
            const prev = sorted[i - 1];
            const cur = sorted[i];
            const sameCompactGroup = prev.compact && cur.compact && prev.key.tier === cur.key.tier;
            joined += sameCompactGroup ? `${eol}${indent}` : `${eol}${eol}${indent}`;
          }
          joined += sorted[i].text;
        }
        out += joined;
      }
    }

    cursor = last.sliceEnd;
  }

  out += doc.src.slice(cursor, regionEnd);
  return out;
}

/**
 * Sorts CSS / SCSS / Less / StarfallCSS rules logically (prelude -> tokens/reset -> definitions ->
 * base elements -> components grouped by root with LVHA pseudo order -> IDs -> layered/conditional
 * `@media` breakpoints -> `@starting-style` -> `@keyframes`) AND sorts declarations inside every rule
 * using the configured property order (`concentric` or `alphabetical`), preserving comments,
 * `#region` markers, control-flow blocks, cascade-critical ordering invariants, and exact token preservation.
 */
export function sortPropertiesAndRules(doc: Doc, order: SortOrder): TextEdit | undefined {
  if (doc.errors.length > 0 || doc.ast.body.length === 0) return undefined;
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';
  const next = sortBlockRange(doc, doc.ast.body, 0, doc.src.length, order, eol, true, undefined, true, true, 0);
  if (next === doc.src || !preservesTokensAndComments(doc.src, next, doc.dialect)) return undefined;
  return {
    span: { start: 0, end: doc.src.length },
    newText: next,
  };
}

/** Converts all `px` -> `rem` (or `rem` -> `px`) values within a document. */
export function convertPxRemEdits(doc: Doc, direction: 'px-to-rem' | 'rem-to-px', rootFontSize = 16): TextEdit[] {
  const safeRoot = Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : 16;
  const edits: TextEdit[] = [];
  const re = direction === 'px-to-rem'
    ? /\b([+-]?(?:\d+\.?\d*|\.\d+))px\b/gi
    : /\b([+-]?(?:\d+\.?\d*|\.\d+))rem\b/gi;

  walk(doc.ast, (node) => {
    if (node.kind !== 'Declaration' || !node.value || node.value.length > 16_384) return;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(node.value)) !== null) {
      const val = parseFloat(m[1]);
      if (val === 0) continue;
      const converted = direction === 'px-to-rem'
        ? `${Number((val / safeRoot).toFixed(4))}rem`
        : `${Number((val * safeRoot).toFixed(2))}px`;
      edits.push({
        span: {
          start: node.valueSpan.start + m.index,
          end: node.valueSpan.start + m.index + m[0].length,
        },
        newText: converted,
      });
    }
  });
  return edits;
}

/** Sorts top-level `@import` / `@use` / `@forward` statements alphabetically. */
export function organizeImportsEdits(doc: Doc): TextEdit[] {
  const imports: AtRule[] = [];
  for (const stmt of doc.ast.body) {
    if (stmt.kind === 'AtRule' && (stmt.name === 'import' || stmt.name === 'use' || stmt.name === 'forward')) {
      imports.push(stmt);
    } else if (imports.length > 0) {
      break;
    }
  }
  if (imports.length < 2) return [];
  const sorted = [...imports].sort((a, b) => a.prelude.localeCompare(b.prelude));
  if (sorted.every((s, i) => s === imports[i])) return [];
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';
  const newText = sorted.map((s) => doc.src.slice(s.start, s.end).trim()).join(eol);
  return [{ span: { start: imports[0].start, end: imports[imports.length - 1].end }, newText }];
}

function combineBoxLonghandsEdits(doc: Doc, rule: Rule, prefix: 'margin' | 'padding'): TextEdit[] | undefined {
  const sides = [`${prefix}-top`, `${prefix}-right`, `${prefix}-bottom`, `${prefix}-left`];
  const found = new Map<string, Declaration>();
  for (const stmt of rule.body) {
    if (stmt.kind === 'Declaration' && sides.includes(stmt.property.toLowerCase()) && !stmt.important) {
      found.set(stmt.property.toLowerCase(), stmt);
    }
  }
  if (found.size !== 4) return undefined;
  const decls = sides.map((s) => found.get(s)!);
  const [t, r, b, l] = decls.map((d) => d.value.trim());
  let shortVal: string;
  if (t === r && r === b && b === l) shortVal = t;
  else if (t === b && r === l) shortVal = `${t} ${r}`;
  else if (r === l) shortVal = `${t} ${r} ${b}`;
  else shortVal = `${t} ${r} ${b} ${l}`;

  const sortedByPos = [...decls].sort((a, b) => a.start - b.start);
  const first = sortedByPos[0];
  const edits: TextEdit[] = [
    { span: { start: first.start, end: first.end }, newText: `${prefix}: ${shortVal};` },
  ];
  for (let i = 1; i < sortedByPos.length; i++) {
    const d = sortedByPos[i];
    const lineStart = doc.src.lastIndexOf('\n', d.start - 1) + 1;
    const isLineStartOnly = /^[\t ]*$/.test(doc.src.slice(lineStart, d.start));
    const afterEnd = doc.src[d.end] === '\r' && doc.src[d.end + 1] === '\n' ? d.end + 2 : doc.src[d.end] === '\n' ? d.end + 1 : d.end;
    edits.push({ span: { start: isLineStartOnly ? lineStart : d.start, end: afterEnd }, newText: '' });
  }
  return edits;
}

function expandBoxShorthandEdit(doc: Doc, decl: Declaration): TextEdit | undefined {
  const prop = decl.property.toLowerCase();
  if (prop !== 'margin' && prop !== 'padding') return undefined;
  if (!decl.value || decl.value.includes('(') || decl.important) return undefined;
  const parts = decl.value.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 4) return undefined;
  const [t, r, b, l] =
    parts.length === 1 ? [parts[0], parts[0], parts[0], parts[0]]
      : parts.length === 2 ? [parts[0], parts[1], parts[0], parts[1]]
        : parts.length === 3 ? [parts[0], parts[1], parts[2], parts[1]]
          : [parts[0], parts[1], parts[2], parts[3]];
  const lineStart = doc.src.lastIndexOf('\n', decl.start - 1) + 1;
  const indent = doc.src.slice(lineStart, decl.start).replace(/[^\t ]/g, '');
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';
  const expanded = [
    `${prop}-top: ${t};`,
    `${prop}-right: ${r};`,
    `${prop}-bottom: ${b};`,
    `${prop}-left: ${l};`,
  ].join(`${eol}${indent}`);
  return { span: { start: decl.start, end: decl.end }, newText: expanded };
}

/**
 * Returns the exact deletion span for a declaration, rule, or at-rule.
 * Only consumes the full line (leading indentation + trailing newline) when the node
 * is alone on its line(s), avoiding corruption of single-line rules like `.a { position: static; z-index: 5; }`.
 */
function removalSpan(src: string, start: number, end: number): Span {
  const ls = src.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const leading = src.slice(ls, start);
  const leadingBlank = /^[ \t]*$/.test(leading);

  let tail = end;
  while (tail < src.length && (src[tail] === ' ' || src[tail] === '\t')) tail++;
  const atLineEnd = tail >= src.length || src[tail] === '\n' || (src[tail] === '\r' && src[tail + 1] === '\n');

  if (leadingBlank && atLineEnd) {
    const lineEnd = src[tail] === '\r' && src[tail + 1] === '\n' ? tail + 2 : src[tail] === '\n' ? tail + 1 : tail;
    return { start: ls, end: lineEnd };
  }

  // Inline removal on a shared line: trim at most one adjacent space to avoid double spaces
  let cleanEnd = end;
  if (start > 0 && src[start - 1] === ' ' && src[cleanEnd] === ' ') cleanEnd++;
  return { start, end: cleanEnd };
}

/** Computes non-overlapping Fix All edits for safe auto-fixable diagnostics. */
export function fixAllEdits(doc: Doc, problems: readonly Problem[]): TextEdit[] {
  const edits: TextEdit[] = [];
  for (const p of problems) {
    if (p.code === 'zero-unit') {
      edits.push({ span: { start: p.start, end: p.end }, newText: '0' });
    } else if (p.code === 'unknown-property' && p.suggestion) {
      edits.push({ span: { start: p.start, end: p.end }, newText: p.suggestion });
    } else if (p.code === 'empty-ruleset') {
      const nodes = pathAt(doc.ast, p.start);
      const target = [...nodes].reverse().find((n): n is Rule | AtRule => n.kind === 'Rule' || n.kind === 'AtRule');
      if (target) edits.push({ span: removalSpan(doc.src, target.start, target.end), newText: '' });
    } else if (p.code === 'deprecated-property') {
      const prop = doc.src.slice(p.start, p.end).toLowerCase();
      if (Object.hasOwn(DEPRECATED_REPLACEMENTS, prop)) {
        edits.push({ span: { start: p.start, end: p.end }, newText: DEPRECATED_REPLACEMENTS[prop] });
      }
    } else if (p.code === 'ineffective-property' && p.unnecessary) {
      const nodes = pathAt(doc.ast, p.start);
      const decl = [...nodes].reverse().find((n): n is Declaration => n.kind === 'Declaration');
      if (decl) {
        edits.push({ span: removalSpan(doc.src, decl.start, decl.end), newText: '' });
      }
    }
  }
  // Also auto-fix `calc()` spacing violations across the document
  walk(doc.ast, (node) => {
    if (node.kind !== 'Declaration' || !node.value || node.value.length > 16_384 || !/calc\(/i.test(node.value)) return;
    const calcHeadRe = /\bcalc\(/gi;
    let cm: RegExpExecArray | null;
    while ((cm = calcHeadRe.exec(node.value)) !== null) {
      const openIdx = cm.index + cm[0].length - 1;
      let depth = 0;
      let closeIdx = -1;
      for (let k = openIdx; k < node.value.length; k++) {
        if (node.value[k] === '(') depth++;
        else if (node.value[k] === ')') {
          depth--;
          if (depth === 0) { closeIdx = k; break; }
        }
      }
      if (closeIdx < 0) continue;
      const rawCalc = node.value.slice(cm.index, closeIdx + 1);
      const fixed = fixCalcSpacing(rawCalc);
      if (fixed) {
        edits.push({
          span: { start: node.valueSpan.start + cm.index, end: node.valueSpan.start + closeIdx + 1 },
          newText: fixed,
        });
      }
    }
  });
  // Remove any overlapping spans
  edits.sort((a, b) => a.span.start - b.span.start);
  const clean: TextEdit[] = [];
  let lastEnd = -1;
  for (const e of edits) {
    if (e.span.start >= lastEnd) {
      clean.push(e);
      lastEnd = e.span.end;
    }
  }
  return clean;
}

const DEPRECATED_REPLACEMENTS: Readonly<Record<string, string>> = {
  'word-wrap': 'overflow-wrap',
  'page-break-before': 'break-before',
  'page-break-after': 'break-after',
  'page-break-inside': 'break-inside',
};

export function codeActions(
  doc: Doc,
  span: Span,
  problems: readonly Problem[],
  opts: { rootFontSize?: number; sortOrder?: SortOrder; index?: Index } = {},
): ActionItem[] {
  const actions: ActionItem[] = [];
  const rawRoot = opts.rootFontSize ?? 16;
  const rootFontSize = Number.isFinite(rawRoot) && rawRoot > 0 ? rawRoot : 16;
  const sortOrder = opts.sortOrder ?? 'concentric';
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';

  // 1. Diagnostic-driven Quick Fixes
  for (const p of problems) {
    if (p.end < span.start || p.start > span.end) continue;

    if ((p.code === 'unknown-property' || p.code === 'unknown-at-rule' || p.code === 'unknown-pseudo') && p.suggestion) {
      actions.push({
        title: `Change to '${p.suggestion}'`,
        kind: 'quickfix',
        isPreferred: true,
        edits: [{ span: { start: p.start, end: p.end }, newText: p.suggestion }],
      });
    } else if (p.code === 'zero-unit') {
      actions.push({
        title: "Remove redundant unit (use '0')",
        kind: 'quickfix',
        isPreferred: true,
        edits: [{ span: { start: p.start, end: p.end }, newText: '0' }],
      });
    } else if (p.code === 'duplicate-property' || (p.code === 'ineffective-property' && p.unnecessary) || p.code === 'unused-custom-property') {
      const nodes = pathAt(doc.ast, p.start);
      const decl = [...nodes].reverse().find((n): n is Declaration => n.kind === 'Declaration');
      if (decl) {
        const title =
          p.code === 'duplicate-property'
            ? `Remove duplicate '${decl.property}'`
            : p.code === 'unused-custom-property'
              ? `Remove unused '${decl.property}'`
              : `Remove ineffective '${decl.property}'`;
        actions.push({
          title,
          kind: 'quickfix',
          edits: [{ span: removalSpan(doc.src, decl.start, decl.end), newText: '' }],
        });
      }
    } else if (p.code === 'unused-symbol') {
      const nodes = pathAt(doc.ast, p.start);
      const innermost = [...nodes].reverse().find((n): n is Declaration | Rule | AtRule => n.kind === 'Declaration' || n.kind === 'Rule' || n.kind === 'AtRule');
      if (innermost?.kind === 'Declaration') {
        actions.push({
          title: `Remove unused '${innermost.property}'`,
          kind: 'quickfix',
          edits: [{ span: removalSpan(doc.src, innermost.start, innermost.end), newText: '' }],
        });
      } else if (innermost?.kind === 'Rule') {
        const trimmedSel = innermost.selector.trim();
        if ((trimmedSel.startsWith('%') || trimmedSel.includes('.')) && !trimmedSel.includes(',')) {
          actions.push({
            title: `Remove unused '${trimmedSel}'`,
            kind: 'quickfix',
            edits: [{ span: removalSpan(doc.src, innermost.start, innermost.end), newText: '' }],
          });
        }
      } else if (
        innermost?.kind === 'AtRule' &&
        (innermost.name === 'keyframes' ||
          innermost.name === '-webkit-keyframes' ||
          innermost.name === '-moz-keyframes' ||
          innermost.name === 'mixin' ||
          innermost.name === 'function' ||
          innermost.name === 'macro' ||
          innermost.name === 'interface' ||
          innermost.name === 'use')
      ) {
        actions.push({
          title: `Remove unused @${innermost.name}`,
          kind: 'quickfix',
          edits: [{ span: removalSpan(doc.src, innermost.start, innermost.end), newText: '' }],
        });
      }
    } else if (p.code === 'unused-selector') {
      const nodes = pathAt(doc.ast, p.start);
      const innermost = [...nodes].reverse().find((n): n is Rule | AtRule => n.kind === 'Rule' || n.kind === 'AtRule');
      if (innermost?.kind === 'Rule') {
        const trimmedSel = innermost.selector.trim();
        if (!trimmedSel.includes(',')) {
          actions.push({
            title: `Remove unused ruleset '${trimmedSel}'`,
            kind: 'quickfix',
            edits: [{ span: removalSpan(doc.src, innermost.start, innermost.end), newText: '' }],
          });
        }
      } else if (innermost?.kind === 'AtRule' && (innermost.name === 'template' || innermost.name === 'variant' || innermost.name === 'slot')) {
        actions.push({
          title: `Remove unused @${innermost.name}`,
          kind: 'quickfix',
          edits: [{ span: removalSpan(doc.src, innermost.start, innermost.end), newText: '' }],
        });
      }
    } else if (p.code === 'empty-ruleset') {
      const nodes = pathAt(doc.ast, p.start);
      const target = [...nodes].reverse().find((n): n is Rule | AtRule => n.kind === 'Rule' || n.kind === 'AtRule');
      if (target) {
        actions.push({
          title: target.kind === 'AtRule' ? `Remove empty @${target.name}` : `Remove empty ruleset '${target.selector}'`,
          kind: 'quickfix',
          edits: [{ span: removalSpan(doc.src, target.start, target.end), newText: '' }],
        });
      }
    } else if (p.code === 'deprecated-property') {
      const prop = doc.src.slice(p.start, p.end).toLowerCase();
      const replacement = Object.hasOwn(DEPRECATED_REPLACEMENTS, prop) ? DEPRECATED_REPLACEMENTS[prop] : undefined;
      if (replacement) {
        actions.push({
          title: `Replace deprecated '${prop}' with '${replacement}'`,
          kind: 'quickfix',
          isPreferred: true,
          edits: [{ span: { start: p.start, end: p.end }, newText: replacement }],
        });
      }
    }

    // Ignore diagnostic on next line
    const lineStart = doc.src.lastIndexOf('\n', p.start - 1) + 1;
    const indent = doc.src.slice(lineStart, p.start).replace(/[^\t ]/g, '');
    actions.push({
      title: `Ignore '${p.code}' for this line`,
      kind: 'quickfix',
      edits: [{ span: { start: lineStart, end: lineStart }, newText: `${indent}/* opencss-ignore-next-line ${p.code} */${eol}` }],
    });
  }

  // 2. Context-driven Refactorings
  const nodes = pathAt(doc.ast, span.start);
  const decl = [...nodes].reverse().find((n): n is Declaration => n.kind === 'Declaration');
  const rule = [...nodes].reverse().find((n): n is Rule => n.kind === 'Rule');

  if (decl && decl.value && decl.value.length <= 16_384) {
    // Quick fix for calc() missing whitespace around '+' or '-' (supports nested parens like `calc(var(--w)+10px)`)
    if (/calc\(/i.test(decl.value)) {
      const calcHeadRe = /\bcalc\(/gi;
      let cm: RegExpExecArray | null;
      while ((cm = calcHeadRe.exec(decl.value)) !== null) {
        const openIdx = cm.index + cm[0].length - 1;
        let depth = 0;
        let closeIdx = -1;
        for (let k = openIdx; k < decl.value.length; k++) {
          if (decl.value[k] === '(') depth++;
          else if (decl.value[k] === ')') {
            depth--;
            if (depth === 0) { closeIdx = k; break; }
          }
        }
        if (closeIdx < 0) continue;
        const cStart = decl.valueSpan.start + cm.index;
        const cEnd = decl.valueSpan.start + closeIdx + 1;
        if (span.end >= cStart && span.start <= cEnd) {
          const rawCalc = decl.value.slice(cm.index, closeIdx + 1);
          const fixed = fixCalcSpacing(rawCalc);
          if (fixed) {
            actions.push({
              title: 'Add required whitespace around operator in calc()',
              kind: 'quickfix',
              isPreferred: true,
              edits: [{ span: { start: cStart, end: cEnd }, newText: fixed }],
            });
          }
          break;
        }
      }
    }

    // Color format conversions
    const colors = findColorsInValue(decl.value, decl.valueSpan.start);
    for (const cm of colors) {
      if (span.start >= cm.start && span.start <= cm.end) {
        const targets = [
          { label: 'Hex', val: formatHex(cm.color) },
          { label: 'RGB', val: formatRgb(cm.color) },
          { label: 'HSL', val: formatHsl(cm.color) },
          { label: 'OKLCH', val: formatOklch(cm.color) },
        ];
        for (const t of targets) {
          if (t.val.toLowerCase() !== cm.raw.toLowerCase()) {
            actions.push({
              title: `Convert color to ${t.label} (${t.val})`,
              kind: 'refactor',
              edits: [{ span: { start: cm.start, end: cm.end }, newText: t.val }],
            });
          }
        }
        break;
      }
    }

    // Single px <-> rem conversion
    const pxMatch = /\b([+-]?(?:\d+\.?\d*|\.\d+))(px|rem)\b/gi;
    let m: RegExpExecArray | null;
    while ((m = pxMatch.exec(decl.value)) !== null) {
      const mStart = decl.valueSpan.start + m.index;
      const mEnd = mStart + m[0].length;
      if (span.start >= mStart && span.start <= mEnd) {
        const num = parseFloat(m[1]);
        if (num !== 0) {
          if (m[2].toLowerCase() === 'px') {
            const rem = `${Number((num / rootFontSize).toFixed(4))}rem`;
            actions.push({
              title: `Convert ${m[0]} to ${rem}`,
              kind: 'refactor',
              edits: [{ span: { start: mStart, end: mEnd }, newText: rem }],
            });
          } else {
            const px = `${Number((num * rootFontSize).toFixed(2))}px`;
            actions.push({
              title: `Convert ${m[0]} to ${px}`,
              kind: 'refactor',
              edits: [{ span: { start: mStart, end: mEnd }, newText: px }],
            });
          }
        }
        break;
      }
    }

    // Inline var(--token) when uniquely defined in the workspace
    if (opts.index && decl.value.includes('var(')) {
      const varRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)/g;
      let vm: RegExpExecArray | null;
      while ((vm = varRe.exec(decl.value)) !== null) {
        const vStart = decl.valueSpan.start + vm.index;
        const vEnd = vStart + vm[0].length;
        if (span.start >= vStart && span.start <= vEnd) {
          const res = opts.index.resolveCustomProperty(vm[1], doc.uri);
          if (res.all.length === 1 && res.resolvedValue) {
            actions.push({
              title: `Inline '${vm[1]}' as '${res.resolvedValue}'`,
              kind: 'refactor',
              edits: [{ span: { start: vStart, end: vEnd }, newText: res.resolvedValue }],
            });
          }
          break;
        }
      }
    }

    // Expand margin / padding shorthand to 4 longhands
    const expandEdit = expandBoxShorthandEdit(doc, decl);
    if (expandEdit) {
      actions.push({
        title: `Expand '${decl.property}' shorthand to longhands`,
        kind: 'refactor',
        edits: [expandEdit],
      });
    }

    // Extract value to CSS Custom Property (reuses existing :root or inserts after @charset/@import/@use)
    if (!decl.property.startsWith('--') && !decl.value.includes('var(') && decl.value.length <= 2048) {
      const varName = `--${decl.property.toLowerCase().replace(/[^a-z0-9-]/g, '')}`;
      const existingRoot = doc.ast.body.find((s): s is Rule => s.kind === 'Rule' && s.selector.trim() === ':root');
      let insertEdit: TextEdit;
      if (existingRoot && existingRoot.bodySpan.end > existingRoot.bodySpan.start) {
        const insertAt = existingRoot.bodySpan.end - 1;
        insertEdit = { span: { start: insertAt, end: insertAt }, newText: `  ${varName}: ${decl.value};${eol}` };
      } else {
        let insertAt = 0;
        for (const stmt of doc.ast.body) {
          if (stmt.kind === 'AtRule' && (stmt.name === 'charset' || stmt.name === 'import' || stmt.name === 'use' || stmt.name === 'forward' || (stmt.name === 'layer' && !stmt.body))) {
            insertAt = stmt.end;
            while (insertAt < doc.src.length && (doc.src[insertAt] === '\r' || doc.src[insertAt] === '\n')) insertAt++;
          } else {
            break;
          }
        }
        const lead = insertAt > 0 ? eol : '';
        insertEdit = { span: { start: insertAt, end: insertAt }, newText: `${lead}:root {${eol}  ${varName}: ${decl.value};${eol}}${eol}${eol}` };
      }
      const previewVal = decl.value.length > 40 ? `${decl.value.slice(0, 37)}...` : decl.value;
      actions.push({
        title: `Extract '${previewVal}' to custom property '${varName}'`,
        kind: 'refactor',
        edits: [insertEdit, { span: decl.valueSpan, newText: `var(${varName})` }],
      });
    }
  }

  if (rule) {
    const sortEdit = sortRulePropertiesEdit(doc, rule.body, sortOrder, rule.bodySpan);
    if (sortEdit) {
      actions.push({
        title: `Sort properties in rule (${sortOrder})`,
        kind: 'refactor',
        edits: [sortEdit],
      });
    }
    const marginCombine = combineBoxLonghandsEdits(doc, rule, 'margin');
    if (marginCombine) {
      actions.push({
        title: 'Combine margin-* properties into shorthand',
        kind: 'refactor',
        edits: marginCombine,
      });
    }
    const paddingCombine = combineBoxLonghandsEdits(doc, rule, 'padding');
    if (paddingCombine) {
      actions.push({
        title: 'Combine padding-* properties into shorthand',
        kind: 'refactor',
        edits: paddingCombine,
      });
    }
  }

  return actions;
}
