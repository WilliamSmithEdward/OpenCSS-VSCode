/**
 * Compact 256-bit per-file Bloom filter over CSS/SCSS/Less identifier words.
 * Lets workspace-wide reference search skip files that cannot mention a symbol in O(1).
 */

const WORDS = 8; // 8 * 32 = 256 bits

function isWordChar(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 || // _
    c === 45 || // -
    c === 36 || // $
    c === 64 || // @
    c === 37    // %
  );
}

/** Zero-allocation Bloom filter builder over word slices in `src`. */
export function wordFilter(src: string): Uint32Array {
  const bits = new Uint32Array(WORDS);
  const len = src.length;
  let i = 0;
  while (i < len) {
    if (isWordChar(src.charCodeAt(i))) {
      let h1 = 2166136261;
      let h2 = 5381;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (!isWordChar(c)) break;
        h1 ^= c;
        h1 = Math.imul(h1, 16777619);
        h2 = ((h2 << 5) + h2) ^ c;
        i++;
      }
      const b1 = (h1 >>> 0) & 255;
      const b2 = (h2 >>> 0) & 255;
      bits[b1 >>> 5] |= 1 << (b1 & 31);
      bits[b2 >>> 5] |= 1 << (b2 & 31);
    } else {
      i++;
    }
  }
  return bits;
}

export function mayMention(filter: Uint32Array, word: string): boolean {
  let matchedAny = false;
  let i = 0;
  const len = word.length;
  while (i < len) {
    if (isWordChar(word.charCodeAt(i))) {
      let h1 = 2166136261;
      let h2 = 5381;
      while (i < len) {
        const c = word.charCodeAt(i);
        if (!isWordChar(c)) break;
        h1 ^= c;
        h1 = Math.imul(h1, 16777619);
        h2 = ((h2 << 5) + h2) ^ c;
        i++;
      }
      const b1 = (h1 >>> 0) & 255;
      const b2 = (h2 >>> 0) & 255;
      if (((filter[b1 >>> 5] & (1 << (b1 & 31))) === 0) || ((filter[b2 >>> 5] & (1 << (b2 & 31))) === 0)) {
        return false;
      }
      matchedAny = true;
    } else {
      i++;
    }
  }
  return matchedAny;
}

function isIdentBoundaryChar(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 || // _
    c === 45    // -
  );
}

/**
 * Finds identifier-bounded occurrences of `needle` in `src` without dynamic RegExp compilation.
 * Equivalent to `(?<![a-zA-Z0-9_-])<needle>(?![a-zA-Z0-9_-])` in O(N) time.
 */
export function findWordOccurrences(src: string, needle: string, limit: number): number[] {
  if (!needle || needle.length > 256 || limit <= 0) return [];
  const out: number[] = [];
  const nLen = needle.length;
  const sLen = src.length;
  let pos = 0;
  while (pos <= sLen - nLen) {
    const idx = src.indexOf(needle, pos);
    if (idx < 0) break;
    const beforeOk = idx === 0 || !isIdentBoundaryChar(src.charCodeAt(idx - 1));
    const afterIdx = idx + nLen;
    const afterOk = afterIdx >= sLen || !isIdentBoundaryChar(src.charCodeAt(afterIdx));
    if (beforeOk && afterOk) {
      out.push(idx);
      if (out.length >= limit) break;
    }
    pos = idx + 1;
  }
  return out;
}

/** True when `needle` appears at least `threshold` times as an identifier-bounded token in `src`. */
export function countWordOccurrencesAtLeast(src: string, needle: string, threshold: number): boolean {
  if (threshold <= 0) return true;
  return findWordOccurrences(src, needle, threshold).length >= threshold;
}

/**
 * Strips comment (or arbitrary) spans from `src` in O(N) time while preserving word boundaries.
 * Prevents commented-out usages (e.g. `/* animation: dead-spin 1s; *\/`) from hiding dead CSS.
 */
export function maskSpans(src: string, spans: readonly { start: number; end: number }[]): string {
  if (spans.length === 0) return src;
  const parts: string[] = [];
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start > cursor) parts.push(src.slice(cursor, sp.start));
    if (sp.end > cursor) cursor = sp.end;
  }
  if (cursor < src.length) parts.push(src.slice(cursor));
  return parts.join(' ');
}

