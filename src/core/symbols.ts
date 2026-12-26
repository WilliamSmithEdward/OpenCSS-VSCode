/**
 * Extracts per-file CSS / SCSS / Less symbols, imports, and references from an AST.
 * Captures:
 * - CSS Custom Properties (`--*`) with value, selector context, and `@property` metadata
 * - `.class` and `#id` selectors
 * - `@keyframes`, `@layer`, `@container` names
 * - SCSS `$variables`, `@mixin`, `@function`, `%placeholders`
 * - Less `@variables`, `.mixins()`
 * - `@import`, `@use`, `@forward`, `composes ... from '...'` dependencies
 */
import type { AtRule, Declaration, Rule, Span, Statement, Stylesheet } from './ast';
import { resolveNestedSelector } from './specificity';

export type CssSymbolKind =
  | 'custom-property'
  | 'class'
  | 'id'
  | 'keyframes'
  | 'layer'
  | 'container'
  | 'scss-var'
  | 'scss-mixin'
  | 'scss-function'
  | 'scss-placeholder'
  | 'less-var'
  | 'sf-template'
  | 'sf-interface'
  | 'sf-macro'
  | 'sf-slot'
  | 'sf-variant'
  | 'sf-block';

export interface CssSymbol {
  kind: CssSymbolKind;
  name: string;         // e.g. `--accent`, `.btn`, `#app`, `fade-in`, `$primary`, `respond-to`
  uri: string;
  span: Span;           // full declaration/rule span
  nameSpan: Span;       // exact identifier span
  value?: string;       // resolved declaration value (for vars/custom props)
  params?: string;      // parameter list for SCSS mixins/functions
  context?: string;     // enclosing selector or @layer/@media context
  syntax?: string;      // @property syntax descriptor
  inherits?: boolean;   // @property inherits descriptor
  initialValue?: string;// @property initial-value descriptor
  preview?: string;     // concise declaration preview for class/id rules
}

export interface CssImport {
  kind: 'import' | 'use' | 'forward' | 'composes' | 'reference';
  target: string;
  span: Span;
  namespace?: string;
}

export interface FileInfo {
  uri: string;
  dialect: Stylesheet['dialect'];
  symbols: CssSymbol[];
  imports: CssImport[];
}

const STRING_PATH_RE = /['"]([^'"]+)['"]/;
const URL_PATH_RE = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i;
const CLASS_RE = /\.([a-zA-Z_-](?:[a-zA-Z0-9_-]|\\.)*)/g;
const ID_RE = /#([a-zA-Z_-](?:[a-zA-Z0-9_-]|\\.)*)/g;
const PLACEHOLDER_RE = /%([a-zA-Z_-][a-zA-Z0-9_-]*)/g;

/** Replaces `[...]` attribute selector contents with spaces of identical length so offsets stay exact. */
function maskAttributeSelectors(sel: string): string {
  if (!sel.includes('[')) return sel;
  let out = '';
  let depth = 0;
  let inStr: string | undefined;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < sel.length) { out += '  '; i++; continue; }
      if (ch === inStr) inStr = undefined;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; out += ' '; continue; }
    if (ch === '[') { depth++; out += ' '; continue; }
    if (ch === ']') { depth = Math.max(0, depth - 1); out += ' '; continue; }
    out += depth > 0 ? ' ' : ch;
  }
  return out;
}

const MAX_SYMBOL_VALUE_LEN = 2048;
const MAX_PREVIEW_VAL_LEN = 80;
const MAX_PREVIEW_LEN = 200;
const MAX_EXTRACT_DEPTH = 128;

