/**
 * Pure core CSS / SCSS / Less language service (zero `vscode` imports).
 * Provides completion, hover (with specificity, Baseline badges, Color 4 conversions,
 * WCAG contrast, px/rem conversion, and resolved var() values), signature help,
 * semantic tokens, inlay hints, document colors, definition, references, highlights,
 * rename, outline, workspace symbols, and CodeLenses.
 */
import { pathAt, walk, type AtRule, type Declaration, type Node, type Rule, type Span, type Stylesheet } from './ast';
import {
  contrastRatio, findColorsInValue, formatHex, formatHsl, formatOklch, formatRgb, parseColor, wcagRating,
  type ColorMatch, type RgbaColor,
} from './color';
import {
  AT_RULES, BASELINE_LABELS, CSS_FUNCTIONS, GLOBAL_KEYWORDS, KNOWN_PROPERTIES, mdnAtRuleUrl,
  mdnPropertyUrl, MEDIA_FEATURES, PROPERTIES, PSEUDOS,
} from './data';
import type { Index } from './index';
import { dialectForPath, type Comment, type Dialect, type Token } from './lexer';
import { parse, type ParseError } from './parser';
import { computeSelectorSpecificity, formatSpecificity, resolveNestedSelector } from './specificity';
import {
  STARFALL_DEFAULT_TOKENS, STARFALL_DIRECTIVES, STARFALL_DIRECTIVE_MAP, STARFALL_LAYERS, STARFALL_MODIFIERS,
  STARFALL_PIPES, STARFALL_PIPE_MAP, STARFALL_STATES, STARFALL_STATE_MAP, STARFALL_UI_MAP,
  STARFALL_UI_TEMPLATES, STARFALL_UTILITIES,
} from './starfall';
import { extractSymbols, type CssSymbol, type CssSymbolKind, type FileInfo } from './symbols';

export interface Doc {
  uri: string;
  src: string;
  dialect: Dialect;
  ast: Stylesheet;
  tokens: Token[];
  comments: Comment[];
  errors: ParseError[];
  info: FileInfo;
}

export function openDoc(uri: string, src: string, dialect?: Dialect): Doc {
  const d = dialect ?? dialectForPath(uri);
  const { ast, tokens, comments, errors } = parse(src, d);
  const info = extractSymbols(uri, ast, src);
  return { uri, src, dialect: d, ast, tokens, comments, errors, info };
}

export const SEMANTIC_TOKEN_TYPES = [
  'property',
  'variable',
  'class',
  'function',
  'keyword',
  'macro',
  'namespace',
] as const;

export const SEMANTIC_TOKEN_MODIFIERS = [
  'declaration',
  'deprecated',
  'readonly',
] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];
export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

export interface SemanticTokenEntry {
  start: number;
  length: number;
  type: SemanticTokenType;
  modifiers: SemanticTokenModifier[];
}

export interface CompletionEntry {
  label: string;
  kind: 'property' | 'value' | 'variable' | 'color' | 'function' | 'keyword' | 'class' | 'snippet' | 'unit';
  detail?: string;
  documentation?: string;
  insertText?: string;
  isSnippet?: boolean;
  sortText?: string;
}

export interface HoverResult {
  markdown: string;
  span: Span;
}

export interface SignatureResult {
  label: string;
  documentation: string;
  parameters: { label: string; documentation: string }[];
  activeParameter: number;
}

export interface LocationHit {
  uri: string;
  span: Span;
  isWrite?: boolean;
}

export interface OutlineSymbol {
  name: string;
  detail: string;
  kind: 'rule' | 'at-rule' | 'property' | 'keyframes' | 'mixin' | 'function' | 'variable';
  span: Span;
  selectionSpan: Span;
  children: OutlineSymbol[];
}

export interface InlayHintEntry {
  offset: number;
  label: string;
  tooltip?: string;
}

export interface CodeLensEntry {
  span: Span;
  title: string;
  kind: 'references' | 'specificity';
  targetKind?: CssSymbolKind;
  targetName?: string;
}

export interface DocumentColorEntry {
  span: Span;
  color: RgbaColor;
  isVarRef?: boolean;
}

export interface HoverOptions {
  rootFontSize?: number;
}

export interface InlayHintOptions {
  customPropertyValues?: boolean;
  pxEquivalent?: boolean;
  rootFontSize?: number;
}

export interface CodeLensOptions {
  references?: boolean;
  specificity?: boolean;
}

/** Finds the token at or immediately touching `offset` via binary search (preferring word tokens over adjacent punctuation). */
export function tokenAt(tokens: readonly Token[], offset: number): Token | undefined {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = tokens[mid];
    if (offset < t.start) hi = mid - 1;
    else if (offset > t.end) lo = mid + 1;
    else {
      if (t.kind === 'eof') return undefined;
      // When cursor sits at the exact boundary between a punctuation/delim token and an adjacent word token
      // (e.g. `.|card`, `var(|--x)`), prefer the adjacent identifier/word token.
      const isPunct = t.kind === 'delim' || t.kind === 'colon' || t.kind === 'lparen' || t.kind === 'rparen' || t.kind === 'comma' || t.kind === 'semicolon' || t.kind === 'lbrace' || t.kind === 'rbrace';
      if (isPunct && offset === t.end && mid + 1 < tokens.length && tokens[mid + 1].start === offset && tokens[mid + 1].kind !== 'eof') {
        return tokens[mid + 1];
      }
      if (isPunct && offset === t.start && mid > 0 && tokens[mid - 1].end === offset && tokens[mid - 1].kind !== 'eof') {
        return tokens[mid - 1];
      }
      return t;
    }
  }
  return undefined;
}

function selectorChainFromPath(nodes: readonly Node[]): string[] {
  const chain: string[] = [];
  for (const n of nodes) {
    if (n.kind === 'Rule') chain.push(n.selector);
  }
  return chain;
}

function findEnclosingRule(nodes: readonly Node[]): Rule | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (nodes[i].kind === 'Rule') return nodes[i] as Rule;
  }
  return undefined;
}

function fuzzyMatch(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  if (!q) return 1;
  if (c === q) return 100;
  if (c.startsWith(q)) return 80;
  const idx = c.indexOf(q);
  if (idx >= 0) return 60 - Math.min(idx, 20);
  let qi = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci++) {
    if (c[ci] === q[qi]) qi++;
  }
  return qi === q.length ? 30 : 0;
}

export class Service {
  constructor(readonly index: Index) {}

