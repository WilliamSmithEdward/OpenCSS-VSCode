/**
 * Standalone, zero-dependency Model Context Protocol (MCP) stdio server for OpenCSS.
 * Speaks newline-delimited JSON-RPC 2.0 over stdin/stdout (MCP 2025-06-18 / 2025-03-26 / 2024-11-05)
 * exposing OpenCSS Tools, Resources, and Prompts with strict workspace-root path confinement.
 */
import { existsSync, openSync, closeSync, fstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Index } from './core/index';
import { dialectForPath } from './core/lexer';
import {
  callMcpTool, getMcpPrompt, MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, readMcpResource,
  type IndexedDocEntry, type McpWorkspaceContext,
} from './core/mcp-tools';
import { openDoc } from './core/service';
import { mayMention, wordFilter } from './core/words';

const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const STYLE_EXT_RE = /\.(?:css|scss|less|pcss|postcss|sf)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', 'coverage', '.vscode-test']);
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 1_000_000;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

interface CachedDiskEntry extends IndexedDocEntry {
  mtimeMs: number;
  size: number;
}

function resolveWorkspaceRoots(argv: string[], env: NodeJS.ProcessEnv): string[] {
  const rawRoots: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) {
      rawRoots.push(argv[++i]);
    }
  }
  if (rawRoots.length === 0 && env.OPENCSS_WORKSPACE_ROOTS) {
    try {
      const parsed = JSON.parse(env.OPENCSS_WORKSPACE_ROOTS) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) rawRoots.push(item.trim());
        }
      }
    } catch {
      // Ignore malformed env JSON
    }
  }
  if (rawRoots.length === 0) {
    rawRoots.push(process.cwd());
  }
  const canonical: string[] = [];
  const seen = new Set<string>();
  for (const r of rawRoots) {
    try {
      const real = realpathSync(resolve(r));
      if (!seen.has(real)) {
        seen.add(real);
        canonical.push(real);
      }
    } catch {
      // Skip non-existent root
    }
  }
  return canonical;
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isExcludedRelPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (norm.endsWith('.min.css')) return true;
  if (norm.startsWith('public/assets/') || norm.includes('/public/assets/')) return true;
  if (norm.startsWith('public/build/') || norm.includes('/public/build/')) return true;
  if (norm.startsWith('public/bundles/') || norm.includes('/public/bundles/')) return true;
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

export class StdioWorkspaceIndex implements McpWorkspaceContext {
  readonly index = new Index();
  readonly docs = new Map<string, CachedDiskEntry>();
  private lastScanMs = 0;

  constructor(readonly roots: readonly string[]) {}

  /** Resolves a user-supplied path strictly within one of the configured workspace roots. */
  private confinePath(filePath: string): { absPath: string; relPath: string } | undefined {
    const cleaned = filePath.trim();
    if (!cleaned || cleaned.includes('\0')) return undefined;
    for (const root of this.roots) {
      const candidate = isAbsolute(cleaned) ? resolve(cleaned) : resolve(root, cleaned);
      if (!isWithinRoot(root, candidate)) continue;
      try {
        const real = realpathSync(candidate);
        if (!isWithinRoot(root, real)) continue;
        return { absPath: real, relPath: relative(root, real).replace(/\\/g, '/') };
      } catch {
        // File does not exist under this root
      }
    }
    return undefined;
  }

  readWorkspaceFile(filePath: string): { path: string; relPath: string; content: string } | undefined {
    const confined = this.confinePath(filePath);
    if (!confined) return undefined;
    const loaded = readBoundedSync(confined.absPath, MAX_FILE_BYTES);
    if (!loaded || loaded.content === undefined) return undefined;
    return { path: confined.absPath, relPath: confined.relPath, content: loaded.content };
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
    return candidates.some((c) => isWithinRoot(owningRoot, c) && existsSync(c));
  }

  isSymbolUsed(name: string, defUri: string, defSrc: string): boolean {
    const word = name.startsWith('%') ? name.slice(1) : name;
    if (!word) return true;
    for (const entry of this.docs.values()) {
      if (entry.uri === defUri) continue;
      if (mayMention(entry.words, word)) return true;
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![a-zA-Z0-9_-])${escaped}(?![a-zA-Z0-9_-])`, 'g');
    let count = 0;
    while (re.exec(defSrc) !== null) {
      if (++count >= 2) return true;
    }
    return false;
  }

  /** Incrementally refreshes stylesheet index across workspace roots (debounced to 1s). */
  refresh(force = false): void {
    const now = Date.now();
    if (!force && this.docs.size > 0 && now - this.lastScanMs < 1000) return;
    this.lastScanMs = now;

    const seenUris = new Set<string>();
    let count = 0;

    const walkDir = (root: string, dir: string, depth: number): void => {
      if (depth > 16 || count >= MAX_FILES) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (count >= MAX_FILES) return;
        if (ent.isSymbolicLink()) continue;
        const full = join(dir, ent.name);
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name)) continue;
          walkDir(root, full, depth + 1);
          continue;
        }
        if (!ent.isFile() || !STYLE_EXT_RE.test(ent.name)) continue;
        const relPath = relative(root, full).replace(/\\/g, '/');
        if (isExcludedRelPath(relPath)) continue;

        count++;
        const uri = pathToFileURL(full).href;
        seenUris.add(uri);

        const prev = this.docs.get(uri);
        const loaded = readBoundedSync(full, MAX_FILE_BYTES, prev);
        if (!loaded || loaded.unchanged || loaded.content === undefined) continue;
        const doc = openDoc(uri, loaded.content, dialectForPath(full));
        this.index.set(doc.info);
        this.docs.set(uri, {
          path: full,
          relPath,
          uri,
          doc,
          words: wordFilter(loaded.content),
          mtimeMs: loaded.mtimeMs,
          size: loaded.size,
        });
      }
    };

    for (const root of this.roots) {
      walkDir(root, root, 0);
    }

    for (const uri of [...this.docs.keys()]) {
      if (!seenUris.has(uri)) {
        this.docs.delete(uri);
        this.index.remove(uri);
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

export function createMcpMessageHandler(workspace: StdioWorkspaceIndex, serverVersion: string): (msg: JsonRpcRequest) => Record<string, unknown> | undefined {
  let negotiatedVersion = DEFAULT_PROTOCOL_VERSION;

  return (msg: JsonRpcRequest): Record<string, unknown> | undefined => {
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
          'OpenCSS provides read-only CSS, SCSS, Less, PostCSS, and StarfallCSS (.sf.css) linting, dead-code auditing, design-token/symbol lookup, WCAG 2.1 color contrast verification, Selectors Level 4 specificity calculation, Starfall data-sf explanation, reference search, and token-verified formatting.',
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
      const rawArgs = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
      const strArgs: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawArgs)) {
        if (typeof v === 'string') strArgs[k] = v;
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
  const version = process.env.OPENCSS_VERSION || '1.2.0';
  const workspace = new StdioWorkspaceIndex(roots);
  const handle = createMcpMessageHandler(workspace, version);

  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_LINE_BYTES) {
      buffer = '';
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } })}\n`);
      return;
    }
    let nlIdx = buffer.indexOf('\n');
    while (nlIdx >= 0) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      nlIdx = buffer.indexOf('\n');
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as JsonRpcRequest;
        const response = handle(parsed);
        if (response) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      }
    }
  });
  process.stdin.resume();
}

// Only start stdio transport when launched directly as the MCP server entry script
if (require.main === module) {
  startStdioServer();
}
