/**
 * Keeps the core CSS / SCSS / Less index synchronized with workspace stylesheets
 * and open unsaved editors. Keyed by `uri.toString()` (never `uri.path`).
 */
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as vscode from 'vscode';
import type { Span } from './core/ast';
import { globToRegExp, matchesAny } from './core/glob';
import { Index } from './core/index';
import { dialectForPath } from './core/lexer';
import { openDoc, Service, type Doc } from './core/service';
import type { FileInfo } from './core/symbols';
import { countWordOccurrencesAtLeast, maskSpans, WordIndex } from './core/words';

const BATCH = 64;
const WATCHER_BATCH = 16;
const CANDIDATE_BATCH = 32;
const MAX_DISK_CACHE_ENTRIES = 64;
const MAX_DISK_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_SINGLE_CACHED_DOC_BYTES = 1_000_000;
const MAX_OPEN_PARSE_BYTES = 4_000_000;
const MAX_OPEN_CODE_INDEX_BYTES = 1_000_000;
const MAX_EXCLUDE_CACHE_ENTRIES = 16;
const MAX_CODE_FILES = 4000;
const STYLE_GLOB = '**/*.{css,scss,less,pcss,postcss,sf}';
const CODE_GLOB = '**/*.{html,htm,jsx,tsx,vue,svelte,astro,twig,php,js,mjs,cjs,ts,mts,cts,mdx,svg,hbs,handlebars,ejs,njk,erb,cshtml,razor,pug,liquid}';
const STYLE_LANGS = new Set(['css', 'scss', 'less', 'postcss', 'starfall']);
const CODE_LANGS = new Set([
  'html', 'javascriptreact', 'typescriptreact', 'vue', 'svelte', 'astro',
  'twig', 'php', 'blade', 'javascript', 'typescript', 'mdx', 'handlebars',
  'ejs', 'erb', 'razor', 'jade', 'pug', 'liquid', 'xml', 'svg',
]);
const REAL_DOCUMENT_SCHEMES = new Set(['file', 'untitled', 'vscode-remote']);
const IS_WIN = process.platform === 'win32';
const utf8Decoder = new TextDecoder('utf-8');

export function normFsPath(fsPath: string): string {
  const resolved = resolve(fsPath);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

/**
 * Returns a canonical URI string key that normalizes Windows drive-letter casing
 * (`file:///F%3A/...` -> `file:///f%3A/...`) while staying round-trippable via `vscode.Uri.parse()`.
 */
export function canonicalUriString(uri: vscode.Uri): string {
  if (IS_WIN && uri.scheme === 'file') {
    return vscode.Uri.file(resolve(uri.fsPath)).toString();
  }
  return uri.toString();
}

export function isCodeLanguage(langId: string): boolean {
  return CODE_LANGS.has(langId);
}

function isSkippedCodePath(fsPath: string): boolean {
  const lower = fsPath.toLowerCase();
  return lower.endsWith('.d.ts') || lower.endsWith('.min.js') || lower.endsWith('.min.mjs');
}

export type Text = Pick<Doc, 'src'>;
const lineStarts = new WeakMap<Text, number[]>();

export function isStyleLanguage(langId: string): boolean {
  return STYLE_LANGS.has(langId);
}

/**
 * True for real editable workspace documents (`file`, `untitled`, `vscode-remote` with no virtual query/fragment).
 * Excludes virtual diff/snapshot models (e.g. Copilot Edits `chat-editing-snapshot-text-model:`,
 * `git:`, `gitfs:`, review/diff panes) so "before" snapshots never pollute the workspace index
 * or produce duplicate diagnostics alongside the working file.
 */
export function isRealDocumentUri(uri: vscode.Uri): boolean {
  return REAL_DOCUMENT_SCHEMES.has(uri.scheme) && uri.query === '' && uri.fragment === '';
}

export function offsetOf(doc: Text, pos: vscode.Position): number {
  let starts = lineStarts.get(doc);
  if (!starts) {
    starts = [0];
    for (let i = doc.src.indexOf('\n'); i >= 0; i = doc.src.indexOf('\n', i + 1)) {
      starts.push(i + 1);
    }
    lineStarts.set(doc, starts);
  }
  const line = Math.max(0, Math.min(pos.line, starts.length - 1));
  return Math.min(doc.src.length, starts[line] + pos.character);
}

export function rangeOf(doc: Text, span: Span): vscode.Range {
  let starts = lineStarts.get(doc);
  if (!starts) {
    starts = [0];
    for (let i = doc.src.indexOf('\n'); i >= 0; i = doc.src.indexOf('\n', i + 1)) {
      starts.push(i + 1);
    }
    lineStarts.set(doc, starts);
  }
  const position = (offset: number): vscode.Position => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return new vscode.Position(low, Math.max(0, offset - starts[low]));
  };
  return new vscode.Range(position(span.start), position(span.end));
}

