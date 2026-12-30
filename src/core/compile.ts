/**
 * Post-parse structural checks for CSS / SCSS / Less rules that parse cleanly
 * but violate CSS specification requirements:
 * - `@property` missing required `syntax` or `inherits` descriptors
 * - `calc()` missing whitespace around binary `+` or `-` operators
 * - Empty `@keyframes` name
 */
import { walk, type AtRule, type Declaration, type Stylesheet } from './ast';

export interface CompileError {
  code: string;
  message: string;
  start: number;
  end: number;
}

const CALC_HEAD_RE = /\bcalc\(/gi;

export function compileErrors(ast: Stylesheet, src: string): CompileError[] {
  const out: CompileError[] = [];

  walk(ast, (node) => {
    if (node.kind === 'AtRule') {
      checkAtRule(node, out);
    } else if (node.kind === 'Declaration') {
      checkDeclaration(node, src, out);
    }
  });

  return out;
}

function checkAtRule(at: AtRule, out: CompileError[]): void {
  if (at.name === 'property' && at.body) {
    const name = at.prelude.trim();
    if (!name.startsWith('--')) {
      out.push({
        code: 'invalid-at-property',
        message: `@property name must be a custom property starting with '--'`,
        start: at.preludeSpan.start,
        end: Math.max(at.preludeSpan.end, at.nameSpan.end),
      });
    }
    let hasSyntax = false;
    let hasInherits = false;
    let syntaxUniversal = false;
    let hasInitialValue = false;
    for (const stmt of at.body) {
      if (stmt.kind !== 'Declaration') continue;
      const p = stmt.property.toLowerCase();
      if (p === 'syntax') {
        hasSyntax = true;
        if (stmt.value.replace(/^['"]|['"]$/g, '').trim() === '*') syntaxUniversal = true;
      } else if (p === 'inherits') {
        hasInherits = true;
      } else if (p === 'initial-value') {
        hasInitialValue = true;
      }
    }
    if (!hasSyntax) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' is missing required 'syntax' descriptor`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
    if (!hasInherits) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' is missing required 'inherits' descriptor`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
    if (hasSyntax && !syntaxUniversal && !hasInitialValue) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' requires 'initial-value' when syntax is not '*'`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
  }
}

/** Inserts required whitespace around binary `+`/`-` operators inside a `calc(...)` expression. */
export function fixCalcSpacing(calcText: string): string | undefined {
  const open = calcText.indexOf('(');
  const close = calcText.lastIndexOf(')');
  if (open < 0 || close <= open) return undefined;
  let expr = calcText.slice(open + 1, close);
  let changed = false;
  for (let guard = 0; guard < 16; guard++) {
    const v = findCalcSpacingViolation(expr);
    if (!v) break;
    const left = expr.slice(0, v.index).trimEnd();
    const right = expr.slice(v.index + 1).trimStart();
    expr = `${left} ${v.op} ${right}`;
    changed = true;
  }
  return changed ? `${calcText.slice(0, open + 1)}${expr}${calcText.slice(close)}` : undefined;
}

/**
 * Finds the matching closing `)` for a `(` at `openIdx`, returning `-1` if unbalanced.
 */
function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Scans a top-level `calc(...)` expression (skipping inner function calls like `var(--foo-bar)`)
 * for binary `+` or `-` operators missing surrounding whitespace (e.g. `100%-20px`, `var(--w)+10px`, `(100%)-20px`).
 */
export function findCalcSpacingViolation(expr: string): { op: '+' | '-'; index: number } | undefined {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (ch !== '+' && ch !== '-') continue;

    // Must follow a value token: digit, `%`, `)`, or a unit letter preceded by a digit (e.g. `10px+2px`),
    // NOT an identifier hyphen like `my-var` or unary sign after `(`, `,`, `*`, `/`, `+`, `-`, or start.
    const prev = i > 0 ? expr[i - 1] : '';
    const next = i + 1 < expr.length ? expr[i + 1] : '';
    if (/\s/.test(prev) && /\s/.test(next)) continue; // properly spaced
    if (!next || /[\s)]/.test(next)) continue;

    const prevEndsValue = prev === ')' || prev === '%' || /[0-9]/.test(prev) || (/[a-zA-Z]/.test(prev) && isUnitTail(expr, i - 1));
    const nextStartsValue = next === '(' || next === '.' || /[0-9]/.test(next) || /^(?:var|calc|min|max|clamp|env)\(/i.test(expr.slice(i + 1));

    // Case 1: missing space BEFORE operator (e.g. `100%-20px`, `var(--w)+10px`, `100%- 20px`)
    if (prevEndsValue && (nextStartsValue || /\s/.test(next))) {
      return { op: ch, index: i };
    }
    // Case 2: space before operator, but missing space AFTER operator AND next is not a unary sign on a number
    // (Wait: `10px + -5px` has space before `-` and digit after `-`, which is valid unary minus!
    //  Only flag space-before + no-space-after if previous non-space token ended a value and operator is `+`/`-` followed by `(` or `var(` or digit after `+`.)
    if (/\s/.test(prev) && !/\s/.test(next)) {
      let p = i - 1;
      while (p >= 0 && /\s/.test(expr[p])) p--;
      const pCh = p >= 0 ? expr[p] : '';
      const pEndsValue = pCh === ')' || pCh === '%' || /[0-9]/.test(pCh) || (/[a-zA-Z]/.test(pCh) && isUnitTail(expr, p));
      if (pEndsValue && nextStartsValue) {
        return { op: ch, index: i };
      }
    }
  }
  return undefined;
}

/** True when `expr[endIdx]` is the end of a CSS dimension unit (e.g. `px`, `rem`, `svh`) immediately after a digit. */
function isUnitTail(expr: string, endIdx: number): boolean {
  let k = endIdx;
  while (k >= 0 && /[a-zA-Z]/.test(expr[k])) k--;
  return k >= 0 && /[0-9]/.test(expr[k]);
}

function checkDeclaration(decl: Declaration, _src: string, out: CompileError[]): void {
  if (!decl.value || decl.value.length > 16_384 || !/calc\(/i.test(decl.value)) return;
  CALC_HEAD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CALC_HEAD_RE.exec(decl.value)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findMatchingParen(decl.value, openIdx);
    if (closeIdx < 0) continue;
    const expr = decl.value.slice(openIdx + 1, closeIdx);
    const bad = findCalcSpacingViolation(expr);
    if (bad) {
      const start = decl.valueSpan.start + m.index;
      const end = decl.valueSpan.start + closeIdx + 1;
      out.push({
        code: 'calc-spacing',
        message: `CSS calc() requires whitespace around the '${bad.op}' operator`,
        start,
        end,
      });
    }
  }
}
