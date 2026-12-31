/**
 * Pure, zero-dependency Model Context Protocol (MCP) tool, resource, and prompt engine.
 * Drives OpenCSS's standalone stdio MCP server (`src/mcp-server.ts`) with zero `vscode` imports.
 */
import { sortAllProperties, sortPropertiesAndRules, type SortOrder } from './actions';
import { checkDoc, DIAGNOSTIC_CODES, type Problem, type Severity } from './checks';
import { contrastRatio, formatHex, formatHsl, formatOklch, formatRgb, parseColor, wcagRating } from './color';
import { compileErrors } from './compile';
import { formatCss } from './format';
import type { Index } from './index';
import { dialectForPath, type Dialect } from './lexer';
import { openDoc, Service, type Doc } from './service';
import { compareSpecificity, computeSelectorSpecificity, formatSpecificity } from './specificity';
import { explainDataSfToken, findAllDataSfContrastIssues, findDataSfContrastIssue, parseDataSfTokens, STARFALL_UI_MAP } from './starfall';
import type { CssSymbolKind } from './symbols';
import { versionErrors, type BaselineTarget } from './versions';
import { findWordOccurrences, mayMention, toCamelCase } from './words';

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface McpResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptDef {
  name: string;
  description: string;
  arguments?: readonly { name: string; description: string; required?: boolean }[];
}

export interface IndexedDocEntry {
  path: string;
  relPath: string;
  uri: string;
  doc: Doc;
  words: Uint32Array;
}

export interface McpWorkspaceContext {
  readonly roots: readonly string[];
  readonly index: Index;
  readonly docs: ReadonlyMap<string, IndexedDocEntry>;
  readWorkspaceFile(filePath: string): { path: string; relPath: string; uri: string; content: string } | undefined;
  existsRelative(fromFilePath: string, importTarget: string): boolean;
  isSymbolUsed(name: string, defUri: string, defSrc: string, defComments?: readonly { start: number; end: number }[]): boolean;
  isCodeWordUsed?(word: string): boolean;
  isWordInOtherStylesheets?(word: string, defUri: string): boolean;
  readonly hasCompleteCodeIndex?: boolean;
  markupFiles?(word: string): readonly { relPath: string; content: string }[];
}

const READ_ONLY_ANNOTATIONS = (title: string): McpToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

