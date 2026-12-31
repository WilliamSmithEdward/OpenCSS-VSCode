/**
 * External CSS tool runners (Stylelint diagnostics, StarfallCSS CLI checks, Prettier / Biome stdin formatting).
 * Strictly gated on `vscode.workspace.isTrusted`.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, resolve as resolvePath, sep } from 'node:path';
import * as vscode from 'vscode';
import { parseStarfallCheckOutput, parseStylelintJson, splitCommandArgs } from './core/tools';

export interface ToolsController {
  disposables: vscode.Disposable[];
  runStylelintFile(uri: vscode.Uri): Promise<void>;
  runStylelintWorkspace(): Promise<void>;
  runStarfallCheck(): Promise<void>;
  formatExternal(document: vscode.TextDocument, engine: 'prettier' | 'biome'): Promise<string | undefined>;
}

const IS_WIN = process.platform === 'win32';
const STYLE_AND_MARKUP_GLOB = '**/*.{css,scss,less,pcss,postcss,sf,html,htm,jsx,tsx,vue,svelte,astro,twig,php,js,mjs,cjs,ts,mts,cts}';
const STARFALL_CONFIG_GLOB = '**/starfall.config.{js,cjs,mjs,ts,cts,mts,json}';
const STYLE_LANGS = new Set(['css', 'scss', 'less', 'postcss', 'starfall']);
const STARFALL_SAVE_LANGS = new Set([
  'html', 'javascriptreact', 'typescriptreact', 'vue', 'svelte', 'astro',
  'twig', 'php', 'blade', 'javascript', 'typescript',
]);
const MAX_MUTATION_ENTRIES = 2048;

function normFsPath(fsPath: string): string {
  const resolved = resolvePath(fsPath);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function isUnderFolder(fsPath: string, folderFsPath: string): boolean {
  const n = normFsPath(fsPath);
  const f = normFsPath(folderFsPath);
  const prefix = f.endsWith(sep) ? f : `${f}${sep}`;
  return n === f || n.startsWith(prefix);
}

/** True for any stylesheet or Starfall config file whose edits affect cross-file `starfall check` contrast/template results. */
export function isStarfallInputFile(fsPath: string): boolean {
  const lower = fsPath.toLowerCase();
  if (lower.endsWith('.sf.css') || lower.endsWith('.sf') || lower.endsWith('.css')) return true;
  return /^starfall\.config\.(?:js|cjs|mjs|ts|cts|mts|json)$/.test(basename(lower));
}

function hasDirtyStarfallInput(folderFsPath: string): boolean {
  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme === 'file' && d.isDirty && isUnderFolder(d.uri.fsPath, folderFsPath) && isStarfallInputFile(d.uri.fsPath)) {
      return true;
    }
  }
  return false;
}

function deleteDiagsByFsPath(collection: vscode.DiagnosticCollection, targetFsPath: string): void {
  const targetNorm = normFsPath(targetFsPath);
  const targetPrefix = targetNorm.endsWith(sep) ? targetNorm : `${targetNorm}${sep}`;
  const toDelete: vscode.Uri[] = [];
  collection.forEach((uri) => {
    if (uri.scheme !== 'file') return;
    const n = normFsPath(uri.fsPath);
    if (n === targetNorm || n.startsWith(targetPrefix)) toDelete.push(uri);
  });
  for (const u of toDelete) collection.delete(u);
}

function snapshotOpenFileDocs(): Map<string, { uri: vscode.Uri; version: number }> {
  const map = new Map<string, { uri: vscode.Uri; version: number }>();
  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme === 'file') {
      map.set(normFsPath(d.uri.fsPath), { uri: d.uri, version: d.version });
    }
  }
  return map;
}

function openFileDocFor(fsPath: string): vscode.TextDocument | undefined {
  const target = normFsPath(fsPath);
  return vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && normFsPath(d.uri.fsPath) === target);
}

