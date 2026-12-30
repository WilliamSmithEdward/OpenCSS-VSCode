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
