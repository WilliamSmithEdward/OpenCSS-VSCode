/**
 * Thin VS Code language provider adapters bridging VS Code APIs to `src/core/`.
 * Covers CSS, SCSS, Less, PostCSS, plus cross-file HTML/JSX/TSX/Vue/Svelte/Astro/PHP adjacency.
 */
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import {
  codeActions, convertPxRemEdits, fixAllEdits, organizeImportsEdits, sortAllProperties, sortPropertiesAndRules, type SortOrder,
} from './core/actions';
import { pathAt } from './core/ast';
import { checkDoc, DIAGNOSTIC_CODES, type Severity, type UnusedCheckKind } from './core/checks';
import { formatHex, formatHsl, formatOklch, formatRgb, parseColor } from './core/color';
import { compileErrors } from './core/compile';
import { formatCss, formatCssRange } from './core/format';
import { globToRegExp, matchesAny } from './core/glob';
import { dialectForPath } from './core/lexer';
import { markupContextAt } from './core/markup';
import { documentLinks, foldingRanges, selectionRanges } from './core/ranges';
import {
  openDoc, SEMANTIC_TOKEN_MODIFIERS, SEMANTIC_TOKEN_TYPES, type CompletionEntry, type Doc, type OutlineSymbol,
} from './core/service';
import { resolveNestedSelector } from './core/specificity';
import {
  explainDataSfToken, findAllDataSfContrastIssues, findDataSfContrastIssue, parseDataSfTokens,
  splitDataSfModifierPrefix, STARFALL_MODIFIERS, STARFALL_UI_MAP, STARFALL_UI_TEMPLATES, STARFALL_UTILITIES,
} from './core/starfall';
import { versionErrors, type BaselineTarget } from './core/versions';
import type { ToolsController } from './tools';
import { canonicalUriString, isRealDocumentUri, isStyleLanguage, normFsPath, offsetOf, rangeOf, type Workspace } from './workspace';

export const STYLE_SELECTOR: vscode.DocumentSelector = [
  { language: 'css' },
  { language: 'scss' },
  { language: 'less' },
  { language: 'postcss' },
  { language: 'starfall' },
];

export const MARKUP_SELECTOR: vscode.DocumentSelector = [
  { language: 'html' },
  { language: 'javascriptreact' },
  { language: 'typescriptreact' },
  { language: 'vue' },
  { language: 'svelte' },
  { language: 'astro' },
  { language: 'php' },
  { language: 'twig' },
  { language: 'blade' },
  { language: 'javascript' },
  { language: 'typescript' },
];

const LEGEND = new vscode.SemanticTokensLegend(
  [...SEMANTIC_TOKEN_TYPES],
  [...SEMANTIC_TOKEN_MODIFIERS],
);

function mapCompletionKind(k: CompletionEntry['kind']): vscode.CompletionItemKind {
  switch (k) {
    case 'property': return vscode.CompletionItemKind.Property;
    case 'value': return vscode.CompletionItemKind.Value;
    case 'variable': return vscode.CompletionItemKind.Variable;
    case 'color': return vscode.CompletionItemKind.Color;
    case 'function': return vscode.CompletionItemKind.Function;
    case 'class': return vscode.CompletionItemKind.Class;
    case 'snippet': return vscode.CompletionItemKind.Snippet;
    case 'unit': return vscode.CompletionItemKind.Unit;
    default: return vscode.CompletionItemKind.Keyword;
  }
}

function mapOutlineKind(k: OutlineSymbol['kind']): vscode.SymbolKind {
  switch (k) {
    case 'rule': return vscode.SymbolKind.Class;
    case 'at-rule': return vscode.SymbolKind.Namespace;
    case 'keyframes': return vscode.SymbolKind.Event;
    case 'mixin': return vscode.SymbolKind.Method;
    case 'function': return vscode.SymbolKind.Function;
    case 'variable': return vscode.SymbolKind.Variable;
    default: return vscode.SymbolKind.Property;
  }
}

function mapSeverity(s: Exclude<Severity, 'off'>): vscode.DiagnosticSeverity {
  switch (s) {
    case 'error': return vscode.DiagnosticSeverity.Error;
    case 'warning': return vscode.DiagnosticSeverity.Warning;
    case 'info': return vscode.DiagnosticSeverity.Information;
    case 'hint': return vscode.DiagnosticSeverity.Hint;
  }
}

const MAX_TODOS = 500;
const MAX_DIAGNOSTICS = 500;
const MAX_COLORS = 500;
const MAX_CODELENSES = 500;
const MAX_LINKS = 500;
const MAX_FOLDING = 5000;
const MAX_MARKUP_COMPLETIONS = 500;
const MAX_EXCLUDE_CACHE = 16;
const MAX_HEAVY_DOC_BYTES = 2_000_000;

export function registerTodos(workspace: Workspace): { disposables: vscode.Disposable[]; shown: Map<string, vscode.Range[]> } {
  const shown = new Map<string, vscode.Range[]>();
  const deco = vscode.window.createTextEditorDecorationType({
    color: new vscode.ThemeColor('opencss.todoForeground'),
    fontWeight: 'bold',
    overviewRulerColor: new vscode.ThemeColor('opencss.todoForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Right,
  });

  const update = (editor: vscode.TextEditor | undefined): void => {
    if (!editor) return;
    if (!isStyleLanguage(editor.document.languageId) || !isRealDocumentUri(editor.document.uri)) {
      shown.delete(editor.document.uri.toString());
      editor.setDecorations(deco, []);
      return;
    }
    const keywords = vscode.workspace.getConfiguration('opencss', editor.document.uri)
      .get<string[]>('todo.keywords', ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG']);
    const escaped = keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
    if (escaped.length === 0) {
      shown.set(editor.document.uri.toString(), []);
      editor.setDecorations(deco, []);
      return;
    }
    const doc = workspace.doc(editor.document);
    const re = new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'g');
    const ranges: vscode.Range[] = [];
    for (const c of doc.comments) {
      for (const m of c.text.matchAll(re)) {
        const s = c.start + (m.index ?? 0);
        ranges.push(rangeOf(doc, { start: s, end: s + m[0].length }));
        if (ranges.length >= MAX_TODOS) break;
      }
      if (ranges.length >= MAX_TODOS) break;
    }
    shown.set(editor.document.uri.toString(), ranges);
    editor.setDecorations(deco, ranges);
  };

  for (const ed of vscode.window.visibleTextEditors) update(ed);

  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const schedule = (ed: vscode.TextEditor): void => {
    const key = ed.document.uri.toString();
    const prev = timers.get(key);
    if (prev) clearTimeout(prev);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      if (vscode.window.visibleTextEditors.includes(ed)) update(ed);
    }, 150));
  };

  return {
    shown,
    disposables: [
      deco,
      new vscode.Disposable(() => {
        for (const t of timers.values()) clearTimeout(t);
        timers.clear();
        shown.clear();
      }),
      vscode.window.onDidChangeActiveTextEditor(update),
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        for (const ed of editors) update(ed);
      }),
      vscode.workspace.onDidOpenTextDocument((d) => {
        const ed = vscode.window.visibleTextEditors.find((v) => v.document === d);
        if (ed) update(ed);
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (!isStyleLanguage(e.document.languageId) || !isRealDocumentUri(e.document.uri)) return;
        const ed = vscode.window.visibleTextEditors.find((v) => v.document === e.document);
        if (ed) schedule(ed);
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        const key = d.uri.toString();
        const prev = timers.get(key);
        if (prev) { clearTimeout(prev); timers.delete(key); }
        shown.delete(key);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('opencss.todo.keywords')) {
          for (const ed of vscode.window.visibleTextEditors) update(ed);
        }
      }),
    ],
  };
}