function isStaleAgainstOpenDoc(fsPath: string, snapshot: ReadonlyMap<string, { uri: vscode.Uri; version: number }>): boolean {
  const openDoc = openFileDocFor(fsPath);
  if (!openDoc) return false;
  if (openDoc.isDirty) return true;
  const prev = snapshot.get(normFsPath(fsPath));
  return prev !== undefined && prev.version !== openDoc.version;
}

function resolveBin(folder: string, name: string): string {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const local = join(folder, 'node_modules', '.bin', `${name}${ext}`);
  if (existsSync(local)) return local;
  return `${name}${ext}`;
}

function execStdin(
  cmd: string,
  args: string[],
  cwd: string,
  activeChildren: Set<ChildProcess>,
  stdin?: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cmd);
    let settled = false;
    const child = execFile(cmd, args, { cwd, shell: isWinCmd, maxBuffer: 10 * 1024 * 1024, timeout: 30_000 }, (err, stdout, stderr) => {
      activeChildren.delete(child);
      if (settled) return;
      settled = true;
      const code = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : err ? 1 : 0;
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code });
    });
    activeChildren.add(child);
    if (stdin !== undefined && child.stdin) {
      // Prevent unhandled EPIPE stream errors when the binary is missing or exits early.
      child.stdin.on('error', () => {});
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });
}