export class Workspace implements vscode.Disposable {
  readonly index = new Index();
  readonly service = new Service(this.index);
  ready: Promise<void> = Promise.resolve();
  codeReady: Promise<void> = Promise.resolve();
  indexing = false;
  indexed = false;
  codeIndexed = false;
  codeTruncated = false;

  private readonly openDocs = new Map<string, { version: number; doc: Doc }>();
  private readonly fsPathToKey = new Map<string, string>();
  private readonly stale = new Set<vscode.TextDocument>();
  private readonly staleCode = new Set<vscode.TextDocument>();
  private readonly styleWordIndex = new WordIndex();
  private readonly codeWordIndex = new WordIndex();
  private readonly diskDocs = new Map<string, { fsPath: string; info: FileInfo }>();
  private readonly diskDocCache = new Map<string, { doc: Doc; bytes: number }>();
  private diskDocCacheBytes = 0;
  private readonly excludeCache = new Map<string, RegExp[]>();
  private readonly pendingDisk = new Map<string, vscode.Uri>();
  private readonly pendingCodeDisk = new Map<string, vscode.Uri>();
  private diskFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private codeFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private changeTimer: ReturnType<typeof setTimeout> | undefined;
  private scanGen = 0;
  private disposed = false;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly disposables: vscode.Disposable[] = [this.changed];