/** Converts kebab-case or snake_case CSS Module class names to camelCase (`card-title` -> `cardTitle`). */
export function toCamelCase(name: string): string {
  return name.replace(/[-_]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/**
 * Exact 53-bit dual hash (32-bit FNV-1a + 21-bit DJB2) of `str[start..end)` with zero allocations.
 * Fits exactly in IEEE 754 `number` (<= Number.MAX_SAFE_INTEGER) with ~10^-16 collision rate.
 */
export function hashWord53(str: string, start = 0, end = str.length): number {
  let h1 = 2166136261;
  let h2 = 5381;
  for (let i = start; i < end; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = ((h2 << 5) + h2) ^ c;
  }
  return (h1 >>> 0) * 2097152 + (h2 >>> 11);
}

const MAX_INDEXED_WORDS_PER_FILE = 16_384;

function extractWordHashes(src: string): Float64Array {
  const unique = new Set<number>();
  const len = src.length;
  let i = 0;
  while (i < len) {
    if (isWordChar(src.charCodeAt(i))) {
      const start = i;
      i++;
      while (i < len && isWordChar(src.charCodeAt(i))) i++;
      unique.add(hashWord53(src, start, i));
      if (unique.size >= MAX_INDEXED_WORDS_PER_FILE) break;
    } else {
      i++;
    }
  }
  const arr = new Float64Array(unique.size);
  let k = 0;
  for (const h of unique) arr[k++] = h;
  arr.sort();
  return arr;
}

function binarySearchHash(sorted: Float64Array, target: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = sorted[mid];
    if (v === target) return true;
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/**
 * Exact O(1) workspace-wide inverted word-hash index backed by sorted `Float64Array`s.
 * Eliminates 256-bit Bloom filter false-positive collisions in multi-file dead-CSS checks.
 */
export class WordIndex {
  private readonly files = new Map<string, Float64Array>();
  private readonly counts = new Map<number, number>();

  get size(): number {
    return this.files.size;
  }

  hasFile(key: string): boolean {
    return this.files.has(key);
  }

  set(key: string, src: string): void {
    this.delete(key);
    const arr = extractWordHashes(src);
    this.files.set(key, arr);
    for (let i = 0; i < arr.length; i++) {
      const h = arr[i];
      this.counts.set(h, (this.counts.get(h) ?? 0) + 1);
    }
  }

  delete(key: string): boolean {
    const prev = this.files.get(key);
    if (!prev) return false;
    this.files.delete(key);
    for (let i = 0; i < prev.length; i++) {
      const h = prev[i];
      const next = (this.counts.get(h) ?? 1) - 1;
      if (next <= 0) this.counts.delete(h);
      else this.counts.set(h, next);
    }
    return true;
  }

  clear(): void {
    this.files.clear();
    this.counts.clear();
  }

  /** True if every word token in `query` appears in the indexed file `key` (exact O(log W)). */
  fileHas(key: string, query: string): boolean {
    const arr = this.files.get(key);
    if (!arr) return false;
    let matchedAny = false;
    const len = query.length;
    let i = 0;
    while (i < len) {
      if (isWordChar(query.charCodeAt(i))) {
        const start = i;
        i++;
        while (i < len && isWordChar(query.charCodeAt(i))) i++;
        if (!binarySearchHash(arr, hashWord53(query, start, i))) return false;
        matchedAny = true;
      } else {
        i++;
      }
    }
    return matchedAny;
  }

  /** True if every word token in `query` appears in at least one indexed file (O(1)). */
  has(query: string): boolean {
    let matchedAny = false;
    const len = query.length;
    let i = 0;
    while (i < len) {
      if (isWordChar(query.charCodeAt(i))) {
        const start = i;
        i++;
        while (i < len && isWordChar(query.charCodeAt(i))) i++;
        if (!this.counts.has(hashWord53(query, start, i))) return false;
        matchedAny = true;
      } else {
        i++;
      }
    }
    return matchedAny;
  }

  /** True if every word token in `query` appears in at least one indexed file other than `excludeKey` (O(1) / O(log W)). */
  hasInOtherFile(query: string, excludeKey: string): boolean {
    const excluded = this.files.get(excludeKey);
    let matchedAny = false;
    const len = query.length;
    let i = 0;
    while (i < len) {
      if (isWordChar(query.charCodeAt(i))) {
        const start = i;
        i++;
        while (i < len && isWordChar(query.charCodeAt(i))) i++;
        const h = hashWord53(query, start, i);
        const total = this.counts.get(h) ?? 0;
        if (total === 0) return false;
        if (total === 1 && excluded && binarySearchHash(excluded, h)) return false;
        matchedAny = true;
      } else {
        i++;
      }
    }
    return matchedAny;
  }
}