export function registerTools(log: vscode.LogOutputChannel): ToolsController {
  const diags = vscode.languages.createDiagnosticCollection('OpenCSS (Stylelint)');
  const sfDiags = vscode.languages.createDiagnosticCollection('OpenCSS (Starfall)');
  const activeChildren = new Set<ChildProcess>();
  const inFlightStylelint = new Set<string>();
  const pendingStylelint = new Map<string, vscode.Uri>();
  const fileLastMutated = new Map<string, number>();
  const dirtyFiles = new Set<string>();
  const rollbackStylelintTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let rollbackStarfallTimer: ReturnType<typeof setTimeout> | undefined;
  let mutationSeq = 0;
  let stylelintGen = 0;
  let starfallInFlight = false;
  let starfallPending = false;
  let starfallGen = 0;
  let disposed = false;

  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme === 'file' && d.isDirty) {
      dirtyFiles.add(normFsPath(d.uri.fsPath));
    }
  }

  const markMutated = (fsPath: string): void => {
    const key = normFsPath(fsPath);
    fileLastMutated.delete(key);
    if (fileLastMutated.size >= MAX_MUTATION_ENTRIES) {
      const oldest = fileLastMutated.keys().next().value;
      if (oldest !== undefined) fileLastMutated.delete(oldest);
    }
    fileLastMutated.set(key, ++mutationSeq);
  };

  const clearFolderStarfallDiags = (uri: vscode.Uri): void => {
    const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    if (folder) deleteDiagsByFsPath(sfDiags, folder);
    else sfDiags.clear();
  };

  const invalidateFile = (uri: vscode.Uri): void => {
    markMutated(uri.fsPath);
    deleteDiagsByFsPath(diags, uri.fsPath);
    if (isStarfallInputFile(uri.fsPath)) {
      // Editing any stylesheet or starfall.config.* invalidates cross-file Starfall CLI contrast/template diagnostics.
      starfallGen++;
      clearFolderStarfallDiags(uri);
    } else {
      deleteDiagsByFsPath(sfDiags, uri.fsPath);
    }
  };

  const runStylelint = async (targets: string[], cwd: string, uri?: vscode.Uri): Promise<void> => {
    if (disposed || !vscode.workspace.isTrusted) return;
    const cfg = vscode.workspace.getConfiguration('opencss', uri);
    if (!cfg.get<boolean>('diagnostics.enable', true)) return;

    if (targets.length === 1) {
      const openDoc = openFileDocFor(targets[0]);
      if (openDoc?.isDirty) {
        deleteDiagsByFsPath(diags, targets[0]);
        return;
      }
    }

    const runGen = stylelintGen;
    const startMutationSeq = mutationSeq;
    const openSnapshot = snapshotOpenFileDocs();
    const custom = cfg.get<string>('stylelint.command', '').trim();
    const parts = custom ? splitCommandArgs(custom) : [resolveBin(cwd, 'stylelint')];
    const [bin, ...baseArgs] = parts;
    const args = [...baseArgs, '--formatter', 'json', ...targets];
    log.info(`Running Stylelint: ${bin} ${args.join(' ')}`);
    const { stdout } = await execStdin(bin, args, cwd, activeChildren);
    if (disposed || runGen !== stylelintGen) return;
    if (targets.length === 1 && pendingStylelint.has(normFsPath(targets[0]))) return;

    const items = parseStylelintJson(stdout);
    const byFile = new Map<string, { absFile: string; list: vscode.Diagnostic[] }>();
    for (const item of items) {
      const rawFile = item.file || (targets.length === 1 ? targets[0] : '');
      if (!rawFile) continue;
      const absFile = resolvePath(cwd, rawFile);
      const normKey = normFsPath(absFile);
      let bucket = byFile.get(normKey);
      if (!bucket) {
        bucket = { absFile, list: [] };
        byFile.set(normKey, bucket);
      }
      if (bucket.list.length >= 500) continue;
      const range = new vscode.Range(
        Math.max(0, item.line - 1),
        Math.max(0, item.column - 1),
        Math.max(0, (item.endLine ?? item.line) - 1),
        Math.max(0, (item.endColumn ?? item.column + 1) - 1),
      );
      const d = new vscode.Diagnostic(
        range,
        item.message,
        item.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error,
      );
      d.source = 'Stylelint';
      d.code = item.rule;
      bucket.list.push(d);
    }

    if (targets.length === 1) {
      // Clear any previous entry under any drive-letter casing on Windows
      deleteDiagsByFsPath(diags, targets[0]);
    }
    for (const [normKey, { absFile, list }] of byFile.entries()) {
      if ((fileLastMutated.get(normKey) ?? 0) > startMutationSeq) continue;
      if (isStaleAgainstOpenDoc(absFile, openSnapshot)) continue;
      const targetUri = openFileDocFor(absFile)?.uri ?? vscode.Uri.file(absFile);
      diags.set(targetUri, list);
    }
  };

  const runStylelintFile = async (uri: vscode.Uri): Promise<void> => {
    const key = normFsPath(uri.fsPath);
    if (inFlightStylelint.has(key)) {
      pendingStylelint.set(key, uri);
      return;
    }
    const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    if (!folder) return;
    inFlightStylelint.add(key);
    try {
      await runStylelint([uri.fsPath], folder, uri);
    } finally {
      inFlightStylelint.delete(key);
      const next = pendingStylelint.get(key);
      if (next && !disposed) {
        pendingStylelint.delete(key);
        void runStylelintFile(next);
      }
    }
  };

  const runStylelintWorkspace = async (): Promise<void> => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Workspace must be trusted to run external Stylelint analysis.'));
      return;
    }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return;
    diags.clear();
    for (const f of folders) {
      await runStylelint(['**/*.{css,scss,less}'], f.uri.fsPath, f.uri);
    }
  };

  const runStarfallCheck = async (): Promise<void> => {
    if (disposed) return;
    if (starfallInFlight) {
      starfallPending = true;
      return;
    }
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Workspace must be trusted to run StarfallCSS CLI checks.'));
      return;
    }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return;
    starfallInFlight = true;
    const runGen = starfallGen;
    const startMutationSeq = mutationSeq;
    const openSnapshot = snapshotOpenFileDocs();
    try {
      for (const f of folders) {
        if (disposed || runGen !== starfallGen || starfallPending) return;
        const cwd = f.uri.fsPath;
        const cfg = vscode.workspace.getConfiguration('opencss', f.uri);
        if (!cfg.get<boolean>('diagnostics.enable', true)) {
          deleteDiagsByFsPath(sfDiags, cwd);
          continue;
        }
        // Never publish disk-based Starfall contrast/template checks while any stylesheet or config
        // in the folder has uncommitted (dirty) edits in the editor (e.g. unapplied Copilot changes).
        if (hasDirtyStarfallInput(cwd)) {
          deleteDiagsByFsPath(sfDiags, cwd);
          continue;
        }
        const custom = cfg.get<string>('starfall.command', '').trim();
        const strict = cfg.get<boolean>('starfall.strict', false);
        const parts = custom ? splitCommandArgs(custom) : [resolveBin(cwd, 'starfall')];
        const [bin, ...baseArgs] = parts;
        const args = strict ? [...baseArgs, 'check', '--strict', '--json'] : [...baseArgs, 'check', '--json'];
        log.info(`Running Starfall check: ${bin} ${args.join(' ')}`);
        const { stdout, stderr } = await execStdin(bin, args, cwd, activeChildren);
        if (disposed || runGen !== starfallGen || starfallPending) return;
        if (hasDirtyStarfallInput(cwd)) {
          deleteDiagsByFsPath(sfDiags, cwd);
          continue;
        }
        const items = parseStarfallCheckOutput(stdout.trim() ? stdout : stderr);
        const byFile = new Map<string, { absFile: string; list: vscode.Diagnostic[] }>();
        for (const item of items) {
          const absFile = resolvePath(cwd, item.file);
          const normKey = normFsPath(absFile);
          let bucket = byFile.get(normKey);
          if (!bucket) {
            bucket = { absFile, list: [] };
            byFile.set(normKey, bucket);
          }
          if (bucket.list.length >= 500) continue;
          const line = Math.max(0, item.line - 1);
          const col = Math.max(0, item.column - 1);
          const d = new vscode.Diagnostic(
            new vscode.Range(line, col, line, Math.max(col + 1, 200)),
            item.message,
            item.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
          );
          d.source = 'StarfallCSS';
          d.code = item.rule;
          bucket.list.push(d);
        }
        deleteDiagsByFsPath(sfDiags, cwd);
        for (const [normKey, { absFile, list }] of byFile.entries()) {
          if ((fileLastMutated.get(normKey) ?? 0) > startMutationSeq) continue;
          if (isStaleAgainstOpenDoc(absFile, openSnapshot)) continue;
          const targetUri = openFileDocFor(absFile)?.uri ?? vscode.Uri.file(absFile);
          sfDiags.set(targetUri, list);
        }
      }
    } finally {
      starfallInFlight = false;
      if (starfallPending && !disposed) {
        starfallPending = false;
        void runStarfallCheck();
      }
    }
  };

  const scheduleRollbackCheck = (doc: vscode.TextDocument, allowClosed = false): void => {
    if (disposed || doc.uri.scheme !== 'file' || (!allowClosed && doc.isDirty)) return;
    const cfg = vscode.workspace.getConfiguration('opencss', doc.uri);
    if (!cfg.get<boolean>('diagnostics.enable', true)) return;
    if (STYLE_LANGS.has(doc.languageId) && cfg.get<string>('stylelint.run', 'never') === 'onSave') {
      const key = normFsPath(doc.uri.fsPath);
      const prev = rollbackStylelintTimers.get(key);
      if (prev) clearTimeout(prev);
      rollbackStylelintTimers.set(key, setTimeout(() => {
        rollbackStylelintTimers.delete(key);
        if (!disposed && existsSync(doc.uri.fsPath) && (allowClosed || (!doc.isClosed && !doc.isDirty))) {
          void runStylelintFile(doc.uri);
        }
      }, 350));
    }
    if (
      cfg.get<string>('starfall.check', 'never') === 'onSave' &&
      (isStarfallInputFile(doc.uri.fsPath) || STARFALL_SAVE_LANGS.has(doc.languageId))
    ) {
      if (rollbackStarfallTimer) clearTimeout(rollbackStarfallTimer);
      rollbackStarfallTimer = setTimeout(() => {
        rollbackStarfallTimer = undefined;
        if (!disposed) void runStarfallCheck();
      }, 350);
    }
  };

  const formatExternal = async (document: vscode.TextDocument, engine: 'prettier' | 'biome'): Promise<string | undefined> => {
    if (!vscode.workspace.isTrusted) return undefined;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? process.cwd();
    const settingKey = engine === 'prettier' ? 'prettier.command' : 'biome.command';
    const custom = vscode.workspace.getConfiguration('opencss', document.uri).get<string>(settingKey, '').trim();
    const parts = custom ? splitCommandArgs(custom) : [resolveBin(folder, engine)];
    const [bin, ...baseArgs] = parts;
    const args = engine === 'prettier'
      ? [...baseArgs, '--stdin-filepath', document.uri.fsPath]
      : [...baseArgs, 'format', '--stdin-file-path', document.uri.fsPath];
    const res = await execStdin(bin, args, folder, activeChildren, document.getText());
    return !disposed && res.code === 0 && res.stdout.length > 0 ? res.stdout : undefined;
  };

  const openWatcher = vscode.workspace.onDidOpenTextDocument((doc) => {
    if (disposed || doc.uri.scheme !== 'file') return;
    if (doc.isDirty) {
      dirtyFiles.add(normFsPath(doc.uri.fsPath));
      invalidateFile(doc.uri);
    }
  });

  const closeWatcher = vscode.workspace.onDidCloseTextDocument((doc) => {
    if (disposed || doc.uri.scheme !== 'file') return;
    const key = normFsPath(doc.uri.fsPath);
    const wasDirty = dirtyFiles.delete(key);
    const prev = rollbackStylelintTimers.get(key);
    if (prev) {
      clearTimeout(prev);
      rollbackStylelintTimers.delete(key);
    }
    if (wasDirty) {
      // Closing a dirty buffer without saving ("Don't Save") reverts to disk without firing a clean change event
      scheduleRollbackCheck(doc, true);
    }
  });

  const changeWatcher = vscode.workspace.onDidChangeTextDocument((e) => {
    if (disposed || e.document.uri.scheme !== 'file') return;
    const key = normFsPath(e.document.uri.fsPath);
    const wasDirty = dirtyFiles.has(key);
    if (e.contentChanges.length === 0 && !e.document.isDirty && !wasDirty) return;
    // Clear stale on-disk CLI diagnostics (e.g. Stylelint / `starfall check` contrast warnings)
    // as soon as the working buffer changes (including unapplied Copilot edits); `onDidSaveTextDocument`
    // will re-check once accepted/saved, and rolling back to disk re-checks automatically.
    invalidateFile(e.document.uri);
    if (e.document.isDirty) {
      dirtyFiles.add(key);
      const prev = rollbackStylelintTimers.get(key);
      if (prev) {
        clearTimeout(prev);
        rollbackStylelintTimers.delete(key);
      }
    } else if (wasDirty) {
      dirtyFiles.delete(key);
      scheduleRollbackCheck(e.document);
    }
  });

  const saveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (disposed || doc.uri.scheme !== 'file') return;
    const key = normFsPath(doc.uri.fsPath);
    dirtyFiles.delete(key);
    const prev = rollbackStylelintTimers.get(key);
    if (prev) {
      clearTimeout(prev);
      rollbackStylelintTimers.delete(key);
    }
    const cfg = vscode.workspace.getConfiguration('opencss', doc.uri);
    if (!cfg.get<boolean>('diagnostics.enable', true)) return;
    if (STYLE_LANGS.has(doc.languageId)) {
      const mode = cfg.get<string>('stylelint.run', 'never');
      if (mode === 'onSave') void runStylelintFile(doc.uri);
    }
    const sfMode = cfg.get<string>('starfall.check', 'never');
    if (sfMode === 'onSave' && (isStarfallInputFile(doc.uri.fsPath) || STARFALL_SAVE_LANGS.has(doc.languageId))) {
      void runStarfallCheck();
    }
  });

  const fsWatcher = vscode.workspace.createFileSystemWatcher(STYLE_AND_MARKUP_GLOB);
  const sfConfigWatcher = vscode.workspace.createFileSystemWatcher(STARFALL_CONFIG_GLOB);
  const handleDiskChange = (uri: vscode.Uri): void => {
    if (disposed || uri.scheme !== 'file') return;
    // Skip open documents (handled by `onDidChangeTextDocument` / `onDidSaveTextDocument` without colliding with `onSave`)
    if (openFileDocFor(uri.fsPath)) return;
    invalidateFile(uri);
  };
  const handleDiskDelete = (uri: vscode.Uri): void => {
    if (disposed || uri.scheme !== 'file') return;
    invalidateFile(uri);
  };
  const onDiskChange = fsWatcher.onDidChange(handleDiskChange);
  const onDiskDelete = fsWatcher.onDidDelete(handleDiskDelete);
  const onSfConfigChange = sfConfigWatcher.onDidChange(handleDiskChange);
  const onSfConfigDelete = sfConfigWatcher.onDidDelete(handleDiskDelete);

  const deleteWatcher = vscode.workspace.onDidDeleteFiles((e) => {
    if (disposed) return;
    for (const uri of e.files) {
      if (uri.scheme !== 'file') continue;
      invalidateFile(uri);
    }
  });

  const renameWatcher = vscode.workspace.onDidRenameFiles((e) => {
    if (disposed) return;
    for (const { oldUri, newUri } of e.files) {
      if (oldUri.scheme === 'file') invalidateFile(oldUri);
      if (newUri.scheme === 'file') invalidateFile(newUri);
    }
  });

  const folderWatcher = vscode.workspace.onDidChangeWorkspaceFolders((e) => {
    if (disposed) return;
    for (const removed of e.removed) {
      if (removed.uri.scheme !== 'file') continue;
      deleteDiagsByFsPath(diags, removed.uri.fsPath);
      deleteDiagsByFsPath(sfDiags, removed.uri.fsPath);
    }
  });

  const configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
    if (disposed) return;
    const cfg = vscode.workspace.getConfiguration('opencss');
    if (e.affectsConfiguration('opencss.diagnostics.enable') && !cfg.get<boolean>('diagnostics.enable', true)) {
      stylelintGen++;
      starfallGen++;
      diags.clear();
      sfDiags.clear();
      return;
    }
    if (e.affectsConfiguration('opencss.stylelint.run') && cfg.get<string>('stylelint.run', 'never') === 'never') {
      stylelintGen++;
      diags.clear();
    }
    if (e.affectsConfiguration('opencss.starfall.check') && cfg.get<string>('starfall.check', 'never') === 'never') {
      starfallGen++;
      sfDiags.clear();
    }
  });

  const analyseCmd = vscode.commands.registerCommand('opencss.analyseWorkspace', () => runStylelintWorkspace());
  const starfallCheckCmd = vscode.commands.registerCommand('opencss.starfallCheck', () => runStarfallCheck());

  const cleanup = new vscode.Disposable(() => {
    disposed = true;
    stylelintGen++;
    starfallGen++;
    inFlightStylelint.clear();
    pendingStylelint.clear();
    fileLastMutated.clear();
    dirtyFiles.clear();
    for (const t of rollbackStylelintTimers.values()) clearTimeout(t);
    rollbackStylelintTimers.clear();
    if (rollbackStarfallTimer) {
      clearTimeout(rollbackStarfallTimer);
      rollbackStarfallTimer = undefined;
    }
    starfallPending = false;
    for (const child of activeChildren) {
      try { child.kill(); } catch { /* already exited */ }
    }
    activeChildren.clear();
  });

  return {
    disposables: [
      cleanup, diags, sfDiags, fsWatcher, sfConfigWatcher,
      onDiskChange, onDiskDelete, onSfConfigChange, onSfConfigDelete,
      openWatcher, closeWatcher, changeWatcher, saveWatcher, deleteWatcher, renameWatcher, folderWatcher, configWatcher,
      analyseCmd, starfallCheckCmd,
    ],
    runStylelintFile,
    runStylelintWorkspace,
    runStarfallCheck,
    formatExternal,
  };
}
