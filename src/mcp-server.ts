/**
 * Standalone, zero-dependency Model Context Protocol (MCP) stdio server for OpenCSS.
 * Speaks newline-delimited JSON-RPC 2.0 over stdin/stdout (MCP 2025-06-18 / 2025-03-26 / 2024-11-05)
 * exposing OpenCSS Tools, Resources, and Prompts with strict workspace-root path confinement.
 */
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { globToRegExp, matchesAny } from './core/glob';
import { Index } from './core/index';
import { dialectForPath } from './core/lexer';
import {
  callMcpTool, getMcpPrompt, MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, readMcpResource,
  type IndexedDocEntry, type McpWorkspaceContext,
} from './core/mcp-tools';
import { openDoc } from './core/service';
import { countWordOccurrencesAtLeast, maskSpans, wordFilter, WordIndex } from './core/words';

const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const STYLE_EXT_RE = /\.(?:css|scss|less|pcss|postcss|sf)$/i;
const MARKUP_EXT_RE = /\.(?:html?|jsx|tsx|vue|svelte|astro|twig|php|js|mjs|cjs|ts|mts|cts|mdx|svg|hbs|handlebars|ejs|njk|erb|cshtml|razor|pug|liquid)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', 'coverage', '.vscode-test']);
const MAX_FILES = 2000;
const MAX_MARKUP_FILES = 4000;
const MAX_MARKUP_CANDIDATE_READS = 200;
const MAX_FILE_BYTES = 1_000_000;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const IS_WIN = process.platform === 'win32';

interface CachedDiskEntry extends IndexedDocEntry {
  mtimeMs: number;
  size: number;
}

interface CachedMarkupMeta {
  path: string;
  relPath: string;
  mtimeMs: number;
  size: number;
}

export function resolveWorkspaceRoots(argv: string[], env: NodeJS.ProcessEnv): string[] {
  const rawRoots: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) {
      rawRoots.push(argv[++i]);
    }
  }
  const hasExplicitEnv = env.OPENCSS_WORKSPACE_ROOTS !== undefined;
  if (rawRoots.length === 0 && hasExplicitEnv) {
    try {
      const parsed = JSON.parse(env.OPENCSS_WORKSPACE_ROOTS!) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) rawRoots.push(item.trim());
        }
      }
    } catch {
      // Ignore malformed env JSON
    }
  }
  if (rawRoots.length === 0 && !hasExplicitEnv) {
    rawRoots.push(process.cwd());
  }
  const canonical: string[] = [];
  const seen = new Set<string>();
  for (const r of rawRoots) {
    try {
      const real = realpathSync(resolve(r));
      const key = IS_WIN ? real.toLowerCase() : real;
      if (!seen.has(key)) {
        seen.add(key);
        canonical.push(real);
      }
    } catch {
      // Skip non-existent root
    }
  }
  return canonical;
}

function parseExcludeGlobs(env: NodeJS.ProcessEnv): RegExp[] {
  if (!env.OPENCSS_INDEX_EXCLUDE) return [];
  try {
    const parsed = JSON.parse(env.OPENCSS_INDEX_EXCLUDE) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, 64)
        .map(globToRegExp);
    }
  } catch {
    // Ignore malformed env JSON
  }
  return [];
}

function isWithinRoot(root: string, candidate: string): boolean {
  const normRoot = IS_WIN ? resolve(root).toLowerCase() : resolve(root);
  const normCandidate = IS_WIN ? resolve(candidate).toLowerCase() : resolve(candidate);
  const rootPrefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCandidate === normRoot || normCandidate.startsWith(rootPrefix);
}

function isExcludedRelPath(relPath: string, fullPath: string, extraExcludes: readonly RegExp[]): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (norm.endsWith('.min.css') || norm.endsWith('.min.js') || norm.endsWith('.min.mjs') || norm.endsWith('.d.ts')) return true;
  if (norm.startsWith('public/assets/') || norm.includes('/public/assets/')) return true;
  if (norm.startsWith('public/build/') || norm.includes('/public/build/')) return true;
  if (norm.startsWith('public/bundles/') || norm.includes('/public/bundles/')) return true;
  if (extraExcludes.length > 0 && matchesAny(fullPath, extraExcludes)) return true;
  return false;
}

