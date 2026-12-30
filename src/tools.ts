/**
 * External CSS tool runners (Stylelint diagnostics, Prettier / Biome stdin formatting).
 * Strictly gated on `vscode.workspace.isTrusted`.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import * as vscode from 'vscode';
import { parseStarfallCheckOutput, parseStylelintJson, splitCommandArgs } from './core/tools';

export interface ToolsController {
  disposables: vscode.Disposable[];
  runStylelintFile(uri: vscode.Uri): Promise<void>;
  runStylelintWorkspace(): Promise<void>;
  runStarfallCheck(): Promise<void>;
  formatExternal(document: vscode.TextDocument, engine: 'prettier' | 'biome'): Promise<string | undefined>;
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
  let starfallInFlight = false;
  let disposed = false;

  const runStylelint = async (targets: string[], cwd: string, uri?: vscode.Uri): Promise<void> => {
    if (disposed || !vscode.workspace.isTrusted) return;
    const custom = vscode.workspace.getConfiguration('opencss', uri).get<string>('stylelint.command', '').trim();
    const parts = custom ? splitCommandArgs(custom) : [resolveBin(cwd, 'stylelint')];
    const [bin, ...baseArgs] = parts;
    const args = [...baseArgs, '--formatter', 'json', ...targets];
    log.info(`Running Stylelint: ${bin} ${args.join(' ')}`);
    const { stdout } = await execStdin(bin, args, cwd, activeChildren);
    if (disposed) return;
    const items = parseStylelintJson(stdout);
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const item of items) {
      const f = item.file || (targets.length === 1 ? targets[0] : '');
      if (!f) continue;
      const list = byFile.get(f) ?? [];
      if (list.length >= 500) continue;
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
      list.push(d);
      byFile.set(f, list);
    }
    if (targets.length === 1 && !byFile.has(targets[0])) {
      diags.delete(vscode.Uri.file(targets[0]));
    }
    for (const [file, list] of byFile) {
      diags.set(vscode.Uri.file(file), list);
    }
  };

  const runStylelintFile = async (uri: vscode.Uri): Promise<void> => {
    const key = uri.toString();
    if (inFlightStylelint.has(key)) return;
    const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    if (!folder) return;
    inFlightStylelint.add(key);
    try {
      await runStylelint([uri.fsPath], folder, uri);
    } finally {
      inFlightStylelint.delete(key);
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
    if (disposed || starfallInFlight) return;
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Workspace must be trusted to run StarfallCSS CLI checks.'));
      return;
    }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return;
    starfallInFlight = true;
    try {
      sfDiags.clear();
      for (const f of folders) {
        if (disposed) return;
        const cwd = f.uri.fsPath;
        const cfg = vscode.workspace.getConfiguration('opencss', f.uri);
        const custom = cfg.get<string>('starfall.command', '').trim();
        const strict = cfg.get<boolean>('starfall.strict', false);
        const parts = custom ? splitCommandArgs(custom) : [resolveBin(cwd, 'starfall')];
        const [bin, ...baseArgs] = parts;
        const args = strict ? [...baseArgs, 'check', '--strict', '--json'] : [...baseArgs, 'check', '--json'];
        log.info(`Running Starfall check: ${bin} ${args.join(' ')}`);
        const { stdout, stderr } = await execStdin(bin, args, cwd, activeChildren);
        if (disposed) return;
        const items = parseStarfallCheckOutput(stdout.trim() ? stdout : stderr);
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const item of items) {
          const absFile = resolvePath(cwd, item.file);
          const list = byFile.get(absFile) ?? [];
          if (list.length >= 500) continue;
          const line = Math.max(0, item.line - 1);
          const col = Math.max(0, item.column - 1);
          const d = new vscode.Diagnostic(
            new vscode.Range(line, col, line, Math.max(col + 1, 200)),
            item.message,
            item.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
          );
          d.source = 'StarfallCSS';
          d.code = item.rule;
          list.push(d);
          byFile.set(absFile, list);
        }
        for (const [file, list] of byFile) {
          sfDiags.set(vscode.Uri.file(file), list);
        }
      }
    } finally {
      starfallInFlight = false;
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

  const changeWatcher = vscode.workspace.onDidChangeTextDocument((e) => {
    if (disposed || e.contentChanges.length === 0 || e.document.uri.scheme !== 'file') return;
    // Clear stale on-disk CLI diagnostics (e.g. Stylelint / `starfall check` contrast warnings)
    // as soon as the working buffer changes (including unapplied Copilot edits); `onDidSaveTextDocument`
    // will re-check once saved or rolled back.
    if (diags.has(e.document.uri)) diags.delete(e.document.uri);
    if (sfDiags.has(e.document.uri)) sfDiags.delete(e.document.uri);
  });

  const saveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (doc.uri.scheme !== 'file') return;
    const isStyle = ['css', 'scss', 'less', 'postcss', 'starfall'].includes(doc.languageId);
    if (isStyle) {
      const mode = vscode.workspace.getConfiguration('opencss', doc.uri).get<string>('stylelint.run', 'never');
      if (mode === 'onSave') void runStylelintFile(doc.uri);
    }
    const sfMode = vscode.workspace.getConfiguration('opencss', doc.uri).get<string>('starfall.check', 'never');
    if (sfMode === 'onSave' && (doc.uri.fsPath.toLowerCase().endsWith('.sf.css') || doc.uri.fsPath.toLowerCase().endsWith('.sf') || ['html', 'javascriptreact', 'typescriptreact', 'vue', 'svelte', 'astro', 'twig', 'php'].includes(doc.languageId))) {
      void runStarfallCheck();
    }
  });

  const analyseCmd = vscode.commands.registerCommand('opencss.analyseWorkspace', () => runStylelintWorkspace());
  const starfallCheckCmd = vscode.commands.registerCommand('opencss.starfallCheck', () => runStarfallCheck());

  const cleanup = new vscode.Disposable(() => {
    disposed = true;
    inFlightStylelint.clear();
    for (const child of activeChildren) {
      try { child.kill(); } catch { /* already exited */ }
    }
    activeChildren.clear();
  });

  return {
    disposables: [cleanup, diags, sfDiags, changeWatcher, saveWatcher, analyseCmd, starfallCheckCmd],
    runStylelintFile,
    runStylelintWorkspace,
    runStarfallCheck,
    formatExternal,
  };
}
