/**
 * Paste with `@import` / `@use` through VS Code's `DocumentPasteEditProvider` API
 * when running on VS Code 1.97+ (feature-detected so `@types/vscode` 1.95 stays compatible).
 */
import * as vscode from 'vscode';
import { computePasteImports } from './core/paste';
import { STYLE_SELECTOR } from './providers';
import type { Workspace } from './workspace';

interface PasteApi {
  registerDocumentPasteEditProvider?: (
    selector: vscode.DocumentSelector,
    provider: {
      provideDocumentPasteEdits(
        document: vscode.TextDocument,
        ranges: readonly vscode.Range[],
        dataTransfer: vscode.DataTransfer,
      ): Promise<unknown[] | undefined>;
    },
    metadata: { pasteMimeTypes: readonly string[]; providedPasteEditKinds: readonly unknown[] },
  ) => vscode.Disposable;
}

interface PasteConstructors {
  DocumentPasteEdit?: new (insertText: string, title: string, kind: unknown) => { additionalEdit?: vscode.WorkspaceEdit };
  DocumentDropOrPasteEditKind?: { Empty: { append(...parts: string[]): unknown } };
}

export function registerPaste(workspace: Workspace): { disposables: vscode.Disposable[] } {
  const langs = vscode.languages as unknown as PasteApi;
  const ctors = vscode as unknown as PasteConstructors;
  if (!langs.registerDocumentPasteEditProvider || !ctors.DocumentPasteEdit || !ctors.DocumentDropOrPasteEditKind) {
    return { disposables: [] };
  }

  const kind = ctors.DocumentDropOrPasteEditKind.Empty.append('opencss', 'pasteWithImports');
  const PasteEditCtor = ctors.DocumentPasteEdit;

  const provider = langs.registerDocumentPasteEditProvider(
    STYLE_SELECTOR,
    {
      async provideDocumentPasteEdits(document, _ranges, dataTransfer) {
        if (document.uri.scheme !== 'file') return undefined;
        const textItem = dataTransfer.get('text/plain');
        if (!textItem) return undefined;
        const pasted = await textItem.asString();
        if (!pasted) return undefined;

        const doc = workspace.doc(document);
        const imports = computePasteImports(
          pasted,
          doc,
          document.uri.fsPath,
          workspace.index,
          (uri) => {
            try {
              const parsed = vscode.Uri.parse(uri);
              return parsed.scheme === 'file' ? parsed.fsPath : undefined;
            } catch {
              return undefined;
            }
          },
        );
        if (imports.length === 0) return undefined;

        const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
        const pasteEdit = new PasteEditCtor(
          pasted,
          vscode.l10n.t('Paste with {0} stylesheet import(s)', imports.length),
          kind,
        );
        const wsEdit = new vscode.WorkspaceEdit();
        wsEdit.insert(document.uri, new vscode.Position(0, 0), `${imports.join(eol)}${eol}`);
        pasteEdit.additionalEdit = wsEdit;
        return [pasteEdit];
      },
    },
    {
      pasteMimeTypes: ['text/plain'],
      providedPasteEditKinds: [kind],
    },
  );

  return { disposables: [provider] };
}
