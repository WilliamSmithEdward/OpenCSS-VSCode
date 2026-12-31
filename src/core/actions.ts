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
import { CONCENTRIC_RANK } from './data';
import type { Index } from './index';
import type { Doc } from './service';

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

function sortRank(prop: string, order: SortOrder): [number, string] {
  const lower = prop.toLowerCase();
  if (lower.startsWith('--') || lower.startsWith('$') || lower.startsWith('@')) {
    return [-1, lower]; // Custom properties & variables stay at the top
  }
  if (order === 'alphabetical') return [0, lower];
  const r = CONCENTRIC_RANK.get(lower);
  return [r !== undefined ? r : 9999, lower];
}

/** Sorts contiguous declarations inside a single rule or block. */
export function sortRulePropertiesEdit(doc: Doc, stmts: readonly Statement[], order: SortOrder): TextEdit | undefined {
  const decls = stmts.filter((s): s is Declaration => s.kind === 'Declaration' && !s.nestedBody);
  if (decls.length < 2) return undefined;
  // Only sort if declarations are contiguous (no nested rules interleaved between them)
  const firstIdx = stmts.indexOf(decls[0]);
  const lastIdx = stmts.indexOf(decls[decls.length - 1]);
  if (lastIdx - firstIdx + 1 !== decls.length) return undefined;

  const sorted = [...decls].sort((a, b) => {
    const [ra, na] = sortRank(a.property, order);
    const [rb, nb] = sortRank(b.property, order);
    return ra !== rb ? ra - rb : na.localeCompare(nb);
  });

  const unchanged = sorted.every((d, i) => d === decls[i]);
  if (unchanged) return undefined;

  // Preserve original indentation of the first declaration
  const lineStart = doc.src.lastIndexOf('\n', decls[0].start - 1) + 1;
  const indent = doc.src.slice(lineStart, decls[0].start).replace(/[^\t ]/g, '');
  const eol = doc.src.includes('\r\n') ? '\r\n' : '\n';

  const newText = sorted
    .map((d) => {
      const slice = doc.src.slice(d.start, d.end).trim();
      return slice.endsWith(';') ? slice : `${slice};`;
    })
    .join(`${eol}${indent}`);

  return {
    span: { start: decls[0].start, end: decls[decls.length - 1].end },
    newText,
  };
}

/** Sorts properties in every rule of a document. */
export function sortAllProperties(doc: Doc, order: SortOrder): TextEdit[] {
  const edits: TextEdit[] = [];
  walk(doc.ast, (node) => {
    if (node.kind === 'Rule') {
      const e = sortRulePropertiesEdit(doc, node.body, order);
      if (e) edits.push(e);
    }
  });
  return edits;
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
        if ((trimmedSel.startsWith('%') || trimmedSel.startsWith('.')) && !trimmedSel.includes(',')) {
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
    const sortEdit = sortRulePropertiesEdit(doc, rule.body, sortOrder);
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