function readBoundedSync(
  absPath: string,
  maxBytes: number,
  prev?: { mtimeMs: number; size: number },
): { content?: string; unchanged?: true; mtimeMs: number; size: number } | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(absPath, 'r');
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return undefined;
    if (prev && st.mtimeMs === prev.mtimeMs && st.size === prev.size) {
      return { unchanged: true, mtimeMs: st.mtimeMs, size: st.size };
    }
    const content = readFileSync(fd, 'utf8');
    return { content, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function buildRootLabels(roots: readonly string[]): readonly string[] {
  if (roots.length <= 1) return [''];
  const counts = new Map<string, number>();
  const labels: string[] = [];
  for (const r of roots) {
    const base = basename(r) || 'root';
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    labels.push(seen === 1 ? base : `${base}-${seen}`);
  }
  return labels;
}

export class StdioWorkspaceIndex implements McpWorkspaceContext {
  readonly index = new Index();
  readonly docs = new Map<string, CachedDiskEntry>();
  private readonly markupIndex = new Map<string, CachedMarkupMeta>();
  private readonly styleWordIndex = new WordIndex();
  private readonly codeWordIndex = new WordIndex();
  private readonly rootLabels: readonly string[];
  private lastScanMs = 0;
  private codeTruncated = false;

  get hasCompleteCodeIndex(): boolean {
    return !this.codeTruncated && this.codeWordIndex.size > 0;
  }

  constructor(
    readonly roots: readonly string[],
    private readonly extraExcludes: readonly RegExp[] = [],
  ) {
    this.rootLabels = buildRootLabels(roots);
  }

  private formatRelPath(rootIdx: number, absPath: string): string {
    const rel = relative(this.roots[rootIdx], absPath).replace(/\\/g, '/');
    const label = this.rootLabels[rootIdx];
    return label ? `${label}/${rel}` : rel;
  }

  /** Resolves a user-supplied path strictly within one of the configured workspace roots. */
  private confinePath(filePath: string): { absPath: string; relPath: string; uri: string } | undefined {
    const cleaned = filePath.trim();
    if (!cleaned || cleaned.includes('\0')) return undefined;
    for (let i = 0; i < this.roots.length; i++) {
      const root = this.roots[i];
      const label = this.rootLabels[i];
      // Allow multi-root prefixed relative paths like `<rootLabel>/src/app.css`
      let target = cleaned;
      if (label && !isAbsolute(cleaned) && (cleaned.startsWith(`${label}/`) || cleaned.startsWith(`${label}\\`))) {
        target = cleaned.slice(label.length + 1);
      }
      const candidate = isAbsolute(target) ? resolve(target) : resolve(root, target);
      if (!isWithinRoot(root, candidate)) continue;
      try {
        const real = realpathSync(candidate);
        if (!isWithinRoot(root, real)) continue;
        return {
          absPath: real,
          relPath: this.formatRelPath(i, real),
          uri: pathToFileURL(real).href,
        };
      } catch {
        // File does not exist under this root
      }
    }
    return undefined;
  }

  readWorkspaceFile(filePath: string): { path: string; relPath: string; uri: string; content: string } | undefined {
    const confined = this.confinePath(filePath);
    if (!confined) return undefined;
    const loaded = readBoundedSync(confined.absPath, MAX_FILE_BYTES);
    if (!loaded || loaded.content === undefined) return undefined;
    return { path: confined.absPath, relPath: confined.relPath, uri: confined.uri, content: loaded.content };
  }

  existsRelative(fromFilePath: string, importTarget: string): boolean {
    if (!importTarget || importTarget.includes('\0')) return false;
    const baseDir = dirname(fromFilePath);
    const rawResolved = resolve(baseDir, importTarget);
    const owningRoot = this.roots.find((r) => isWithinRoot(r, fromFilePath));
    if (!owningRoot || !isWithinRoot(owningRoot, rawResolved)) return false;

    const dir = dirname(rawResolved);
    const base = basename(rawResolved);
    const candidates = [
      rawResolved,
      `${rawResolved}.css`,
      `${rawResolved}.scss`,
      `${rawResolved}.less`,
      `${rawResolved}.sf.css`,
      `${rawResolved}.sf`,
      resolve(dir, `_${base}`),
      resolve(dir, `_${base}.scss`),
      resolve(dir, `_${base}.css`),
    ];
    for (const c of candidates) {
      if (!isWithinRoot(owningRoot, c)) continue;
      try {
        const real = realpathSync(c);
        if (isWithinRoot(owningRoot, real)) return true;
      } catch {
        // Not present
      }
    }
    return false;
  }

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

  isWordInOtherStylesheets(word: string, defUri: string): boolean {
    if (!word) return true;
    return this.styleWordIndex.hasInOtherFile(word, defUri);
  }

  isCodeWordUsed(word: string): boolean {
    if (!word) return true;
    return this.codeWordIndex.has(word);
  }

  markupFiles(word: string): readonly { relPath: string; content: string }[] {
    if (!word) return [];
    const out: { relPath: string; content: string }[] = [];
    for (const [uri, meta] of this.markupIndex) {
      if (out.length >= MAX_MARKUP_CANDIDATE_READS) break;
      if (!this.codeWordIndex.fileHas(uri, word)) continue;
      const loaded = readBoundedSync(meta.path, MAX_FILE_BYTES);
      if (loaded?.content !== undefined) {
        out.push({ relPath: meta.relPath, content: loaded.content });
      }
    }
    return out;
  }

  /** Incrementally refreshes stylesheet and markup Bloom-filter indexes across workspace roots (debounced to 1s). */
  refresh(force = false): void {
    const now = Date.now();
    if (!force && (this.docs.size > 0 || this.markupIndex.size > 0) && now - this.lastScanMs < 1000) return;
    this.lastScanMs = now;

    const seenStyleUris = new Set<string>();
    const seenMarkupUris = new Set<string>();
    let styleCount = 0;
    let markupCount = 0;

    const walkDir = (rootIdx: number, root: string, dir: string, depth: number): void => {
      if (depth > 16 || (styleCount >= MAX_FILES && markupCount >= MAX_MARKUP_FILES)) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (styleCount >= MAX_FILES && markupCount >= MAX_MARKUP_FILES) return;
        if (ent.isSymbolicLink()) continue;
        const full = join(dir, ent.name);
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name)) continue;
          walkDir(rootIdx, root, full, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;

        const isStyle = STYLE_EXT_RE.test(ent.name);
        const isMarkup = !isStyle && MARKUP_EXT_RE.test(ent.name);
        if (!isStyle && !isMarkup) continue;

        const rootRel = relative(root, full).replace(/\\/g, '/');
        if (isExcludedRelPath(rootRel, full, this.extraExcludes)) continue;

        const relPath = this.formatRelPath(rootIdx, full);
        const uri = pathToFileURL(full).href;

        if (isStyle && styleCount < MAX_FILES) {
          styleCount++;
          seenStyleUris.add(uri);
          const prev = this.docs.get(uri);
          const loaded = readBoundedSync(full, MAX_FILE_BYTES, prev);
          if (!loaded || loaded.unchanged || loaded.content === undefined) continue;
          const doc = openDoc(uri, loaded.content, dialectForPath(full));
          const clean = maskSpans(loaded.content, doc.comments);
          this.index.set(doc.info);
          this.styleWordIndex.set(uri, clean);
          this.docs.set(uri, {
            path: full,
            relPath,
            uri,
            doc,
            words: wordFilter(clean),
            mtimeMs: loaded.mtimeMs,
            size: loaded.size,
          });
        } else if (isMarkup && markupCount < MAX_MARKUP_FILES) {
          markupCount++;
          seenMarkupUris.add(uri);
          const prev = this.markupIndex.get(uri);
          const loaded = readBoundedSync(full, MAX_FILE_BYTES, prev);
          if (!loaded || loaded.unchanged || loaded.content === undefined) continue;
          this.codeWordIndex.set(uri, loaded.content);
          this.markupIndex.set(uri, {
            path: full,
            relPath,
            mtimeMs: loaded.mtimeMs,
            size: loaded.size,
          });
        }
      }
    };

    for (let i = 0; i < this.roots.length; i++) {
      walkDir(i, this.roots[i], this.roots[i], 0);
    }
    this.codeTruncated = markupCount >= MAX_MARKUP_FILES;

    for (const uri of [...this.docs.keys()]) {
      if (!seenStyleUris.has(uri)) {
        this.docs.delete(uri);
        this.styleWordIndex.delete(uri);
        this.index.remove(uri);
      }
    }
    for (const uri of [...this.markupIndex.keys()]) {
      if (!seenMarkupUris.has(uri)) {
        this.markupIndex.delete(uri);
        this.codeWordIndex.delete(uri);
      }
    }
  }
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function createMcpMessageHandler(
  workspace: StdioWorkspaceIndex,
  serverVersion: string,
): (msg: unknown) => Record<string, unknown> | undefined {
  let negotiatedVersion = DEFAULT_PROTOCOL_VERSION;

  return (raw: unknown): Record<string, unknown> | undefined => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request: expected JSON object' },
      };
    }

    const msg = raw as JsonRpcRequest;
    const { id, method, params } = msg;
    const isNotification = id === undefined;

    const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id, result });
    const err = (code: number, message: string): Record<string, unknown> => ({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message },
    });

    if (typeof method !== 'string') {
      return isNotification ? undefined : err(-32600, 'Invalid JSON-RPC request: missing method');
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/roots/list_changed') {
      if (method === 'notifications/roots/list_changed') workspace.refresh(true);
      return undefined;
    }

    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      negotiatedVersion = SUPPORTED_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return ok({
        protocolVersion: negotiatedVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'opencss',
          title: 'OpenCSS',
          version: serverVersion,
        },
        instructions:
          'OpenCSS provides read-only CSS, SCSS, Less, PostCSS, and StarfallCSS (.sf.css) linting, dead-code auditing, design-token/symbol lookup, WCAG 2.1 color contrast verification, Selectors Level 4 specificity calculation, Starfall data-sf explanation, cross-stack stylesheet+markup reference search, and token-verified formatting.',
      });
    }

    if (method === 'ping') {
      return ok({});
    }

    if (method === 'tools/list') {
      return ok({ tools: MCP_TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const toolArgs = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
      if (!toolName) return err(-32602, 'Missing tool name');
      workspace.refresh();
      const { result, isError } = callMcpTool(toolName, toolArgs, workspace);
      const text = JSON.stringify(result, null, 2);
      const payload: Record<string, unknown> = {
        content: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
      if (!isError && negotiatedVersion >= '2025-06-18' && result && typeof result === 'object' && !Array.isArray(result)) {
        payload.structuredContent = result;
      }
      return ok(payload);
    }

    if (method === 'resources/list') {
      return ok({ resources: MCP_RESOURCES });
    }

    if (method === 'resources/templates/list') {
      return ok({ resourceTemplates: [] });
    }

    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      if (!uri) return err(-32602, 'Missing resource uri');
      workspace.refresh();
      const content = readMcpResource(uri, workspace);
      if (!content) return err(-32002, `Resource not found: ${uri}`);
      return ok({ contents: [content] });
    }

    if (method === 'prompts/list') {
      return ok({ prompts: MCP_PROMPTS });
    }

    if (method === 'prompts/get') {
      const promptName = typeof params?.name === 'string' ? params.name : '';
      const promptDef = MCP_PROMPTS.find((p) => p.name === promptName);
      if (!promptDef) return err(-32602, `Unknown prompt: ${promptName}`);
      const allowedKeys = new Set((promptDef.arguments ?? []).map((a) => a.name));
      const rawArgs = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
      const strArgs = Object.create(null) as Record<string, string>;
      for (const [k, v] of Object.entries(rawArgs)) {
        if (allowedKeys.has(k) && typeof v === 'string') strArgs[k] = v;
      }
      const prompt = getMcpPrompt(promptName, strArgs);
      if (!prompt) return err(-32602, `Unknown prompt: ${promptName}`);
      return ok(prompt);
    }

    return isNotification ? undefined : err(-32601, `Method not found: ${method}`);
  };
}