export const MCP_TOOLS: readonly McpToolDef[] = [
  {
    name: 'opencss_lint',
    description:
      'Lint a CSS, SCSS, Less, PostCSS, or StarfallCSS (.sf.css/.sf) file or inline snippet (or scan HTML/JSX/Vue/Svelte/Twig/PHP markup for StarfallCSS WCAG contrast issues). Reports syntax, calc() spacing, @property, Baseline compatibility, unknown properties/at-rules/pseudos/custom-properties/keyframes, invalid hex colors, WCAG contrast, ineffective no-op properties, unused symbols, and broken relative imports.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative or absolute path inside the workspace.' },
        code: { type: 'string', description: 'Optional inline stylesheet or markup text to lint instead of reading from disk.' },
        dialect: { type: 'string', enum: ['css', 'scss', 'less', 'postcss', 'starfall', 'markup'], description: 'Stylesheet dialect (or "markup" for HTML/JSX/Twig/PHP StarfallCSS) when linting inline code.' },
        target: { type: 'string', enum: ['latest', 'newly-available', 'widely-available'], description: 'Baseline compatibility target (default: latest).' },
        checkUnused: { type: 'boolean', description: 'Include workspace unused-symbol checks (default: true).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Lint Stylesheet or Markup'),
  },
  {
    name: 'opencss_dead_code',
    description:
      'Audit a stylesheet or the entire workspace for dead CSS: unreferenced @keyframes, SCSS @mixin/@function/%placeholder/$_var/@use, container-name, Starfall @macro/@interface, unused CSS Module classes, empty rulesets and empty @media/@supports/@container/@scope blocks, ineffective no-op declarations, dead sibling rule overrides, broken relative @import/@use/@forward paths, and optional unreferenced global selectors/Starfall templates and --custom-properties (cross-checked against HTML/JSX/Vue/Svelte/Astro/Twig/PHP/JS/TS).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Optional workspace-relative or absolute path to audit a single stylesheet; omit to audit the entire workspace.' },
        includeSelectors: { type: 'boolean', description: 'Also flag unreferenced global .class, #id, and Starfall @template/@variant/@slot declarations across HTML/JSX/Vue/Svelte/Astro/Twig/PHP/JS/TS (default: false; CSS Module classes are always checked).' },
        includeCustomProperties: { type: 'boolean', description: 'Also flag unreferenced --custom-properties across stylesheets and markup/JS/TS (default: false).' },
        limit: { type: 'number', description: 'Maximum findings to return (default: 100, max: 500).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Audit Workspace Dead CSS'),
  },
  {
    name: 'opencss_lookup_symbol',
    description:
      'Search indexed workspace CSS design tokens (--custom-properties with resolved var() values and colors), classes, IDs, @keyframes, @layer, @container, SCSS variables/mixins/functions, and StarfallCSS @template (with inherited variants, slots, blocks, and @vars), @interface, @macro, @slot, and @variant declarations.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring filter (omit to list all symbols of the given kind).' },
        kind: {
          type: 'string',
          enum: [
            'all', 'custom-property', 'class', 'id', 'keyframes', 'layer', 'container',
            'scss-var', 'scss-mixin', 'scss-function', 'scss-placeholder', 'less-var',
            'sf-template', 'sf-interface', 'sf-macro', 'sf-slot', 'sf-variant', 'sf-block',
          ],
          description: 'Optional symbol kind filter (default: all).',
        },
        limit: { type: 'number', description: 'Maximum results to return (default: 50, max: 200).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Lookup CSS & Starfall Symbols'),
  },
  {
    name: 'opencss_check_contrast',
    description:
      'Compute exact WCAG 2.1 contrast ratio, AA/AAA normal and large text pass/fail, and Hex/RGB/HSL/OKLCH conversions for any two CSS Color 4 values (Hex, RGB, HSL, HWB, Lab, LCH, OKLab, OKLCH, named colors) or workspace --custom-property / Starfall $color.* token names.',
    inputSchema: {
      type: 'object',
      properties: {
        foreground: { type: 'string', description: 'Foreground color literal or workspace token (e.g. "#eef2ff", "oklch(0.7 0.15 260)", "--fg", "$color.primary").' },
        background: { type: 'string', description: 'Background color literal or workspace token (e.g. "#0d1426", "--surface", "$color.bg").' },
      },
      required: ['foreground', 'background'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Check WCAG 2.1 Color Contrast'),
  },
  {
    name: 'opencss_explain_specificity',
    description:
      'Compute exact Selectors Level 4 specificity (a, b, c) for one or more CSS selectors (handling :is(), :where(), :not(), :has(), and nested & chains) and rank them from highest to lowest specificity.',
    inputSchema: {
      type: 'object',
      properties: {
        selectors: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 32,
          description: 'One or more CSS selectors to calculate and compare.',
        },
      },
      required: ['selectors'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Calculate Selectors Level 4 Specificity'),
  },
  {
    name: 'opencss_explain_starfall',
    description:
      'Parse and explain a StarfallCSS data-sf="..." or sf(...) attribute string against workspace .sf.css templates and built-in starfall:ui primitives. Reports each token\'s 8-tier @layer cascade level, resolved CSS/template/color metadata, and WCAG 2.1 AA contrast anti-patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        attribute: { type: 'string', description: 'Raw data-sf or sf(...) attribute value (e.g. "ui-btn primary | @md:(px:8) hover:lift | !pad:0").' },
      },
      required: ['attribute'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Explain StarfallCSS data-sf Attribute'),
  },
  {
    name: 'opencss_find_references',
    description:
      'Find all workspace stylesheet and markup (HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP) references to a CSS custom property (--*), class, ID, @keyframes, @layer, @container, SCSS variable/mixin/function/placeholder, or StarfallCSS @template/@interface/@macro/@slot/@variant/@block.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Symbol name to search for (e.g. "--brand-primary", ".card", "fade-in", "ui-card").' },
        includeMarkup: { type: 'boolean', description: 'Also search workspace HTML/JSX/Vue/Svelte/Astro/Twig/PHP markup files for class, ID, custom-property, and Starfall template/slot/variant usages (default: true).' },
        limit: { type: 'number', description: 'Maximum references to return (default: 100, max: 500).' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Find Workspace CSS References'),
  },
  {
    name: 'opencss_format',
    description:
      'Format a CSS, SCSS, Less, PostCSS, or StarfallCSS (.sf.css) snippet or workspace file using OpenCSS\'s token-verified formatter (with optional concentric or alphabetical property sorting) without modifying disk.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative or absolute path to format.' },
        code: { type: 'string', description: 'Inline CSS/SCSS/Less/.sf.css code to format.' },
        dialect: { type: 'string', enum: ['css', 'scss', 'less', 'postcss', 'starfall'], description: 'Stylesheet dialect when formatting inline code.' },
        tabSize: { type: 'number', description: 'Indent width (default: 2).' },
        insertSpaces: { type: 'boolean', description: 'Use spaces instead of tabs (default: true).' },
        sortOrder: { type: 'string', enum: ['none', 'concentric', 'alphabetical'], description: 'Optional property sorting order (default: none).' },
        sortRules: { type: 'boolean', description: 'Also sort rules logically (prelude, tokens/reset, elements, components with LVHA pseudos, IDs, breakpoints, @keyframes) before formatting (default: false).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS('Format Stylesheet (Token-Verified)'),
  },
];

export const MCP_RESOURCES: readonly McpResourceDef[] = [
  {
    uri: 'opencss://workspace/summary',
    name: 'OpenCSS Workspace Summary',
    description: 'Indexed stylesheet counts, dialects, symbol totals, and relative file paths.',
    mimeType: 'application/json',
  },
  {
    uri: 'opencss://workspace/tokens',
    name: 'Workspace Design Tokens',
    description: 'All indexed CSS custom properties (--*) with resolved values and StarfallCSS @theme $tokens.',
    mimeType: 'application/json',
  },
  {
    uri: 'opencss://workspace/starfall-schema',
    name: 'StarfallCSS Project Schema',
    description: 'All workspace StarfallCSS @template, @interface, and @macro declarations with variants, slots, blocks, and @vars.',
    mimeType: 'application/json',
  },
];

export const MCP_PROMPTS: readonly McpPromptDef[] = [
  {
    name: 'audit-css-dead-code',
    description: 'Audit the workspace for dead CSS, unused @keyframes/mixins/macros/placeholders, ineffective declarations, and broken imports.',
    arguments: [
      { name: 'filePath', description: 'Optional stylesheet path to narrow the audit.', required: false },
    ],
  },
  {
    name: 'audit-wcag-contrast',
    description: 'Audit stylesheet and StarfallCSS color pairs for WCAG 2.1 AA/AAA compliance and suggest accessible replacements.',
    arguments: [
      { name: 'filePath', description: 'Optional stylesheet or markup file path.', required: false },
    ],
  },
  {
    name: 'inspect-starfall-design-system',
    description: 'Discover project StarfallCSS @theme tokens, @template components, @interface contracts, variants, and slots before editing.',
  },
];

const MARKUP_EXT_RE = /\.(?:html?|jsx|tsx|vue|svelte|astro|twig|php)$/i;

function lineColAt(src: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, src.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (src.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl };
}

function lineSnippetAt(src: string, offset: number): string {
  const lineStart = Math.max(0, src.lastIndexOf('\n', Math.max(0, offset - 1)) + 1);
  const nextNl = src.indexOf('\n', offset);
  const lineEnd = nextNl < 0 ? src.length : nextNl;
  return src.slice(lineStart, lineEnd).trim().slice(0, 160);
}

function resolveColorInput(raw: string, index: Index): {
  input: string;
  resolved: string;
  color: NonNullable<ReturnType<typeof parseColor>>;
} | undefined {
  const input = raw.trim();
  if (!input) return undefined;
  let current = input;
  const chain: string[] = [input];
  const visited = new Set<string>([input]);

  for (let hop = 0; hop < 4; hop++) {
    const direct = parseColor(current);
    if (direct) {
      return {
        input,
        resolved: chain.length > 1 ? chain.join(' -> ') : current,
        color: direct,
      };
    }

    const varMatch = /^(?:var\(\s*)?(--[a-zA-Z0-9_-]+)\s*\)?$/.exec(current);
    if (varMatch) {
      const res = index.resolveCustomProperty(varMatch[1]);
      if (res.resolvedValue && !visited.has(res.resolvedValue)) {
        visited.add(res.resolvedValue);
        chain.push(res.resolvedValue);
        current = res.resolvedValue.trim();
        continue;
      }
      break;
    }

    if (current.startsWith('$')) {
      const sym = index.find('scss-var', current)[0];
      if (sym?.value) {
        const next = sym.value.trim();
        if (!visited.has(next)) {
          visited.add(next);
          chain.push(next);
          current = next;
          continue;
        }
      }
      break;
    }

    break;
  }

  return undefined;
}

function collectTemplateMetadata(tplName: string, index: Index): {
  variants: string[];
  slots: string[];
  blocks: string[];
  vars: string[];
} {
  const lineage = new Set<string>([tplName]);
  const queue = [tplName];
  for (let hop = 0; hop < 6 && queue.length > 0; hop++) {
    const cur = queue.shift()!;
    const t = index.find('sf-template', cur)[0];
    if (t?.syntax) {
      for (const p of t.syntax.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!lineage.has(p)) { lineage.add(p); queue.push(p); }
      }
    }
    const ui = STARFALL_UI_MAP.get(cur);
    if (ui?.extends && !lineage.has(ui.extends)) { lineage.add(ui.extends); queue.push(ui.extends); }
  }
  const variants = new Set<string>();
  const slots = new Set<string>();
  const blocks = new Set<string>();
  const vars = new Set<string>();
  for (const name of lineage) {
    for (const v of index.allOfKind('sf-variant')) {
      if (v.context === name || v.context?.startsWith(`${name} (`)) variants.add(v.name);
    }
    for (const s of index.allOfKind('sf-slot')) {
      if (s.context === name) slots.add(`@${s.name}`);
    }
    for (const b of index.allOfKind('sf-block')) {
      if (b.context === name) blocks.add(b.name);
    }
    for (const rv of index.allOfKind('scss-var')) {
      if (rv.context?.includes(`@template ${name}`)) vars.add(rv.name);
    }
    const ui = STARFALL_UI_MAP.get(name);
    if (ui) {
      for (const v of ui.variants) variants.add(v);
      for (const s of ui.slots) slots.add(`@${s}`);
      if (ui.blocks) for (const b of ui.blocks) blocks.add(b);
      if (ui.vars) for (const rv of ui.vars) vars.add(rv);
    }
  }
  return { variants: [...variants], slots: [...slots], blocks: [...blocks], vars: [...vars] };
}

function lintSingleDoc(
  doc: Doc,
  fileLabel: string,
  absPath: string | undefined,
  ctx: McpWorkspaceContext,
  opts: { target: BaselineTarget; checkUnused: boolean; severityOverrides?: Readonly<Record<string, Severity>> },
): {
  code: string;
  severity: string;
  line: number;
  column: number;
  message: string;
  suggestion?: string;
  unnecessary?: boolean;
}[] {
  const out: {
    code: string;
    severity: string;
    line: number;
    column: number;
    message: string;
    suggestion?: string;
    unnecessary?: boolean;
  }[] = [];

  for (const err of doc.errors) {
    const lc = lineColAt(doc.src, err.start);
    out.push({ code: 'syntax', severity: 'error', line: lc.line, column: lc.column, message: err.message });
  }

  if (doc.errors.length === 0) {
    for (const ce of compileErrors(doc.ast, doc.src)) {
      const lc = lineColAt(doc.src, ce.start);
      out.push({ code: ce.code, severity: 'error', line: lc.line, column: lc.column, message: ce.message });
    }
    for (const ve of versionErrors(doc.ast, opts.target)) {
      const lc = lineColAt(doc.src, ve.start);
      out.push({ code: ve.code, severity: 'warning', line: lc.line, column: lc.column, message: ve.message });
    }
    const isCssModule = Boolean(absPath && /\.module\.(?:css|scss|less|pcss)$/i.test(absPath));
    const problems: Problem[] = checkDoc(doc.ast, doc.src, doc.comments, ctx.index, {
      problems: true,
      severityOverrides: opts.severityOverrides,
      docUri: doc.uri,
      workspaceIndexed: ctx.docs.size > 0,
      hasCompleteCodeIndex: opts.checkUnused && Boolean(ctx.hasCompleteCodeIndex),
      isCssModule,
      isSymbolUsed: opts.checkUnused
        ? (_kind, name) => ctx.isSymbolUsed(name, doc.uri, doc.src, doc.comments)
        : undefined,
      isCodeWordUsed: opts.checkUnused && ctx.isCodeWordUsed
        ? (word) => ctx.isCodeWordUsed!(word)
        : undefined,
      isWordInOtherStylesheets: opts.checkUnused && ctx.isWordInOtherStylesheets
        ? (word) => ctx.isWordInOtherStylesheets!(word, doc.uri)
        : undefined,
    });
    for (const p of problems) {
      const lc = lineColAt(doc.src, p.start);
      out.push({
        code: p.code,
        severity: p.severity,
        line: lc.line,
        column: lc.column,
        message: p.message,
        ...(p.suggestion ? { suggestion: p.suggestion } : {}),
        ...(p.unnecessary ? { unnecessary: true } : {}),
      });
    }
    if (absPath) {
      for (const imp of doc.info.imports) {
        if (!imp.target.startsWith('./') && !imp.target.startsWith('../')) continue;
        if (!ctx.existsRelative(absPath, imp.target)) {
          const lc = lineColAt(doc.src, imp.span.start);
          out.push({
            code: 'broken-import',
            severity: 'warning',
            line: lc.line,
            column: lc.column,
            message: `Cannot find imported stylesheet '${imp.target}' from '${fileLabel}'`,
          });
        }
      }
    }
  }

  return out;
}

export function callMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpWorkspaceContext,
): { result: unknown; isError?: boolean } {
  switch (name) {
    case 'opencss_lint': {
      const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      const inlineCode = typeof args.code === 'string' ? args.code : undefined;
      const target = (args.target === 'newly-available' || args.target === 'widely-available' ? args.target : 'latest') as BaselineTarget;
      const checkUnused = args.checkUnused !== false;

      if (!filePath && inlineCode === undefined) {
        return { result: { error: 'Provide either filePath or code.' }, isError: true };
      }

      let src: string;
      let label: string;
      let absPath: string | undefined;
      let docUri = 'file:///inline.css';
      let indexedDoc: Doc | undefined;

      if (inlineCode !== undefined) {
        src = inlineCode;
        label = filePath || '<inline>';
      } else {
        const loaded = ctx.readWorkspaceFile(filePath);
        if (!loaded) {
          return { result: { error: `File not found inside workspace roots: ${filePath}` }, isError: true };
        }
        src = loaded.content;
        label = loaded.relPath;
        absPath = loaded.path;
        docUri = loaded.uri;
        const cached = ctx.docs.get(loaded.uri);
        if (cached && cached.doc.src === src) indexedDoc = cached.doc;
      }

      if (args.dialect === 'markup' || (filePath && MARKUP_EXT_RE.test(filePath))) {
        const issues = findAllDataSfContrastIssues(src);
        const diagnostics = issues.map((iss) => {
          const lc = lineColAt(src, iss.bgSpan.start);
          return {
            code: 'starfall-wcag-contrast',
            severity: 'warning',
            line: lc.line,
            column: lc.column,
            message: 'StarfallCSS WCAG 2.1 AA: avoid pairing `bg:primary` with `text:white`; use `bg:brand text:on-brand` for solid fills.',
          };
        });
        return {
          result: {
            file: label,
            dialect: 'markup',
            errorCount: 0,
            warningCount: diagnostics.length,
            totalDiagnostics: diagnostics.length,
            truncated: false,
            diagnostics,
          },
        };
      }

      const dialect: Dialect =
        args.dialect === 'css' || args.dialect === 'scss' || args.dialect === 'less' || args.dialect === 'postcss' || args.dialect === 'starfall'
          ? args.dialect
          : dialectForPath(filePath || 'inline.css');

      const doc = indexedDoc && indexedDoc.dialect === dialect ? indexedDoc : openDoc(docUri, src, dialect);
      const diagnostics = lintSingleDoc(doc, label, absPath, ctx, { target, checkUnused });
      const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
      const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
      return {
        result: {
          file: label,
          dialect,
          errorCount,
          warningCount,
          totalDiagnostics: diagnostics.length,
          truncated: diagnostics.length > 200,
          diagnostics: diagnostics.slice(0, 200),
        },
      };
    }

    case 'opencss_dead_code': {
      const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      const includeSelectors = args.includeSelectors === true;
      const includeCustomProperties = args.includeCustomProperties === true;
      const limit = Math.max(1, Math.min(500, typeof args.limit === 'number' ? Math.floor(args.limit) : 100));
      const severityOverrides: Record<string, Severity> = {};
      for (const code of DIAGNOSTIC_CODES) severityOverrides[code] = 'off';
      severityOverrides['empty-ruleset'] = 'warning';
      severityOverrides['ineffective-property'] = 'warning';
      severityOverrides['unused-symbol'] = 'warning';
      severityOverrides['duplicate-property'] = 'warning';
      severityOverrides['unused-selector'] = includeSelectors ? 'info' : 'off';
      severityOverrides['unused-custom-property'] = includeCustomProperties ? 'info' : 'off';

      const targets: IndexedDocEntry[] = [];
      if (filePath) {
        const loaded = ctx.readWorkspaceFile(filePath);
        if (!loaded) {
          return { result: { error: `File not found inside workspace roots: ${filePath}` }, isError: true };
        }
        const matched = ctx.docs.get(loaded.uri);
        if (matched && matched.doc.src === loaded.content) {
          targets.push(matched);
        } else {
          targets.push({
            path: loaded.path,
            relPath: loaded.relPath,
            uri: loaded.uri,
            doc: openDoc(loaded.uri, loaded.content, dialectForPath(loaded.path)),
            words: new Uint32Array(8),
          });
        }
      } else {
        targets.push(...ctx.docs.values());
      }

      const findings: { file: string; line: number; column: number; code: string; message: string }[] = [];
      for (const entry of targets) {
        if (findings.length >= limit) break;
        const diags = lintSingleDoc(entry.doc, entry.relPath, entry.path, ctx, {
          target: 'latest',
          checkUnused: true,
          severityOverrides,
        });
        for (const d of diags) {
          const isDead =
            d.code === 'unused-symbol' ||
            d.code === 'unused-custom-property' ||
            d.code === 'unused-selector' ||
            d.code === 'empty-ruleset' ||
            d.code === 'ineffective-property' ||
            d.code === 'broken-import' ||
            (d.code === 'duplicate-property' && d.unnecessary === true);
          if (!isDead) continue;
          if (findings.length >= limit) break;
          findings.push({
            file: entry.relPath,
            line: d.line,
            column: d.column,
            code: d.code,
            message: d.message,
          });
        }
      }

      return {
        result: {
          scannedFiles: targets.length,
          totalFindings: findings.length,
          truncated: findings.length >= limit,
          findings,
        },
      };
    }

    case 'opencss_lookup_symbol': {
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const kind = typeof args.kind === 'string' ? args.kind : 'all';
      const limit = Math.max(1, Math.min(200, typeof args.limit === 'number' ? Math.floor(args.limit) : 50));

      const kinds: CssSymbolKind[] =
        kind === 'all'
          ? [
              'custom-property', 'sf-template', 'sf-interface', 'sf-macro', 'sf-slot', 'sf-variant',
              'sf-block', 'keyframes', 'layer', 'container', 'scss-var', 'scss-mixin', 'scss-function',
              'scss-placeholder', 'less-var', 'class', 'id',
            ]
          : [kind as CssSymbolKind];

      const uriToRel = new Map<string, string>();
      for (const d of ctx.docs.values()) uriToRel.set(d.uri, d.relPath);

      const matches: Record<string, unknown>[] = [];
      for (const k of kinds) {
        if (matches.length >= limit) break;
        for (const symName of ctx.index.namesOf(k)) {
          if (matches.length >= limit) break;
          if (query && !symName.toLowerCase().includes(query)) continue;
          const defs = ctx.index.find(k, symName);
          const primary = defs[0];
          if (!primary) continue;
          const entryDoc = ctx.docs.get(primary.uri);
          const lc = entryDoc ? lineColAt(entryDoc.doc.src, primary.nameSpan.start) : { line: 1, column: 1 };
          const rec: Record<string, unknown> = {
            kind: k,
            name: symName,
            file: uriToRel.get(primary.uri) ?? primary.uri,
            line: lc.line,
            definitions: defs.length,
          };
          if (primary.value) rec.value = primary.value;
          if (primary.params) rec.params = primary.params;
          if (primary.context) rec.context = primary.context;
          if (k === 'custom-property') {
            const res = ctx.index.resolveCustomProperty(symName, primary.uri);
            if (res.resolvedValue && res.resolvedValue !== primary.value) rec.resolvedValue = res.resolvedValue;
            const c = res.resolvedValue ? parseColor(res.resolvedValue) : undefined;
            if (c) rec.color = { hex: formatHex(c), oklch: formatOklch(c) };
          } else if (k === 'sf-template') {
            if (primary.syntax) rec.extends = primary.syntax;
            const meta = collectTemplateMetadata(symName, ctx.index);
            if (meta.variants.length > 0) rec.variants = meta.variants;
            if (meta.slots.length > 0) rec.slots = meta.slots;
            if (meta.blocks.length > 0) rec.blocks = meta.blocks;
            if (meta.vars.length > 0) rec.vars = meta.vars;
          } else if (k === 'sf-interface' && primary.syntax) {
            rec.extends = primary.syntax;
          }
          matches.push(rec);
        }
      }

      return {
        result: {
          query: query || undefined,
          kind,
          count: matches.length,
          truncated: matches.length >= limit,
          symbols: matches,
        },
      };
    }

    case 'opencss_check_contrast': {
      const fgRaw = typeof args.foreground === 'string' ? args.foreground : '';
      const bgRaw = typeof args.background === 'string' ? args.background : '';
      const fg = resolveColorInput(fgRaw, ctx.index);
      const bg = resolveColorInput(bgRaw, ctx.index);
      if (!fg) return { result: { error: `Could not parse or resolve foreground color: '${fgRaw}'` }, isError: true };
      if (!bg) return { result: { error: `Could not parse or resolve background color: '${bgRaw}'` }, isError: true };

      const ratio = contrastRatio(fg.color, bg.color);
      const rounded = Math.round(ratio * 100) / 100;
      return {
        result: {
          ratio: rounded,
          rating: wcagRating(ratio),
          ...(bg.color.a < 0.999 ? { backgroundHasAlpha: true } : {}),
          passes: {
            aaNormal: ratio >= 4.5,
            aaLarge: ratio >= 3.0,
            aaaNormal: ratio >= 7.0,
            aaaLarge: ratio >= 4.5,
          },
          foreground: {
            input: fg.input,
            resolved: fg.resolved,
            hex: formatHex(fg.color),
            rgb: formatRgb(fg.color),
            hsl: formatHsl(fg.color),
            oklch: formatOklch(fg.color),
          },
          background: {
            input: bg.input,
            resolved: bg.resolved,
            hex: formatHex(bg.color),
            rgb: formatRgb(bg.color),
            hsl: formatHsl(bg.color),
            oklch: formatOklch(bg.color),
          },
        },
      };
    }

    case 'opencss_explain_specificity': {
      const rawList = Array.isArray(args.selectors) ? args.selectors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 32) : [];
      if (rawList.length === 0) {
        return { result: { error: 'Provide at least one non-empty selector in selectors.' }, isError: true };
      }
      const computed = rawList.map((selector, idx) => {
        const tuple = computeSelectorSpecificity(selector);
        return {
          selector,
          specificity: formatSpecificity(tuple),
          ids: tuple[0],
          classesAttributesPseudos: tuple[1],
          elementsPseudoElements: tuple[2],
          order: idx,
          tuple,
        };
      });
      const ranked = [...computed]
        .sort((a, b) => compareSpecificity(b.tuple, a.tuple) || b.order - a.order)
        .map(({ tuple: _t, ...rest }, rank) => ({ rank: rank + 1, ...rest }));
      return {
        result: {
          winner: ranked[0].selector,
          ranked,
        },
      };
    }

    case 'opencss_explain_starfall': {
      const attribute = typeof args.attribute === 'string' ? args.attribute : '';
      if (!attribute.trim()) {
        return { result: { error: 'Provide a non-empty StarfallCSS data-sf attribute string.' }, isError: true };
      }
      const parsed = parseDataSfTokens(attribute, 0);
      const tokens = parsed.map((t) => {
        const exp = explainDataSfToken(t, ctx.index);
        return {
          token: t.raw,
          base: t.base,
          layer: exp.layer,
          modifiers: t.modifiers,
          isOverride: t.isOverride,
          detail: exp.detail,
        };
      });
      const contrastIssue = findDataSfContrastIssue(attribute, 0);
      return {
        result: {
          tokenCount: tokens.length,
          tokens,
          ...(contrastIssue
            ? {
                wcagWarning: 'Avoid pairing `bg:primary` with `text:white`; use `bg:brand text:on-brand` for WCAG 2.1 AA solid fills.',
              }
            : {}),
        },
      };
    }

    case 'opencss_find_references': {
      const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
      if (!symbol) return { result: { error: 'Provide a non-empty symbol name.' }, isError: true };
      if (symbol.length > 256) return { result: { error: 'Symbol name exceeds 256 characters.' }, isError: true };
      const includeMarkup = args.includeMarkup !== false;
      const limit = Math.max(1, Math.min(500, typeof args.limit === 'number' ? Math.floor(args.limit) : 100));

      const searchWord = symbol.startsWith('.') || symbol.startsWith('#') || symbol.startsWith('%') || symbol.startsWith('@')
        ? symbol.slice(1)
        : symbol;
      const service = new Service(ctx.index);
      const candidateEntries = [...ctx.docs.values()].filter(
        (e) => mayMention(e.words, searchWord) || (symbol !== searchWord && mayMention(e.words, symbol)),
      );

      // Prefer using Service.references when we can locate a definition token offset; otherwise fall back to bounded word scan
      const allKinds: CssSymbolKind[] = [
        'custom-property', 'sf-template', 'sf-interface', 'sf-macro', 'sf-slot', 'sf-variant', 'sf-block',
        'keyframes', 'layer', 'container', 'scss-var', 'scss-mixin', 'scss-function', 'scss-placeholder',
        'less-var', 'class', 'id',
      ];
      let anchorDoc: Doc | undefined;
      let anchorOffset = -1;
      let anchorKind: CssSymbolKind | undefined;
      for (const k of allKinds) {
        const lookupName = k === 'sf-slot' && symbol.startsWith('@') ? symbol.slice(1) : symbol;
        const def = ctx.index.find(k, lookupName)[0];
        if (def) {
          const entry = ctx.docs.get(def.uri);
          if (entry) {
            anchorDoc = entry.doc;
            anchorKind = k;
            anchorOffset = def.nameSpan.start + (lookupName.startsWith('.') || lookupName.startsWith('#') ? 1 : 0);
            break;
          }
        }
      }

      const uriToEntry = new Map<string, IndexedDocEntry>();
      for (const e of ctx.docs.values()) uriToEntry.set(e.uri, e);

      const references: { file: string; line: number; column: number; snippet: string; inMarkup?: true }[] = [];
      if (anchorDoc && anchorOffset >= 0) {
        const locs = service.references(anchorDoc, anchorOffset, () => candidateEntries.map((e) => e.doc));
        for (const loc of locs) {
          if (references.length >= limit) break;
          const entry = uriToEntry.get(loc.uri);
          if (!entry) continue;
          const lc = lineColAt(entry.doc.src, loc.span.start);
          references.push({
            file: entry.relPath,
            line: lc.line,
            column: lc.column,
            snippet: lineSnippetAt(entry.doc.src, loc.span.start),
          });
        }
      } else {
        for (const entry of candidateEntries) {
          if (references.length >= limit) break;
          const hits = findWordOccurrences(entry.doc.src, symbol, limit - references.length);
          for (const off of hits) {
            const lc = lineColAt(entry.doc.src, off);
            references.push({
              file: entry.relPath,
              line: lc.line,
              column: lc.column,
              snippet: lineSnippetAt(entry.doc.src, off),
            });
          }
        }
      }

      // Cross-stack markup/script reference search (HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP/JS/TS) for markup-visible symbols
      const STYLESHEET_ONLY_KINDS = new Set<CssSymbolKind>([
        'scss-mixin', 'scss-function', 'scss-placeholder', 'scss-var', 'less-var', 'sf-macro', 'sf-interface', 'sf-block', 'layer',
      ]);
      if (includeMarkup && references.length < limit && ctx.markupFiles && (!anchorKind || !STYLESHEET_ONLY_KINDS.has(anchorKind))) {
        const primaryNeedle = anchorKind === 'sf-slot' ? `@${searchWord}` : searchWord;
        const camelNeedle = anchorKind === 'class' ? toCamelCase(searchWord) : primaryNeedle;
        const needles = camelNeedle !== primaryNeedle ? [primaryNeedle, camelNeedle] : [primaryNeedle];
        const seenHit = new Set<string>();
        for (const needle of needles) {
          if (references.length >= limit) break;
          for (const mf of ctx.markupFiles(needle)) {
            if (references.length >= limit) break;
            const hits = findWordOccurrences(mf.content, needle, limit - references.length);
            for (const off of hits) {
              const lc = lineColAt(mf.content, off);
              const hitKey = `${mf.relPath}:${lc.line}:${lc.column}`;
              if (seenHit.has(hitKey)) continue;
              seenHit.add(hitKey);
              references.push({
                file: mf.relPath,
                line: lc.line,
                column: lc.column,
                snippet: lineSnippetAt(mf.content, off),
                inMarkup: true,
              });
            }
          }
        }
      }

      return {
        result: {
          symbol,
          totalReferences: references.length,
          truncated: references.length >= limit,
          references,
        },
      };
    }

    case 'opencss_format': {
      const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      const inlineCode = typeof args.code === 'string' ? args.code : undefined;
      if (!filePath && inlineCode === undefined) {
        return { result: { error: 'Provide either filePath or code.' }, isError: true };
      }

      let src: string;
      if (inlineCode !== undefined) {
        src = inlineCode;
      } else {
        const loaded = ctx.readWorkspaceFile(filePath);
        if (!loaded) {
          return { result: { error: `File not found inside workspace roots: ${filePath}` }, isError: true };
        }
        src = loaded.content;
      }

      const dialect: Dialect =
        args.dialect === 'css' || args.dialect === 'scss' || args.dialect === 'less' || args.dialect === 'postcss' || args.dialect === 'starfall'
          ? args.dialect
          : dialectForPath(filePath || 'inline.css');
      const tabSize = typeof args.tabSize === 'number' && args.tabSize >= 1 && args.tabSize <= 8 ? Math.floor(args.tabSize) : 2;
      const insertSpaces = args.insertSpaces !== false;
      const sortOrder = args.sortOrder === 'concentric' || args.sortOrder === 'alphabetical' ? args.sortOrder : 'none';
      const sortRules = args.sortRules === true;

      let working = src;
      if (sortRules) {
        const doc = openDoc('file:///format.css', working, dialect);
        const edit = sortPropertiesAndRules(doc, sortOrder === 'alphabetical' ? 'alphabetical' : 'concentric');
        if (edit) working = edit.newText;
      } else if (sortOrder !== 'none') {
        const doc = openDoc('file:///format.css', working, dialect);
        const edits = sortAllProperties(doc, sortOrder as SortOrder).sort((a, b) => b.span.start - a.span.start);
        for (const e of edits) {
          working = `${working.slice(0, e.span.start)}${e.newText}${working.slice(e.span.end)}`;
        }
      }
      const formatted = formatCss(working, dialect, { tabSize, insertSpaces });
      if (formatted === undefined) {
        return { result: { error: 'Formatter skipped output because token-stream safety verification failed (check for syntax errors).' }, isError: true };
      }
      return {
        result: {
          dialect,
          changed: formatted !== src,
          formatted,
        },
      };
    }

    default:
      return { result: { error: `Unknown tool: ${name}` }, isError: true };
  }
}

