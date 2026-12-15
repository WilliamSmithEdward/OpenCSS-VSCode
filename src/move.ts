/**
 * Updates relative `@import`, `@use`, and `@forward` paths across stylesheets
 * when a CSS / SCSS / Less file is moved or renamed in VS Code Explorer.
 */
import * as vscode from 'vscode';
import { computeMoveEdits } from './core/move';
import { rangeOf, type Workspace } from './workspace';

export function registerMove(workspace: Workspace): vscode.Disposable[] {
  return [
    vscode.workspace.onDidRenameFiles(async (e) => {
      for (const file of e.files) {
        if (!/\.(?:css|scss|less|pcss)$/i.test(file.oldUri.fsPath)) continue;
        const mode = vscode.workspace.getConfiguration('opencss', file.newUri).get<string>('files.updateImportsOnMove', 'prompt');
        if (mode === 'never') continue;

        const edits = computeMoveEdits(file.oldUri.fsPath, file.newUri.fsPath, workspace.trackedFiles);
        if (edits.length === 0) continue;

        if (mode === 'prompt') {
          const choice = await vscode.window.showInformationMessage(
            vscode.l10n.t('Update {0} stylesheet import(s) for moved file?', edits.length),
            vscode.l10n.t('Update Imports'),
            vscode.l10n.t('Skip'),
          );
          if (choice !== vscode.l10n.t('Update Imports')) continue;
        }

        const wsEdit = new vscode.WorkspaceEdit();
        const textCache = new Map<string, { src: string }>();
        for (const edit of edits) {
          let wrapper = textCache.get(edit.uri);
          if (!wrapper) {
            const text = await workspace.docTextByUri(edit.uri);
            if (text === undefined) continue;
            wrapper = { src: text };
            textCache.set(edit.uri, wrapper);
          }
          wsEdit.replace(vscode.Uri.parse(edit.uri), rangeOf(wrapper, edit.span), edit.newText);
        }
        await vscode.workspace.applyEdit(wsEdit);
      }
    }),
  ];
}
