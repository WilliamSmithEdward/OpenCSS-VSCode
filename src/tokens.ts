/**
 * Design Tokens & Stylesheet Symbols Explorer in the OpenCSS Activity Bar.
 * Displays CSS Custom Properties (`--*`), Cascade Layers (`@layer`), Keyframes (`@keyframes`),
 * Containers (`@container`), and SCSS Variables/Mixins/Functions across the workspace.
 */
import { basename } from 'node:path';
import * as vscode from 'vscode';
import { parseColor } from './core/color';
import type { CssSymbol, CssSymbolKind } from './core/symbols';
import { rangeOf, type Workspace } from './workspace';

type GroupId = 'custom-property' | 'sf-template' | 'sf-interface' | 'sf-macro' | 'layer' | 'keyframes' | 'container' | 'scss-var' | 'scss-mixin' | 'scss-function' | 'scss-placeholder' | 'less-var';

interface GroupNode {
  nodeKind: 'group';
  id: GroupId;
  label: string;
  icon: string;
}

interface SymbolNode {
  nodeKind: 'symbol';
  sym: CssSymbol;
}

type TreeNode = GroupNode | SymbolNode;

const GROUPS: readonly GroupNode[] = [
  { nodeKind: 'group', id: 'custom-property', label: 'Custom Properties (--*)', icon: 'symbol-variable' },
  { nodeKind: 'group', id: 'sf-template', label: 'Starfall Templates (@template)', icon: 'sparkle' },
  { nodeKind: 'group', id: 'sf-interface', label: 'Starfall Interfaces (@interface)', icon: 'symbol-interface' },
  { nodeKind: 'group', id: 'sf-macro', label: 'Starfall Macros (@macro)', icon: 'symbol-method' },
  { nodeKind: 'group', id: 'layer', label: 'Cascade Layers (@layer)', icon: 'layers' },
  { nodeKind: 'group', id: 'keyframes', label: 'Animations (@keyframes)', icon: 'play-circle' },
  { nodeKind: 'group', id: 'container', label: 'Containers (@container)', icon: 'layout' },
  { nodeKind: 'group', id: 'scss-var', label: 'SCSS & Starfall Variables ($*)', icon: 'symbol-constant' },
  { nodeKind: 'group', id: 'scss-mixin', label: 'SCSS Mixins (@mixin)', icon: 'symbol-method' },
  { nodeKind: 'group', id: 'scss-function', label: 'SCSS Functions (@function)', icon: 'symbol-function' },
  { nodeKind: 'group', id: 'scss-placeholder', label: 'SCSS Placeholders (%*)', icon: 'symbol-class' },
  { nodeKind: 'group', id: 'less-var', label: 'Less Variables (@*)', icon: 'symbol-constant' },
];

class TokenExplorerProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly workspace: Workspace) {}

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    if (element.nodeKind === 'group') {
      const count = this.workspace.index.uniqueNames(element.id as CssSymbolKind).length;
      const item = new vscode.TreeItem(
        element.label,
        count > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      );
      item.description = `${count}`;
      item.iconPath = new vscode.ThemeIcon(element.icon);
      return item;
    }

    const sym = element.sym;
    const item = new vscode.TreeItem(sym.name, vscode.TreeItemCollapsibleState.None);
    const fileLabel = basename(vscode.Uri.parse(sym.uri).fsPath);
    let displayVal = sym.value;
    let isColor = sym.value ? parseColor(sym.value) !== undefined : false;
    if (sym.kind === 'custom-property') {
      const res = this.workspace.index.resolveCustomProperty(sym.name, sym.uri);
      isColor = res.isColor;
      if (res.resolvedValue && res.resolvedValue !== sym.value) {
        displayVal = `${sym.value} -> ${res.resolvedValue}`;
      }
    }
    item.description = displayVal ? `${displayVal} · ${fileLabel}` : fileLabel;
    item.tooltip = sym.context ? `${sym.name} in ${sym.context} (${fileLabel})` : `${sym.name} (${fileLabel})`;
    item.iconPath = new vscode.ThemeIcon(isColor ? 'symbol-color' : 'symbol-variable');
    item.command = {
      command: 'opencss._openSymbol',
      title: vscode.l10n.t('Go to Symbol'),
      arguments: [sym],
    };
    return item;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (!element) {
      return GROUPS.filter((g) => this.workspace.index.uniqueNames(g.id as CssSymbolKind).length > 0);
    }
    if (element.nodeKind === 'group') {
      const syms = this.workspace.index.allOfKind(element.id as CssSymbolKind);
      return [...syms]
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 300)
        .map((sym) => ({ nodeKind: 'symbol' as const, sym }));
    }
    return [];
  }

  dispose(): void {
    this.changed.dispose();
  }
}

export function registerTokenExplorer(workspace: Workspace): vscode.Disposable[] {
  const provider = new TokenExplorerProvider(workspace);
  const view = vscode.window.createTreeView('opencss.tokens', { treeDataProvider: provider, showCollapseAll: true });
  const openCmd = vscode.commands.registerCommand('opencss._openSymbol', async (sym: CssSymbol) => {
    try {
      const uri = vscode.Uri.parse(sym.uri);
      const doc = await vscode.workspace.openTextDocument(uri);
      const range = rangeOf({ src: doc.getText() }, sym.nameSpan);
      await vscode.window.showTextDocument(doc, { selection: range });
    } catch {
      // File may have been deleted or moved since the tree rendered
    }
  });
  const sub = workspace.onDidChange(() => provider.refresh());
  return [provider, view, openCmd, sub];
}