  constructor(private readonly log: vscode.LogOutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher(STYLE_GLOB);
    const codeWatcher = vscode.workspace.createFileSystemWatcher(CODE_GLOB);
    const fromDisk = (uri: vscode.Uri): void => {
      if (this.disposed) return;
      const key = canonicalUriString(uri);
      const prevKey = uri.scheme === 'file' ? this.fsPathToKey.get(normFsPath(uri.fsPath)) : undefined;
      if (!this.openDocs.has(key) && (!prevKey || !this.openDocs.has(prevKey)) && !this.excluded(uri)) {
        this.queueDiskIndex(uri);
      }
    };
    const fromCodeDisk = (uri: vscode.Uri): void => {
      if (this.disposed || isSkippedCodePath(uri.fsPath) || this.excluded(uri)) return;
      this.queueCodeDiskIndex(uri);
    };

    this.disposables.push(
      watcher,
      codeWatcher,
      watcher.onDidChange(fromDisk),
      watcher.onDidCreate(fromDisk),
      watcher.onDidDelete((uri) => {
        if (this.disposed) return;
        const key = canonicalUriString(uri);
        const mappedKey = uri.scheme === 'file' ? this.fsPathToKey.get(normFsPath(uri.fsPath)) : undefined;
        this.pendingDisk.delete(key);
        if (mappedKey) this.pendingDisk.delete(mappedKey);
        if (!this.openDocs.has(key) && (!mappedKey || !this.openDocs.has(mappedKey))) {
          this.forget(key);
          if (mappedKey && mappedKey !== key) this.forget(mappedKey);
          this.scheduleChange();
        }
      }),
      codeWatcher.onDidChange(fromCodeDisk),
      codeWatcher.onDidCreate(fromCodeDisk),
      codeWatcher.onDidDelete((uri) => {
        if (this.disposed) return;
        const key = canonicalUriString(uri);
        this.pendingCodeDisk.delete(key);
        if (this.codeWordIndex.delete(key)) {
          this.scheduleChange(300);
        }
      }),
      vscode.workspace.onDidOpenTextDocument((d) => {
        if (this.disposed || !isRealDocumentUri(d.uri)) return;
        if (isStyleLanguage(d.languageId)) {
          this.updateOpen(d);
          this.scheduleChange();
        } else if (isCodeLanguage(d.languageId) && !isSkippedCodePath(d.uri.fsPath)) {
          const text = d.getText();
          if (text.length <= MAX_OPEN_CODE_INDEX_BYTES) {
            const key = canonicalUriString(d.uri);
            const isNew = !this.codeWordIndex.hasFile(key);
            this.codeWordIndex.set(key, text);
            if (isNew) this.scheduleChange(300);
          }
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.disposed || e.contentChanges.length === 0 || !isRealDocumentUri(e.document.uri)) return;
        if (isStyleLanguage(e.document.languageId)) {
          this.stale.add(e.document);
          this.scheduleChange(250);
        } else if (isCodeLanguage(e.document.languageId) && !isSkippedCodePath(e.document.uri.fsPath)) {
          // Defer open code-file hashing to the debounced flush so typing has 0ms synchronous overhead
          this.staleCode.add(e.document);
          this.scheduleChange(400);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (this.disposed) return;
        const key = canonicalUriString(d.uri);
        const mappedKey = d.uri.scheme === 'file' ? this.fsPathToKey.get(normFsPath(d.uri.fsPath)) : undefined;
        this.stale.delete(d);
        this.staleCode.delete(d);
        const removedOpen = this.openDocs.delete(key) || (mappedKey !== undefined && mappedKey !== key && this.openDocs.delete(mappedKey));
        if (removedOpen) {
          if (d.uri.scheme === 'file' && !this.excluded(d.uri)) {
            this.queueDiskIndex(d.uri);
          } else {
            this.forget(key);
            if (mappedKey && mappedKey !== key) this.forget(mappedKey);
            this.scheduleChange();
          }
        } else if (isCodeLanguage(d.languageId)) {
          if (d.uri.scheme === 'file' && !isSkippedCodePath(d.uri.fsPath) && !this.excluded(d.uri)) {
            this.queueCodeDiskIndex(d.uri);
          } else if (this.codeWordIndex.delete(key)) {
            this.scheduleChange(300);
          }
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('opencss.index.exclude') || e.affectsConfiguration('opencss.index.maxFileSize')) {
          this.excludeCache.clear();
          void this.scan();
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.scan();
      }),
    );
  }

  private scheduleChange(delayMs = 100): void {
    if (this.disposed) return;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      if (!this.disposed) {
        this.flush();
        this.changed.fire();
      }
    }, delayMs);
  }

  private queueDiskIndex(uri: vscode.Uri): void {
    if (this.disposed) return;
    this.pendingDisk.set(canonicalUriString(uri), uri);
    if (this.diskFlushTimer) clearTimeout(this.diskFlushTimer);
    this.diskFlushTimer = setTimeout(() => {
      this.diskFlushTimer = undefined;
      void this.drainPendingDisk();
    }, 100);
  }

  private async drainPendingDisk(): Promise<void> {
    if (this.disposed || this.pendingDisk.size === 0) return;
    const uris = [...this.pendingDisk.values()];
    this.pendingDisk.clear();
    for (let i = 0; i < uris.length; i += WATCHER_BATCH) {
      if (this.disposed) return;
      await Promise.all(
        uris.slice(i, i + WATCHER_BATCH).map((uri) => {
          const key = canonicalUriString(uri);
          const prevKey = uri.scheme === 'file' ? this.fsPathToKey.get(normFsPath(uri.fsPath)) : undefined;
          if (this.disposed || this.openDocs.has(key) || (prevKey !== undefined && this.openDocs.has(prevKey))) return Promise.resolve();
          return this.indexFile(uri);
        }),
      );
    }
    if (!this.disposed) this.scheduleChange();
  }

  private queueCodeDiskIndex(uri: vscode.Uri): void {
    if (this.disposed) return;
    this.pendingCodeDisk.set(canonicalUriString(uri), uri);
    if (this.codeFlushTimer) clearTimeout(this.codeFlushTimer);
    this.codeFlushTimer = setTimeout(() => {
      this.codeFlushTimer = undefined;
      void this.drainPendingCodeDisk();
    }, 200);
  }