function startStdioServer(): void {
  const roots = resolveWorkspaceRoots(process.argv.slice(2), process.env);
  const excludes = parseExcludeGlobs(process.env);
  const version = process.env.OPENCSS_VERSION || '1.2.3';
  const workspace = new StdioWorkspaceIndex(roots, excludes);
  const handle = createMcpMessageHandler(workspace, version);

  const writeResponse = (obj: Record<string, unknown>): void => {
    try {
      process.stdout.write(`${JSON.stringify(obj)}\n`);
    } catch {
      // Ignore write failures on closed stdout
    }
  };

  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED') {
      process.exit(0);
    }
  });
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));

  let buffer = '';
  let discardingOversizedLine = false;

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    let input = chunk;
    if (discardingOversizedLine) {
      const nl = input.indexOf('\n');
      if (nl < 0) return;
      discardingOversizedLine = false;
      input = input.slice(nl + 1);
    }

    buffer += input;
    let nlIdx = buffer.indexOf('\n');
    while (nlIdx >= 0) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      nlIdx = buffer.indexOf('\n');
      if (!line) continue;
      if (line.length > MAX_LINE_BYTES) {
        writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } });
        continue;
      }
      try {
        const parsed = JSON.parse(line) as unknown;
        const response = handle(parsed);
        if (response) writeResponse(response);
      } catch {
        writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    }

    if (buffer.length > MAX_LINE_BYTES) {
      buffer = '';
      discardingOversizedLine = true;
      writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } });
    }
  });
  process.stdin.on('end', () => process.exit(0));
  process.stdin.resume();
}

// Only start stdio transport when launched directly as the MCP server entry script
if (require.main === module) {
  startStdioServer();
}
