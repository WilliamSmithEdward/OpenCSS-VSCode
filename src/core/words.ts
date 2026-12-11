/**
 * Compact 256-bit per-file Bloom filter over CSS/SCSS/Less identifier words.
 * Lets workspace-wide reference search skip files that cannot mention a symbol in O(1).
 */

const WORDS = 8; // 8 * 32 = 256 bits

function hashPair(word: string): [number, number] {
  let h1 = 2166136261;
  let h2 = 5381;
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = ((h2 << 5) + h2) ^ c;
  }
  return [(h1 >>> 0) & 255, (h2 >>> 0) & 255];
}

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

export function wordFilter(src: string): Uint32Array {
  const bits = new Uint32Array(WORDS);
  const len = src.length;
  let i = 0;
  while (i < len) {
    if (isWordChar(src.charCodeAt(i))) {
      const start = i++;
      while (i < len && isWordChar(src.charCodeAt(i))) i++;
      const [b1, b2] = hashPair(src.slice(start, i));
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
      const start = i++;
      while (i < len && isWordChar(word.charCodeAt(i))) i++;
      const [b1, b2] = hashPair(word.slice(start, i));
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