  private async drainPendingCodeDisk(): Promise<void> {
    if (this.disposed || this.pendingCodeDisk.size === 0) return;
    const uris = [...this.pendingCodeDisk.values()];
    this.pendingCodeDisk.clear();
    for (let i = 0; i < uris.length; i += WATCHER_BATCH) {
      if (this.disposed) return;
      await Promise.all(
        uris.slice(i, i + WATCHER_BATCH).map((uri) => this.indexCodeFile(uri)),
      );
    }
    if (!this.disposed) this.scheduleChange(300);
  }

  get fileCount(): number {
    return this.index.files.size;
  }

  get codeFileCount(): number {
    return this.codeWordIndex.size;
  }

  /** True once workspace markup/script indexing completed with at least one file and without hitting the file cap. */
  get hasCompleteCodeIndex(): boolean {
    return this.codeIndexed && !this.codeTruncated && this.codeWordIndex.size > 0;
  }

  get trackedFiles(): ReadonlyMap<string, { fsPath: string; info: FileInfo }> {
    return this.diskDocs;
  }

  private maxFileSize(uri?: vscode.Uri): number {
    return vscode.workspace.getConfiguration('opencss', uri).get<number>('index.maxFileSize', 1_000_000);
  }

  private excludePatterns(uri?: vscode.Uri): string[] {
    return vscode.workspace.getConfiguration('opencss', uri).get<string[]>('index.exclude', [
      '**/node_modules/**',
      '**/.git/**',
      '**/dist/**',
      '**/build/**',
      '**/public/assets/**',
      '**/public/build/**',
      '**/public/bundles/**',
      '**/.next/**',
      '**/.nuxt/**',
      '**/coverage/**',
      '**/*.min.css',
    ]);
  }

  private excludeGlob(): string | undefined {
    const patterns = this.excludePatterns();
    return patterns.length > 0 ? `{${patterns.join(',')}}` : undefined;
  }

  excluded(uri: vscode.Uri): boolean {
    const patterns = this.excludePatterns(uri);
    const key = patterns.join('\0');
    let compiled = this.excludeCache.get(key);
    if (!compiled) {
      if (this.excludeCache.size >= MAX_EXCLUDE_CACHE_ENTRIES) {
        const firstKey = this.excludeCache.keys().next().value;
        if (firstKey !== undefined) this.excludeCache.delete(firstKey);
      }
      compiled = patterns.map(globToRegExp);
      this.excludeCache.set(key, compiled);
    }
    return matchesAny(uri.fsPath, compiled);
  }

  private cacheDelete(key: string): void {
    const prev = this.diskDocCache.get(key);
    if (prev) {
      this.diskDocCache.delete(key);
      this.diskDocCacheBytes = Math.max(0, this.diskDocCacheBytes - prev.bytes);
    }
  }

  private cacheGet(key: string): Doc | undefined {
    const entry = this.diskDocCache.get(key);
    if (!entry) return undefined;
    // Promote to most-recently-used position.
    this.diskDocCache.delete(key);
    this.diskDocCache.set(key, entry);
    return entry.doc;
  }

  private cacheSet(key: string, doc: Doc): void {
    const bytes = doc.src.length * 2;
    if (bytes > MAX_SINGLE_CACHED_DOC_BYTES) return;
    this.cacheDelete(key);
    while (
      this.diskDocCache.size >= MAX_DISK_CACHE_ENTRIES ||
      (this.diskDocCache.size > 0 && this.diskDocCacheBytes + bytes > MAX_DISK_CACHE_BYTES)
    ) {
      const oldestKey = this.diskDocCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cacheDelete(oldestKey);
    }
    this.diskDocCache.set(key, { doc, bytes });
    this.diskDocCacheBytes += bytes;
  }

  private forget(key: string): void {
    const prevDisk = this.diskDocs.get(key);
    this.index.remove(key);
    this.styleWordIndex.delete(key);
    this.diskDocs.delete(key);
    this.cacheDelete(key);
    if (prevDisk) {
      const norm = normFsPath(prevDisk.fsPath);
      if (this.fsPathToKey.get(norm) === key) this.fsPathToKey.delete(norm);
    }
  }

  private deduplicateFileKey(fsPath: string, key: string): void {
    const norm = normFsPath(fsPath);
    const prev = this.fsPathToKey.get(norm);
    if (prev && prev !== key) {
      this.openDocs.delete(prev);
      this.forget(prev);
    }
    this.fsPathToKey.set(norm, key);
  }

