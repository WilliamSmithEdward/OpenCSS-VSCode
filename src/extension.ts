import * as vscode from 'vscode';
import { registerLaunchpad } from './launchpad';
import { registerMcp } from './mcp';
import { registerMove } from './move';
import { registerPaste } from './paste';
import { registerProviders, registerTodos } from './providers';
import { registerSettingsPage } from './settings';
import { registerTokenExplorer } from './tokens';
import { registerTools } from './tools';
import { Workspace } from './workspace';

/** Typed API exposed for the VS Code host integration test suite. */
export interface OpenCssApi {
  ready(): Promise<void>;
  codeReady(): Promise<void>;
  stats(): { files: number; symbols: number };
  todos(uri: vscode.Uri): vscode.Range[];
  settingsOpen(): boolean;
}

export function activate(context: vscode.ExtensionContext): OpenCssApi {
  const log = vscode.window.createOutputChannel('OpenCSS', { log: true });
  const workspace = new Workspace(log);
  const tools = registerTools(log);
  const todos = registerTodos(workspace);
  const paste = registerPaste(workspace);
  const settings = registerSettingsPage();

  context.subscriptions.push(
    log,
    workspace,
    ...registerProviders(workspace, tools),
    ...tools.disposables,
    ...todos.disposables,
    ...paste.disposables,
    ...registerTokenExplorer(workspace),
    ...registerLaunchpad(workspace),
    ...registerMcp(context, log),
    ...settings.disposables,
    ...registerMove(workspace),
    vscode.commands.registerCommand('opencss.reindex', () => workspace.scan()),
    vscode.commands.registerCommand('opencss.showLog', () => log.show()),
  );

  void workspace.scan();

  return {
    ready: () => workspace.ready,
    codeReady: () => workspace.codeReady,
    stats: () => ({ files: workspace.index.files.size, symbols: workspace.index.symbolCount }),
    todos: (uri) => todos.shown.get(uri.toString()) ?? [],
    settingsOpen: () => settings.isOpen(),
  };
}
