/**
 * Keeps the core CSS / SCSS / Less index synchronized with workspace stylesheets
 * and open unsaved editors. Keyed by `uri.toString()` (never `uri.path`).
 */
import { open, readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { Span } from './core/ast';
import { globToRegExp, matchesAny } from './core/glob';
import { Index } from './core/index';
import { dialectForPath } from './core/lexer';
import { openDoc, Service, type Doc } from './core/service';
import type { FileInfo } from './core/symbols';
import { mayMention, wordFilter } from './core/words';

const BATCH = 64;
const STYLE_GLOB = '**/*.{css,scss,less,pcss,postcss}';
const STYLE_LANGS = new Set(['css', 'scss', 'less', 'postcss']);
const utf8Decoder = new TextDecoder('utf-8');

export type Text = Pick<Doc, 'src'>;
const lineStarts = new WeakMap<Text, number[]>();

export function isStyleLanguage(langId: string): boolean {
  return STYLE_LANGS.has(langId);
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
  indexing = false;
  indexed = false;

  private readonly openDocs = new Map<string, { version: number; doc: Doc }>();
  private readonly stale = new Set<vscode.TextDocument>();
  private readonly words = new Map<string, Uint32Array>();
  private readonly diskDocs = new Map<string, { fsPath: string; info: FileInfo }>();
  private readonly diskDocCache = new Map<string, Doc>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly disposables: vscode.Disposable[] = [this.changed];

  constructor(private readonly log: vscode.LogOutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher(STYLE_GLOB);
    const fromDisk = (uri: vscode.Uri): void => {
      if (!this.openDocs.has(uri.toString()) && !this.excluded(uri)) {
        void this.indexFile(uri).then(() => this.changed.fire());
      }
    };

    this.disposables.push(
      watcher,
      watcher.onDidChange(fromDisk),
      watcher.onDidCreate(fromDisk),
      watcher.onDidDelete((uri) => {
        const key = uri.toString();
        if (!this.openDocs.has(key)) {
          this.forget(key);
          this.changed.fire();
        }
      }),
      vscode.workspace.onDidOpenTextDocument((d) => {
        if (isStyleLanguage(d.languageId)) {
          this.updateOpen(d);
          this.changed.fire();
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (isStyleLanguage(e.document.languageId)) {
          this.stale.add(e.document);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        const key = d.uri.toString();
        this.stale.delete(d);
        if (this.openDocs.delete(key)) {
          if (d.uri.scheme === 'file' && !this.excluded(d.uri)) {
            void this.indexFile(d.uri).then(() => this.changed.fire());
          } else {
            this.forget(key);
            this.changed.fire();
          }
        }
      }),
    );
  }

  get fileCount(): number {
    return this.index.files.size;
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
    const patterns = this.excludePatterns(uri).map(globToRegExp);
    return matchesAny(uri.fsPath, patterns);
  }

  private forget(key: string): void {
    this.index.remove(key);
    this.words.delete(key);
    this.diskDocs.delete(key);
    this.diskDocCache.delete(key);
  }

  private updateOpen(document: vscode.TextDocument): Doc {
    const key = document.uri.toString();
    const existing = this.openDocs.get(key);
    if (existing && existing.version === document.version) {
      return existing.doc;
    }
    const src = document.getText();
    const dialect = dialectForPath(document.uri.fsPath, document.languageId);
    const doc = openDoc(key, src, dialect);
    this.openDocs.set(key, { version: document.version, doc });
    this.index.set(doc.info);
    this.words.set(key, wordFilter(src));
    if (document.uri.scheme === 'file') {
      this.diskDocs.set(key, { fsPath: document.uri.fsPath, info: doc.info });
    }
    return doc;
  }

  /** Reparses all edited open stylesheets synchronously so no provider sees stale state. */
  flush(): void {
    if (this.stale.size === 0) return;
    for (const d of this.stale) {
      if (!d.isClosed) this.updateOpen(d);
    }
    this.stale.clear();
  }

  doc(document: vscode.TextDocument): Doc {
    this.flush();
    return this.updateOpen(document);
  }

  async scan(): Promise<void> {
    this.indexing = true;
    const run = (async () => {
      try {
        this.index.clear();
        this.words.clear();
        this.diskDocs.clear();
        this.diskDocCache.clear();

        // Index open documents first
        for (const d of vscode.workspace.textDocuments) {
          if (isStyleLanguage(d.languageId)) {
            this.updateOpen(d);
          }
        }

        const uris = await vscode.workspace.findFiles(STYLE_GLOB, this.excludeGlob());
        for (let i = 0; i < uris.length; i += BATCH) {
          await Promise.all(
            uris.slice(i, i + BATCH).map((uri) => {
              if (this.openDocs.has(uri.toString())) return Promise.resolve();
              return this.indexFile(uri);
            }),
          );
        }
        this.indexed = true;
        this.log.info(`Indexed ${this.index.files.size} stylesheets (${this.index.symbolCount} symbols)`);
      } finally {
        this.indexing = false;
        this.changed.fire();
      }
    })();
    this.ready = run;
    await run;
  }

  private async indexFile(uri: vscode.Uri): Promise<void> {
    if (uri.scheme !== 'file') return;
    const maxSize = this.maxFileSize(uri);
    try {
      const fh = await open(uri.fsPath, 'r');
      try {
        const st = await fh.stat();
        if (st.size > maxSize) return;
        const buf = await fh.readFile();
        const src = utf8Decoder.decode(buf);
        const key = uri.toString();
        const doc = openDoc(key, src, dialectForPath(uri.fsPath));
        this.index.set(doc.info);
        this.words.set(key, wordFilter(src));
        this.diskDocs.set(key, { fsPath: uri.fsPath, info: doc.info });
        this.diskDocCache.delete(key);
      } finally {
        await fh.close();
      }
    } catch {
      // Unreadable or deleted mid-scan
    }
  }

  /** Returns all candidate docs whose Bloom filter may contain `word`. */
  async candidateDocs(word: string): Promise<Doc[]> {
    this.flush();
    const out: Doc[] = [];
    for (const [key, entry] of this.openDocs) {
      const filter = this.words.get(key);
      if (!filter || mayMention(filter, word)) out.push(entry.doc);
    }
    const diskPromises: Promise<Doc | undefined>[] = [];
    for (const [key, entry] of this.diskDocs) {
      if (this.openDocs.has(key)) continue;
      const filter = this.words.get(key);
      if (filter && !mayMention(filter, word)) continue;
      const cached = this.diskDocCache.get(key);
      if (cached) {
        out.push(cached);
        continue;
      }
      diskPromises.push(
        readFile(entry.fsPath, 'utf8')
          .then((src) => {
            const d = openDoc(key, src, entry.info.dialect);
            if (this.diskDocCache.size >= 256) {
              const firstKey = this.diskDocCache.keys().next().value;
              if (firstKey !== undefined) this.diskDocCache.delete(firstKey);
            }
            this.diskDocCache.set(key, d);
            return d;
          })
          .catch(() => undefined),
      );
    }
    const resolved = await Promise.all(diskPromises);
    for (const d of resolved) {
      if (d) out.push(d);
    }
    return out;
  }

  async docTextByUri(uriStr: string): Promise<string | undefined> {
    const openEntry = this.openDocs.get(uriStr);
    if (openEntry) return openEntry.doc.src;
    const diskEntry = this.diskDocs.get(uriStr);
    if (diskEntry) {
      try {
        return await readFile(diskEntry.fsPath, 'utf8');
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
