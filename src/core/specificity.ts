/**
 * CSS Selectors Level 4 specificity calculator.
 * Computes exact `(A, B, C)` specificity tuples, handling `:is()`, `:not()`, `:has()`
 * (highest-specificity argument), `:where()` (always 0,0,0), `:nth-child(... of S)`,
 * pseudo-elements `::before` / legacy `:before`, attribute selectors, and nested `&` chains.
 */

export type Specificity = readonly [number, number, number];

const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);

function splitTopLevelCommas(sel: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr: string | undefined;
  let start = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === inStr) inStr = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(sel.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = sel.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function compareSpecificity(a: Specificity, b: Specificity): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function maxSpecificity(list: readonly Specificity[]): Specificity {
  let best: Specificity = [0, 0, 0];
  for (const sp of list) {
    if (compareSpecificity(sp, best) > 0) best = sp;
  }
  return best;
}

export function addSpecificity(a: Specificity, b: Specificity): Specificity {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function formatSpecificity(sp: Specificity): string {
  return `(${sp[0]}, ${sp[1]}, ${sp[2]})`;
}

function scanBalancedParen(s: string, openIdx: number): number {
  let depth = 1;
  let inStr: string | undefined;
  let i = openIdx + 1;
  while (i < s.length && depth > 0) {
    const ch = s[i];
    if (inStr) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === inStr) inStr = undefined;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; i++; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    i++;
  }
  return i;
}

function scanIdent(s: string, i: number): number {
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') { i = Math.min(s.length, i + 2); continue; }
    if (/[a-zA-Z0-9_-]/.test(ch)) { i++; continue; }
    break;
  }
  return i;
}

function computeSingleSelector(sel: string, depth: number): Specificity {
  if (depth > 16) return [0, 0, 0];
  let a = 0; // IDs
  let b = 0; // classes, attributes, pseudo-classes
  let c = 0; // type selectors, pseudo-elements

  let i = 0;
  const len = sel.length;

  while (i < len) {
    const ch = sel[i];

    // Whitespace or combinators
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~' || ch === '&') {
      i++;
      continue;
    }

    // Universal selector `*` (0, 0, 0)
    if (ch === '*') {
      i++;
      continue;
    }

    // ID selector `#foo`
    if (ch === '#') {
      if (sel[i + 1] === '{') {
        // SCSS interpolation #{...}
        const close = sel.indexOf('}', i + 2);
        i = close >= 0 ? close + 1 : len;
        continue;
      }
      a++;
      i = scanIdent(sel, i + 1);
      continue;
    }

    // Class selector `.foo`
    if (ch === '.') {
      b++;
      i = scanIdent(sel, i + 1);
      continue;
    }

    // Attribute selector `[attr=val]`
    if (ch === '[') {
      b++;
      let inStr: string | undefined;
      i++;
      while (i < len) {
        if (inStr) {
          if (sel[i] === '\\') { i += 2; continue; }
          if (sel[i] === inStr) inStr = undefined;
        } else if (sel[i] === '"' || sel[i] === "'") {
          inStr = sel[i];
        } else if (sel[i] === ']') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Pseudo-element `::foo` or pseudo-class `:foo`
    if (ch === ':') {
      const isDouble = sel[i + 1] === ':';
      const nameStart = i + (isDouble ? 2 : 1);
      const nameEnd = scanIdent(sel, nameStart);
      const name = sel.slice(nameStart, nameEnd).toLowerCase();
      i = nameEnd;

      let arg: string | undefined;
      if (i < len && sel[i] === '(') {
        const close = scanBalancedParen(sel, i);
        arg = sel.slice(i + 1, Math.max(i + 1, close - 1)).trim();
        i = close;
      }

      if (isDouble || LEGACY_PSEUDO_ELEMENTS.has(name)) {
        c++;
        if ((name === 'slotted' || name === 'part') && arg) {
          const inner = computeSelectorSpecificity(arg, depth + 1);
          a += inner[0]; b += inner[1]; c += inner[2];
        }
      } else if (name === 'where') {
        // :where() always contributes (0, 0, 0)
      } else if (name === 'is' || name === 'not' || name === 'has' || name === 'matches' || name === '-webkit-any' || name === '-moz-any') {
        if (arg) {
          const inner = computeSelectorSpecificity(arg, depth + 1);
          a += inner[0]; b += inner[1]; c += inner[2];
        }
      } else if (name === 'nth-child' || name === 'nth-last-child') {
        b++;
        if (arg) {
          const ofMatch = /\bof\s+([\s\S]+)$/i.exec(arg);
          if (ofMatch) {
            const inner = computeSelectorSpecificity(ofMatch[1].trim(), depth + 1);
            a += inner[0]; b += inner[1]; c += inner[2];
          }
        }
      } else if (name === 'host' || name === 'host-context') {
        b++;
        if (arg) {
          const inner = computeSelectorSpecificity(arg, depth + 1);
          a += inner[0]; b += inner[1]; c += inner[2];
        }
      } else if (name) {
        b++;
      }
      continue;
    }

    // Type selector (e.g. `div`, `svg|a`, `h1`)
    if (/[a-zA-Z_\\]/.test(ch)) {
      const end = scanIdent(sel, i);
      if (end < len && sel[end] === '|') {
        // Namespace prefix `ns|tag`
        i = end + 1;
        if (sel[i] === '*') { i++; continue; }
        c++;
        i = scanIdent(sel, i);
      } else {
        c++;
        i = end;
      }
      continue;
    }

    i++;
  }

  return [a, b, c];
}

/** Computes the maximum Selectors Level 4 specificity across a comma-separated selector list. */
export function computeSelectorSpecificity(selectorList: string, depth = 0): Specificity {
  const parts = splitTopLevelCommas(selectorList);
  if (parts.length === 0) return [0, 0, 0];
  return maxSpecificity(parts.map((p) => computeSingleSelector(p, depth)));
}

const MAX_MERGED_SELECTORS = 64;
const MAX_RESOLVED_SELECTOR_LEN = 4096;

/** Resolves a nested selector chain (outermost -> innermost) into a concrete CSS selector string. */
export function resolveNestedSelector(chain: readonly string[]): string {
  if (chain.length === 0) return '';
  let current = chain[0].trim();
  if (current.length > MAX_RESOLVED_SELECTOR_LEN) return current.slice(0, MAX_RESOLVED_SELECTOR_LEN);
  for (let i = 1; i < chain.length; i++) {
    const child = chain[i].trim();
    if (!child) continue;
    const parents = splitTopLevelCommas(current);
    const children = splitTopLevelCommas(child);
    const merged: string[] = [];
    let totalLen = 0;
    outer: for (const p of parents) {
      for (const ch of children) {
        const next = ch.includes('&') ? ch.replace(/&/g, p) : `${p} ${ch}`;
        if (merged.length >= MAX_MERGED_SELECTORS || totalLen + next.length > MAX_RESOLVED_SELECTOR_LEN) {
          if (merged.length === 0) merged.push(next.slice(0, MAX_RESOLVED_SELECTOR_LEN));
          break outer;
        }
        merged.push(next);
        totalLen += next.length + 2;
      }
    }
    current = merged.join(', ');
  }
  return current;
}
