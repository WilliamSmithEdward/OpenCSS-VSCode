/**
 * Table-driven OpenCSS Launchpad tree view in the Activity Bar.
 */
import * as vscode from 'vscode';
import type { Workspace } from './workspace';

interface ActionRow {
  kind: 'action';
  label: string;
  tip: string;
  icon: string;
  command: string;
}

interface StatusRow {
  kind: 'status';
  label: string;
  detail: string;
  tip: string;
  icon: string;
  command?: string;
}

type Row = ActionRow | StatusRow;

const ACTIONS: readonly ActionRow[] = [
  {
    kind: 'action',
    label: 'Sort Properties and Rules',
    tip: 'Logically sort CSS rules (prelude, tokens/reset, elements, components with LVHA pseudos, IDs, breakpoints, @keyframes) and properties inside every rule.',
    icon: 'sort-precedence',
    command: 'opencss.sortPropertiesAndRules',
  },
  {
    kind: 'action',
    label: 'Sort CSS Properties',
    tip: 'Sort declarations in the active stylesheet using Concentric or alphabetical order.',
    icon: 'list-ordered',
    command: 'opencss.sortProperties',
  },
  {
    kind: 'action',
    label: 'Convert px <-> rem in File',
    tip: 'Convert px and rem units across the active stylesheet.',
    icon: 'arrow-swap',
    command: 'opencss.convertPxRem',
  },
  {
    kind: 'action',
    label: 'Format CSS Files...',
    tip: 'Format all CSS, SCSS, and Less files in a folder using the token-verified formatter.',
    icon: 'wand',
    command: 'opencss.formatFiles',
  },
  {
    kind: 'action',
    label: 'Organize @import / @use',
    tip: 'Sort top-level @import, @use, and @forward statements in the active file.',
    icon: 'symbol-namespace',
    command: 'opencss.organizeImports',
  },
  {
    kind: 'action',
    label: 'Audit Dead CSS Across Workspace',
    tip: 'Scan stylesheets and markup/scripts for unused symbols, CSS Module classes, selectors, empty blocks, ineffective properties, and broken imports.',
    icon: 'trash',
    command: 'opencss.auditDeadCss',
  },
  {
    kind: 'action',
    label: 'Analyse Workspace (Stylelint)',
    tip: 'Run Stylelint across the workspace (trusted workspaces only).',
    icon: 'search',
    command: 'opencss.analyseWorkspace',
  },
  {
    kind: 'action',
    label: 'StarfallCSS: Explain data-sf',
    tip: 'Explain every token and @layer tier in the active data-sf attribute.',
    icon: 'sparkle',
    command: 'opencss.starfallExplain',
  },
  {
    kind: 'action',
    label: 'StarfallCSS: Check Workspace',
    tip: 'Run starfall check across .sf.css templates and data-sf markup (trusted workspaces only).',
    icon: 'checklist',
    command: 'opencss.starfallCheck',
  },
  {
    kind: 'action',
    label: 'Copy MCP Server Configuration',
    tip: 'Copy the OpenCSS MCP server configuration JSON for external AI agents.',
    icon: 'plug',
    command: 'opencss.copyMcpConfig',
  },
  {
    kind: 'action',
    label: 'OpenCSS Settings',
    tip: 'Open the native-themed OpenCSS Settings page.',
    icon: 'gear',
    command: 'opencss.openSettings',
  },
  {
    kind: 'action',
    label: 'Get Started Walkthrough',
    tip: 'Open the OpenCSS walkthrough on the Welcome page.',
    icon: 'book',
    command: 'opencss._openWalkthrough',
  },
];

export function activeFolder(): vscode.WorkspaceFolder | undefined {
  const ed = vscode.window.activeTextEditor;
  if (ed) {
    const f = vscode.workspace.getWorkspaceFolder(ed.document.uri);
    if (f) return f;
  }
  return vscode.workspace.workspaceFolders?.[0];
}

class LaunchpadProvider implements vscode.TreeDataProvider<Row> {
  private readonly changed = new vscode.EventEmitter<Row | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly workspace: Workspace) {}

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(row: Row): vscode.TreeItem {
    if (row.kind === 'status') {
      const item = new vscode.TreeItem(row.label, vscode.TreeItemCollapsibleState.None);
      item.description = row.detail;
      item.tooltip = row.tip;
      item.iconPath = new vscode.ThemeIcon(row.icon);
      if (row.command) {
        item.command = { command: row.command, title: row.label };
      }
      return item;
    }
    const item = new vscode.TreeItem(vscode.l10n.t(row.label), vscode.TreeItemCollapsibleState.None);
    item.tooltip = vscode.l10n.t(row.tip);
    item.iconPath = new vscode.ThemeIcon(row.icon);
    item.command = { command: row.command, title: vscode.l10n.t(row.label) };
    return item;
  }

  getChildren(): Row[] {
    const cfg = vscode.workspace.getConfiguration('opencss', activeFolder()?.uri);
    const target = cfg.get<string>('target', 'latest');
    const rootPx = cfg.get<number>('rootFontSize', 16);
    const statusRows: StatusRow[] = [
      {
        kind: 'status',
        label: vscode.l10n.t('Workspace Index'),
        detail: vscode.l10n.t('{0} files · {1} symbols', this.workspace.fileCount, this.workspace.index.symbolCount),
        tip: vscode.l10n.t('Click to reindex workspace stylesheets.'),
        icon: 'database',
        command: 'opencss.reindex',
      },
      {
        kind: 'status',
        label: vscode.l10n.t('Baseline Target'),
        detail: `${target} · 1rem = ${rootPx}px`,
        tip: vscode.l10n.t('Click to configure OpenCSS target and root font size.'),
        icon: 'target',
        command: 'opencss.openSettings',
      },
    ];
    return [...statusRows, ...ACTIONS];
  }

  dispose(): void {
    this.changed.dispose();
  }
}

export function registerLaunchpad(workspace: Workspace): vscode.Disposable[] {
  const provider = new LaunchpadProvider(workspace);
  const view = vscode.window.createTreeView('opencss.launchpad', { treeDataProvider: provider });
  const walkthrough = vscode.commands.registerCommand('opencss._openWalkthrough', () => {
    void vscode.commands.executeCommand('workbench.action.openWalkthrough', 'WilliamSmithE.opencss#opencss.start', false);
  });
  const sub1 = workspace.onDidChange(() => provider.refresh());
  const sub2 = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('opencss')) provider.refresh();
  });
  return [provider, view, walkthrough, sub1, sub2];
}