  private updateOpen(document: vscode.TextDocument): Doc {
    const key = canonicalUriString(document.uri);
    const real = isRealDocumentUri(document.uri);
    const existing = real ? this.openDocs.get(key) : undefined;
    if (existing && existing.version === document.version) {
      return existing.doc;
    }
    const src = document.getText();
    const dialect = dialectForPath(document.uri.fsPath, document.languageId);
    const openLimit = Math.max(this.maxFileSize(document.uri) * 4, MAX_OPEN_PARSE_BYTES);
    // Avoid lexing/parsing multi-MB generated bundles into V8 heap when opened in the editor.
    const doc: Doc = src.length > openLimit
      ? {
          uri: key,
          dialect,
          src,
          ast: { kind: 'Stylesheet', dialect, body: [], start: 0, end: 0 },
          tokens: [{ kind: 'eof', start: 0, end: 0, text: '' }],
          comments: [],
          errors: [],
          info: { uri: key, dialect, symbols: [], imports: [] },
        }
      : openDoc(key, src, dialect);
    if (real && !document.isClosed && !this.disposed) {
      if (document.uri.scheme === 'file') this.deduplicateFileKey(document.uri.fsPath, key);
      this.openDocs.set(key, { version: document.version, doc });
      if (src.length <= openLimit) {
        const clean = maskSpans(src, doc.comments);
        this.index.set(doc.info);
        this.styleWordIndex.set(key, clean);
        if (document.uri.scheme === 'file') {
          this.diskDocs.set(key, { fsPath: document.uri.fsPath, info: doc.info });
        }
      } else {
        // Purge prior symbols if an open file grows past the parse limit
        this.index.remove(key);
        this.styleWordIndex.delete(key);
        this.diskDocs.delete(key);
      }
    }
    return doc;
  }

  /** Reparses all edited open stylesheets and refreshes edited code word hashes synchronously. */
  flush(): void {
    if (this.stale.size > 0) {
      for (const d of this.stale) {
        if (!d.isClosed) this.updateOpen(d);
      }
      this.stale.clear();
    }
    if (this.staleCode.size > 0) {
      for (const d of this.staleCode) {
        if (d.isClosed) continue;
        const text = d.getText();
        const key = canonicalUriString(d.uri);
        if (text.length <= MAX_OPEN_CODE_INDEX_BYTES) {
          this.codeWordIndex.set(key, text);
        } else {
          this.codeWordIndex.delete(key);
        }
      }
      this.staleCode.clear();
    }
  }

  doc(document: vscode.TextDocument): Doc {
    this.flush();
    return this.updateOpen(document);
  }

  async scan(): Promise<void> {
    if (this.disposed) return;
    const gen = ++this.scanGen;
    this.indexing = true;
    this.indexed = false;
    this.codeIndexed = false;
    this.codeTruncated = false;
    const run = (async () => {
      try {
        this.index.clear();
        this.styleWordIndex.clear();
        this.codeWordIndex.clear();
        this.diskDocs.clear();
        this.fsPathToKey.clear();
        this.diskDocCache.clear();
        this.diskDocCacheBytes = 0;

        // Index open documents first
        for (const d of vscode.workspace.textDocuments) {
          if (this.disposed || gen !== this.scanGen) return;
          if (!isRealDocumentUri(d.uri)) continue;
          if (isStyleLanguage(d.languageId)) {
            this.updateOpen(d);
          } else if (isCodeLanguage(d.languageId) && !isSkippedCodePath(d.uri.fsPath)) {
            const text = d.getText();
            if (text.length <= MAX_OPEN_CODE_INDEX_BYTES) {
              this.codeWordIndex.set(canonicalUriString(d.uri), text);
            }
          }
        }

        const uris = (vscode.workspace.workspaceFolders?.length ?? 0) > 0
          ? await vscode.workspace.findFiles(STYLE_GLOB, this.excludeGlob())
          : [];
        for (let i = 0; i < uris.length; i += BATCH) {
          if (this.disposed || gen !== this.scanGen) return;
          await Promise.all(
            uris.slice(i, i + BATCH).map((uri) => {
              const key = canonicalUriString(uri);
              const mappedKey = uri.scheme === 'file' ? this.fsPathToKey.get(normFsPath(uri.fsPath)) : undefined;
              if (this.disposed || gen !== this.scanGen || this.openDocs.has(key) || (mappedKey !== undefined && this.openDocs.has(mappedKey))) return Promise.resolve();
              return this.indexFile(uri);
            }),
          );
        }
        if (this.disposed || gen !== this.scanGen) return;
        this.indexed = true;
        this.log.info(`Indexed ${this.index.files.size} stylesheets (${this.index.symbolCount} symbols)`);
      } finally {
        if (gen === this.scanGen) {
          this.indexing = false;
          if (!this.disposed) this.changed.fire();
        }
      }
    })();
    this.ready = run;
    // Index markup/JS/TS WordIndex right after stylesheets without blocking `ready`
    this.codeReady = run.then(() => this.scanCodeFiles(gen));
    await run;
  }