  /** Resolves the symbol target (kind + name) under `offset` for definition, references, highlights, rename. */
  targetAt(doc: Doc, offset: number): { kind: CssSymbolKind; name: string; span: Span } | undefined {
    const tok = tokenAt(doc.tokens, offset);
    if (!tok) return undefined;

    if (tok.kind === 'ident' && tok.text.startsWith('--')) {
      return { kind: 'custom-property', name: tok.text, span: { start: tok.start, end: tok.end } };
    }
    if (tok.kind === 'var-scss') {
      return { kind: 'scss-var', name: tok.text, span: { start: tok.start, end: tok.end } };
    }
    if (tok.kind === 'placeholder') {
      return { kind: 'scss-placeholder', name: tok.text, span: { start: tok.start, end: tok.end } };
    }
    if (doc.dialect === 'less' && tok.kind === 'at-keyword' && !AT_RULES.has(tok.text.slice(1).toLowerCase())) {
      return { kind: 'less-var', name: tok.text, span: { start: tok.start, end: tok.end } };
    }
    if (tok.kind === 'hash' && !parseColor(tok.text)) {
      return { kind: 'id', name: tok.text, span: { start: tok.start, end: tok.end } };
    }

    const nodes = pathAt(doc.ast, offset);
    const leaf = nodes[nodes.length - 1];

    // Class selector `.foo` (only in selector/extend/scope context, never SCSS `math.div(...)` in values!)
    if (tok.kind === 'ident' && tok.start > 0 && doc.src[tok.start - 1] === '.') {
      const inDeclValue = leaf?.kind === 'Declaration' && offset >= leaf.valueSpan.start;
      if (!inDeclValue) {
        return { kind: 'class', name: `.${tok.text}`, span: { start: tok.start - 1, end: tok.end } };
      }
    }

    if (leaf?.kind === 'AtRule') {
      if (leaf.name === 'keyframes' || leaf.name === '-webkit-keyframes') {
        if (tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
          return { kind: 'keyframes', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
      }
      if (leaf.name === 'layer' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'layer', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (leaf.name === 'container' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        if (this.index.find('container', tok.text).length > 0) {
          return { kind: 'container', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
      }
      if ((leaf.name === 'include' || leaf.name === 'mixin') && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        if (doc.dialect === 'starfall' && leaf.name === 'include' && this.index.find('sf-macro', tok.text).length > 0) {
          return { kind: 'sf-macro', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
        return { kind: 'scss-mixin', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (doc.dialect === 'starfall' && leaf.name === 'interface' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end && tok.text !== 'extends') {
        return { kind: 'sf-interface', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (doc.dialect === 'starfall' && (leaf.name === 'template' || leaf.name === 'blueprint' || leaf.name === 'abstract' || leaf.name === 'use' || leaf.name === 'contains') && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        if (tok.text !== 'extends' && tok.text !== 'implements' && tok.text !== 'abstract' && tok.text !== 'template' && tok.text !== 'blueprint' && tok.text !== 'required') {
          if (this.index.find('sf-interface', tok.text).length > 0) {
            return { kind: 'sf-interface', name: tok.text, span: { start: tok.start, end: tok.end } };
          }
          return { kind: 'sf-template', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
      }
      if (doc.dialect === 'starfall' && leaf.name === 'macro' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'sf-macro', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (doc.dialect === 'starfall' && leaf.name === 'slot' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'sf-slot', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (doc.dialect === 'starfall' && leaf.name === 'variant' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'sf-variant', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (doc.dialect === 'starfall' && leaf.name === 'block' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'sf-block', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
      if (leaf.name === 'function' && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        return { kind: 'scss-function', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
    }

    if (leaf?.kind === 'Declaration' && tok.kind === 'ident' && offset >= leaf.valueSpan.start && offset <= leaf.valueSpan.end) {
      const prop = leaf.property.toLowerCase();
      if (prop === 'animation' || prop === 'animation-name') {
        if (this.index.find('keyframes', tok.text).length > 0) {
          return { kind: 'keyframes', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
      }
      if (prop === 'container' || prop === 'container-name') {
        if (this.index.find('container', tok.text).length > 0) {
          return { kind: 'container', name: tok.text, span: { start: tok.start, end: tok.end } };
        }
      }
      if (this.index.find('scss-function', tok.text).length > 0) {
        return { kind: 'scss-function', name: tok.text, span: { start: tok.start, end: tok.end } };
      }
    }

    return undefined;
  }

  hover(doc: Doc, offset: number, opts: HoverOptions = {}): HoverResult | undefined {
    const rawRoot = opts.rootFontSize ?? 16;
    const rootFontSize = Number.isFinite(rawRoot) && rawRoot > 0 ? rawRoot : 16;
    const nodes = pathAt(doc.ast, offset);
    const leaf = nodes[nodes.length - 1];
    const tok = tokenAt(doc.tokens, offset);

    // 1. Custom property `--foo` (declaration or var(--foo, fallback) reference)
    if (tok && tok.kind === 'ident' && tok.text.startsWith('--')) {
      const resolved = this.index.resolveCustomProperty(tok.text, doc.uri);
      if (resolved.all.length === 0) {
        // Fallback-aware hover for `var(--undefined-token, fallback)`
        if (leaf?.kind === 'Declaration' && leaf.value) {
          const fbRe = new RegExp(`var\\(\\s*${tok.text.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\s*,\\s*([^)]+)\\)`);
          const fb = fbRe.exec(leaf.value);
          if (fb) {
            const fbVal = fb[1].trim();
            const lines = [`\`\`\`css\n${tok.text} (fallback: ${fbVal})\n\`\`\``];
            const fbColor = parseColor(fbVal);
            if (fbColor) {
              lines.push([
                '**Fallback Color**',
                `**Hex** \`${formatHex(fbColor)}\``,
                `**RGB** \`${formatRgb(fbColor)}\``,
                `**OKLCH** \`${formatOklch(fbColor)}\``,
              ].join('  \n'));
            }
            return { markdown: lines.join('\n\n'), span: { start: tok.start, end: tok.end } };
          }
        }
        return undefined;
      }
      const primary = resolved.primary!;
      const directVal = primary.value ?? primary.initialValue ?? '';
      const finalVal = resolved.resolvedValue ?? directVal;
      const lines: string[] = [`\`\`\`css\n${primary.name}: ${directVal};\n\`\`\``];
      if (resolved.chain.length > 0 && finalVal !== directVal) {
        lines.push(`**Resolves to:** \`${resolved.chain.join(' -> ')}\` = \`${finalVal}\``);
      }
      if (primary.syntax) {
        lines.push(`**@property** \`syntax: ${primary.syntax}\` · \`inherits: ${primary.inherits ?? true}\``);
      }
      const color = finalVal ? parseColor(finalVal) : undefined;
      if (color) {
        lines.push([
          `**Hex** \`${formatHex(color)}\``,
          `**RGB** \`${formatRgb(color)}\``,
          `**OKLCH** \`${formatOklch(color)}\``,
        ].join('  \n'));
        if (leaf?.kind === 'Declaration') {
          const contrastLine = this.ruleContrastLine(nodes, leaf.property.toLowerCase(), color, doc.uri);
          if (contrastLine) lines.push(contrastLine);
        }
      }
      if (resolved.all.length > 1) {
        lines.push(`Defined in ${resolved.all.length} places:`);
        for (const def of resolved.all.slice(0, 6)) {
          const ctx = def.context ? ` in \`${def.context}\`` : '';
          lines.push(`- \`${def.value ?? ''}\`${ctx}`);
        }
      } else if (primary.context) {
        lines.push(`Declared in \`${primary.context}\``);
      }
      return { markdown: lines.join('\n\n'), span: { start: tok.start, end: tok.end } };
    }

    // 2. SCSS / Starfall variable, mixin, placeholder, or Less variable
    if (tok && (tok.kind === 'var-scss' || tok.kind === 'placeholder' || (doc.dialect === 'less' && tok.kind === 'at-keyword' && !AT_RULES.has(tok.text.slice(1).toLowerCase())))) {
      const kind: CssSymbolKind =
        tok.kind === 'var-scss' ? 'scss-var'
          : tok.kind === 'placeholder' ? 'scss-placeholder'
            : 'less-var';
      const defs = this.index.find(kind, tok.text);
      if (defs.length === 0) {
        if (doc.dialect === 'starfall' && tok.kind === 'var-scss') {
          const defTok = STARFALL_DEFAULT_TOKENS.find((t) => t.name === tok.text);
          if (defTok) {
            return {
              markdown: `\`\`\`css\n${defTok.name}\n\`\`\`\n\n${defTok.description}`,
              span: { start: tok.start, end: tok.end },
            };
          }
        }
        return undefined;
      }
      const d = defs[0];
      const val = d.value ? `: ${d.value}` : '';
      const lines = [`\`\`\`scss\n${d.name}${val}\n\`\`\``];
      const parsedColor = d.value ? parseColor(d.value) : undefined;
      if (parsedColor) {
        lines.push([
          `**Hex** \`${formatHex(parsedColor)}\``,
          `**RGB** \`${formatRgb(parsedColor)}\``,
          `**OKLCH** \`${formatOklch(parsedColor)}\``,
        ].join('  \n'));
      }
      lines.push(`Defined in ${defs.length} location${defs.length > 1 ? 's' : ''}.`);
      return {
        markdown: lines.join('\n\n'),
        span: { start: tok.start, end: tok.end },
      };
    }

    // 3. At-rule hover (`@layer`, `@container`, `@scope`, `@property`, `@media`, Starfall `@template`/`@state`/`@block`/`@slot`/`@variant`/`@macro`, etc.)
    if (leaf?.kind === 'AtRule') {
      if (offset >= leaf.nameSpan.start && offset <= leaf.nameSpan.end) {
        if (doc.dialect === 'starfall') {
          const sfDir = STARFALL_DIRECTIVE_MAP.get(leaf.name);
          if (sfDir) {
            return {
              markdown: `\`\`\`css\n${sfDir.syntax}\n\`\`\`\n\n${sfDir.description}`,
              span: leaf.nameSpan,
            };
          }
        }
        const info = AT_RULES.get(leaf.name);
        if (!info) return undefined;
        const lines: string[] = [`\`\`\`css\n${info.syntax ?? `@${info.name}`}\n\`\`\``, info.description];
        if (info.baseline) lines.push(`**Support:** ${BASELINE_LABELS[info.baseline]}`);
        if (info.dialect === 'css') lines.push(`[MDN Reference](${mdnAtRuleUrl(info.name)})`);
        return { markdown: lines.join('\n\n'), span: leaf.nameSpan };
      }
      if (tok && tok.kind === 'ident' && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
        if (doc.dialect === 'starfall') {
          if (leaf.name === 'state') {
            const rawState = tok.text.toLowerCase();
            const isNeg = rawState.startsWith('not-');
            const baseState = isNeg ? rawState.slice(4) : rawState;
            const stInfo = STARFALL_STATE_MAP.get(baseState);
            if (stInfo) {
              const sel = isNeg ? `:not(${stInfo.selector})` : stInfo.selector;
              return {
                markdown: `\`\`\`css\n@state ${rawState}\n\`\`\`\n\nCompiles to \`${sel}\`\n\n${stInfo.description}`,
                span: { start: tok.start, end: tok.end },
              };
            }
          }
          if ((leaf.name === 'interface' || leaf.name === 'template' || leaf.name === 'blueprint' || leaf.name === 'abstract' || leaf.name === 'use' || leaf.name === 'contains') && tok.text !== 'extends' && tok.text !== 'implements' && tok.text !== 'abstract' && tok.text !== 'template' && tok.text !== 'blueprint' && tok.text !== 'required') {
            const wsIface = this.index.find('sf-interface', tok.text)[0];
            if (wsIface) {
              const ext = wsIface.syntax ? ` extends ${wsIface.syntax}` : '';
              const slots = this.index.allOfKind('sf-slot').filter((s) => s.context === tok.text).map((s) => `@${s.name}`);
              const blocks = this.index.allOfKind('sf-block').filter((b) => b.context === tok.text).map((b) => b.name);
              const parts = [`\`\`\`css\n@interface ${wsIface.name}${ext}\n\`\`\``, 'StarfallCSS compile-time template contract.'];
              if (blocks.length > 0) parts.push(`**Blocks:** ${blocks.slice(0, 10).map((b) => `\`${b}\``).join(', ')}`);
              if (slots.length > 0) parts.push(`**Slots:** ${slots.slice(0, 10).map((s) => `\`${s}\``).join(', ')}`);
              return { markdown: parts.join('\n\n'), span: { start: tok.start, end: tok.end } };
            }
            const wsTpl = this.index.find('sf-template', tok.text)[0];
            const uiTpl = STARFALL_UI_MAP.get(tok.text);
            if (wsTpl) {
              const ext = wsTpl.syntax ? ` extends ${wsTpl.syntax}` : '';
              const isAbs = wsTpl.value?.startsWith('abstract') ? '@abstract ' : '';
              const implMatch = /implements\s+(.+)$/.exec(wsTpl.value ?? '');
              const impl = implMatch ? ` implements ${implMatch[1]}` : '';
              const variants = this.index.allOfKind('sf-variant').filter((v) => v.context === tok.text || v.context?.startsWith(`${tok.text} (`)).map((v) => v.name);
              const slots = this.index.allOfKind('sf-slot').filter((s) => s.context === tok.text).map((s) => `@${s.name}`);
              const parts = [`\`\`\`css\n${isAbs}@template ${wsTpl.name}${wsTpl.params ?? ''}${ext}${impl}\n\`\`\``];
              if (variants.length > 0) parts.push(`**Variants:** ${variants.slice(0, 10).map((v) => `\`${v}\``).join(', ')}`);
              if (slots.length > 0) parts.push(`**Slots:** ${slots.slice(0, 10).map((s) => `\`${s}\``).join(', ')}`);
              return { markdown: parts.join('\n\n'), span: { start: tok.start, end: tok.end } };
            }
            if (uiTpl) {
              const parts = [`\`\`\`css\n@template ${uiTpl.name}${uiTpl.params ?? ''}${uiTpl.extends ? ` extends ${uiTpl.extends}` : ''}\n\`\`\``, uiTpl.description];
              if (uiTpl.variants.length > 0) parts.push(`**Variants:** ${uiTpl.variants.map((v) => `\`${v}\``).join(', ')}`);
              if (uiTpl.slots.length > 0) parts.push(`**Slots:** ${uiTpl.slots.map((s) => `\`@${s}\``).join(', ')}`);
              return { markdown: parts.join('\n\n'), span: { start: tok.start, end: tok.end } };
            }
          }
          if (leaf.name === 'include' || leaf.name === 'macro') {
            const wsMac = this.index.find('sf-macro', tok.text)[0];
            if (wsMac) {
              return {
                markdown: `\`\`\`css\n@macro ${wsMac.name}${wsMac.params ?? '()'}\n\`\`\`\n\nStarfallCSS macro.`,
                span: { start: tok.start, end: tok.end },
              };
            }
          }
          if (leaf.name === 'slot' && tok.text !== 'required') {
            const slotName = tok.text.startsWith('@') ? tok.text.slice(1) : tok.text;
            const ownerTpl = [...nodes].reverse().find((n): n is AtRule => n.kind === 'AtRule' && (n.name === 'template' || n.name === 'abstract'));
            const tplName = ownerTpl ? /^(?:(?:template|blueprint|abstract)\s+)*([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(ownerTpl.prelude)?.[1] : undefined;
            const scopeLine = tplName
              ? `@scope ([data-sf~="${tplName}"]) to ([data-sf~="${tplName}"]) { [data-sf~="@${slotName}"] { ... } }`
              : `[data-sf~="@${slotName}"] { ... }`;
            return {
              markdown: `\`\`\`css\n@layer sf.slots {\n  ${scopeLine}\n}\n\`\`\`\n\nDonut-scoped StarfallCSS slot (\`data-sf="@${slotName}"\`).`,
              span: { start: tok.start, end: tok.end },
            };
          }
          if (leaf.name === 'variant') {
            const ownerTpl = [...nodes].reverse().find((n): n is AtRule => n.kind === 'AtRule' && (n.name === 'template' || n.name === 'abstract'));
            const tplName = ownerTpl ? /^(?:(?:template|blueprint|abstract)\s+)*([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(ownerTpl.prelude)?.[1] : undefined;
            const sel = tplName
              ? `[data-sf~="${tplName}"][data-sf~="${tok.text}"]`
              : `[data-sf~="${tok.text}"]`;
            return {
              markdown: `\`\`\`css\n@layer sf.variants {\n  ${sel} { ... }\n}\n\`\`\`\n\nScoped StarfallCSS variant.`,
              span: { start: tok.start, end: tok.end },
            };
          }
        }
        if (leaf.name === 'layer') {
          const defs = this.index.find('layer', tok.text);
          if (defs.length > 0) {
            return {
              markdown: `\`\`\`css\n@layer ${tok.text}\n\`\`\`\n\nCascade layer referenced in ${defs.length} location${defs.length > 1 ? 's' : ''}.`,
              span: { start: tok.start, end: tok.end },
            };
          }
        }
        if (leaf.name === 'container') {
          const defs = this.index.find('container', tok.text);
          if (defs.length > 0) {
            return {
              markdown: `\`\`\`css\ncontainer-name: ${tok.text};\n\`\`\`\n\nQuery container declared in ${defs.length} location${defs.length > 1 ? 's' : ''}.`,
              span: { start: tok.start, end: tok.end },
            };
          }
        }
      }
    }

    // 4. Declaration property or value hover
    if (leaf?.kind === 'Declaration') {
      // Property name hover
      if (offset >= leaf.propertySpan.start && offset <= leaf.propertySpan.end) {
        const prop = leaf.property.toLowerCase();
        const info = PROPERTIES.get(prop);
        if (!info) return undefined;
        const lines: string[] = [`\`\`\`css\n${info.name}\n\`\`\``, info.description];
        const meta: string[] = [];
        if (info.initial) meta.push(`Initial: \`${info.initial}\``);
        if (info.inherited !== undefined) meta.push(`Inherited: \`${info.inherited ? 'yes' : 'no'}\``);
        if (info.baseline) meta.push(BASELINE_LABELS[info.baseline]);
        if (meta.length > 0) lines.push(meta.join(' · '));
        lines.push(`[MDN Reference](${mdnPropertyUrl(info.name)})`);
        return { markdown: lines.join('\n\n'), span: leaf.propertySpan };
      }

      // Value hover: color conversion + WCAG contrast
      if (offset >= leaf.valueSpan.start && offset <= leaf.valueSpan.end) {
        const colors = findColorsInValue(leaf.value, leaf.valueSpan.start);
        for (const cm of colors) {
          if (offset >= cm.start && offset <= cm.end) {
            const sections: string[] = [
              [
                `**Hex** \`${formatHex(cm.color)}\``,
                `**RGB** \`${formatRgb(cm.color)}\``,
                `**HSL** \`${formatHsl(cm.color)}\``,
                `**OKLCH** \`${formatOklch(cm.color)}\``,
              ].join('  \n'),
            ];
            // Check sibling color/background-color in enclosing rule for live WCAG contrast (supports var() too!)
            const contrastLine = this.ruleContrastLine(nodes, leaf.property.toLowerCase(), cm.color, doc.uri);
            if (contrastLine) sections.push(contrastLine);
            return { markdown: sections.join('\n\n'), span: { start: cm.start, end: cm.end } };
          }
        }

        // Unit conversion hover (`rem` <-> `px`)
        if (tok && tok.kind === 'dimension') {
          const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em)$/i.exec(tok.text);
          if (m) {
            const num = parseFloat(m[1]);
            const unit = m[2].toLowerCase();
            if (unit === 'rem' || unit === 'em') {
              const px = Number((num * rootFontSize).toFixed(2));
              return {
                markdown: `\`${tok.text}\` = **${px}px** *(root font size: ${rootFontSize}px)*`,
                span: { start: tok.start, end: tok.end },
              };
            }
            if (unit === 'px') {
              const rem = Number((num / rootFontSize).toFixed(4));
              return {
                markdown: `\`${tok.text}\` = **${rem}rem** *(root font size: ${rootFontSize}px)*`,
                span: { start: tok.start, end: tok.end },
              };
            }
          }
        }

        // StarfallCSS pipe filter hover (`$color.primary | alpha(40%)`, `210px | fluid(270px) | autofit`)
        if (doc.dialect === 'starfall' && tok && tok.kind === 'ident' && leaf.value.includes('|')) {
          const pipeInfo = STARFALL_PIPE_MAP.get(tok.text.toLowerCase());
          if (pipeInfo) {
            return {
              markdown: `\`\`\`css\n| ${pipeInfo.signature}\n\`\`\`\n\n${pipeInfo.description}\n\n**Compiles to:** \`${pipeInfo.output}\``,
              span: { start: tok.start, end: tok.end },
            };
          }
        }

        // CSS function hover
        if (tok && tok.kind === 'ident') {
          const fnInfo = CSS_FUNCTIONS.get(tok.text.toLowerCase());
          if (fnInfo) {
            const lines = [`\`\`\`css\n${fnInfo.signature}\n\`\`\``, fnInfo.description];
            if (fnInfo.baseline) lines.push(`**Support:** ${BASELINE_LABELS[fnInfo.baseline]}`);
            return { markdown: lines.join('\n\n'), span: { start: tok.start, end: tok.end } };
          }
          // @keyframes hover on `animation` / `animation-name`
          const prop = leaf.property.toLowerCase();
          if (prop === 'animation' || prop === 'animation-name') {
            const kfs = this.index.find('keyframes', tok.text);
            if (kfs.length > 0) {
              return {
                markdown: `\`\`\`css\n@keyframes ${tok.text}\n\`\`\`\n\nDefined in ${kfs.length} location${kfs.length > 1 ? 's' : ''}.`,
                span: { start: tok.start, end: tok.end },
              };
            }
          }
        }
      }
    }

    // 5. Selector hover: exact Selectors Level 4 specificity + resolved nested selector + pseudo docs
    if (leaf?.kind === 'Rule' && offset >= leaf.selectorSpan.start && offset <= leaf.selectorSpan.end) {
      const chain = selectorChainFromPath(nodes);
      const resolved = resolveNestedSelector(chain);
      const sp = computeSelectorSpecificity(resolved);
      const lines = [
        `\`\`\`css\n${resolved}\n\`\`\``,
        `**Selector Specificity:** \`${formatSpecificity(sp)}\` *(IDs: ${sp[0]}, Classes/Attrs/Pseudos: ${sp[1]}, Types/Elements: ${sp[2]})*`,
      ];
      if (tok && tok.kind === 'ident' && tok.start > 0 && doc.src[tok.start - 1] === ':') {
        const isDouble = tok.start > 1 && doc.src[tok.start - 2] === ':';
        const prefix = isDouble ? '::' : ':';
        const key = `${prefix}${tok.text.toLowerCase()}`;
        const pInfo = PSEUDOS.find((p) => p.name === key || p.name === `${key}()`);
        if (pInfo) {
          const badge = pInfo.baseline ? ` *(${BASELINE_LABELS[pInfo.baseline]})*` : '';
          lines.push(`**\`${pInfo.name}\`**${badge}: ${pInfo.description}`);
        }
      }
      if (chain.length > 1) {
        lines.push(`Resolved from ${chain.length} nested rules.`);
      }
      return { markdown: lines.join('\n\n'), span: leaf.selectorSpan };
    }

    return undefined;
  }

  complete(doc: Doc, offset: number): CompletionEntry[] {
    const nodes = pathAt(doc.ast, offset);
    const leaf = nodes[nodes.length - 1];
    const lineStart = Math.max(0, doc.src.lastIndexOf('\n', offset - 1) + 1);
    const beforeCursor = doc.src.slice(lineStart, offset);

    // 1. Inside var(--...) -> custom properties with resolved values
    const varMatch = /var\(\s*(--[a-zA-Z0-9_-]*)?$/.exec(beforeCursor);
    if (varMatch) {
      return this.completeCustomProperties(varMatch[1] ?? '', false);
    }

    // 1b. Typing `--token` directly in a declaration value -> auto-wrap in `var(--token)`!
    const bareVarMatch = /:\s*[^;{}]*\s*(--[a-zA-Z0-9_-]*)$/.exec(beforeCursor);
    if (bareVarMatch && !beforeCursor.trimStart().startsWith('--')) {
      return this.completeCustomProperties(bareVarMatch[1], true);
    }

    // 2. At-rule completion after `@`
    if (/(?:^|\s)@[a-zA-Z-]*$/.test(beforeCursor)) {
      const out: CompletionEntry[] = [];
      for (const info of AT_RULES.values()) {
        if (info.dialect === 'scss' && doc.dialect !== 'scss') continue;
        if (info.dialect === 'less' && doc.dialect !== 'less') continue;
        out.push({
          label: `@${info.name}`,
          kind: 'keyword',
          detail: info.baseline ? BASELINE_LABELS[info.baseline] : info.dialect?.toUpperCase(),
          documentation: info.description,
        });
      }
      if (doc.dialect === 'starfall') {
        for (const sf of STARFALL_DIRECTIVES) {
          out.push({
            label: `@${sf.name}`,
            kind: 'keyword',
            detail: 'StarfallCSS',
            documentation: sf.description,
          });
        }
      }
      if (doc.dialect === 'less') {
        let added = 0;
        for (const name of this.index.namesOf('less-var')) {
          const def = this.index.find('less-var', name)[0];
          out.push({ label: name, kind: 'variable', detail: def?.value });
          if (++added >= 200) break;
        }
      }
      return out;
    }

    // 2a-2. StarfallCSS `implements ` or `@interface ... extends ` -> workspace `@interface` contracts
    if (doc.dialect === 'starfall' && (/\bimplements\s+[a-zA-Z0-9_,\s-]*$/.test(beforeCursor) || (/@interface\b/.test(beforeCursor) && /\bextends\s+[a-zA-Z0-9_,\s-]*$/.test(beforeCursor)))) {
      const out: CompletionEntry[] = [];
      for (const name of this.index.namesOf('sf-interface')) {
        const def = this.index.find('sf-interface', name)[0];
        out.push({
          label: name,
          kind: 'class',
          detail: def?.syntax ? `@interface extends ${def.syntax}` : '@interface contract',
        });
        if (out.length >= 200) break;
      }
      return out;
    }

    // 2a-3. StarfallCSS `@theme ` -> theme modes & density scopes
    if (doc.dialect === 'starfall' && /@theme\s+[a-zA-Z0-9_:-]*$/.test(beforeCursor)) {
      return [
        { label: 'dark', kind: 'keyword', detail: 'Dark-mode theme overrides' },
        { label: 'light', kind: 'keyword', detail: 'Light-mode theme overrides' },
        { label: 'bridge', kind: 'keyword', detail: 'Single-source runtime token bridge (light + dark)' },
        { label: 'all', kind: 'keyword', detail: 'Apply tokens across all theme modes' },
        { label: 'density:compact', kind: 'keyword', detail: 'Density-scoped overrides ([data-density="compact"])' },
      ];
    }

    // 2b. StarfallCSS `extends ` / `@use ` / `@contains ` -> workspace + starfall:ui templates
    if (doc.dialect === 'starfall' && (/\bextends\s+[a-zA-Z0-9_,\s-]*$/.test(beforeCursor) || /@(?:use|contains)\s+(?:required\s+)?[a-zA-Z0-9_@,\s-]*$/.test(beforeCursor))) {
      const out: CompletionEntry[] = [];
      const seen = new Set<string>();
      for (const name of this.index.namesOf('sf-template')) {
        seen.add(name);
        const def = this.index.find('sf-template', name)[0];
        out.push({
          label: name,
          kind: 'class',
          detail: `@template ${name}${def?.params ?? ''}`,
        });
        if (out.length >= 200) break;
      }
      for (const ui of STARFALL_UI_TEMPLATES) {
        if (seen.has(ui.name)) continue;
        out.push({
          label: ui.name,
          kind: 'class',
          detail: `starfall:ui ${ui.params ?? ''}`.trim(),
          documentation: ui.description,
        });
      }
      return out;
    }

    // 2c. StarfallCSS `@state ` -> supported state names
    if (doc.dialect === 'starfall' && /@state\s+[a-zA-Z0-9_-]*$/.test(beforeCursor)) {
      return STARFALL_STATES.map((s) => ({
        label: s.name,
        kind: 'keyword' as const,
        detail: s.selector,
        documentation: s.description,
      }));
    }

    // 2c-2. StarfallCSS `@block ` inside `@template child extends parent` -> parent `@block` names
    if (doc.dialect === 'starfall' && /@block\s+[a-zA-Z0-9_-]*$/.test(beforeCursor)) {
      const enclosingTpl = [...nodes].reverse().find((n): n is AtRule => n.kind === 'AtRule' && n.name === 'template');
      if (enclosingTpl) {
        const extMatch = /\bextends\s+([a-zA-Z0-9_,\s-]+)/.exec(enclosingTpl.prelude);
        if (extMatch) {
          const parents = extMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
          const visited = new Set<string>(parents);
          const queue = [...parents];
          for (let hop = 0; hop < 6 && queue.length > 0; hop++) {
            const cur = queue.shift()!;
            const ws = this.index.find('sf-template', cur)[0];
            if (ws?.syntax) {
              for (const p of ws.syntax.split(',').map((s) => s.trim()).filter(Boolean)) {
                if (!visited.has(p)) { visited.add(p); queue.push(p); }
              }
            }
            const ui = STARFALL_UI_MAP.get(cur);
            if (ui?.extends && !visited.has(ui.extends)) { visited.add(ui.extends); queue.push(ui.extends); }
          }
          const out: CompletionEntry[] = [];
          const seen = new Set<string>();
          for (const pName of visited) {
            for (const b of this.index.allOfKind('sf-block')) {
              if (b.context === pName && !seen.has(b.name)) {
                seen.add(b.name);
                out.push({ label: b.name, kind: 'keyword', detail: `@block from ${pName}` });
              }
            }
            const ui = STARFALL_UI_MAP.get(pName);
            if (ui?.blocks) {
              for (const bn of ui.blocks) {
                if (!seen.has(bn)) {
                  seen.add(bn);
                  out.push({ label: bn, kind: 'keyword', detail: `@block from ${ui.name}` });
                }
              }
            }
          }
          if (out.length > 0) return out;
        }
      }
    }

    // 2c-3. StarfallCSS `@default ` inside `@template` -> enclosing/inherited `@variant` names
    if (doc.dialect === 'starfall' && /@default\s+[^;]*$/.test(beforeCursor)) {
      const enclosingTpl = [...nodes].reverse().find((n): n is AtRule => n.kind === 'AtRule' && n.name === 'template');
      if (enclosingTpl) {
        const m = /^([a-zA-Z_-][a-zA-Z0-9_-]*)/.exec(enclosingTpl.prelude);
        if (m) {
          const tplName = m[1];
          const out: CompletionEntry[] = [];
          const seen = new Set<string>();
          for (const v of this.index.allOfKind('sf-variant')) {
            if ((v.context === tplName || v.context?.startsWith(`${tplName} (`)) && !seen.has(v.name)) {
              seen.add(v.name);
              out.push({ label: v.name, kind: 'value', detail: `@variant of ${tplName}` });
            }
          }
          if (out.length > 0) return out;
        }
      }
    }

    // 2c-4. StarfallCSS `@layer ` and `@raw(` -> 8-tier cascade layer names
    if (doc.dialect === 'starfall' && /@layer\s+[a-zA-Z0-9_.-]*$/.test(beforeCursor)) {
      return STARFALL_LAYERS.map((l) => ({
        label: l.name,
        kind: 'keyword' as const,
        detail: `StarfallCSS cascade tier (${l.tier})`,
        documentation: l.description,
      }));
    }
    if (doc.dialect === 'starfall' && /@raw\(\s*[a-zA-Z0-9_.-]*$/.test(beforeCursor)) {
      return STARFALL_LAYERS.map((l) => ({
        label: l.tier,
        kind: 'keyword' as const,
        detail: `@layer ${l.name}`,
        documentation: l.description,
      }));
    }

    // 2d. StarfallCSS `@apply ` -> canonical utilities & modifiers
    if (doc.dialect === 'starfall' && /@apply\s+[^;]*$/.test(beforeCursor)) {
      const out: CompletionEntry[] = [];
      for (const u of STARFALL_UTILITIES) {
        out.push({ label: u.token, kind: 'value', detail: u.category, documentation: `\`${u.css}\`` });
      }
      for (const m of STARFALL_MODIFIERS) {
        out.push({ label: m.prefix, kind: 'keyword', detail: `@layer ${m.layer}`, documentation: m.description });
      }
      return out;
    }

    // 2e. StarfallCSS pipe filter completion after `|` in a declaration value
    if (doc.dialect === 'starfall' && /:\s*[^;{}]*\|\s*[a-zA-Z-]*$/.test(beforeCursor)) {
      return STARFALL_PIPES.map((p) => ({
        label: p.name,
        kind: 'function' as const,
        detail: p.signature,
        documentation: `${p.description}\n\nCompiles to: \`${p.output}\``,
        insertText: p.insertText,
        isSnippet: p.insertText.includes('$1'),
      }));
    }

    // 3. SCSS `@include ` -> mixins (and Starfall `@macro`s)
    if (/@include\s+[a-zA-Z0-9_-]*$/.test(beforeCursor)) {
      const out: CompletionEntry[] = [];
      if (doc.dialect === 'starfall') {
        for (const name of this.index.namesOf('sf-macro')) {
          const def = this.index.find('sf-macro', name)[0];
          out.push({
            label: name,
            kind: 'function',
            detail: `@macro ${name}${def?.params ?? '()'}`,
          });
          if (out.length >= 200) break;
        }
      }
      for (const name of this.index.namesOf('scss-mixin')) {
        const def = this.index.find('scss-mixin', name)[0];
        out.push({
          label: name,
          kind: 'function',
          detail: `@mixin ${name}${def?.params ?? '()'}`,
        });
        if (out.length >= 200) break;
      }
      return out;
    }

    // 3b. Inside `@media (...)` or `@container (...)` prelude -> media/container feature completions
    if (leaf?.kind === 'AtRule' && (leaf.name === 'media' || leaf.name === 'container') && offset >= leaf.preludeSpan.start && offset <= leaf.preludeSpan.end) {
      if (/\(\s*[a-zA-Z-]*$/.test(beforeCursor)) {
        return MEDIA_FEATURES.map((f) => ({
          label: f.name,
          kind: 'property' as const,
          detail: f.values ? f.values.join(' | ') : 'range / length',
          documentation: f.description,
        }));
      }
    }

    // 3c. Relative stylesheet path completion inside `@import '...'` / `@use '...'` / `@forward '...'`
    const impPathMatch = /@(?:import|use|forward|reference)\s+(?:url\(\s*)?['"]([^'"]*)$/.exec(beforeCursor);
    if (impPathMatch) {
      return this.completeImportPaths(doc.uri, impPathMatch[1]);
    }

    // 4. SCSS `@extend %` -> placeholders
    if (/@extend\s+%[a-zA-Z0-9_-]*$/.test(beforeCursor)) {
      const out: CompletionEntry[] = [];
      for (const name of this.index.namesOf('scss-placeholder')) {
        out.push({
          label: name,
          kind: 'class',
          detail: 'SCSS placeholder',
        });
        if (out.length >= 200) break;
      }
      return out;
    }

    // 5. Inside declaration value (after `:`)
    if (leaf?.kind === 'Declaration' && offset > leaf.propertySpan.end) {
      return this.completePropertyValue(leaf.property.toLowerCase(), doc);
    }

    // Also handle incomplete declaration being typed like `display: ` inside a Rule
    const inRuleDecl = /^\s*([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^;{}]*)$/.exec(beforeCursor);
    if (inRuleDecl && (leaf?.kind === 'Rule' || leaf?.kind === 'AtRule')) {
      return this.completePropertyValue(inRuleDecl[1].toLowerCase(), doc);
    }

    // 6. Pseudo-class / pseudo-element completion after `:` in selector position
    if (/(?:^|[^\s;])::?[a-zA-Z-]*$/.test(beforeCursor) && leaf?.kind !== 'Declaration') {
      return PSEUDOS.map((p) => ({
        label: p.name,
        kind: 'keyword',
        detail: p.baseline ? BASELINE_LABELS[p.baseline] : undefined,
        documentation: p.description,
      }));
    }

    // 7. Property name completion inside a Rule or @property/@font-face/@page block
    if (leaf?.kind === 'Rule' || (leaf?.kind === 'AtRule' && leaf.body !== undefined) || leaf?.kind === 'Declaration') {
      const out: CompletionEntry[] = [];
      for (const prop of KNOWN_PROPERTIES) {
        const info = PROPERTIES.get(prop);
        out.push({
          label: prop,
          kind: 'property',
          detail: info?.initial ? `initial: ${info.initial}` : undefined,
          documentation: info?.description,
          insertText: `${prop}: $0;`,
          isSnippet: true,
        });
      }
      // Include custom properties only when typing a `-` prefix to keep completion <1ms on huge token libraries
      const propPrefixMatch = /^\s*(-[a-zA-Z0-9_-]*)$/.exec(beforeCursor);
      if (propPrefixMatch) {
        for (const cp of this.completeCustomProperties(propPrefixMatch[1], false)) {
          out.push(cp);
        }
      }
      return out;
    }

    return [];
  }

  private completeImportPaths(currentUri: string, typed: string): CompletionEntry[] {
    const out: CompletionEntry[] = [];
    const curSlash = currentUri.lastIndexOf('/');
    const curDir = curSlash >= 0 ? currentUri.slice(0, curSlash + 1) : '';
    const lowerTyped = typed.toLowerCase();
    for (const otherUri of this.index.files.keys()) {
      if (otherUri === currentUri) continue;
      let rel: string;
      if (curDir && otherUri.startsWith(curDir)) {
        rel = `./${otherUri.slice(curDir.length)}`;
      } else {
        const last = otherUri.lastIndexOf('/');
        rel = `./${last >= 0 ? otherUri.slice(last + 1) : otherUri}`;
      }
      if (lowerTyped && !rel.toLowerCase().includes(lowerTyped)) continue;
      out.push({ label: rel, kind: 'value', detail: 'Stylesheet' });
      if (out.length >= 100) break;
    }
    return out;
  }

  private ruleContrastLine(nodes: readonly Node[], prop: string, color: RgbaColor, uri: string): string | undefined {
    const parentRule = findEnclosingRule(nodes);
    if (!parentRule) return undefined;
    const partnerProp = prop === 'color' ? 'background-color' : prop === 'background-color' ? 'color' : undefined;
    if (!partnerProp) return undefined;
    const partner = parentRule.body.find((s): s is Declaration => s.kind === 'Declaration' && s.property.toLowerCase() === partnerProp);
    if (!partner?.value) return undefined;
    let partnerColor = parseColor(partner.value);
    if (!partnerColor) {
      const vm = /^var\(\s*(--[a-zA-Z0-9_-]+)/.exec(partner.value.trim());
      if (vm) {
        const res = this.index.resolveCustomProperty(vm[1], uri);
        if (res.resolvedValue) partnerColor = parseColor(res.resolvedValue);
      }
    }
    if (!partnerColor) return undefined;
    const fg = prop === 'color' ? color : partnerColor;
    const bg = prop === 'color' ? partnerColor : color;
    const ratio = contrastRatio(fg, bg);
    return `**WCAG 2.1 Contrast:** **${ratio.toFixed(2)}:1 (${wcagRating(ratio)})**  \nvs \`${partnerProp}\``;
  }

  private completeCustomProperties(prefix = '', wrapInVar = false): CompletionEntry[] {
    const out: CompletionEntry[] = [];
    const lowerPrefix = prefix.toLowerCase();
    for (const name of this.index.namesOf('custom-property')) {
      if (lowerPrefix && !name.toLowerCase().includes(lowerPrefix)) continue;
      const res = this.index.resolveCustomProperty(name);
      const val = res.resolvedValue ?? res.primary?.value ?? res.primary?.initialValue;
      out.push({
        label: name,
        kind: res.isColor ? 'color' : 'variable',
        detail: val,
        insertText: wrapInVar ? `var(${name})` : undefined,
        documentation: res.primary?.context ? `Declared in \`${res.primary.context}\`` : undefined,
      });
      if (out.length >= 200) break;
    }
    return out;
  }

  private completePropertyValue(prop: string, doc: Doc): CompletionEntry[] {
    const out: CompletionEntry[] = [];
    const info = PROPERTIES.get(prop);
    if (info?.values) {
      for (const v of info.values) {
        out.push({ label: v, kind: 'value', sortText: `0_${v}` });
      }
    }
    if (prop === 'animation' || prop === 'animation-name') {
      let added = 0;
      for (const kf of this.index.namesOf('keyframes')) {
        out.push({ label: kf, kind: 'value', detail: '@keyframes', sortText: `0_${kf}` });
        if (++added >= 200) break;
      }
    }
    // Surface workspace color custom properties directly on color properties
    if (prop === 'color' || prop.endsWith('-color') || prop === 'background' || prop === 'fill' || prop === 'stroke') {
      let added = 0;
      for (const name of this.index.namesOf('custom-property')) {
        const res = this.index.resolveCustomProperty(name);
        if (!res.isColor) continue;
        out.push({
          label: name,
          kind: 'color',
          detail: res.resolvedValue,
          insertText: `var(${name})`,
          sortText: `0_c_${name}`,
        });
        if (++added >= 50) break;
      }
    }
    for (const kw of GLOBAL_KEYWORDS) {
      out.push({ label: kw, kind: 'keyword', sortText: `2_${kw}` });
    }
    for (const fn of CSS_FUNCTIONS.values()) {
      out.push({
        label: `${fn.name}()`,
        kind: 'function',
        detail: fn.signature,
        documentation: fn.description,
        insertText: `${fn.name}($0)`,
        isSnippet: true,
        sortText: `1_${fn.name}`,
      });
    }
    if (doc.dialect === 'scss' || doc.dialect === 'starfall') {
      let added = 0;
      const seen = new Set<string>();
      for (const v of this.index.namesOf('scss-var')) {
        seen.add(v);
        const def = this.index.find('scss-var', v)[0];
        const isColor = def?.value ? parseColor(def.value) !== undefined : false;
        out.push({ label: v, kind: isColor ? 'color' : 'variable', detail: def?.value, sortText: `0_${v}` });
        if (++added >= 200) break;
      }
      if (doc.dialect === 'starfall') {
        for (const dt of STARFALL_DEFAULT_TOKENS) {
          if (seen.has(dt.name)) continue;
          out.push({ label: dt.name, kind: 'variable', detail: 'StarfallCSS token', documentation: dt.description, sortText: `0_sf_${dt.name}` });
        }
      }
    }
    if (doc.dialect === 'less') {
      let added = 0;
      for (const v of this.index.namesOf('less-var')) {
        const def = this.index.find('less-var', v)[0];
        out.push({ label: v, kind: 'variable', detail: def?.value, sortText: `0_${v}` });
        if (++added >= 200) break;
      }
    }
    return out;
  }

  signatureHelp(doc: Doc, offset: number): SignatureResult | undefined {
    // Scan backwards from offset to find the innermost unclosed `fn(`
    let depth = 0;
    let commas = 0;
    for (let i = offset - 1; i >= Math.max(0, offset - 300); i--) {
      const ch = doc.src[i];
      if (ch === ')') depth++;
      else if (ch === '(') {
        if (depth === 0) {
          let nameEnd = i;
          let nameStart = nameEnd;
          while (nameStart > 0 && /[a-zA-Z0-9_-]/.test(doc.src[nameStart - 1])) nameStart--;
          const fnName = doc.src.slice(nameStart, nameEnd).toLowerCase();
          const fnInfo = CSS_FUNCTIONS.get(fnName);
          if (fnInfo) {
            return {
              label: fnInfo.signature,
              documentation: fnInfo.description,
              parameters: fnInfo.params.map((p) => ({ label: p.label, documentation: p.doc })),
              activeParameter: Math.min(commas, Math.max(0, fnInfo.params.length - 1)),
            };
          }
          // Check SCSS mixin/function
          const scssFn = this.index.find('scss-function', fnName)[0] ?? this.index.find('scss-mixin', fnName)[0];
          if (scssFn && scssFn.params) {
            const inner = scssFn.params.replace(/^\(|\)$/g, '').trim();
            const params = inner ? inner.split(',').map((p) => ({ label: p.trim(), documentation: '' })) : [];
            return {
              label: `${scssFn.name}${scssFn.params}`,
              documentation: scssFn.kind === 'scss-mixin' ? 'SCSS @mixin' : 'SCSS @function',
              parameters: params,
              activeParameter: Math.min(commas, Math.max(0, params.length - 1)),
            };
          }
          return undefined;
        }
        depth--;
      } else if (ch === ',' && depth === 0) {
        commas++;
      } else if (ch === ';' || ch === '{' || ch === '}') {
        break;
      }
    }
    return undefined;
  }

  definition(doc: Doc, offset: number): LocationHit[] {
    const target = this.targetAt(doc, offset);
    if (!target) return [];
    const defs = this.index.find(target.kind, target.name);
    return defs.map((d) => ({ uri: d.uri, span: d.nameSpan }));
  }

  references(doc: Doc, offset: number, getDocs: (word: string) => Doc[]): LocationHit[] {
    const target = this.targetAt(doc, offset);
    if (!target) return [];
    const searchWord = target.name.startsWith('.') || target.name.startsWith('#') ? target.name.slice(1) : target.name;
    const docs = getDocs(searchWord);
    const out: LocationHit[] = [];

    for (const d of docs) {
      for (const tok of d.tokens) {
        if (target.kind === 'custom-property' && tok.kind === 'ident' && tok.text === target.name) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        } else if (target.kind === 'scss-var' && tok.kind === 'var-scss' && tok.text === target.name) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        } else if (target.kind === 'less-var' && tok.kind === 'at-keyword' && tok.text === target.name) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        } else if (target.kind === 'scss-placeholder' && tok.kind === 'placeholder' && tok.text === target.name) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        } else if (target.kind === 'class' && tok.kind === 'ident' && tok.text === searchWord && tok.start > 0 && d.src[tok.start - 1] === '.') {
          // Skip SCSS module calls like `math.div()` inside declaration values
          const p = pathAt(d.ast, tok.start);
          const lf = p[p.length - 1];
          if (!(lf?.kind === 'Declaration' && tok.start >= lf.valueSpan.start)) {
            out.push({ uri: d.uri, span: { start: tok.start - 1, end: tok.end } });
          }
        } else if (target.kind === 'id' && tok.kind === 'hash' && tok.text === target.name) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        } else if (
          (target.kind === 'keyframes' || target.kind === 'layer' || target.kind === 'container' || target.kind === 'scss-mixin' || target.kind === 'scss-function' || target.kind === 'sf-template' || target.kind === 'sf-interface' || target.kind === 'sf-macro' || target.kind === 'sf-slot' || target.kind === 'sf-variant' || target.kind === 'sf-block') &&
          tok.kind === 'ident' &&
          tok.text === target.name
        ) {
          out.push({ uri: d.uri, span: { start: tok.start, end: tok.end } });
        }
      }
    }
    return out;
  }

  highlights(doc: Doc, offset: number): LocationHit[] {
    return this.references(doc, offset, () => [doc]);
  }

  rename(doc: Doc, offset: number, newName: string, getDocs: (word: string) => Doc[]): Map<string, { span: Span; newText: string }[]> {
    const target = this.targetAt(doc, offset);
    const result = new Map<string, { span: Span; newText: string }[]>();
    if (!target) return result;

    let normalized = newName.trim();
    if (target.kind === 'custom-property' && !normalized.startsWith('--')) normalized = `--${normalized}`;
    if (target.kind === 'scss-var' && !normalized.startsWith('$')) normalized = `$${normalized}`;
    if (target.kind === 'less-var' && !normalized.startsWith('@')) normalized = `@${normalized}`;
    if (target.kind === 'class' && !normalized.startsWith('.')) normalized = `.${normalized}`;
    if (target.kind === 'id' && !normalized.startsWith('#')) normalized = `#${normalized}`;

    const refs = this.references(doc, offset, getDocs);
    for (const ref of refs) {
      let list = result.get(ref.uri);
      if (!list) {
        list = [];
        result.set(ref.uri, list);
      }
      list.push({ span: ref.span, newText: normalized });
    }
    return result;
  }

  semanticTokens(doc: Doc, range?: Span): SemanticTokenEntry[] {
    const out: SemanticTokenEntry[] = [];
    const minOff = range?.start ?? 0;
    const maxOff = range?.end ?? doc.src.length;

    // Binary search for the first token with end >= minOff: O(log N + visible tokens)
    let startIdx = 0;
    if (minOff > 0 && doc.tokens.length > 0) {
      let lo = 0;
      let hi = doc.tokens.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (doc.tokens[mid].end < minOff) lo = mid + 1;
        else hi = mid;
      }
      startIdx = lo;
    }

    for (let i = startIdx; i < doc.tokens.length; i++) {
      const tok = doc.tokens[i];
      if (tok.kind === 'eof') break;
      if (tok.end < minOff) continue;
      if (tok.start > maxOff) break;

      if (tok.kind === 'at-keyword') {
        const isLessVar = doc.dialect === 'less' && !AT_RULES.has(tok.text.slice(1).toLowerCase());
        out.push({ start: tok.start, length: tok.end - tok.start, type: isLessVar ? 'variable' : 'keyword', modifiers: [] });
      } else if (tok.kind === 'var-scss') {
        out.push({ start: tok.start, length: tok.end - tok.start, type: 'variable', modifiers: [] });
      } else if (tok.kind === 'placeholder') {
        out.push({ start: tok.start, length: tok.end - tok.start, type: 'class', modifiers: [] });
      } else if (tok.kind === 'ident') {
        if (tok.text.startsWith('--')) {
          const isDecl = doc.tokens[i + 1]?.kind === 'colon';
          out.push({
            start: tok.start,
            length: tok.end - tok.start,
            type: 'variable',
            modifiers: isDecl ? ['declaration'] : [],
          });
        } else if (doc.tokens[i + 1]?.kind === 'lparen') {
          out.push({ start: tok.start, length: tok.end - tok.start, type: 'function', modifiers: [] });
        } else if (doc.tokens[i + 1]?.kind === 'colon' && KNOWN_PROPERTIES.has(tok.text.toLowerCase())) {
          const info = PROPERTIES.get(tok.text.toLowerCase());
          out.push({
            start: tok.start,
            length: tok.end - tok.start,
            type: 'property',
            modifiers: info?.deprecated ? ['deprecated'] : [],
          });
        }
      }
    }
    return out;
  }

  documentColors(doc: Doc): DocumentColorEntry[] {
    const out: DocumentColorEntry[] = [];
    const varRe = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
    const colorMixRe = /\bcolor-mix\((?:[^()]|\([^()]*\))+\)/gi;

    walk(doc.ast, (node) => {
      if (node.kind !== 'Declaration' || !node.value) return;
      // 1. Literal colors
      const matches: ColorMatch[] = findColorsInValue(node.value, node.valueSpan.start);
      for (const m of matches) {
        out.push({ span: { start: m.start, end: m.end }, color: m.color });
      }
      // 1b. Live color-mix() containing var(--token) references
      if (node.value.toLowerCase().includes('color-mix(') && node.value.includes('var(')) {
        colorMixRe.lastIndex = 0;
        let cm: RegExpExecArray | null;
        while ((cm = colorMixRe.exec(node.value)) !== null) {
          const substituted = cm[0].replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)/g, (full, name: string, fb?: string) => {
            const res = this.index.resolveCustomProperty(name, doc.uri);
            return res.resolvedValue ?? fb?.trim() ?? full;
          });
          const parsed = parseColor(substituted);
          if (parsed) {
            const start = node.valueSpan.start + cm.index;
            out.push({ span: { start, end: start + cm[0].length }, color: parsed, isVarRef: true });
          }
        }
      }
      // 2. Resolved var(--color-token) color swatches
      if (node.value.includes('var(')) {
        varRe.lastIndex = 0;
        let vm: RegExpExecArray | null;
        while ((vm = varRe.exec(node.value)) !== null) {
          const res = this.index.resolveCustomProperty(vm[1], doc.uri);
          const colorVal = res.resolvedValue ?? res.primary?.value ?? res.primary?.initialValue;
          if (!colorVal) continue;
          const parsed = parseColor(colorVal);
          if (parsed) {
            const start = node.valueSpan.start + vm.index + vm[0].indexOf('--');
            out.push({
              span: { start, end: start + vm[1].length },
              color: parsed,
              isVarRef: true,
            });
          }
        }
      }
      // 3. Resolved StarfallCSS `$color.*` token color swatches in `.sf.css`
      if (doc.dialect === 'starfall' && node.value.includes('$')) {
        const sfVarRe = /\$[a-zA-Z_-][a-zA-Z0-9_.-]*/g;
        let sm: RegExpExecArray | null;
        while ((sm = sfVarRe.exec(node.value)) !== null) {
          const def = this.index.find('scss-var', sm[0])[0];
          if (!def?.value) continue;
          const parsed = parseColor(def.value);
          if (parsed) {
            const start = node.valueSpan.start + sm.index;
            out.push({ span: { start, end: start + sm[0].length }, color: parsed, isVarRef: true });
          }
        }
      }
    });

    return out;
  }

  inlayHints(doc: Doc, range: Span, opts: InlayHintOptions = {}): InlayHintEntry[] {
    const out: InlayHintEntry[] = [];
    const showVars = opts.customPropertyValues !== false;
    const showPx = opts.pxEquivalent === true;
    const rawRoot = opts.rootFontSize ?? 16;
    const rootFontSize = Number.isFinite(rawRoot) && rawRoot > 0 ? rawRoot : 16;
    const varRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)/g;
    const remRe = /\b([+-]?(?:\d+\.?\d*|\.\d+))rem\b/gi;

    walk(doc.ast, (node) => {
      if (node.kind !== 'Stylesheet' && (node.end < range.start || node.start > range.end)) {
        return false; // Prune subtrees outside the requested viewport range
      }
      if (node.kind !== 'Declaration' || !node.value) return;

      if (showVars && node.value.includes('var(')) {
        varRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = varRe.exec(node.value)) !== null) {
          const res = this.index.resolveCustomProperty(m[1], doc.uri);
          const val = res.resolvedValue ?? res.primary?.value ?? res.primary?.initialValue;
          if (!val) continue;
          const shortVal = val.length > 28 ? `${val.slice(0, 25)}...` : val;
          out.push({
            offset: node.valueSpan.start + m.index + m[0].length,
            label: `= ${shortVal}`,
            tooltip: `${m[1]}: ${val}`,
          });
        }
      }

      if (showPx && node.value.toLowerCase().includes('rem')) {
        remRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = remRe.exec(node.value)) !== null) {
          const px = Number((parseFloat(m[1]) * rootFontSize).toFixed(1));
          out.push({
            offset: node.valueSpan.start + m.index + m[0].length,
            label: `(${px}px)`,
            tooltip: `At ${rootFontSize}px root font size`,
          });
        }
      }
    });

    return out;
  }

  documentSymbols(doc: Doc): OutlineSymbol[] {
    let count = 0;
    const MAX_OUTLINE_SYMBOLS = 5000;
    const build = (stmts: readonly (Rule | AtRule | Declaration)[], depth = 0): OutlineSymbol[] => {
      if (depth > 128 || count >= MAX_OUTLINE_SYMBOLS) return [];
      const out: OutlineSymbol[] = [];
      for (const s of stmts) {
        if (count >= MAX_OUTLINE_SYMBOLS) break;
        if (s.kind === 'Rule') {
          count++;
          const sp = computeSelectorSpecificity(s.selector);
          out.push({
            name: s.selector.replace(/\s+/g, ' ').trim().slice(0, 80) || '(rule)',
            detail: formatSpecificity(sp),
            kind: 'rule',
            span: { start: s.start, end: s.end },
            selectionSpan: s.selectorSpan,
            children: build(s.body, depth + 1),
          });
        } else if (s.kind === 'AtRule') {
          count++;
          const label = (s.prelude ? `@${s.name} ${s.prelude.replace(/\s+/g, ' ').trim().slice(0, 60)}` : `@${s.name}`).trim() || '@rule';
          const kind: OutlineSymbol['kind'] =
            s.name === 'keyframes' ? 'keyframes'
              : s.name === 'mixin' ? 'mixin'
                : s.name === 'function' ? 'function'
                  : 'at-rule';
          out.push({
            name: label,
            detail: '',
            kind,
            span: { start: s.start, end: s.end },
            selectionSpan: s.nameSpan,
            children: s.body ? build(s.body, depth + 1) : [],
          });
        } else if (s.property.startsWith('--') || s.property.startsWith('$') || (doc.dialect === 'less' && s.property.startsWith('@'))) {
          count++;
          out.push({
            name: s.property || '(variable)',
            detail: s.value.slice(0, 40),
            kind: 'variable',
            span: { start: s.start, end: s.end },
            selectionSpan: s.propertySpan,
            children: [],
          });
        }
      }
      return out;
    };
    return build(doc.ast.body);
  }

  workspaceSymbols(query: string): CssSymbol[] {
    const trimmed = query.trim();
    if (!trimmed) {
      const fast: CssSymbol[] = [];
      for (const info of this.index.files.values()) {
        for (const sym of info.symbols) {
          fast.push(sym);
          if (fast.length >= 200) return fast;
        }
      }
      return fast;
    }
    const scored: { sym: CssSymbol; score: number }[] = [];
    for (const info of this.index.files.values()) {
      for (const sym of info.symbols) {
        const sc = fuzzyMatch(trimmed, sym.name);
        if (sc > 0) {
          scored.push({ sym, score: sc });
          if (scored.length >= 2000) break;
        }
      }
      if (scored.length >= 2000) break;
    }
    scored.sort((a, b) => b.score - a.score || a.sym.name.localeCompare(b.sym.name));
    return scored.slice(0, 200).map((s) => s.sym);
  }

  codeLenses(doc: Doc, opts: CodeLensOptions = {}): CodeLensEntry[] {
    const out: CodeLensEntry[] = [];
    if (opts.references !== false) {
      for (const sym of doc.info.symbols) {
        if (
          sym.kind === 'custom-property' ||
          sym.kind === 'keyframes' ||
          sym.kind === 'scss-mixin' ||
          sym.kind === 'scss-function'
        ) {
          out.push({
            span: sym.nameSpan,
            title: '',
            kind: 'references',
            targetKind: sym.kind,
            targetName: sym.name,
          });
        }
      }
    }
    if (opts.specificity === true) {
      const visit = (stmts: readonly (Rule | AtRule | Declaration)[], chain: string[], depth = 0): void => {
        if (depth > 128 || out.length >= 1000) return;
        for (const s of stmts) {
          if (out.length >= 1000) return;
          if (s.kind === 'Rule') {
            const next = [...chain, s.selector];
            const sp = computeSelectorSpecificity(resolveNestedSelector(next));
            out.push({
              span: s.selectorSpan,
              title: `Specificity ${formatSpecificity(sp)}`,
              kind: 'specificity',
            });
            visit(s.body, next, depth + 1);
          } else if (s.kind === 'AtRule' && s.body) {
            visit(s.body, chain, depth + 1);
          }
        }
      };
      visit(doc.ast.body, []);
    }
    return out;
  }
}