export function readMcpResource(
  uri: string,
  ctx: McpWorkspaceContext,
): { uri: string; mimeType: string; text: string } | undefined {
  if (uri === 'opencss://workspace/summary') {
    const dialects: Record<string, number> = {};
    const files: string[] = [];
    for (const d of ctx.docs.values()) {
      dialects[d.doc.dialect] = (dialects[d.doc.dialect] ?? 0) + 1;
      files.push(d.relPath);
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(
        {
          roots: ctx.roots,
          stylesheetCount: ctx.docs.size,
          symbolCount: ctx.index.symbolCount,
          dialects,
          files: files.sort().slice(0, 500),
        },
        null,
        2,
      ),
    };
  }

  if (uri === 'opencss://workspace/tokens') {
    const customProperties: Record<string, { value?: string; resolvedValue?: string; hex?: string; oklch?: string }> = {};
    for (const name of ctx.index.namesOf('custom-property')) {
      const res = ctx.index.resolveCustomProperty(name);
      const c = res.resolvedValue ? parseColor(res.resolvedValue) : undefined;
      customProperties[name] = {
        value: res.primary?.value,
        ...(res.resolvedValue && res.resolvedValue !== res.primary?.value ? { resolvedValue: res.resolvedValue } : {}),
        ...(c ? { hex: formatHex(c), oklch: formatOklch(c) } : {}),
      };
    }
    const themeTokens: Record<string, { value?: string; hex?: string }> = {};
    for (const name of ctx.index.namesOf('scss-var')) {
      const def = ctx.index.find('scss-var', name)[0];
      if (!def) continue;
      const c = def.value ? parseColor(def.value) : undefined;
      themeTokens[name] = { value: def.value, ...(c ? { hex: formatHex(c) } : {}) };
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({ customProperties, themeTokens }, null, 2),
    };
  }

  if (uri === 'opencss://workspace/starfall-schema') {
    const templates = [...ctx.index.namesOf('sf-template')].map((name) => {
      const def = ctx.index.find('sf-template', name)[0];
      const meta = collectTemplateMetadata(name, ctx.index);
      return {
        name,
        ...(def?.params ? { params: def.params } : {}),
        ...(def?.syntax ? { extends: def.syntax } : {}),
        ...(def?.value ? { modifiers: def.value } : {}),
        ...meta,
      };
    });
    const interfaces = [...ctx.index.namesOf('sf-interface')].map((name) => {
      const def = ctx.index.find('sf-interface', name)[0];
      return { name, ...(def?.syntax ? { extends: def.syntax } : {}) };
    });
    const macros = [...ctx.index.namesOf('sf-macro')].map((name) => {
      const def = ctx.index.find('sf-macro', name)[0];
      return { name, params: def?.params ?? '()' };
    });
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({ templates, interfaces, macros }, null, 2),
    };
  }

  return undefined;
}

