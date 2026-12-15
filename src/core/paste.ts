/**
 * Computes `@import` / `@use` statements needed when pasting CSS / SCSS / Less code
 * that references custom properties, SCSS variables, or SCSS mixins defined in another stylesheet.
 */
import { dirname, relative } from 'node:path';
import type { Index } from './index';
import type { Doc } from './service';

const VAR_REF_RE = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
const SCSS_VAR_RE = /(\$[a-zA-Z_-][a-zA-Z0-9_-]*)/g;
const SCSS_INC_RE = /@include\s+([a-zA-Z_-][a-zA-Z0-9_-]*)/g;

function toRelImport(fromFsPath: string, toFsPath: string): string {
  const rel = relative(dirname(fromFsPath), toFsPath).replace(/\\/g, '/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

const MAX_PASTE_SCAN_LEN = 100_000;

export function computePasteImports(
  pastedText: string,
  targetDoc: Doc,
  targetFsPath: string,
  index: Index,
  uriToFsPath: (uri: string) => string | undefined,
): string[] {
  if (pastedText.length > MAX_PASTE_SCAN_LEN) return [];
  const neededUris = new Set<string>();
  const existingTargets = new Set(targetDoc.info.imports.map((i) => i.target.toLowerCase()));
  const localNames = new Set(targetDoc.info.symbols.map((s) => s.name));

  // 1. Custom properties var(--foo)
  VAR_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VAR_REF_RE.exec(pastedText)) !== null) {
    const name = m[1];
    if (localNames.has(name)) continue;
    const res = index.resolveCustomProperty(name, targetDoc.uri);
    if (res.primary && res.primary.uri !== targetDoc.uri) {
      neededUris.add(res.primary.uri);
    }
  }

  // 2. SCSS variables & mixins
  if (targetDoc.dialect === 'scss') {
    SCSS_VAR_RE.lastIndex = 0;
    while ((m = SCSS_VAR_RE.exec(pastedText)) !== null) {
      if (localNames.has(m[1])) continue;
      const def = index.find('scss-var', m[1])[0];
      if (def && def.uri !== targetDoc.uri) neededUris.add(def.uri);
    }
    SCSS_INC_RE.lastIndex = 0;
    while ((m = SCSS_INC_RE.exec(pastedText)) !== null) {
      if (localNames.has(m[1])) continue;
      const def = index.find('scss-mixin', m[1])[0];
      if (def && def.uri !== targetDoc.uri) neededUris.add(def.uri);
    }
  }

  const lines: string[] = [];
  for (const uri of neededUris) {
    const fsPath = uriToFsPath(uri);
    if (!fsPath) continue;
    const rel = toRelImport(targetFsPath, fsPath);
    if (existingTargets.has(rel.toLowerCase())) continue;
    const stmt = targetDoc.dialect === 'scss'
      ? `@use '${rel.replace(/\.scss$/i, '').replace(/\/_([^/]+)$/, '/$1')}';`
      : `@import '${rel}';`;
    lines.push(stmt);
  }
  return lines.sort();
}
