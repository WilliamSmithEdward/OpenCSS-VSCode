/**
 * Workspace-wide CSS / SCSS / Less symbol index.
 * Maps symbols by `(kind, name)` for O(1) lookup, caches primary custom-property
 * resolution (eliminating repeated sorting on completion hot paths), and follows
 * chained `var(--a)` -> `var(--b)` token references with cycle protection.
 */
import { parseColor } from './color';
import type { CssImport, CssSymbol, CssSymbolKind, FileInfo } from './symbols';

export interface CustomPropertyResolution {
  primary?: CssSymbol;
  resolvedValue?: string;
  isColor: boolean;
  chain: string[];
  all: readonly CssSymbol[];
}

const PURE_VAR_RE = /^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/;

export class Index {
  readonly files = new Map<string, FileInfo>();
  private readonly byKind = new Map<CssSymbolKind, Map<string, CssSymbol[]>>();
  private readonly cpCache = new Map<string, CustomPropertyResolution>();
  private _symbolCount = 0;

  get symbolCount(): number {
    return this._symbolCount;
  }

  set(info: FileInfo): void {
    this.remove(info.uri);
    this.files.set(info.uri, info);
    this.cpCache.clear();
    for (const sym of info.symbols) {
      let map = this.byKind.get(sym.kind);
      if (!map) {
        map = new Map();
        this.byKind.set(sym.kind, map);
      }
      let list = map.get(sym.name);
      if (!list) {
        list = [];
        map.set(sym.name, list);
      }
      list.push(sym);
      this._symbolCount++;
    }
  }

  remove(uri: string): void {
    const prev = this.files.get(uri);
    if (!prev) return;
    this.files.delete(uri);
    this.cpCache.clear();
    for (const sym of prev.symbols) {
      const map = this.byKind.get(sym.kind);
      const list = map?.get(sym.name);
      if (list) {
        const filtered = list.filter((s) => s.uri !== uri);
        if (filtered.length === 0) map!.delete(sym.name);
        else map!.set(sym.name, filtered);
      }
      this._symbolCount--;
    }
  }

  clear(): void {
    this.files.clear();
    this.byKind.clear();
    this.cpCache.clear();
    this._symbolCount = 0;
  }

  find(kind: CssSymbolKind, name: string): readonly CssSymbol[] {
    return this.byKind.get(kind)?.get(name) ?? [];
  }

  allOfKind(kind: CssSymbolKind): readonly CssSymbol[] {
    const map = this.byKind.get(kind);
    if (!map) return [];
    const out: CssSymbol[] = [];
    for (const list of map.values()) {
      for (const sym of list) out.push(sym);
    }
    return out;
  }

  hasKind(kind: CssSymbolKind): boolean {
    const map = this.byKind.get(kind);
    return map !== undefined && map.size > 0;
  }

  namesOf(kind: CssSymbolKind): Iterable<string> {
    const map = this.byKind.get(kind);
    return map ? map.keys() : [];
  }

  uniqueNames(kind: CssSymbolKind): string[] {
    const map = this.byKind.get(kind);
    return map ? [...map.keys()] : [];
  }

  /**
   * Resolves a CSS custom property, preferring `:root` / `@theme` / `@property`,
   * and follows chained `var(--other)` references up to 6 hops with cycle detection.
   * Cached when `preferUri` is omitted for O(1) completion hot paths.
   */
  resolveCustomProperty(name: string, preferUri?: string): CustomPropertyResolution {
    if (!preferUri) {
      const cached = this.cpCache.get(name);
      if (cached) return cached;
    }

    const all = this.find('custom-property', name);
    if (all.length === 0) {
      const empty: CustomPropertyResolution = { isColor: false, chain: [], all };
      return empty;
    }

    let primary = all[0];
    let bestScore = scoreCustomProp(primary, preferUri);
    for (let i = 1; i < all.length; i++) {
      const sc = scoreCustomProp(all[i], preferUri);
      if (sc > bestScore) {
        bestScore = sc;
        primary = all[i];
      }
    }

    // Follow chained `var(--other)` values up to depth 6 with cycle guard
    let curVal = primary.value ?? primary.initialValue;
    const chain: string[] = [];
    const visited = new Set<string>([name]);
    for (let hop = 0; hop < 6 && curVal; hop++) {
      const m = PURE_VAR_RE.exec(curVal.trim());
      if (!m) break;
      const nextName = m[1];
      if (visited.has(nextName)) break;
      visited.add(nextName);
      const nextDefs = this.find('custom-property', nextName);
      if (nextDefs.length === 0) {
        if (m[2]) curVal = m[2].trim();
        break;
      }
      let bestNext = nextDefs[0];
      let bestNextScore = scoreCustomProp(bestNext, preferUri);
      for (let i = 1; i < nextDefs.length; i++) {
        const sc = scoreCustomProp(nextDefs[i], preferUri);
        if (sc > bestNextScore) {
          bestNextScore = sc;
          bestNext = nextDefs[i];
        }
      }
      chain.push(nextName);
      curVal = bestNext.value ?? bestNext.initialValue ?? m[2]?.trim();
    }

    const result: CustomPropertyResolution = {
      primary,
      resolvedValue: curVal,
      isColor: curVal ? parseColor(curVal) !== undefined : false,
      chain,
      all,
    };
    if (!preferUri) this.cpCache.set(name, result);
    return result;
  }

  /** Returns all files that import/use/forward the given URI (by basename/suffix match). */
  dependants(uri: string): { uri: string; imp: CssImport }[] {
    const norm = uri.replace(/\\/g, '/').toLowerCase();
    const out: { uri: string; imp: CssImport }[] = [];
    for (const [otherUri, info] of this.files) {
      if (otherUri === uri) continue;
      for (const imp of info.imports) {
        const clean = imp.target.replace(/^\.\//, '').replace(/^\.\.\//g, '').toLowerCase();
        if (!clean) continue;
        if (
          norm.endsWith(`/${clean}`) ||
          norm.endsWith(`/${clean}.css`) ||
          norm.endsWith(`/${clean}.scss`) ||
          norm.endsWith(`/_${clean}.scss`) ||
          norm.endsWith(`/${clean}.less`)
        ) {
          out.push({ uri: otherUri, imp });
        }
      }
    }
    return out;
  }
}

function scoreCustomProp(sym: CssSymbol, preferUri?: string): number {
  let score = 0;
  if (sym.uri === preferUri) score += 10;
  if (sym.context === ':root' || sym.context === 'html' || sym.context?.includes('@theme')) score += 6;
  if (sym.context === '@property' && sym.initialValue) score += 4;
  if (sym.value && sym.value.length > 0) score += 2;
  return score;
}