export function getMcpPrompt(
  name: string,
  args: Record<string, string>,
): { description: string; messages: { role: 'user'; content: { type: 'text'; text: string } }[] } | undefined {
  const scope = args.filePath ? ` focusing on \`${args.filePath}\`` : ' across the workspace';
  switch (name) {
    case 'audit-css-dead-code':
      return {
        description: 'Audit stylesheets for dead CSS and verify zero references before removal.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Run \`opencss_dead_code\`${scope}, double-check any flagged symbols with \`opencss_find_references\`, and propose minimal, safe edits to remove confirmed dead CSS without breaking runtime or dynamic selectors.`,
            },
          },
        ],
      };
    case 'audit-wcag-contrast':
      return {
        description: 'Audit CSS and StarfallCSS color pairs for WCAG 2.1 AA/AAA contrast.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Read \`opencss://workspace/tokens\`, run \`opencss_lint\`${scope}, and verify any suspect foreground/background pairs with \`opencss_check_contrast\` so all text satisfies WCAG 2.1 AA (>= 4.5:1 normal, >= 3.0:1 large).`,
            },
          },
        ],
      };
    case 'inspect-starfall-design-system':
      return {
        description: 'Inspect StarfallCSS @theme tokens, @template components, @interface contracts, and variants.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: 'Read `opencss://workspace/starfall-schema` and `opencss://workspace/tokens`, then summarize the available StarfallCSS templates, inherited variants, slots, `@vars`, and `@theme` colors so upcoming edits reuse existing design-system primitives.',
            },
          },
        ],
      };
    default:
      return undefined;
  }
}