  private async scanCodeFiles(gen: number): Promise<void> {
    if (this.disposed || gen !== this.scanGen) return;
    if ((vscode.workspace.workspaceFolders?.length ?? 0) === 0) {
      this.codeIndexed = true;
      return;
    }
    try {
      const uris = await vscode.workspace.findFiles(CODE_GLOB, this.excludeGlob(), MAX_CODE_FILES);
      this.codeTruncated = uris.length >= MAX_CODE_FILES;
      for (let i = 0; i < uris.length; i += BATCH) {
        if (this.disposed || gen !== this.scanGen) return;
        await Promise.all(
          uris.slice(i, i + BATCH).map((uri) => {
            if (this.disposed || gen !== this.scanGen || isSkippedCodePath(uri.fsPath)) return Promise.resolve();
            if (this.codeWordIndex.hasFile(canonicalUriString(uri))) return Promise.resolve();
            return this.indexCodeFile(uri);
          }),
        );
      }
      if (this.disposed || gen !== this.scanGen) return;
      this.codeIndexed = true;
      this.log.info(`Indexed ${this.codeWordIndex.size} markup/script files for cross-stack dead-CSS checks${this.codeTruncated ? ' (capped)' : ''}`);
      this.changed.fire();
    } catch {
      // Non-fatal background code scan error
    }
  }

  private async indexCodeFile(uri: vscode.Uri): Promise<void> {
    if (this.disposed || uri.scheme !== 'file' || isSkippedCodePath(uri.fsPath)) return;
    const key = canonicalUriString(uri);
    const maxSize = this.maxFileSize(uri);
    try {
      const fh = await open(uri.fsPath, 'r');
      try {
        const st = await fh.stat();
        if (st.size > maxSize) {
          this.codeWordIndex.delete(key);
          return;
        }
        const buf = await fh.readFile();
        if (this.disposed) return;
        this.codeWordIndex.set(key, utf8Decoder.decode(buf));
      } finally {
        await fh.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        this.codeWordIndex.delete(key);
      }
    }
  }

  private async indexFile(uri: vscode.Uri): Promise<void> {
    if (this.disposed || uri.scheme !== 'file') return;
    const maxSize = this.maxFileSize(uri);
    const key = canonicalUriString(uri);
    try {
      const fh = await open(uri.fsPath, 'r');
      try {
        const st = await fh.stat();
        if (st.size > maxSize) {
          this.forget(key);
          return;
        }
        const buf = await fh.readFile();
        if (this.disposed) return;
        const src = utf8Decoder.decode(buf);
        const doc = openDoc(key, src, dialectForPath(uri.fsPath));
        const clean = maskSpans(src, doc.comments);
        this.deduplicateFileKey(uri.fsPath, key);
        this.index.set(doc.info);
        this.styleWordIndex.set(key, clean);
        this.diskDocs.set(key, { fsPath: uri.fsPath, info: doc.info });
        this.cacheDelete(key);
      } finally {
        await fh.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        this.forget(key);
      }
      // Unreadable or deleted mid-scan
    }
  }

  private async readBoundedText(fsPath: string, maxSize: number): Promise<string | undefined> {
    try {
      const fh = await open(fsPath, 'r');
      try {
        const st = await fh.stat();
        if (st.size > maxSize) return undefined;
        const buf = await fh.readFile();
        return utf8Decoder.decode(buf);
      } finally {
        await fh.close();
      }
    } catch {
      return undefined;
    }
  }

