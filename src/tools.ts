/**
 * External CSS tool runners (Stylelint diagnostics, Prettier / Biome stdin formatting).
 * Strictly gated on `vscode.workspace.isTrusted`.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { parseStylelintJson, splitCommandArgs } from './core/tools';

export interface ToolsController {
  disposables: vscode.Disposable[];
  runStylelintFile(uri: vscode.Uri): Promise<void>;
  runStylelintWorkspace(): Promise<void>;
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
  const activeChildren = new Set<ChildProcess>();
  const inFlightStylelint = new Set<string>();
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

  const saveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (!['css', 'scss', 'less', 'postcss'].includes(doc.languageId)) return;
    const mode = vscode.workspace.getConfiguration('opencss', doc.uri).get<string>('stylelint.run', 'never');
    if (mode === 'onSave') void runStylelintFile(doc.uri);
  });

  const analyseCmd = vscode.commands.registerCommand('opencss.analyseWorkspace', () => runStylelintWorkspace());

  const cleanup = new vscode.Disposable(() => {
    disposed = true;
    inFlightStylelint.clear();
    for (const child of activeChildren) {
      try { child.kill(); } catch { /* already exited */ }
    }
    activeChildren.clear();
  });

  return {
    disposables: [cleanup, diags, saveWatcher, analyseCmd],
    runStylelintFile,
    runStylelintWorkspace,
    formatExternal,
  };
}
