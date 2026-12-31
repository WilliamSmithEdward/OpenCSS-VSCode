/**
 * Registers OpenCSS's built-in Model Context Protocol (MCP) server with VS Code
 * via `vscode.lm.registerMcpServerDefinitionProvider` (`McpStdioServerDefinition`),
 * launching `out/mcp-server.js` using VS Code's own bundled Node runtime
 * (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`) with zero external dependencies.
 */
import { join } from 'node:path';
import * as vscode from 'vscode';

export const MCP_PROVIDER_ID = 'opencss.mcpServer';

export function registerMcp(context: vscode.ExtensionContext, log: vscode.LogOutputChannel): vscode.Disposable[] {
  const disposables: vscode.Disposable[] = [];
  const serverScript = context.asAbsolutePath(join('out', 'mcp-server.js'));
  const extVersion = (context.extension.packageJSON as { version?: string } | undefined)?.version ?? '1.2.1';

  const getWorkspaceRoots = (): string[] =>
    (vscode.workspace.workspaceFolders ?? [])
      .filter((f) => f.uri.scheme === 'file')
      .map((f) => f.uri.fsPath);

  if (typeof vscode.lm?.registerMcpServerDefinitionProvider === 'function' && typeof vscode.McpStdioServerDefinition === 'function') {
    const didChange = new vscode.EventEmitter<void>();
    disposables.push(
      didChange,
      vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
        onDidChangeMcpServerDefinitions: didChange.event,
        provideMcpServerDefinitions(): vscode.McpServerDefinition[] {
          const cfg = vscode.workspace.getConfiguration('opencss');
          const enabled = cfg.get<boolean>('mcp.enable', true);
          if (!enabled) return [];
          const roots = getWorkspaceRoots();
          const excludes = cfg.get<string[]>('index.exclude', []);
          const env: Record<string, string> = {
            ELECTRON_RUN_AS_NODE: '1',
            OPENCSS_VERSION: extVersion,
            OPENCSS_WORKSPACE_ROOTS: JSON.stringify(roots),
            ...(excludes.length > 0 ? { OPENCSS_INDEX_EXCLUDE: JSON.stringify(excludes) } : {}),
          };
          // Omit `def.cwd` intentionally: VS Code flags stdio MCP definitions with a `cwd`
          // as "Partially supported" (`workingDirectoryNotPortable`), and OpenCSS receives
          // all workspace roots explicitly via `OPENCSS_WORKSPACE_ROOTS`.
          return [
            new vscode.McpStdioServerDefinition(
              'OpenCSS',
              process.execPath,
              [serverScript],
              env,
              extVersion,
            ),
          ];
        },
        resolveMcpServerDefinition(server: vscode.McpServerDefinition): vscode.McpServerDefinition {
          return server;
        },
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => didChange.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('opencss.mcp.enable') || e.affectsConfiguration('opencss.index.exclude')) {
          didChange.fire();
        }
      }),
    );
    log.info(`Registered OpenCSS MCP server provider (${MCP_PROVIDER_ID} -> ${serverScript})`);
  }

  const copyConfigCmd = vscode.commands.registerCommand('opencss.copyMcpConfig', async () => {
    const roots = getWorkspaceRoots();
    const args = [serverScript, ...roots.flatMap((r) => ['--root', r])];
    const snippet = JSON.stringify(
      {
        mcpServers: {
          opencss: {
            command: 'node',
            args,
          },
        },
      },
      null,
      2,
    );
    await vscode.env.clipboard.writeText(snippet);
    void vscode.window.showInformationMessage(
      vscode.l10n.t('Copied OpenCSS MCP server configuration to clipboard.'),
    );
  });
  disposables.push(copyConfigCmd);

  return disposables;
}