  /**
   * Exact O(1) workspace usage check backed by 53-bit inverted word-hash index.
   * Returns `true` if any other indexed stylesheet mentions `name`, or if comment-stripped `defSrc`
   * mentions `name` more than once (declaration + at least one usage).
   */
  isSymbolUsed(
    name: string,
    defUri: string,
    defSrc: string,
    defComments?: readonly { start: number; end: number }[],
  ): boolean {
    if (!name) return true;
    if (this.styleWordIndex.hasInOtherFile(name, defUri)) return true;
    const cleanSrc = defComments && defComments.length > 0 ? maskSpans(defSrc, defComments) : defSrc;
    return countWordOccurrencesAtLeast(cleanSrc, name, 2);
  }

  /** True if any other indexed stylesheet (excluding `defUri`) mentions `word` (exact O(1)). */
  isWordInOtherStylesheets(word: string, defUri: string): boolean {
    if (!word) return true;
    return this.styleWordIndex.hasInOtherFile(word, defUri);
  }

  /** True if any indexed HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP/JS/TS file mentions `word` (exact O(1)). */
  isCodeWordUsed(word: string): boolean {
    if (!word) return true;
    return this.codeWordIndex.has(word);
  }

  /** Returns all candidate docs whose exact 53-bit WordIndex contains `word`. */
  async candidateDocs(word: string, isCancelled?: () => boolean): Promise<Doc[]> {
    this.flush();
    const out: Doc[] = [];
    for (const [key, entry] of this.openDocs) {
      if (isCancelled?.()) return out;
      if (!this.styleWordIndex.hasFile(key) || this.styleWordIndex.fileHas(key, word)) out.push(entry.doc);
    }
    const toRead: { key: string; entry: { fsPath: string; info: FileInfo } }[] = [];
    for (const [key, entry] of this.diskDocs) {
      if (this.openDocs.has(key)) continue;
      if (this.styleWordIndex.hasFile(key) && !this.styleWordIndex.fileHas(key, word)) continue;
      const cached = this.cacheGet(key);
      if (cached) {
        out.push(cached);
        continue;
      }
      toRead.push({ key, entry });
    }
    const maxSize = this.maxFileSize();
    for (let i = 0; i < toRead.length; i += CANDIDATE_BATCH) {
      if (this.disposed || isCancelled?.()) return out;
      const batch = toRead.slice(i, i + CANDIDATE_BATCH);
      const resolved = await Promise.all(
        batch.map(async ({ key, entry }) => {
          if (this.disposed || isCancelled?.()) return undefined;
          const src = await this.readBoundedText(entry.fsPath, maxSize);
          if (src === undefined || this.disposed) return undefined;
          const d = openDoc(key, src, entry.info.dialect);
          this.cacheSet(key, d);
          return d;
        }),
      );
      for (const d of resolved) {
        if (d) out.push(d);
      }
    }
    return out;
  }

  async docTextByUri(uriStr: string): Promise<string | undefined> {
    const openEntry = this.openDocs.get(uriStr);
    if (openEntry) return openEntry.doc.src;
    const cached = this.cacheGet(uriStr);
    if (cached) return cached.src;
    const diskEntry = this.diskDocs.get(uriStr);
    if (diskEntry) {
      return this.readBoundedText(diskEntry.fsPath, this.maxFileSize());
    }
    return undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.scanGen++;
    if (this.diskFlushTimer) { clearTimeout(this.diskFlushTimer); this.diskFlushTimer = undefined; }
    if (this.codeFlushTimer) { clearTimeout(this.codeFlushTimer); this.codeFlushTimer = undefined; }
    if (this.changeTimer) { clearTimeout(this.changeTimer); this.changeTimer = undefined; }
    this.pendingDisk.clear();
    this.pendingCodeDisk.clear();
    for (const d of this.disposables) d.dispose();
    this.openDocs.clear();
    this.fsPathToKey.clear();
    this.stale.clear();
    this.staleCode.clear();
    this.styleWordIndex.clear();
    this.codeWordIndex.clear();
    this.diskDocs.clear();
    this.diskDocCache.clear();
    this.diskDocCacheBytes = 0;
    this.excludeCache.clear();
    this.index.clear();
  }
}
