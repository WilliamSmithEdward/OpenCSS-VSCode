/**
 * Folding ranges, AST-driven Smart Select ranges, and Document Links
 * (`@import`, `@use`, `@forward`, `url(...)`, `composes ... from '...'`).
 */
import { pathAt, walk, type Span, type Stylesheet } from './ast';
import type { Comment } from './lexer';

export interface FoldRange {
  start: number;
  end: number;
  kind?: 'comment' | 'imports' | 'region';
}

export interface DocLink {
  start: number;
  end: number;
  target: string;
}

const REGION_START_RE = /(?:#|@)?region\b/i;
const REGION_END_RE = /(?:#|@)?endregion\b/i;
const URL_RE = /url\(\s*(['"]?)([^'")\s]+)\1\s*\)/gi;

export function foldingRanges(ast: Stylesheet, comments: readonly Comment[], src: string): FoldRange[] {
  const out: FoldRange[] = [];

  // Block folds (use indexOf instead of src.slice to avoid quadratic substring copies on deep nesting)
  walk(ast, (node) => {
    if (node.kind === 'Rule' && node.bodySpan.end > node.bodySpan.start) {
      const nl = src.indexOf('\n', node.bodySpan.start);
      if (nl >= 0 && nl < node.bodySpan.end) {
        out.push({ start: node.bodySpan.start, end: node.bodySpan.end });
      }
    } else if (node.kind === 'AtRule' && node.bodySpan && node.bodySpan.end > node.bodySpan.start) {
      const nl = src.indexOf('\n', node.bodySpan.start);
      if (nl >= 0 && nl < node.bodySpan.end) {
        out.push({ start: node.bodySpan.start, end: node.bodySpan.end });
      }
    }
  });

  // Consecutive @import / @use / @forward block folding
  let impStart = -1;
  let impEnd = -1;
  let impCount = 0;
  const flushImports = (): void => {
    if (impCount >= 2) out.push({ start: impStart, end: impEnd, kind: 'imports' });
    impStart = -1;
    impEnd = -1;
    impCount = 0;
  };
  for (const stmt of ast.body) {
    if (stmt.kind === 'AtRule' && (stmt.name === 'import' || stmt.name === 'use' || stmt.name === 'forward')) {
      if (impCount === 0) impStart = stmt.start;
      impEnd = stmt.end;
      impCount++;
    } else {
      flushImports();
    }
  }
  flushImports();

  // Comment & #region folds
  const regionStack: number[] = [];
  for (const c of comments) {
    if (REGION_START_RE.test(c.text)) {
      regionStack.push(c.start);
    } else if (REGION_END_RE.test(c.text)) {
      const start = regionStack.pop();
      if (start !== undefined) out.push({ start, end: c.end, kind: 'region' });
    } else if (c.kind === 'block' && c.text.includes('\n')) {
      out.push({ start: c.start, end: c.end, kind: 'comment' });
    }
  }

  return out;
}

export function selectionRanges(ast: Stylesheet, offset: number): Span[] {
  const nodes = pathAt(ast, offset);
  const spans: Span[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.kind === 'Declaration') {
      if (offset >= n.propertySpan.start && offset <= n.propertySpan.end) spans.push(n.propertySpan);
      else if (offset >= n.valueSpan.start && offset <= n.valueSpan.end) spans.push(n.valueSpan);
    } else if (n.kind === 'Rule') {
      if (offset >= n.selectorSpan.start && offset <= n.selectorSpan.end) spans.push(n.selectorSpan);
      else if (offset >= n.bodySpan.start && offset <= n.bodySpan.end) spans.push(n.bodySpan);
    }
    spans.push({ start: n.start, end: n.end });
  }
  // Deduplicate adjacent identical spans
  return spans.filter((s, i) => i === 0 || s.start !== spans[i - 1].start || s.end !== spans[i - 1].end);
}

export function documentLinks(ast: Stylesheet, src: string): DocLink[] {
  const out: DocLink[] = [];

  walk(ast, (node) => {
    if (node.kind === 'AtRule' && (node.name === 'import' || node.name === 'use' || node.name === 'forward' || node.name === 'reference' || node.name === 'source')) {
      const m = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)|['"]([^'"]+)['"]/i.exec(node.prelude);
      const target = m?.[1] ?? m?.[2];
      if (target && !target.startsWith('data:') && !target.startsWith('starfall:')) {
        const idx = src.indexOf(target, node.preludeSpan.start);
        if (idx >= 0) out.push({ start: idx, end: idx + target.length, target });
      }
    } else if (node.kind === 'Declaration') {
      if (node.property.toLowerCase() === 'composes') {
        const m = /\bfrom\s+(['"])([^'"]+)\1/.exec(node.value);
        if (m) {
          const idx = src.indexOf(m[2], node.valueSpan.start);
          if (idx >= 0) out.push({ start: idx, end: idx + m[2].length, target: m[2] });
        }
      }
      if (node.value.length <= 16_384 && /url\(/i.test(node.value)) {
        URL_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = URL_RE.exec(node.value)) !== null) {
          const target = m[2];
          if (!target || target.startsWith('data:') || target.startsWith('#')) continue;
          const idx = src.indexOf(target, node.valueSpan.start + m.index);
          if (idx >= 0) out.push({ start: idx, end: idx + target.length, target });
        }
      }
    }
  });

  return out;
}