export function registerProviders(workspace: Workspace, tools: ToolsController): vscode.Disposable[] {
  const diags = vscode.languages.createDiagnosticCollection('OpenCSS');
  const deadDiags = vscode.languages.createDiagnosticCollection('OpenCSS (Dead CSS)');
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBar.command = 'opencss.openSettings';

  const updateStatusBar = (): void => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) {
      statusBar.hide();
      return;
    }
    const cfg = vscode.workspace.getConfiguration('opencss', ed.document.uri);
    const target = cfg.get<string>('target', 'latest');
    const langLabel = ed.document.languageId.toUpperCase();
    statusBar.text = `$(symbol-color) ${langLabel} · ${workspace.fileCount} files`;
    statusBar.tooltip = vscode.l10n.t('OpenCSS: {0} stylesheets, {1} symbols indexed (target: {2})', workspace.fileCount, workspace.index.symbolCount, target);
    statusBar.show();
  };

  const diagExcludeCache = new Map<string, RegExp[]>();
  const getDiagExcludes = (cfg: vscode.WorkspaceConfiguration): RegExp[] => {
    const globs = cfg.get<string[]>('diagnostics.exclude', [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/public/assets/**',
      '**/public/build/**',
      '**/public/bundles/**',
      '**/*.min.css',
    ]);
    const key = globs.join('\0');
    let list = diagExcludeCache.get(key);
    if (!list) {
      if (diagExcludeCache.size >= MAX_EXCLUDE_CACHE) {
        const firstKey = diagExcludeCache.keys().next().value;
        if (firstKey !== undefined) diagExcludeCache.delete(firstKey);
      }
      list = globs.map(globToRegExp);
      diagExcludeCache.set(key, list);
    }
    return list;
  };

  let disposed = false;
  let sweepGen = 0;
  let deadRefreshGen = 0;

  const setDiags = (collection: vscode.DiagnosticCollection, uri: vscode.Uri, items: vscode.Diagnostic[]): void => {
    if (uri.scheme === 'file') {
      const norm = normFsPath(uri.fsPath);
      const stale: vscode.Uri[] = [];
      collection.forEach((u) => {
        if (u.scheme === 'file' && normFsPath(u.fsPath) === norm && u.toString() !== uri.toString()) {
          stale.push(u);
        }
      });
      for (const u of stale) collection.delete(u);
    }
    if (items.length === 0) collection.delete(uri);
    else collection.set(uri, items);
  };

  const buildCheckOptions = (
    uri: vscode.Uri,
    doc: Doc,
    cfg: vscode.WorkspaceConfiguration,
    severityOverrides?: Record<string, Severity>,
    forceProblems?: boolean,
  ) => {
    const isCssModule = /\.module\.(?:css|scss|less|pcss)$/i.test(uri.fsPath);
    return {
      problems: forceProblems ?? cfg.get<boolean>('diagnostics.problems', true),
      severityOverrides: severityOverrides ?? cfg.get<Record<string, Severity>>('diagnostics.severity', {}),
      docUri: doc.uri,
      workspaceIndexed: workspace.indexed,
      hasCompleteCodeIndex: workspace.hasCompleteCodeIndex,
      isCssModule,
      isSymbolUsed: workspace.indexed
        ? (_kind: UnusedCheckKind, name: string) => workspace.isSymbolUsed(name, doc.uri, doc.src, doc.comments)
        : undefined,
      isCodeWordUsed: workspace.codeIndexed && !workspace.codeTruncated
        ? (word: string) => workspace.isCodeWordUsed(word)
        : undefined,
      isWordInOtherStylesheets: workspace.indexed
        ? (word: string) => workspace.isWordInOtherStylesheets(word, doc.uri)
        : undefined,
    };
  };

  const computeDiagnosticsForDoc = (uri: vscode.Uri, doc: Doc): void => {
    if (disposed) return;
    if (!isRealDocumentUri(uri)) {
      diags.delete(uri);
      return;
    }
    const cfg = vscode.workspace.getConfiguration('opencss', uri);
    if (
      !cfg.get<boolean>('diagnostics.enable', true) ||
      doc.src.length > MAX_HEAVY_DOC_BYTES ||
      matchesAny(uri.fsPath, getDiagExcludes(cfg))
    ) {
      setDiags(diags, uri, []);
      return;
    }
    const items: vscode.Diagnostic[] = [];

    for (const err of doc.errors) {
      if (items.length >= MAX_DIAGNOSTICS) break;
      const d = new vscode.Diagnostic(rangeOf(doc, err), err.message, vscode.DiagnosticSeverity.Error);
      d.source = 'OpenCSS';
      d.code = 'syntax';
      items.push(d);
    }

    if (doc.errors.length === 0) {
      for (const ce of compileErrors(doc.ast, doc.src)) {
        if (items.length >= MAX_DIAGNOSTICS) break;
        const d = new vscode.Diagnostic(rangeOf(doc, ce), ce.message, vscode.DiagnosticSeverity.Error);
        d.source = 'OpenCSS';
        d.code = ce.code;
        items.push(d);
      }

      const target = cfg.get<BaselineTarget>('target', 'latest');
      for (const ve of versionErrors(doc.ast, target)) {
        if (items.length >= MAX_DIAGNOSTICS) break;
        const d = new vscode.Diagnostic(rangeOf(doc, ve), ve.message, vscode.DiagnosticSeverity.Warning);
        d.source = 'OpenCSS';
        d.code = ve.code;
        items.push(d);
      }

      const severityOverrides = cfg.get<Record<string, Severity>>('diagnostics.severity', {});
      const problems = checkDoc(doc.ast, doc.src, doc.comments, workspace.index, buildCheckOptions(uri, doc, cfg, severityOverrides));
      for (const p of problems) {
        if (items.length >= MAX_DIAGNOSTICS) break;
        const d = new vscode.Diagnostic(rangeOf(doc, p), p.message, mapSeverity(p.severity));
        d.source = 'OpenCSS';
        d.code = p.code;
        if (p.code === 'deprecated-property') d.tags = [vscode.DiagnosticTag.Deprecated];
        else if (p.unnecessary) d.tags = [vscode.DiagnosticTag.Unnecessary];
        items.push(d);
      }

      // Broken relative @import / @use / @forward / composes path check on `file:` URIs
      const brokenSev = severityOverrides['broken-import'] ?? 'warning';
      if (uri.scheme === 'file' && cfg.get<boolean>('diagnostics.problems', true) && brokenSev !== 'off') {
        const baseDir = dirname(uri.fsPath);
        for (const imp of doc.info.imports) {
          if (items.length >= MAX_DIAGNOSTICS) break;
          if (!imp.target.startsWith('./') && !imp.target.startsWith('../')) continue;
          const resolved = resolve(baseDir, imp.target);
          const dir = dirname(resolved);
          const base = basename(resolved);
          const candidates = [
            resolved,
            `${resolved}.css`,
            `${resolved}.scss`,
            `${resolved}.less`,
            `${resolved}.sf.css`,
            `${resolved}.sf`,
            resolve(dir, `_${base}`),
            resolve(dir, `_${base}.scss`),
            resolve(dir, `_${base}.css`),
          ];
          if (!candidates.some((c) => existsSync(c))) {
            const d = new vscode.Diagnostic(
              rangeOf(doc, imp.span),
              vscode.l10n.t("Cannot find imported stylesheet '{0}'", imp.target),
              mapSeverity(brokenSev),
            );
            d.source = 'OpenCSS';
            d.code = 'broken-import';
            items.push(d);
          }
        }
      }
    }

    setDiags(diags, uri, items);
  };

  const MARKUP_DIAG_LANGS = new Set(['html', 'javascriptreact', 'typescriptreact', 'vue', 'svelte', 'astro', 'php', 'twig', 'blade', 'javascript', 'typescript']);

  const deleteDiagsUnderUri = (collection: vscode.DiagnosticCollection, targetUri: vscode.Uri): void => {
    collection.delete(targetUri);
    if (targetUri.scheme !== 'file') return;
    const normTarget = normFsPath(targetUri.fsPath);
    const prefix = normTarget.endsWith(sep) ? normTarget : `${normTarget}${sep}`;
    const toDelete: vscode.Uri[] = [];
    collection.forEach((u) => {
      if (u.scheme !== 'file') return;
      const n = normFsPath(u.fsPath);
      if (n === normTarget || n.startsWith(prefix)) toDelete.push(u);
    });
    for (const u of toDelete) collection.delete(u);
  };

  const computeMarkupDiagnostics = (document: vscode.TextDocument): void => {
    if (disposed || !MARKUP_DIAG_LANGS.has(document.languageId)) return;
    if (!isRealDocumentUri(document.uri)) {
      diags.delete(document.uri);
      return;
    }
    const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
    if (
      !cfg.get<boolean>('markupIntegration', true) ||
      !cfg.get<boolean>('diagnostics.enable', true) ||
      matchesAny(document.uri.fsPath, getDiagExcludes(cfg))
    ) {
      setDiags(diags, document.uri, []);
      return;
    }
    const issues = findAllDataSfContrastIssues(document.getText());
    if (issues.length === 0) {
      setDiags(diags, document.uri, []);
      return;
    }
    const items = issues.map((iss) => {
      const range = new vscode.Range(document.positionAt(iss.bgSpan.start), document.positionAt(iss.bgSpan.end));
      const d = new vscode.Diagnostic(
        range,
        vscode.l10n.t('StarfallCSS WCAG 2.1 AA: avoid pairing `bg:primary` with `text:white`; use `bg:brand text:on-brand` for solid fills.'),
        vscode.DiagnosticSeverity.Warning,
      );
      d.source = 'StarfallCSS';
      d.code = 'starfall-wcag-contrast';
      return d;
    });
    setDiags(diags, document.uri, items);
  };

  const diagTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduleDiagnostics = (document: vscode.TextDocument): void => {
    if (disposed || !isRealDocumentUri(document.uri)) return;
    const isStyle = isStyleLanguage(document.languageId);
    const isMarkup = MARKUP_DIAG_LANGS.has(document.languageId);
    if (!isStyle && !isMarkup) return;
    const key = canonicalUriString(document.uri);
    const prev = diagTimers.get(key);
    if (prev) clearTimeout(prev);
    diagTimers.set(key, setTimeout(() => {
      diagTimers.delete(key);
      if (disposed || document.isClosed) return;
      if (isStyle) computeDiagnosticsForDoc(document.uri, workspace.doc(document));
      else computeMarkupDiagnostics(document);
    }, 150));
  };

  const isOpenDocUri = (uri: vscode.Uri): boolean => {
    if (uri.scheme === 'file') {
      const norm = normFsPath(uri.fsPath);
      return vscode.workspace.textDocuments.some((d) => d.uri.scheme === 'file' && normFsPath(d.uri.fsPath) === norm);
    }
    const s = uri.toString();
    return vscode.workspace.textDocuments.some((d) => d.uri.toString() === s);
  };

  const sweepWorkspaceDiagnostics = async (): Promise<void> => {
    if (disposed) return;
    const gen = ++sweepGen;
    const openFilePaths = new Set<string>();
    const openKeys = new Set<string>();
    for (const d of vscode.workspace.textDocuments) {
      if ((isStyleLanguage(d.languageId) || MARKUP_DIAG_LANGS.has(d.languageId)) && isRealDocumentUri(d.uri)) {
        openKeys.add(canonicalUriString(d.uri));
        if (d.uri.scheme === 'file') openFilePaths.add(normFsPath(d.uri.fsPath));
      }
    }

    // Prune closed diagnostics whose scope is not 'workspace' or that are no longer tracked
    const staleUris: vscode.Uri[] = [];
    diags.forEach((uri) => {
      if (uri.scheme === 'file' && openFilePaths.has(normFsPath(uri.fsPath))) return;
      const key = canonicalUriString(uri);
      if (openKeys.has(key)) return;
      const scope = vscode.workspace.getConfiguration('opencss', uri).get<string>('diagnostics.scope', 'open');
      if (scope !== 'workspace' || !workspace.trackedFiles.has(key)) {
        staleUris.push(uri);
      }
    });
    for (const u of staleUris) diags.delete(u);

    for (const [uriStr, entry] of workspace.trackedFiles) {
      if (disposed || gen !== sweepGen) return;
      if (openKeys.has(uriStr) || openFilePaths.has(normFsPath(entry.fsPath))) continue;
      const uri = vscode.Uri.parse(uriStr);
      const cfg = vscode.workspace.getConfiguration('opencss', uri);
      if (cfg.get<string>('diagnostics.scope', 'open') !== 'workspace') {
        diags.delete(uri);
        continue;
      }
      if (!cfg.get<boolean>('diagnostics.enable', true) || matchesAny(uri.fsPath, getDiagExcludes(cfg))) {
        diags.delete(uri);
        continue;
      }
      const text = await workspace.docTextByUri(uriStr);
      if (disposed || gen !== sweepGen) return;
      // Re-check if the file was opened (and potentially edited) while reading from disk
      if (isOpenDocUri(uri)) continue;
      if (text === undefined) {
        diags.delete(uri);
        continue;
      }
      computeDiagnosticsForDoc(uri, openDoc(uriStr, text, entry.info.dialect));
    }
  };

  const refreshOpenDiagnostics = (): void => {
    for (const d of vscode.workspace.textDocuments) {
      if (!isRealDocumentUri(d.uri)) {
        diags.delete(d.uri);
      } else if (isStyleLanguage(d.languageId)) {
        computeDiagnosticsForDoc(d.uri, workspace.doc(d));
      } else if (MARKUP_DIAG_LANGS.has(d.languageId)) {
        computeMarkupDiagnostics(d);
      } else if (diags.has(d.uri)) {
        diags.delete(d.uri);
      }
    }
  };

  let sweepTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleWorkspaceSweep = (): void => {
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => {
      sweepTimer = undefined;
      void sweepWorkspaceDiagnostics();
    }, 500);
  };

  for (const d of vscode.workspace.textDocuments) {
    if (!isRealDocumentUri(d.uri)) continue;
    if (isStyleLanguage(d.languageId)) computeDiagnosticsForDoc(d.uri, workspace.doc(d));
    else if (MARKUP_DIAG_LANGS.has(d.languageId)) computeMarkupDiagnostics(d);
  }
  updateStatusBar();

  const encodeSemanticTokens = (doc: Doc, range?: vscode.Range): vscode.SemanticTokens => {
    const builder = new vscode.SemanticTokensBuilder(LEGEND);
    const span = range ? { start: offsetOf(doc, range.start), end: offsetOf(doc, range.end) } : undefined;
    for (const entry of workspace.service.semanticTokens(doc, span)) {
      const r = rangeOf(doc, { start: entry.start, end: entry.start + entry.length });
      if (r.start.line !== r.end.line) continue;
      builder.push(r.start.line, r.start.character, entry.length, SEMANTIC_TOKEN_TYPES.indexOf(entry.type), entry.modifiers.reduce((acc, m) => acc | (1 << SEMANTIC_TOKEN_MODIFIERS.indexOf(m)), 0));
    }
    return builder.build();
  };

  const toDocumentSymbol = (doc: Doc, sym: OutlineSymbol): vscode.DocumentSymbol => {
    const ds = new vscode.DocumentSymbol(sym.name, sym.detail, mapOutlineKind(sym.kind), rangeOf(doc, sym.span), rangeOf(doc, sym.selectionSpan));
    ds.children = sym.children.map((c) => toDocumentSymbol(doc, c));
    return ds;
  };

  const hoverProvider = vscode.languages.registerHoverProvider(STYLE_SELECTOR, {
    provideHover(document, position) {
      const doc = workspace.doc(document);
      const rootFontSize = vscode.workspace.getConfiguration('opencss', document.uri).get<number>('rootFontSize', 16);
      const res = workspace.service.hover(doc, offsetOf(doc, position), { rootFontSize });
      if (!res) return undefined;
      const md = new vscode.MarkdownString(res.markdown);
      md.isTrusted = false;
      return new vscode.Hover(md, rangeOf(doc, res.span));
    },
  });

  const completionProvider = vscode.languages.registerCompletionItemProvider(
    STYLE_SELECTOR,
    {
      provideCompletionItems(document, position) {
        const doc = workspace.doc(document);
        const items = workspace.service.complete(doc, offsetOf(doc, position));
        return items.map((e) => {
          const item = new vscode.CompletionItem(e.label, mapCompletionKind(e.kind));
          if (e.detail) item.detail = e.detail;
          if (e.documentation) item.documentation = new vscode.MarkdownString(e.documentation);
          if (e.insertText) item.insertText = e.isSnippet ? new vscode.SnippetString(e.insertText) : e.insertText;
          if (e.sortText) item.sortText = e.sortText;
          return item;
        });
      },
    },
    ':', '-', '@', '$', '%', '(', ' ', "'", '"', '/', '|',
  );

  const signatureProvider = vscode.languages.registerSignatureHelpProvider(
    STYLE_SELECTOR,
    {
      provideSignatureHelp(document, position) {
        const doc = workspace.doc(document);
        const sig = workspace.service.signatureHelp(doc, offsetOf(doc, position));
        if (!sig) return undefined;
        const info = new vscode.SignatureInformation(sig.label, new vscode.MarkdownString(sig.documentation));
        info.parameters = sig.parameters.map((p) => new vscode.ParameterInformation(p.label, p.documentation));
        const help = new vscode.SignatureHelp();
        help.signatures = [info];
        help.activeSignature = 0;
        help.activeParameter = sig.activeParameter;
        return help;
      },
    },
    '(', ',',
  );

  const definitionProvider = vscode.languages.registerDefinitionProvider(STYLE_SELECTOR, {
    async provideDefinition(document, position, token) {
      const doc = workspace.doc(document);
      const hits = workspace.service.definition(doc, offsetOf(doc, position));
      const out: vscode.Location[] = [];
      const textCache = new Map<string, { src: string }>();
      for (const h of hits) {
        if (token.isCancellationRequested) return out;
        let wrapper = textCache.get(h.uri);
        if (!wrapper) {
          const text = h.uri === doc.uri ? doc.src : await workspace.docTextByUri(h.uri);
          if (token.isCancellationRequested) return out;
          if (text === undefined) continue;
          wrapper = h.uri === doc.uri ? doc : { src: text };
          textCache.set(h.uri, wrapper);
        }
        out.push(new vscode.Location(vscode.Uri.parse(h.uri), rangeOf(wrapper, h.span)));
      }
      return out;
    },
  });

  const referenceProvider = vscode.languages.registerReferenceProvider(STYLE_SELECTOR, {
    async provideReferences(document, position, _context, token) {
      const doc = workspace.doc(document);
      const offset = offsetOf(doc, position);
      const target = workspace.service.targetAt(doc, offset);
      if (!target) return [];
      const word = target.name.startsWith('.') || target.name.startsWith('#') ? target.name.slice(1) : target.name;
      const docs = await workspace.candidateDocs(word, () => token.isCancellationRequested);
      if (token.isCancellationRequested) return [];
      const hits = workspace.service.references(doc, offset, () => docs);
      const docMap = new Map(docs.map((d) => [d.uri, d]));
      return hits.map((h) => {
        const d = docMap.get(h.uri) ?? doc;
        return new vscode.Location(vscode.Uri.parse(h.uri), rangeOf(d, h.span));
      });
    },
  });

  const highlightProvider = vscode.languages.registerDocumentHighlightProvider(STYLE_SELECTOR, {
    provideDocumentHighlights(document, position) {
      const doc = workspace.doc(document);
      return workspace.service.highlights(doc, offsetOf(doc, position))
        .map((h) => new vscode.DocumentHighlight(rangeOf(doc, h.span), vscode.DocumentHighlightKind.Read));
    },
  });

  const renameProvider = vscode.languages.registerRenameProvider(STYLE_SELECTOR, {
    prepareRename(document, position) {
      if (!isRealDocumentUri(document.uri)) throw new Error(vscode.l10n.t('Cannot rename in a read-only document.'));
      const doc = workspace.doc(document);
      const target = workspace.service.targetAt(doc, offsetOf(doc, position));
      if (!target) throw new Error(vscode.l10n.t('Cannot rename this CSS token.'));
      return { range: rangeOf(doc, target.span), placeholder: target.name };
    },
    async provideRenameEdits(document, position, newName, token) {
      if (!isRealDocumentUri(document.uri)) return undefined;
      const doc = workspace.doc(document);
      const offset = offsetOf(doc, position);
      const target = workspace.service.targetAt(doc, offset);
      if (!target) return undefined;
      const word = target.name.startsWith('.') || target.name.startsWith('#') ? target.name.slice(1) : target.name;
      const docs = await workspace.candidateDocs(word, () => token.isCancellationRequested);
      if (token.isCancellationRequested) return undefined;
      const docMap = new Map(docs.map((d) => [d.uri, d]));
      const editsByUri = workspace.service.rename(doc, offset, newName, () => docs);
      const wsEdit = new vscode.WorkspaceEdit();
      for (const [uriStr, list] of editsByUri) {
        const d = docMap.get(uriStr) ?? doc;
        const uri = vscode.Uri.parse(uriStr);
        for (const e of list) wsEdit.replace(uri, rangeOf(d, e.span), e.newText);
      }
      return wsEdit;
    },
  });

  const colorProvider = vscode.languages.registerColorProvider(STYLE_SELECTOR, {
    provideDocumentColors(document) {
      const doc = workspace.doc(document);
      if (doc.src.length > MAX_HEAVY_DOC_BYTES) return [];
      const colors = workspace.service.documentColors(doc);
      const limit = Math.min(colors.length, MAX_COLORS);
      const out: vscode.ColorInformation[] = new Array(limit);
      for (let i = 0; i < limit; i++) {
        const c = colors[i];
        out[i] = new vscode.ColorInformation(rangeOf(doc, c.span), new vscode.Color(c.color.r, c.color.g, c.color.b, c.color.a));
      }
      return out;
    },
    provideColorPresentations(color, context) {
      const text = context.document.getText(context.range);
      // Do not overwrite `var(--token)`, Starfall `$tokens`, or `color-mix(...)` with a literal color when dragging picker
      if (text.startsWith('--') || text.startsWith('$') || text.toLowerCase().startsWith('color-mix(')) return [];
      const rgba = { r: color.red, g: color.green, b: color.blue, a: color.alpha };
      return [
        new vscode.ColorPresentation(formatHex(rgba)),
        new vscode.ColorPresentation(formatRgb(rgba)),
        new vscode.ColorPresentation(formatHsl(rgba)),
        new vscode.ColorPresentation(formatOklch(rgba)),
      ];
    },
  });

  const semanticProvider = vscode.languages.registerDocumentSemanticTokensProvider(STYLE_SELECTOR, {
    provideDocumentSemanticTokens(document) {
      const doc = workspace.doc(document);
      // Skip whole-file semantic tokens on huge generated bundles; range provider still serves the viewport.
      if (doc.src.length > MAX_HEAVY_DOC_BYTES) return new vscode.SemanticTokensBuilder(LEGEND).build();
      return encodeSemanticTokens(doc);
    },
  }, LEGEND);

  const rangeSemanticProvider = vscode.languages.registerDocumentRangeSemanticTokensProvider(STYLE_SELECTOR, {
    provideDocumentRangeSemanticTokens(document, range) {
      return encodeSemanticTokens(workspace.doc(document), range);
    },
  }, LEGEND);

  const inlayHintsProvider = vscode.languages.registerInlayHintsProvider(STYLE_SELECTOR, {
    provideInlayHints(document, range) {
      if (!isRealDocumentUri(document.uri)) return [];
      const doc = workspace.doc(document);
      const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
      const hints = workspace.service.inlayHints(
        doc,
        { start: offsetOf(doc, range.start), end: offsetOf(doc, range.end) },
        {
          customPropertyValues: cfg.get<boolean>('inlayHints.customPropertyValues', true),
          pxEquivalent: cfg.get<boolean>('inlayHints.pxEquivalent', false),
          rootFontSize: cfg.get<number>('rootFontSize', 16),
        },
      );
      return hints.map((h) => {
        const pos = rangeOf(doc, { start: h.offset, end: h.offset }).start;
        const item = new vscode.InlayHint(pos, h.label, vscode.InlayHintKind.Type);
        item.paddingLeft = true;
        if (h.tooltip) item.tooltip = h.tooltip;
        return item;
      });
    },
  });

  const docSymbolProvider = vscode.languages.registerDocumentSymbolProvider(STYLE_SELECTOR, {
    provideDocumentSymbols(document) {
      const doc = workspace.doc(document);
      return workspace.service.documentSymbols(doc).map((s) => toDocumentSymbol(doc, s));
    },
  });

  const wsSymbolProvider = vscode.languages.registerWorkspaceSymbolProvider({
    async provideWorkspaceSymbols(query, token) {
      workspace.flush();
      const syms = workspace.service.workspaceSymbols(query);
      const out: vscode.SymbolInformation[] = [];
      const textCache = new Map<string, { src: string } | null>();
      for (const s of syms) {
        if (token.isCancellationRequested) return out;
        let wrapper = textCache.get(s.uri);
        if (wrapper === undefined) {
          const text = await workspace.docTextByUri(s.uri);
          if (token.isCancellationRequested) return out;
          wrapper = text !== undefined ? { src: text } : null;
          textCache.set(s.uri, wrapper);
        }
        const range = wrapper ? rangeOf(wrapper, s.nameSpan) : new vscode.Range(0, 0, 0, 0);
        const kind = s.kind === 'custom-property' || s.kind === 'scss-var' || s.kind === 'less-var'
          ? vscode.SymbolKind.Variable
          : s.kind === 'keyframes' ? vscode.SymbolKind.Event
            : s.kind === 'scss-mixin' ? vscode.SymbolKind.Method
              : s.kind === 'scss-function' ? vscode.SymbolKind.Function
                : vscode.SymbolKind.Class;
        out.push(new vscode.SymbolInformation(s.name, kind, s.context ?? '', new vscode.Location(vscode.Uri.parse(s.uri), range)));
      }
      return out;
    },
  });

  interface RefCodeLens extends vscode.CodeLens {
    _docUri?: vscode.Uri;
    _offset?: number;
    _targetName?: string;
  }

  const codeLensProvider = vscode.languages.registerCodeLensProvider(STYLE_SELECTOR, {
    provideCodeLenses(document) {
      if (!isRealDocumentUri(document.uri)) return [];
      const doc = workspace.doc(document);
      if (doc.src.length > MAX_HEAVY_DOC_BYTES) return [];
      const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
      const lenses = workspace.service.codeLenses(doc, {
        references: cfg.get<boolean>('codeLens.references', true),
        specificity: cfg.get<boolean>('codeLens.specificity', false),
      });
      const out: RefCodeLens[] = [];
      for (const l of lenses) {
        if (out.length >= MAX_CODELENSES) break;
        const r = rangeOf(doc, l.span);
        if (l.kind === 'specificity') {
          out.push(new vscode.CodeLens(r, { title: l.title, command: '' }));
        } else if (l.targetName) {
          const lens: RefCodeLens = new vscode.CodeLens(r);
          lens._docUri = document.uri;
          lens._offset = l.span.start;
          lens._targetName = l.targetName;
          out.push(lens);
        }
      }
      return out;
    },
    async resolveCodeLens(lens: RefCodeLens, token) {
      if (token.isCancellationRequested || lens.command || !lens._docUri || lens._offset === undefined || !lens._targetName) return lens;
      const textDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === lens._docUri!.toString());
      if (!textDoc) return lens;
      const doc = workspace.doc(textDoc);
      const docs = await workspace.candidateDocs(lens._targetName, () => token.isCancellationRequested);
      if (token.isCancellationRequested) return lens;
      const refs = workspace.service.references(doc, lens._offset, () => docs);
      const count = Math.max(0, refs.length - 1);
      const title = count === 1 ? vscode.l10n.t('1 reference') : vscode.l10n.t('{0} references', count);
      const locs = refs.map((h) => {
        const d = docs.find((x) => x.uri === h.uri) ?? doc;
        return new vscode.Location(vscode.Uri.parse(h.uri), rangeOf(d, h.span));
      });
      lens.command = {
        title,
        command: 'editor.action.showReferences',
        arguments: [lens._docUri, lens.range.start, locs],
      };
      return lens;
    },
  });

  const resolveStyleTarget = (baseDir: string, target: string): vscode.Uri => {
    const direct = resolve(baseDir, target);
    if (existsSync(direct)) return vscode.Uri.file(direct);
    const dir = dirname(direct);
    const base = basename(direct);
    const candidates = [
      `${direct}.scss`,
      resolve(dir, `_${base}.scss`),
      `${direct}.css`,
      `${direct}.less`,
      resolve(direct, '_index.scss'),
      resolve(direct, 'index.scss'),
      resolve(direct, 'index.css'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return vscode.Uri.file(c);
    }
    return vscode.Uri.file(direct);
  };

  const linkProvider = vscode.languages.registerDocumentLinkProvider(STYLE_SELECTOR, {
    provideDocumentLinks(document) {
      const doc = workspace.doc(document);
      const baseDir = document.uri.scheme === 'file' ? dirname(document.uri.fsPath) : undefined;
      return documentLinks(doc.ast, doc.src).slice(0, MAX_LINKS).map((l) => {
        const target = /^https?:\/\//i.test(l.target)
          ? vscode.Uri.parse(l.target)
          : baseDir ? resolveStyleTarget(baseDir, l.target) : undefined;
        return new vscode.DocumentLink(rangeOf(doc, l), target);
      });
    },
  });

  const foldingProvider = vscode.languages.registerFoldingRangeProvider(STYLE_SELECTOR, {
    provideFoldingRanges(document) {
      const doc = workspace.doc(document);
      return foldingRanges(doc.ast, doc.comments, doc.src).slice(0, MAX_FOLDING).map((f) => {
        const r = rangeOf(doc, f);
        const kind = f.kind === 'comment' ? vscode.FoldingRangeKind.Comment
          : f.kind === 'imports' ? vscode.FoldingRangeKind.Imports
            : f.kind === 'region' ? vscode.FoldingRangeKind.Region
              : undefined;
        return new vscode.FoldingRange(r.start.line, r.end.line, kind);
      });
    },
  });

  const selectionProvider = vscode.languages.registerSelectionRangeProvider(STYLE_SELECTOR, {
    provideSelectionRanges(document, positions) {
      const doc = workspace.doc(document);
      return positions.map((pos) => {
        const spans = selectionRanges(doc.ast, offsetOf(doc, pos));
        let cur: vscode.SelectionRange | undefined;
        for (let i = spans.length - 1; i >= 0; i--) {
          cur = new vscode.SelectionRange(rangeOf(doc, spans[i]), cur);
        }
        return cur ?? new vscode.SelectionRange(new vscode.Range(pos, pos));
      });
    },
  });

  const codeActionProvider = vscode.languages.registerCodeActionsProvider(STYLE_SELECTOR, {
    provideCodeActions(document, range, context) {
      if (!isRealDocumentUri(document.uri)) return [];
      const doc = workspace.doc(document);
      const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
      const problems = checkDoc(doc.ast, doc.src, doc.comments, workspace.index, buildCheckOptions(document.uri, doc, cfg));
      const actions = codeActions(
        doc,
        { start: offsetOf(doc, range.start), end: offsetOf(doc, range.end) },
        problems,
        {
          rootFontSize: cfg.get<number>('rootFontSize', 16),
          sortOrder: cfg.get<SortOrder>('format.sortOrder', 'concentric'),
          index: workspace.index,
        },
      );
      const out = actions.map((a) => {
        const kind = a.kind === 'quickfix' ? vscode.CodeActionKind.QuickFix
          : a.kind === 'source' ? vscode.CodeActionKind.Source
            : vscode.CodeActionKind.Refactor;
        const ca = new vscode.CodeAction(a.title, kind);
        ca.isPreferred = a.isPreferred;
        const edit = new vscode.WorkspaceEdit();
        for (const e of a.edits) edit.replace(document.uri, rangeOf(doc, e.span), e.newText);
        ca.edit = edit;
        return ca;
      });

      // Fix All (`source.fixAll.opencss`)
      const wantsFixAll = !context.only || context.only.intersects(vscode.CodeActionKind.SourceFixAll);
      if (wantsFixAll) {
        const allEdits = fixAllEdits(doc, problems);
        if (allEdits.length > 0) {
          const fixAll = new vscode.CodeAction(vscode.l10n.t('Fix all auto-fixable OpenCSS problems'), vscode.CodeActionKind.SourceFixAll.append('opencss'));
          const wsEdit = new vscode.WorkspaceEdit();
          for (const e of allEdits) wsEdit.replace(document.uri, rangeOf(doc, e.span), e.newText);
          fixAll.edit = wsEdit;
          out.push(fixAll);
        }
      }
      return out;
    },
  }, {
    providedCodeActionKinds: [
      vscode.CodeActionKind.QuickFix,
      vscode.CodeActionKind.Refactor,
      vscode.CodeActionKind.SourceFixAll.append('opencss'),
    ],
  });

  const onTypeFormatProvider = vscode.languages.registerOnTypeFormattingEditProvider(
    STYLE_SELECTOR,
    {
      provideOnTypeFormattingEdits(document, position, ch, options) {
        if (ch !== ';') return [];
        const line = document.lineAt(position.line);
        const trimmed = line.text.trim();
        if (!trimmed.includes(':') || !trimmed.endsWith(';') || trimmed.includes('{') || trimmed.includes('}')) return [];
        const formatted = formatCssRange(
          line.text,
          0,
          line.text.length,
          dialectForPath(document.uri.fsPath, document.languageId),
          { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
        );
        if (!formatted) return [];
        const indent = line.text.slice(0, line.firstNonWhitespaceCharacterIndex);
        const nextLine = `${indent}${formatted}`;
        if (nextLine === line.text) return [];
        return [vscode.TextEdit.replace(line.range, nextLine)];
      },
    },
    ';',
  );

  const formatProvider = vscode.languages.registerDocumentFormattingEditProvider(STYLE_SELECTOR, {
    async provideDocumentFormattingEdits(document, options, token) {
      const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
      const engine = cfg.get<string>('format.engine', 'opencss');
      let formatted: string | undefined;
      if (engine === 'prettier' || engine === 'biome') {
        formatted = await tools.formatExternal(document, engine);
        if (token.isCancellationRequested) return [];
      }
      if (formatted === undefined) {
        const text = document.getText();
        if (text.length > MAX_HEAVY_DOC_BYTES) return [];
        formatted = formatCss(text, dialectForPath(document.uri.fsPath, document.languageId), {
          tabSize: options.tabSize,
          insertSpaces: options.insertSpaces,
          newlineBetweenRules: cfg.get<boolean>('format.newlineBetweenRules', true),
        });
      }
      if (token.isCancellationRequested || !formatted || formatted === document.getText()) return [];
      const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
      return [vscode.TextEdit.replace(fullRange, formatted)];
    },
  });

  const rangeFormatProvider = vscode.languages.registerDocumentRangeFormattingEditProvider(STYLE_SELECTOR, {
    provideDocumentRangeFormattingEdits(document, range, options) {
      const cfg = vscode.workspace.getConfiguration('opencss', document.uri);
      const start = document.offsetAt(range.start);
      const end = document.offsetAt(range.end);
      const formatted = formatCssRange(document.getText(), start, end, dialectForPath(document.uri.fsPath, document.languageId), {
        tabSize: options.tabSize,
        insertSpaces: options.insertSpaces,
        newlineBetweenRules: cfg.get<boolean>('format.newlineBetweenRules', true),
      });
      if (!formatted) return [];
      return [vscode.TextEdit.replace(range, formatted)];
    },
  });

  // Markup Adjacency Providers (HTML, JSX, TSX, Vue, Svelte, Astro, PHP)
  const markupWindowAt = (document: vscode.TextDocument, position: vscode.Position) => {
    const startLine = Math.max(0, position.line - 10);
    const endLine = Math.min(document.lineCount - 1, position.line + 10);
    const winRange = new vscode.Range(startLine, 0, endLine, document.lineAt(endLine).text.length);
    const baseOffset = document.offsetAt(winRange.start);
    const relOffset = document.offsetAt(position) - baseOffset;
    return { ctx: markupContextAt(document.getText(winRange), relOffset), baseOffset };
  };

  const markupCompletion = vscode.languages.registerCompletionItemProvider(
    MARKUP_SELECTOR,
    {
      provideCompletionItems(document, position) {
        if (!vscode.workspace.getConfiguration('opencss', document.uri).get<boolean>('markupIntegration', true)) return [];
        const { ctx, baseOffset } = markupWindowAt(document, position);
        if (!ctx) return [];
        workspace.flush();
        const prefix = ctx.token.toLowerCase();
        if (ctx.kind === 'starfall') {
          const { modPrefix, rest } = splitDataSfModifierPrefix(ctx.token);
          const filterPrefix = (modPrefix ? rest : ctx.token).toLowerCase();
          const replaceRange = modPrefix
            ? new vscode.Range(document.positionAt(baseOffset + ctx.start), document.positionAt(baseOffset + ctx.end))
            : undefined;
          const items: vscode.CompletionItem[] = [];
          const seen = new Set<string>();
          const pushItem = (label: string, kind: vscode.CompletionItemKind, detail?: string, doc?: string, sortText?: string, applyModPrefix = false): void => {
            const fullLabel = applyModPrefix && modPrefix ? `${modPrefix}${label}` : label;
            if (seen.has(fullLabel) || items.length >= MAX_MARKUP_COMPLETIONS) return;
            if (filterPrefix && !label.toLowerCase().includes(filterPrefix)) return;
            seen.add(fullLabel);
            const item = new vscode.CompletionItem(fullLabel, kind);
            if (replaceRange && applyModPrefix && modPrefix) item.range = replaceRange;
            if (detail) item.detail = detail;
            if (doc) item.documentation = new vscode.MarkdownString(doc);
            if (sortText) item.sortText = sortText;
            items.push(item);
          };

          const existingTokens = ctx.attrValue ? parseDataSfTokens(ctx.attrValue, 0) : [];
          const activeTemplates = new Set<string>();
          for (const t of existingTokens) {
            if (workspace.index.find('sf-template', t.base).length > 0 || STARFALL_UI_MAP.has(t.base)) {
              activeTemplates.add(t.base);
            }
          }
          const expanded = new Set(activeTemplates);
          const queue = [...activeTemplates];
          for (let step = 0; step < 6 && queue.length > 0; step++) {
            const cur = queue.shift()!;
            const ws = workspace.index.find('sf-template', cur)[0];
            if (ws?.syntax) {
              for (const p of ws.syntax.split(',').map((s) => s.trim()).filter(Boolean)) {
                if (!expanded.has(p)) { expanded.add(p); queue.push(p); }
              }
            }
            const ui = STARFALL_UI_MAP.get(cur);
            if (ui?.extends && !expanded.has(ui.extends)) {
              expanded.add(ui.extends);
              queue.push(ui.extends);
            }
          }

          if (modPrefix) {
            for (const u of STARFALL_UTILITIES) {
              pushItem(u.token, vscode.CompletionItemKind.Value, u.category, `\`${u.css}\``, `0_${u.token}`, true);
            }
            for (const m of STARFALL_MODIFIERS) {
              pushItem(m.prefix, vscode.CompletionItemKind.Keyword, `@layer ${m.layer}`, m.description, `1_${m.prefix}`, true);
            }
            return new vscode.CompletionList(items, items.length >= MAX_MARKUP_COMPLETIONS);
          }

          if (prefix.startsWith('@')) {
            for (const s of workspace.index.allOfKind('sf-slot')) {
              pushItem(`@${s.name}`, vscode.CompletionItemKind.Field, s.context ? `@slot in ${s.context}` : 'Starfall @slot', undefined, `0_${s.name}`);
            }
            for (const ui of STARFALL_UI_TEMPLATES) {
              for (const slot of ui.slots) {
                pushItem(`@${slot}`, vscode.CompletionItemKind.Field, `@slot of ${ui.name}`, ui.description, `1_${slot}`);
              }
            }
          } else if (prefix.startsWith('$')) {
            for (const tplName of expanded) {
              for (const v of workspace.index.allOfKind('scss-var')) {
                if (v.context?.includes(`@template ${tplName}`)) {
                  pushItem(`${v.name}:`, vscode.CompletionItemKind.Variable, `@vars of ${tplName}`, v.value ? `Default: \`${v.value}\`` : 'Reactive `@vars` property', `0_${v.name}`);
                }
              }
              const ui = STARFALL_UI_MAP.get(tplName);
              if (ui?.vars) {
                for (const vn of ui.vars) {
                  pushItem(`${vn}:`, vscode.CompletionItemKind.Variable, `@vars of ${ui.name}`, ui.description, `0_${vn}`);
                }
              }
            }
          } else {
            for (const tplName of expanded) {
              for (const v of workspace.index.allOfKind('sf-variant')) {
                if (v.context === tplName || v.context?.startsWith(`${tplName} (`)) {
                  pushItem(v.name, vscode.CompletionItemKind.EnumMember, `@variant of ${tplName}`, undefined, `0_v_${v.name}`);
                }
              }
              const ui = STARFALL_UI_MAP.get(tplName);
              if (ui) {
                for (const v of ui.variants) {
                  pushItem(v, vscode.CompletionItemKind.EnumMember, `variant of ${ui.name}`, ui.description, `0_v_${v}`);
                }
              }
            }
            for (const name of workspace.index.namesOf('sf-template')) {
              const def = workspace.index.find('sf-template', name)[0];
              pushItem(name, vscode.CompletionItemKind.Class, `@template ${name}${def?.params ?? ''}`, undefined, `1_t_${name}`);
            }
            for (const ui of STARFALL_UI_TEMPLATES) {
              pushItem(ui.name, vscode.CompletionItemKind.Class, `starfall:ui ${ui.params ?? ''}`.trim(), ui.description, `1_u_${ui.name}`);
            }
            for (const u of STARFALL_UTILITIES) {
              pushItem(u.token, vscode.CompletionItemKind.Value, u.category, `\`${u.css}\``, `2_${u.token}`);
            }
          }
          for (const m of STARFALL_MODIFIERS) {
            pushItem(m.prefix, vscode.CompletionItemKind.Keyword, `@layer ${m.layer}`, m.description, `3_${m.prefix}`);
          }
          return new vscode.CompletionList(items, items.length >= MAX_MARKUP_COMPLETIONS);
        }
        if (ctx.kind === 'custom-property') {
          const items: vscode.CompletionItem[] = [];
          let isIncomplete = false;
          for (const name of workspace.index.namesOf('custom-property')) {
            if (prefix && !name.toLowerCase().includes(prefix)) continue;
            if (items.length >= MAX_MARKUP_COMPLETIONS) { isIncomplete = true; break; }
            const { primary } = workspace.index.resolveCustomProperty(name);
            const isColor = primary?.value ? parseColor(primary.value) !== undefined : false;
            const item = new vscode.CompletionItem(name, isColor ? vscode.CompletionItemKind.Color : vscode.CompletionItemKind.Variable);
            item.detail = primary?.value;
            items.push(item);
          }
          return new vscode.CompletionList(items, isIncomplete);
        }
        const items: vscode.CompletionItem[] = [];
        let isIncomplete = false;
        for (const cls of workspace.index.namesOf('class')) {
          const clean = cls.startsWith('.') ? cls.slice(1) : cls;
          if (prefix && !clean.toLowerCase().includes(prefix)) continue;
          if (items.length >= MAX_MARKUP_COMPLETIONS) { isIncomplete = true; break; }
          const def = workspace.index.find('class', cls)[0];
          const item = new vscode.CompletionItem(clean, vscode.CompletionItemKind.Class);
          item.detail = def?.context ?? 'CSS class';
          items.push(item);
        }
        return new vscode.CompletionList(items, isIncomplete);
      },
    },
    '"', "'", '`', ' ', '-', '@', ':', '|', '$',
  );

  const markupHover = vscode.languages.registerHoverProvider(MARKUP_SELECTOR, {
    provideHover(document, position) {
      if (!vscode.workspace.getConfiguration('opencss', document.uri).get<boolean>('markupIntegration', true)) return undefined;
      const { ctx, baseOffset } = markupWindowAt(document, position);
      if (!ctx || !ctx.token) return undefined;
      workspace.flush();
      const range = new vscode.Range(document.positionAt(baseOffset + ctx.start), document.positionAt(baseOffset + ctx.end));
      if (ctx.kind === 'starfall') {
        const parsedTokens = ctx.attrValue !== undefined && ctx.attrStart !== undefined
          ? parseDataSfTokens(ctx.attrValue, baseOffset + ctx.attrStart)
          : parseDataSfTokens(ctx.token, baseOffset + ctx.start);
        const absPos = document.offsetAt(position);
        const hit = parsedTokens.find((t) => absPos >= t.start && absPos <= t.end) ?? parsedTokens[0];
        if (!hit) return undefined;
        const info = explainDataSfToken(hit, workspace.index);
        if (info.layer === 'unknown') return undefined;
        const hitRange = new vscode.Range(document.positionAt(hit.start), document.positionAt(hit.end));
        return new vscode.Hover(
          new vscode.MarkdownString(`\`\`\`css\n/* @layer ${info.layer} */\n${hit.raw}\n\`\`\`\n\n${info.detail}`),
          hitRange,
        );
      }
      if (ctx.kind === 'custom-property') {
        const { primary } = workspace.index.resolveCustomProperty(ctx.token);
        if (!primary) return undefined;
        return new vscode.Hover(new vscode.MarkdownString(`\`\`\`css\n${primary.name}: ${primary.value ?? ''};\n\`\`\``), range);
      }
      const defs = workspace.index.find('class', `.${ctx.token}`);
      if (defs.length === 0) return undefined;
      const blocks = defs.slice(0, 4).map((d) => {
        const sel = d.context ?? d.name;
        return d.preview ? `\`\`\`css\n${sel} { ${d.preview} }\n\`\`\`` : `- \`${sel}\``;
      });
      return new vscode.Hover(new vscode.MarkdownString(`**CSS class \`.${ctx.token}\`**\n\n${blocks.join('\n\n')}`), range);
    },
  });

  const markupDefinition = vscode.languages.registerDefinitionProvider(MARKUP_SELECTOR, {
    async provideDefinition(document, position, token) {
      if (!vscode.workspace.getConfiguration('opencss', document.uri).get<boolean>('markupIntegration', true)) return [];
      const { ctx } = markupWindowAt(document, position);
      if (!ctx || !ctx.token) return [];
      workspace.flush();
      let defs: readonly import('./core/symbols').CssSymbol[];
      if (ctx.kind === 'starfall') {
        const parsedTokens = ctx.attrValue !== undefined && ctx.attrStart !== undefined
          ? parseDataSfTokens(ctx.attrValue, ctx.attrStart)
          : parseDataSfTokens(ctx.token, 0);
        const hit = parsedTokens.find((t) => t.raw === ctx.token || t.base === ctx.token) ?? parsedTokens[0];
        const base = hit?.base ?? ctx.token;
        if (base.startsWith('@')) {
          defs = workspace.index.find('sf-slot', base.slice(1));
        } else {
          defs = workspace.index.find('sf-template', base);
          if (defs.length === 0) defs = workspace.index.find('sf-variant', base);
        }
      } else {
        defs = ctx.kind === 'custom-property'
          ? workspace.index.find('custom-property', ctx.token)
          : workspace.index.find('class', `.${ctx.token}`);
      }
      const out: vscode.Location[] = [];
      const textCache = new Map<string, { src: string }>();
      for (const d of defs) {
        if (token.isCancellationRequested) return out;
        let wrapper = textCache.get(d.uri);
        if (!wrapper) {
          const text = await workspace.docTextByUri(d.uri);
          if (token.isCancellationRequested) return out;
          if (text === undefined) continue;
          wrapper = { src: text };
          textCache.set(d.uri, wrapper);
        }
        out.push(new vscode.Location(vscode.Uri.parse(d.uri), rangeOf(wrapper, d.nameSpan)));
      }
      return out;
    },
  });

  const markupCodeAction = vscode.languages.registerCodeActionsProvider(MARKUP_SELECTOR, {
    provideCodeActions(document, range) {
      if (!isRealDocumentUri(document.uri)) return [];
      if (!vscode.workspace.getConfiguration('opencss', document.uri).get<boolean>('markupIntegration', true)) return [];
      const { ctx, baseOffset } = markupWindowAt(document, range.start);
      if (!ctx || ctx.kind !== 'starfall' || !ctx.attrValue || ctx.attrStart === undefined) return [];
      const issue = findDataSfContrastIssue(ctx.attrValue, baseOffset + ctx.attrStart);
      if (!issue) return [];
      const fix = new vscode.CodeAction(
        vscode.l10n.t('Replace `bg:primary` + `text:white` with WCAG AA `bg:brand text:on-brand`'),
        vscode.CodeActionKind.QuickFix,
      );
      fix.isPreferred = true;
      const wsEdit = new vscode.WorkspaceEdit();
      wsEdit.replace(document.uri, new vscode.Range(document.positionAt(issue.bgSpan.start), document.positionAt(issue.bgSpan.end)), 'bg:brand');
      wsEdit.replace(document.uri, new vscode.Range(document.positionAt(issue.textSpan.start), document.positionAt(issue.textSpan.end)), 'text:on-brand');
      fix.edit = wsEdit;
      return [fix];
    },
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] });

  const starfallExplainCmd = vscode.commands.registerCommand('opencss.starfallExplain', async () => {
    let attrText: string | undefined;
    const ed = vscode.window.activeTextEditor;
    if (ed) {
      const { ctx } = markupWindowAt(ed.document, ed.selection.active);
      if (ctx?.kind === 'starfall' && ctx.attrValue) attrText = ctx.attrValue;
    }
    if (!attrText) {
      attrText = await vscode.window.showInputBox({
        prompt: vscode.l10n.t('Enter a StarfallCSS data-sf attribute string to explain'),
        placeHolder: 'ui-btn primary lg | px:8 hover:(lift ring:accent)',
      });
    }
    if (!attrText) return;
    workspace.flush();
    const tokens = parseDataSfTokens(attrText, 0);
    if (tokens.length === 0) return;
    const items = tokens.map((t) => {
      const ex = explainDataSfToken(t, workspace.index);
      return {
        label: ex.token,
        description: `@layer ${ex.layer}`,
        detail: ex.detail.replace(/`/g, ''),
      };
    });
    await vscode.window.showQuickPick(items, {
      title: vscode.l10n.t('StarfallCSS Token & @layer Breakdown'),
      placeHolder: attrText,
    });
  });

  // Commands
  const sortRulesCmd = vscode.commands.registerCommand('opencss.sortPropertiesAndRules', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const doc = workspace.doc(ed.document);
    if (doc.errors.length > 0) {
      void vscode.window.setStatusBarMessage(vscode.l10n.t('Fix syntax errors before sorting rules.'), 3000);
      return;
    }
    const order = vscode.workspace.getConfiguration('opencss', ed.document.uri).get<SortOrder>('format.sortOrder', 'concentric');
    const edit = sortPropertiesAndRules(doc, order);
    if (!edit) return;
    const wsEdit = new vscode.WorkspaceEdit();
    wsEdit.replace(ed.document.uri, rangeOf(doc, edit.span), edit.newText);
    await vscode.workspace.applyEdit(wsEdit);
  });

  const sortCmd = vscode.commands.registerCommand('opencss.sortProperties', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const doc = workspace.doc(ed.document);
    const order = vscode.workspace.getConfiguration('opencss', ed.document.uri).get<SortOrder>('format.sortOrder', 'concentric');
    const edits = sortAllProperties(doc, order);
    if (edits.length === 0) return;
    const wsEdit = new vscode.WorkspaceEdit();
    for (const e of edits) wsEdit.replace(ed.document.uri, rangeOf(doc, e.span), e.newText);
    await vscode.workspace.applyEdit(wsEdit);
  });

  const convertPxRemCmd = vscode.commands.registerCommand('opencss.convertPxRem', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const pick = await vscode.window.showQuickPick(
      [
        { label: vscode.l10n.t('Convert px to rem'), dir: 'px-to-rem' as const },
        { label: vscode.l10n.t('Convert rem to px'), dir: 'rem-to-px' as const },
      ],
      { placeHolder: vscode.l10n.t('Choose conversion direction') },
    );
    if (!pick) return;
    const doc = workspace.doc(ed.document);
    const rootPx = vscode.workspace.getConfiguration('opencss', ed.document.uri).get<number>('rootFontSize', 16);
    const edits = convertPxRemEdits(doc, pick.dir, rootPx);
    if (edits.length === 0) return;
    const wsEdit = new vscode.WorkspaceEdit();
    for (const e of edits) wsEdit.replace(ed.document.uri, rangeOf(doc, e.span), e.newText);
    await vscode.workspace.applyEdit(wsEdit);
  });

  const organizeImportsCmd = vscode.commands.registerCommand('opencss.organizeImports', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const doc = workspace.doc(ed.document);
    const edits = organizeImportsEdits(doc);
    if (edits.length === 0) return;
    const wsEdit = new vscode.WorkspaceEdit();
    for (const e of edits) wsEdit.replace(ed.document.uri, rangeOf(doc, e.span), e.newText);
    await vscode.workspace.applyEdit(wsEdit);
  });

  const copySelectorCmd = vscode.commands.registerCommand('opencss.copySelector', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const doc = workspace.doc(ed.document);
    const nodes = pathAt(doc.ast, offsetOf(doc, ed.selection.active));
    const chain = nodes.filter((n) => n.kind === 'Rule').map((n) => n.selector);
    if (chain.length === 0) return;
    const resolved = resolveNestedSelector(chain);
    await vscode.env.clipboard.writeText(resolved);
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Copied selector: {0}', resolved), 2500);
  });

  const showDepsCmd = vscode.commands.registerCommand('opencss.showDependencies', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    const doc = workspace.doc(ed.document);
    if (doc.info.imports.length === 0) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No stylesheet dependencies found in this file.'));
      return;
    }
    const picked = await vscode.window.showQuickPick(
      doc.info.imports.map((imp) => ({ label: imp.target, description: `@${imp.kind}`, imp })),
      { placeHolder: vscode.l10n.t('Dependencies of this stylesheet') },
    );
    if (picked && ed.document.uri.scheme === 'file') {
      const targetUri = vscode.Uri.file(resolve(dirname(ed.document.uri.fsPath), picked.imp.target));
      await vscode.window.showTextDocument(targetUri);
    }
  });

  const showDependantsCmd = vscode.commands.registerCommand('opencss.showDependants', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isStyleLanguage(ed.document.languageId)) return;
    workspace.flush();
    const deps = workspace.index.dependants(ed.document.uri.toString());
    if (deps.length === 0) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No stylesheets import this file.'));
      return;
    }
    const folder = vscode.workspace.getWorkspaceFolder(ed.document.uri)?.uri.fsPath;
    const picked = await vscode.window.showQuickPick(
      deps.map((d) => {
        const fsPath = vscode.Uri.parse(d.uri).fsPath;
        return { label: folder ? relative(folder, fsPath) : fsPath, description: `@${d.imp.kind}`, uri: d.uri };
      }),
      { placeHolder: vscode.l10n.t('Stylesheets importing this file') },
    );
    if (picked) {
      await vscode.window.showTextDocument(vscode.Uri.parse(picked.uri));
    }
  });

  const auditDeadCssCmd = vscode.commands.registerCommand('opencss.auditDeadCss', async () => {
    interface DeadPickItem extends vscode.QuickPickItem {
      uri: vscode.Uri;
      range: vscode.Range;
    }
    const items = await vscode.window.withProgress<DeadPickItem[]>(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t('Auditing workspace for dead CSS...'),
      },
      async () => {
        await Promise.all([workspace.ready, workspace.codeReady]);
        workspace.flush();
        deadRefreshGen++;
        deadDiags.clear();
        const deadOverrides: Record<string, Severity> = {};
        for (const code of DIAGNOSTIC_CODES) deadOverrides[code] = 'off';
        deadOverrides['empty-ruleset'] = 'warning';
        deadOverrides['ineffective-property'] = 'warning';
        deadOverrides['unused-symbol'] = 'warning';
        deadOverrides['duplicate-property'] = 'warning';
        if (workspace.hasCompleteCodeIndex) {
          deadOverrides['unused-custom-property'] = 'info';
          deadOverrides['unused-selector'] = 'info';
        } else if (workspace.indexed && !workspace.codeTruncated) {
          deadOverrides['unused-custom-property'] = 'info';
        }

        const collected: DeadPickItem[] = [];
        const seenKeys = new Set<string>();
        const seenFsPaths = new Set<string>();

        const auditOne = (uri: vscode.Uri, doc: Doc, isOpen: boolean): void => {
          if (collected.length >= 500) return;
          const cfg = vscode.workspace.getConfiguration('opencss', uri);
          if (matchesAny(uri.fsPath, getDiagExcludes(cfg))) return;
          const problems = checkDoc(doc.ast, doc.src, doc.comments, workspace.index, buildCheckOptions(uri, doc, cfg, deadOverrides, true));
          const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
          const rel = folder ? relative(folder, uri.fsPath) : basename(uri.fsPath);
          const existing = isOpen ? (diags.get(uri) ?? []) : [];
          const existingKeys = new Set(existing.map((d) => `${String(d.code)}:${d.range.start.line}:${d.range.start.character}`));
          const fileDiags: vscode.Diagnostic[] = [];

          for (const p of problems) {
            if (collected.length >= 500) break;
            if (p.code === 'duplicate-property' && !p.unnecessary) continue;
            const r = rangeOf(doc, p);
            collected.push({
              label: `$(warning) ${p.message}`,
              description: `${rel}:${r.start.line + 1} · ${p.code}`,
              uri,
              range: r,
            });
            const dupKey = `${p.code}:${r.start.line}:${r.start.character}`;
            if (!existingKeys.has(dupKey)) {
              const d = new vscode.Diagnostic(r, p.message, mapSeverity(p.severity));
              d.source = 'OpenCSS';
              d.code = p.code;
              if (p.unnecessary) d.tags = [vscode.DiagnosticTag.Unnecessary];
              fileDiags.push(d);
            }
          }
          if (uri.scheme === 'file') {
            const baseDir = dirname(uri.fsPath);
            for (const imp of doc.info.imports) {
              if (collected.length >= 500) break;
              if (!imp.target.startsWith('./') && !imp.target.startsWith('../')) continue;
              const resolved = resolve(baseDir, imp.target);
              const dir = dirname(resolved);
              const base = basename(resolved);
              const candidates = [
                resolved, `${resolved}.css`, `${resolved}.scss`, `${resolved}.less`,
                `${resolved}.sf.css`, `${resolved}.sf`,
                resolve(dir, `_${base}`), resolve(dir, `_${base}.scss`), resolve(dir, `_${base}.css`),
              ];
              if (!candidates.some((c) => existsSync(c))) {
                const r = rangeOf(doc, imp.span);
                const msg = vscode.l10n.t("Cannot find imported stylesheet '{0}'", imp.target);
                collected.push({
                  label: `$(warning) ${msg}`,
                  description: `${rel}:${r.start.line + 1} · broken-import`,
                  uri,
                  range: r,
                });
                const dupKey = `broken-import:${r.start.line}:${r.start.character}`;
                if (!existingKeys.has(dupKey)) {
                  const d = new vscode.Diagnostic(r, msg, vscode.DiagnosticSeverity.Warning);
                  d.source = 'OpenCSS';
                  d.code = 'broken-import';
                  fileDiags.push(d);
                }
              }
            }
          }
          if (fileDiags.length > 0) {
            setDiags(deadDiags, uri, fileDiags);
          }
        };

        for (const d of vscode.workspace.textDocuments) {
          if (isStyleLanguage(d.languageId) && isRealDocumentUri(d.uri)) {
            seenKeys.add(canonicalUriString(d.uri));
            if (d.uri.scheme === 'file') seenFsPaths.add(normFsPath(d.uri.fsPath));
            const doc = workspace.doc(d);
            computeDiagnosticsForDoc(d.uri, doc);
            auditOne(d.uri, doc, true);
          }
        }
        for (const [uriStr, entry] of workspace.trackedFiles) {
          if (collected.length >= 500) break;
          if (seenKeys.has(uriStr) || seenFsPaths.has(normFsPath(entry.fsPath))) continue;
          const text = await workspace.docTextByUri(uriStr);
          if (text === undefined) continue;
          auditOne(vscode.Uri.parse(uriStr), openDoc(uriStr, text, entry.info.dialect), false);
        }
        return collected;
      },
    );

    if (items.length === 0) {
      void vscode.window.showInformationMessage(vscode.l10n.t('OpenCSS Dead CSS Audit: no dead CSS findings in the workspace.'));
      return;
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: vscode.l10n.t('OpenCSS Dead CSS Audit ({0} finding(s) added to Problems)', items.length),
      matchOnDescription: true,
      placeHolder: vscode.l10n.t('Select a finding to jump to its declaration (all findings also appear in the Problems panel)'),
    });
    if (picked) {
      const doc = await vscode.workspace.openTextDocument(picked.uri);
      await vscode.window.showTextDocument(doc, { selection: picked.range });
    }
  });

  const clearDeadCssAuditCmd = vscode.commands.registerCommand('opencss.clearDeadCssAudit', () => {
    deadRefreshGen++;
    deadDiags.clear();
  });

  const formatFilesCmd = vscode.commands.registerCommand('opencss.formatFiles', async (targetUri?: vscode.Uri) => {
    const folder = targetUri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!folder) return;
    const pattern = new vscode.RelativePattern(folder, '**/*.{css,scss,less,pcss}');
    const uris = await vscode.workspace.findFiles(pattern, '**/node_modules/**');
    const maxSize = vscode.workspace.getConfiguration('opencss', folder).get<number>('index.maxFileSize', 1_000_000);
    let count = 0;
    for (const uri of uris) {
      if (workspace.excluded(uri)) continue;
      try {
        const fh = await open(uri.fsPath, 'r+');
        try {
          const st = await fh.stat();
          if (st.size > maxSize) continue;
          const src = await fh.readFile('utf8');
          const formatted = formatCss(src, dialectForPath(uri.fsPath));
          if (formatted && formatted !== src) {
            await fh.truncate(0);
            await fh.write(formatted, 0, 'utf8');
            count++;
          }
        } finally {
          await fh.close();
        }
      } catch {
        // Unreadable or read-only file
      }
    }
    void vscode.window.showInformationMessage(vscode.l10n.t('Formatted {0} stylesheet(s).', count));
  });

  return [
    diags,
    deadDiags,
    statusBar,
    new vscode.Disposable(() => {
      disposed = true;
      sweepGen++;
      deadRefreshGen++;
      if (sweepTimer) clearTimeout(sweepTimer);
      for (const t of diagTimers.values()) clearTimeout(t);
      diagTimers.clear();
      diagExcludeCache.clear();
    }),
    hoverProvider,
    completionProvider,
    signatureProvider,
    definitionProvider,
    referenceProvider,
    highlightProvider,
    renameProvider,
    colorProvider,
    semanticProvider,
    rangeSemanticProvider,
    inlayHintsProvider,
    docSymbolProvider,
    wsSymbolProvider,
    codeLensProvider,
    linkProvider,
    foldingProvider,
    selectionProvider,
    codeActionProvider,
    onTypeFormatProvider,
    formatProvider,
    rangeFormatProvider,
    markupCompletion,
    markupHover,
    markupDefinition,
    markupCodeAction,
    starfallExplainCmd,
    sortRulesCmd,
    sortCmd,
    convertPxRemCmd,
    organizeImportsCmd,
    copySelectorCmd,
    showDepsCmd,
    showDependantsCmd,
    auditDeadCssCmd,
    clearDeadCssAuditCmd,
    formatFilesCmd,
    vscode.window.onDidChangeActiveTextEditor(() => updateStatusBar()),
    workspace.onDidChange(() => {
      updateStatusBar();
      refreshOpenDiagnostics();
      scheduleWorkspaceSweep();
      // Re-validate any closed-file entries left from a manual Dead CSS Audit so fixed usages clear automatically.
      const myDeadGen = ++deadRefreshGen;
      const auditedUris: vscode.Uri[] = [];
      deadDiags.forEach((u) => auditedUris.push(u));
      if (auditedUris.length > 0) {
        void (async () => {
          const deadOverrides: Record<string, Severity> = {};
          for (const code of DIAGNOSTIC_CODES) deadOverrides[code] = 'off';
          deadOverrides['empty-ruleset'] = 'warning';
          deadOverrides['ineffective-property'] = 'warning';
          deadOverrides['unused-symbol'] = 'warning';
          deadOverrides['duplicate-property'] = 'warning';
          if (workspace.hasCompleteCodeIndex) {
            deadOverrides['unused-custom-property'] = 'info';
            deadOverrides['unused-selector'] = 'info';
          } else if (workspace.indexed && !workspace.codeTruncated) {
            deadOverrides['unused-custom-property'] = 'info';
          }
          for (const uri of auditedUris) {
            if (disposed || myDeadGen !== deadRefreshGen) return;
            if (isOpenDocUri(uri)) {
              deadDiags.delete(uri);
              continue;
            }
            const uriStr = canonicalUriString(uri);
            const entry = workspace.trackedFiles.get(uriStr);
            if (!entry) {
              deadDiags.delete(uri);
              continue;
            }
            const cfg = vscode.workspace.getConfiguration('opencss', uri);
            if (!cfg.get<boolean>('diagnostics.enable', true) || matchesAny(uri.fsPath, getDiagExcludes(cfg))) {
              deadDiags.delete(uri);
              continue;
            }
            const text = await workspace.docTextByUri(uriStr);
            if (disposed || myDeadGen !== deadRefreshGen) return;
            if (isOpenDocUri(uri)) {
              deadDiags.delete(uri);
              continue;
            }
            if (text === undefined) {
              deadDiags.delete(uri);
              continue;
            }
            const doc = openDoc(uriStr, text, entry.info.dialect);
            const problems = checkDoc(doc.ast, doc.src, doc.comments, workspace.index, buildCheckOptions(uri, doc, cfg, deadOverrides, true));
            const existing = diags.get(uri) ?? [];
            const existingKeys = new Set(existing.map((d) => `${String(d.code)}:${d.range.start.line}:${d.range.start.character}`));
            const nextDiags: vscode.Diagnostic[] = [];
            for (const p of problems) {
              if (p.code === 'duplicate-property' && !p.unnecessary) continue;
              const r = rangeOf(doc, p);
              const dupKey = `${p.code}:${r.start.line}:${r.start.character}`;
              if (existingKeys.has(dupKey)) continue;
              const d = new vscode.Diagnostic(r, p.message, mapSeverity(p.severity));
              d.source = 'OpenCSS';
              d.code = p.code;
              if (p.unnecessary) d.tags = [vscode.DiagnosticTag.Unnecessary];
              nextDiags.push(d);
            }
            setDiags(deadDiags, uri, nextDiags);
          }
        })();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('opencss.diagnostics.exclude')) {
        diagExcludeCache.clear();
      }
      if (
        e.affectsConfiguration('opencss.diagnostics') ||
        e.affectsConfiguration('opencss.target') ||
        e.affectsConfiguration('opencss.markupIntegration')
      ) {
        if (!vscode.workspace.getConfiguration('opencss').get<boolean>('diagnostics.enable', true)) {
          deadRefreshGen++;
          deadDiags.clear();
        }
        refreshOpenDiagnostics();
        scheduleWorkspaceSweep();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      if (e.removed.length === 0) return;
      sweepGen++;
      deadRefreshGen++;
      for (const removed of e.removed) {
        deleteDiagsUnderUri(diags, removed.uri);
        deleteDiagsUnderUri(deadDiags, removed.uri);
      }
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      deleteDiagsUnderUri(deadDiags, e.document.uri);
      scheduleDiagnostics(e.document);
    }),
    vscode.workspace.onDidOpenTextDocument((d) => {
      updateStatusBar();
      deleteDiagsUnderUri(deadDiags, d.uri);
      if (!isRealDocumentUri(d.uri)) {
        diags.delete(d.uri);
        return;
      }
      if (isStyleLanguage(d.languageId)) computeDiagnosticsForDoc(d.uri, workspace.doc(d));
      else if (MARKUP_DIAG_LANGS.has(d.languageId)) computeMarkupDiagnostics(d);
      else if (diags.has(d.uri)) diags.delete(d.uri);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      const prev = diagTimers.get(canonicalUriString(d.uri));
      if (prev) { clearTimeout(prev); diagTimers.delete(canonicalUriString(d.uri)); }
      const scope = vscode.workspace.getConfiguration('opencss', d.uri).get<string>('diagnostics.scope', 'open');
      // Always clear untitled and markup docs (only file-backed stylesheets participate in workspace sweeps)
      if (scope !== 'workspace' || d.uri.scheme !== 'file' || !isStyleLanguage(d.languageId)) {
        diags.delete(d.uri);
      }
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      sweepGen++;
      deadRefreshGen++;
      for (const uri of e.files) {
        deleteDiagsUnderUri(diags, uri);
        deleteDiagsUnderUri(deadDiags, uri);
      }
      refreshOpenDiagnostics();
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      sweepGen++;
      deadRefreshGen++;
      for (const { oldUri } of e.files) {
        deleteDiagsUnderUri(diags, oldUri);
        deleteDiagsUnderUri(deadDiags, oldUri);
      }
      refreshOpenDiagnostics();
    }),
    vscode.workspace.onDidCreateFiles(() => {
      // Re-evaluate open stylesheets immediately so `broken-import` clears even for excluded/empty newly created files
      for (const d of vscode.workspace.textDocuments) {
        if (isStyleLanguage(d.languageId) && isRealDocumentUri(d.uri)) computeDiagnosticsForDoc(d.uri, workspace.doc(d));
      }
    }),
  ];
}
