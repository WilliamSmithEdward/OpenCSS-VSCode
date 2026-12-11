/**
 * Computes relative `@import`, `@use`, and `@forward` path rewrite edits
 * when a stylesheet file is moved or renamed in the workspace.
 */
import { dirname, relative, resolve } from 'node:path';
import type { Span } from './ast';
import type { FileInfo } from './symbols';

export interface MoveEdit {
  uri: string;
  span: Span;
  newText: string;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function ensureDotRelative(rel: string): string {
  const p = toPosix(rel);
  return p.startsWith('.') ? p : `./${p}`;
}

export function computeMoveEdits(
  oldFsPath: string,
  newFsPath: string,
  files: ReadonlyMap<string, { fsPath: string; info: FileInfo }>,
): MoveEdit[] {
  const edits: MoveEdit[] = [];
  const normOld = toPosix(resolve(oldFsPath)).toLowerCase();

  for (const [uri, entry] of files) {
    const fileDir = dirname(entry.fsPath);
    for (const imp of entry.info.imports) {
      if (!imp.target.startsWith('.')) continue;
      const baseResolved = resolve(fileDir, imp.target);
      const candidates = [
        baseResolved,
        `${baseResolved}.css`,
        `${baseResolved}.scss`,
        `${baseResolved}.less`,
        resolve(dirname(baseResolved), `_${baseResolved.split(/[/\\]/).pop()}.scss`),
      ];
      const matched = candidates.some((c) => toPosix(c).toLowerCase() === normOld);
      if (!matched) continue;

      let nextRel = ensureDotRelative(relative(fileDir, newFsPath));
      // Preserve extensionless SCSS/Less import style if original omitted extension
      if (!/\.(?:css|scss|less|pcss)$/i.test(imp.target)) {
        nextRel = nextRel.replace(/\.(?:css|scss|less|pcss)$/i, '').replace(/\/_([^/]+)$/, '/$1');
      }
      if (nextRel !== imp.target) {
        edits.push({ uri, span: imp.span, newText: nextRel });
      }
    }
  }

  return edits;
}