export function extractSymbols(uri: string, ast: Stylesheet, src: string): FileInfo {
  const symbols: CssSymbol[] = [];
  const imports: CssImport[] = [];

  function trimValue(val: string): string {
    return val.length > MAX_SYMBOL_VALUE_LEN ? `${val.slice(0, MAX_SYMBOL_VALUE_LEN)}...` : val;
  }

  function visitStatements(stmts: readonly Statement[], selectorChain: string[], atContext: string[], depth = 0): void {
    if (depth > MAX_EXTRACT_DEPTH) return;
    for (const stmt of stmts) {
      if (stmt.kind === 'Declaration') {
        handleDeclaration(stmt, selectorChain, atContext, depth);
      } else if (stmt.kind === 'Rule') {
        handleRule(stmt, selectorChain, atContext, depth);
      } else if (stmt.kind === 'AtRule') {
        handleAtRule(stmt, selectorChain, atContext, depth);
      }
    }
  }

  function handleDeclaration(decl: Declaration, selectorChain: string[], atContext: string[], depth: number): void {
    const prop = decl.property;
    let cachedCtx: string | null = null;
    const getCtx = (): string | undefined => {
      if (cachedCtx === null) {
        cachedCtx = [...atContext, resolveNestedSelector(selectorChain)].filter(Boolean).join(' > ');
      }
      return cachedCtx || undefined;
    };

    if (prop.startsWith('--')) {
      symbols.push({
        kind: 'custom-property',
        name: prop,
        uri,
        span: { start: decl.start, end: decl.end },
        nameSpan: decl.propertySpan,
        value: trimValue(decl.value),
        context: getCtx(),
      });
    } else if (prop.startsWith('$') && ast.dialect !== 'less') {
      symbols.push({
        kind: 'scss-var',
        name: prop,
        uri,
        span: { start: decl.start, end: decl.end },
        nameSpan: decl.propertySpan,
        value: trimValue(decl.value),
        context: getCtx(),
      });
    } else if (prop.startsWith('@') && ast.dialect === 'less') {
      symbols.push({
        kind: 'less-var',
        name: prop,
        uri,
        span: { start: decl.start, end: decl.end },
        nameSpan: decl.propertySpan,
        value: trimValue(decl.value),
        context: getCtx(),
      });
    } else if (prop.toLowerCase() === 'composes') {
      // CSS Modules: `composes: foo bar from './other.module.css';`
      const fromMatch = /\bfrom\s+(['"])([^'"]+)\1/.exec(decl.value);
      if (fromMatch) {
        const idx = src.indexOf(fromMatch[2], decl.valueSpan.start);
        if (idx >= 0) {
          imports.push({
            kind: 'composes',
            target: fromMatch[2],
            span: { start: idx, end: idx + fromMatch[2].length },
          });
        }
      }
    } else if (prop.toLowerCase() === 'container-name' || prop.toLowerCase() === 'container') {
      const raw = prop.toLowerCase() === 'container' ? decl.value.split('/')[0].trim() : decl.value.trim();
      for (const token of raw.split(/\s+/)) {
        if (!token || token === 'none' || token === 'initial' || token === 'inherit') continue;
        const idx = src.indexOf(token, decl.valueSpan.start);
        if (idx >= 0) {
          symbols.push({
            kind: 'container',
            name: token,
            uri,
            span: { start: decl.start, end: decl.end },
            nameSpan: { start: idx, end: idx + token.length },
            context: getCtx(),
          });
        }
      }
    }

    if (decl.nestedBody) {
      visitStatements(decl.nestedBody, selectorChain, atContext, depth + 1);
    }
  }

  function handleRule(rule: Rule, selectorChain: string[], atContext: string[], depth: number): void {
    const selText = src.slice(rule.selectorSpan.start, rule.selectorSpan.end);
    const maskedSel = maskAttributeSelectors(selText);
    const nextChain = [...selectorChain, rule.selector];
    const resolved = resolveNestedSelector(nextChain);

    // Lazily build concise declaration preview only when a .class or #id is matched
    let cachedPreview: string | null = null;
    const getPreview = (): string | undefined => {
      if (cachedPreview !== null) return cachedPreview || undefined;
      const parts: string[] = [];
      let total = 0;
      for (const s of rule.body) {
        if (s.kind === 'Declaration' && !s.nestedBody) {
          const val = s.value.length > MAX_PREVIEW_VAL_LEN ? `${s.value.slice(0, MAX_PREVIEW_VAL_LEN)}...` : s.value;
          const entry = `${s.property}: ${val};`;
          if (total + entry.length > MAX_PREVIEW_LEN && parts.length > 0) break;
          parts.push(entry);
          total += entry.length + 1;
          if (parts.length === 4) break;
        }
      }
      cachedPreview = parts.join(' ').slice(0, MAX_PREVIEW_LEN);
      return cachedPreview || undefined;
    };

    // Extract .class selectors (excluding attribute selector strings like [href$=".pdf"])
    CLASS_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CLASS_RE.exec(maskedSel)) !== null) {
      const absStart = rule.selectorSpan.start + m.index;
      symbols.push({
        kind: 'class',
        name: `.${m[1]}`,
        uri,
        span: { start: rule.start, end: rule.end },
        nameSpan: { start: absStart, end: absStart + m[0].length },
        context: resolved,
        preview: getPreview(),
      });
    }

    // Extract #id selectors (skip SCSS #{...} and attribute strings)
    ID_RE.lastIndex = 0;
    while ((m = ID_RE.exec(maskedSel)) !== null) {
      const absStart = rule.selectorSpan.start + m.index;
      symbols.push({
        kind: 'id',
        name: `#${m[1]}`,
        uri,
        span: { start: rule.start, end: rule.end },
        nameSpan: { start: absStart, end: absStart + m[0].length },
        context: resolved,
        preview: getPreview(),
      });
    }

    // Extract SCSS %placeholder selectors
    if (ast.dialect === 'scss') {
      PLACEHOLDER_RE.lastIndex = 0;
      while ((m = PLACEHOLDER_RE.exec(selText)) !== null) {
        const absStart = rule.selectorSpan.start + m.index;
        symbols.push({
          kind: 'scss-placeholder',
          name: `%${m[1]}`,
          uri,
          span: { start: rule.start, end: rule.end },
          nameSpan: { start: absStart, end: absStart + m[0].length },
          context: resolved,
        });
      }
    }

    visitStatements(rule.body, nextChain, atContext, depth + 1);
  }

  function handleAtRule(at: AtRule, selectorChain: string[], atContext: string[], depth: number): void {
    const name = at.name;
    const prelude = at.prelude;

    if (name === 'import' || name === 'use' || name === 'forward' || name === 'reference') {
      const urlM = URL_PATH_RE.exec(prelude);
      const strM = !urlM ? STRING_PATH_RE.exec(prelude) : null;
      const target = urlM ? urlM[1] : strM ? strM[1] : undefined;
      if (target) {
        const idx = src.indexOf(target, at.preludeSpan.start);
        const asMatch = /\bas\s+([a-zA-Z0-9_-]+|\*)/.exec(prelude);
        imports.push({
          kind: name,
          target,
          span: idx >= 0 ? { start: idx, end: idx + target.length } : at.preludeSpan,
          namespace: asMatch ? asMatch[1] : undefined,
        });
      }
      return;
    }

    if (name === 'keyframes' || name === '-webkit-keyframes' || name === '-moz-keyframes') {
      const kfName = prelude.replace(/^['"]|['"]$/g, '').trim();
      if (kfName) {
        const idx = src.indexOf(kfName, at.preludeSpan.start);
        symbols.push({
          kind: 'keyframes',
          name: kfName,
          uri,
          span: { start: at.start, end: at.end },
          nameSpan: idx >= 0 ? { start: idx, end: idx + kfName.length } : at.preludeSpan,
        });
      }
      return;
    }

    if (name === 'layer') {
      if (prelude) {
        // `@layer base, components, utilities;` or `@layer components { ... }`
        let searchFrom = at.preludeSpan.start;
        for (const rawPart of prelude.split(',')) {
          const layerName = rawPart.trim();
          if (!layerName) continue;
          const idx = src.indexOf(layerName, searchFrom);
          if (idx >= 0) searchFrom = idx + layerName.length;
          symbols.push({
            kind: 'layer',
            name: layerName,
            uri,
            span: { start: at.start, end: at.end },
            nameSpan: idx >= 0 ? { start: idx, end: idx + layerName.length } : at.preludeSpan,
          });
        }
      }
      if (at.body) {
        visitStatements(at.body, selectorChain, [...atContext, `@layer ${prelude}`.trim()], depth + 1);
      }
      return;
    }

    if (name === 'property') {
      const propName = prelude.trim();
      if (propName.startsWith('--')) {
        let syntax: string | undefined;
        let inherits: boolean | undefined;
        let initialValue: string | undefined;
        if (at.body) {
          for (const d of at.body) {
            if (d.kind !== 'Declaration') continue;
            const k = d.property.toLowerCase();
            if (k === 'syntax') syntax = d.value;
            else if (k === 'inherits') inherits = d.value.toLowerCase() === 'true';
            else if (k === 'initial-value') initialValue = d.value;
          }
        }
        const idx = src.indexOf(propName, at.preludeSpan.start);
        symbols.push({
          kind: 'custom-property',
          name: propName,
          uri,
          span: { start: at.start, end: at.end },
          nameSpan: idx >= 0 ? { start: idx, end: idx + propName.length } : at.preludeSpan,
          value: initialValue,
          context: '@property',
          syntax,
          inherits,
          initialValue,
        });
      }
      return;
    }

    if (name === 'mixin' || name === 'function' || (ast.dialect === 'starfall' && name === 'macro')) {
      const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)\s*(\([^)]*\))?/.exec(prelude);
      if (m) {
        const idx = src.indexOf(m[1], at.preludeSpan.start);
        symbols.push({
          kind: name === 'macro' ? 'sf-macro' : name === 'mixin' ? 'scss-mixin' : 'scss-function',
          name: m[1],
          uri,
          span: { start: at.start, end: at.end },
          nameSpan: idx >= 0 ? { start: idx, end: idx + m[1].length } : at.preludeSpan,
          params: m[2] ?? '()',
        });
      }
      if (at.body) visitStatements(at.body, selectorChain, [...atContext, `@${name} ${m?.[1] ?? ''}`.trim()], depth + 1);
      return;
    }

    if (ast.dialect === 'starfall' && name === 'interface') {
      const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)(?:\s+extends\s+([a-zA-Z0-9_,\s-]+))?/.exec(prelude);
      if (m) {
        const ifaceName = m[1];
        const idx = src.indexOf(ifaceName, at.preludeSpan.start);
        symbols.push({
          kind: 'sf-interface',
          name: ifaceName,
          uri,
          span: { start: at.start, end: at.end },
          nameSpan: idx >= 0 ? { start: idx, end: idx + ifaceName.length } : at.preludeSpan,
          syntax: m[2]?.trim(),
        });
        if (at.body) {
          visitStatements(at.body, selectorChain, [...atContext, `@interface ${ifaceName}`], depth + 1);
        }
        return;
      }
    }

    if (ast.dialect === 'starfall' && (name === 'template' || name === 'blueprint' || (name === 'abstract' && /^(?:template|blueprint)\s+/.test(prelude)))) {
      const isAbstract = name === 'abstract' || /^abstract\s+/.test(prelude);
      const rest = name === 'abstract'
        ? prelude.replace(/^(?:template|blueprint)\s+/, '')
        : prelude.replace(/^abstract\s+/, '');
      const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)(?:\s*(\([^)]*\)))?(?:\s+extends\s+([a-zA-Z0-9_,\s-]+?))?(?:\s+implements\s+([a-zA-Z0-9_,\s-]+))?\s*$/.exec(rest);
      if (m) {
        const tplName = m[1];
        const idx = src.indexOf(tplName, at.preludeSpan.start);
        const extendsList = m[3]?.trim();
        const implList = m[4]?.trim();
        symbols.push({
          kind: 'sf-template',
          name: tplName,
          uri,
          span: { start: at.start, end: at.end },
          nameSpan: idx >= 0 ? { start: idx, end: idx + tplName.length } : at.preludeSpan,
          params: m[2],
          syntax: extendsList, // stores `extends` parent list for inheritance lookup
          value: implList ? `${isAbstract ? 'abstract; ' : ''}implements ${implList}` : isAbstract ? 'abstract' : undefined,
        });
        if (at.body) {
          visitStatements(at.body, selectorChain, [...atContext, `@template ${tplName}`], depth + 1);
        }
        return;
      }
    }

    if (ast.dialect === 'starfall' && (name === 'slot' || name === 'variant' || name === 'block')) {
      const ownerTpl = [...atContext].reverse().find((c) => c.startsWith('@template ') || c.startsWith('@interface '))?.replace(/^@(?:template|interface)\s+/, '');
      const cleanName = name === 'slot'
        ? prelude.trim().replace(/^required\s+/i, '').replace(/\s+required$/i, '').trim()
        : prelude.trim();
      if (cleanName) {
        const kind: CssSymbolKind = name === 'slot' ? 'sf-slot' : name === 'variant' ? 'sf-variant' : 'sf-block';
        const names = name === 'variant' && cleanName.includes('+')
          ? cleanName.split('+').map((s) => s.trim()).filter(Boolean)
          : [name === 'slot' && cleanName.startsWith('@') ? cleanName.slice(1) : cleanName];
        for (const n of names) {
          if (!n) continue;
          const idx = src.indexOf(n, at.preludeSpan.start);
          symbols.push({
            kind,
            name: n,
            uri,
            span: { start: at.start, end: at.end },
            nameSpan: idx >= 0 ? { start: idx, end: idx + n.length } : at.preludeSpan,
            context: ownerTpl,
          });
        }
      }
      // Also index sub-variants inside grouped `@variant tone { subtle { ... } }`
      if (name === 'variant' && at.body) {
        for (const child of at.body) {
          if (child.kind === 'Rule' && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(child.selector.trim())) {
            const sub = child.selector.trim();
            symbols.push({
              kind: 'sf-variant',
              name: sub,
              uri,
              span: { start: child.start, end: child.end },
              nameSpan: child.selectorSpan,
              context: ownerTpl ? `${ownerTpl} (${cleanName})` : cleanName,
            });
          }
        }
      }
      if (at.body) {
        visitStatements(at.body, selectorChain, [...atContext, `@${name} ${cleanName}`.trim()], depth + 1);
      }
      return;
    }

    if (at.body) {
      const label = prelude ? `@${name} ${prelude}` : `@${name}`;
      visitStatements(at.body, selectorChain, [...atContext, label], depth + 1);
    }
  }

  visitStatements(ast.body, [], []);
  return { uri, dialect: ast.dialect, symbols, imports };
}
