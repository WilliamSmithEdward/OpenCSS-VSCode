/**
 * Single-pass, O(n), zero-dependency CSS / SCSS / Less / PostCSS tokenizer.
 * Handles CSS backslash escapes (e.g. Tailwind `.sm\:w-1\/2`), unquoted `url(...)`,
 * SCSS/Less `//` comments, `$vars`, `#{...}` / `@{...}` interpolation, and modern CSS4 tokens.
 */

export type Dialect = 'css' | 'scss' | 'less' | 'postcss' | 'starfall';

export type TokenKind =
  | 'ident'
  | 'at-keyword'
  | 'hash'
  | 'string'
  | 'number'
  | 'dimension'
  | 'percentage'
  | 'url'
  | 'var-scss'      // $foo
  | 'placeholder'   // %foo (SCSS placeholder selector)
  | 'interp-open'   // #{ or @{
  | 'colon'         // :
  | 'semicolon'     // ;
  | 'comma'         // ,
  | 'lbrace'        // {
  | 'rbrace'        // }
  | 'lparen'        // (
  | 'rparen'        // )
  | 'lbracket'      // [
  | 'rbracket'      // ]
  | 'delim'         // . > + ~ * / = ! & | ^ $ ? @ - etc.
  | 'eof';

export interface Token {
  kind: TokenKind;
  start: number;
  end: number;
  text: string;
}

export interface Comment {
  kind: 'block' | 'line';
  start: number;
  end: number;
  text: string;
}

export interface LexError {
  message: string;
  start: number;
  end: number;
}

export interface LexResult {
  tokens: Token[];
  comments: Comment[];
  errors: LexError[];
}

export function isWhitespace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isHexDigit(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function isIdentStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128;
}

function isIdentChar(c: number): boolean {
  return isIdentStart(c) || isDigit(c) || c === 45; // '-'
}

/** Advances past a CSS escape sequence starting at `src[i] === '\\'`. */
function scanEscape(src: string, i: number, len: number): number {
  i++; // skip '\'
  if (i >= len) return i;
  const c = src.charCodeAt(i);
  if (isHexDigit(c)) {
    let hexCount = 0;
    while (i < len && hexCount < 6 && isHexDigit(src.charCodeAt(i))) {
      i++;
      hexCount++;
    }
    if (i < len && isWhitespace(src.charCodeAt(i))) {
      if (src.charCodeAt(i) === 13 && i + 1 < len && src.charCodeAt(i + 1) === 10) i += 2;
      else i++;
    }
    return i;
  }
  return i + 1;
}

function wouldStartIdent(src: string, i: number, len: number): boolean {
  if (i >= len) return false;
  const c = src.charCodeAt(i);
  if (isIdentStart(c)) return true;
  if (c === 92) { // '\'
    return i + 1 < len && src.charCodeAt(i + 1) !== 10 && src.charCodeAt(i + 1) !== 13;
  }
  if (c === 45) { // '-'
    if (i + 1 >= len) return false;
    const n = src.charCodeAt(i + 1);
    return isIdentStart(n) || n === 45 || (n === 92 && i + 2 < len && src.charCodeAt(i + 2) !== 10);
  }
  return false;
}

function scanIdent(src: string, i: number, len: number): number {
  while (i < len) {
    const c = src.charCodeAt(i);
    if (isIdentChar(c)) {
      i++;
    } else if (c === 92 && i + 1 < len && src.charCodeAt(i + 1) !== 10 && src.charCodeAt(i + 1) !== 13) {
      i = scanEscape(src, i, len);
    } else {
      break;
    }
  }
  return i;
}

function wouldStartNumber(src: string, i: number, len: number): boolean {
  if (i >= len) return false;
  const c = src.charCodeAt(i);
  if (isDigit(c)) return true;
  if (c === 46) return i + 1 < len && isDigit(src.charCodeAt(i + 1)); // .5
  if (c === 43 || c === 45) { // + or -
    if (i + 1 >= len) return false;
    const n = src.charCodeAt(i + 1);
    if (isDigit(n)) return true;
    if (n === 46) return i + 2 < len && isDigit(src.charCodeAt(i + 2));
  }
  return false;
}

function scanNumber(src: string, i: number, len: number): number {
  if (i < len && (src.charCodeAt(i) === 43 || src.charCodeAt(i) === 45)) i++;
  while (i < len && isDigit(src.charCodeAt(i))) i++;
  if (i + 1 < len && src.charCodeAt(i) === 46 && isDigit(src.charCodeAt(i + 1))) {
    i++;
    while (i < len && isDigit(src.charCodeAt(i))) i++;
  }
  if (i < len && (src.charCodeAt(i) === 101 || src.charCodeAt(i) === 69)) {
    let j = i + 1;
    if (j < len && (src.charCodeAt(j) === 43 || src.charCodeAt(j) === 45)) j++;
    if (j < len && isDigit(src.charCodeAt(j))) {
      i = j;
      while (i < len && isDigit(src.charCodeAt(i))) i++;
    }
  }
  return i;
}

export function dialectForPath(filePath: string, languageId?: string): Dialect {
  const lower = filePath.toLowerCase();
  if (languageId === 'starfall' || lower.endsWith('.sf.css') || lower.endsWith('.sf')) return 'starfall';
  if (languageId === 'scss') return 'scss';
  if (languageId === 'less') return 'less';
  if (languageId === 'postcss') return 'postcss';
  if (lower.endsWith('.scss')) return 'scss';
  if (lower.endsWith('.less')) return 'less';
  if (lower.endsWith('.pcss') || lower.endsWith('.postcss')) return 'postcss';
  return 'css';
}

export function lex(src: string, dialect: Dialect = 'css'): LexResult {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const errors: LexError[] = [];
  const len = src.length;
  const allowLineComments = dialect !== 'css';
  let i = 0;
  let noCloseParenAfter = len;
  const MAX_UNQUOTED_URL_LEN = 65_536;

  while (i < len) {
    const c = src.charCodeAt(i);

    if (isWhitespace(c)) {
      i++;
      while (i < len && isWhitespace(src.charCodeAt(i))) i++;
      continue;
    }

    // Block comment /* ... */
    if (c === 47 && i + 1 < len && src.charCodeAt(i + 1) === 42) {
      const start = i;
      const close = src.indexOf('*/', i + 2);
      if (close < 0) {
        comments.push({ kind: 'block', start, end: len, text: src.slice(start, len) });
        errors.push({ message: 'Unterminated block comment', start, end: len });
        i = len;
      } else {
        i = close + 2;
        comments.push({ kind: 'block', start, end: i, text: src.slice(start, i) });
      }
      continue;
    }

    // Line comment // ... (SCSS, Less, PostCSS)
    if (allowLineComments && c === 47 && i + 1 < len && src.charCodeAt(i + 1) === 47) {
      const start = i;
      i += 2;
      while (i < len && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++;
      comments.push({ kind: 'line', start, end: i, text: src.slice(start, i) });
      continue;
    }

    // String literal "..." or '...'
    if (c === 34 || c === 39) {
      const quote = c;
      const start = i++;
      let closed = false;
      while (i < len) {
        const ch = src.charCodeAt(i);
        if (ch === 92) { // '\' (handle CRLF multi-line string continuation too)
          if (i + 1 < len && src.charCodeAt(i + 1) === 13 && i + 2 < len && src.charCodeAt(i + 2) === 10) {
            i += 3;
          } else {
            i = Math.min(len, i + 2);
          }
          continue;
        }
        if (ch === quote) {
          i++;
          closed = true;
          break;
        }
        if (ch === 10 || ch === 13) {
          break;
        }
        i++;
      }
      if (!closed) {
        errors.push({ message: 'Unterminated string literal', start, end: i });
      }
      tokens.push({ kind: 'string', start, end: i, text: src.slice(start, i) });
      continue;
    }

    // SCSS interpolation #{ or Less interpolation @{
    if ((c === 35 || c === 64) && i + 1 < len && src.charCodeAt(i + 1) === 123) {
      tokens.push({ kind: 'interp-open', start: i, end: i + 2, text: src.slice(i, i + 2) });
      i += 2;
      continue;
    }

    // Hash token #id or #hexcolor
    if (c === 35) { // '#'
      const start = i++;
      while (i < len) {
        const ch = src.charCodeAt(i);
        if (isIdentChar(ch)) {
          i++;
        } else if (ch === 92 && i + 1 < len && src.charCodeAt(i + 1) !== 10 && src.charCodeAt(i + 1) !== 13) {
          i = scanEscape(src, i, len);
        } else {
          break;
        }
      }
      if (i > start + 1) {
        tokens.push({ kind: 'hash', start, end: i, text: src.slice(start, i) });
      } else {
        tokens.push({ kind: 'delim', start, end: i, text: '#' });
      }
      continue;
    }

    // At-keyword @media, @layer, Less @var
    if (c === 64) { // '@'
      const start = i;
      if (wouldStartIdent(src, i + 1, len)) {
        i = scanIdent(src, i + 1, len);
        tokens.push({ kind: 'at-keyword', start, end: i, text: src.slice(start, i) });
      } else {
        i++;
        tokens.push({ kind: 'delim', start, end: i, text: '@' });
      }
      continue;
    }

    // SCSS / Starfall variable `$var` (in Starfall, supports dotted token paths like `$color.primary`, `$radius.2xl`)
    if (c === 36 && dialect !== 'less') { // '$'
      const start = i;
      if (wouldStartIdent(src, i + 1, len)) {
        i = scanIdent(src, i + 1, len);
        if (dialect === 'starfall') {
          while (i + 1 < len && src.charCodeAt(i) === 46 && (isIdentChar(src.charCodeAt(i + 1)))) {
            i++; // consume '.'
            while (i < len && isIdentChar(src.charCodeAt(i))) i++;
          }
        }
        tokens.push({ kind: 'var-scss', start, end: i, text: src.slice(start, i) });
        continue;
      }
    }

    // SCSS placeholder %foo (only when not preceded by a number)
    if (c === 37 && dialect === 'scss' && wouldStartIdent(src, i + 1, len)) {
      const start = i;
      i = scanIdent(src, i + 1, len);
      tokens.push({ kind: 'placeholder', start, end: i, text: src.slice(start, i) });
      continue;
    }

    // Number / Dimension / Percentage
    if (wouldStartNumber(src, i, len)) {
      // Distinguish binary `-` or `+` after a value/ident/rparen from signed number?
      // CSS Syntax Level 3 tokenizes `+1` / `-1` directly as number tokens; parser handles calc spacing.
      const start = i;
      const numEnd = scanNumber(src, i, len);
      if (numEnd < len && src.charCodeAt(numEnd) === 37) {
        i = numEnd + 1;
        tokens.push({ kind: 'percentage', start, end: i, text: src.slice(start, i) });
      } else if (wouldStartIdent(src, numEnd, len)) {
        i = scanIdent(src, numEnd, len);
        tokens.push({ kind: 'dimension', start, end: i, text: src.slice(start, i) });
      } else {
        i = numEnd;
        tokens.push({ kind: 'number', start, end: i, text: src.slice(start, i) });
      }
      continue;
    }

    // Identifier or unquoted url(...)
    if (wouldStartIdent(src, i, len)) {
      const start = i;
      i = scanIdent(src, i, len);
      const text = src.slice(start, i);

      // Check for unquoted url(...) per CSS Syntax Level 3
      if (text.toLowerCase() === 'url' && i < len && src.charCodeAt(i) === 40 && i < noCloseParenAfter) {
        let j = i + 1;
        while (j < len && isWhitespace(src.charCodeAt(j))) j++;
        if (j < len && src.charCodeAt(j) !== 34 && src.charCodeAt(j) !== 39) {
          // Scan unquoted URL up to matching ')' (bounded to prevent O(N^2) rescanning on unclosed url()s)
          let k = j;
          let depth = 1;
          const scanLimit = Math.min(len, j + MAX_UNQUOTED_URL_LEN);
          while (k < scanLimit && depth > 0) {
            const ch = src.charCodeAt(k);
            if (ch === 92) {
              k += 2;
              continue;
            }
            if (ch === 40) depth++;
            else if (ch === 41) {
              depth--;
              if (depth === 0) break;
            } else if (ch === 123 || ch === 125) {
              // Stop before stray block delimiters if unclosed
              break;
            }
            k++;
          }
          if (k < scanLimit && src.charCodeAt(k) === 41) {
            i = k + 1;
            tokens.push({ kind: 'url', start, end: i, text: src.slice(start, i) });
            continue;
          }
          if (k >= len) {
            noCloseParenAfter = i;
          }
        }
      }

      tokens.push({ kind: 'ident', start, end: i, text });
      continue;
    }

    // Single-character punctuation
    const start = i++;
    switch (c) {
      case 58: tokens.push({ kind: 'colon', start, end: i, text: ':' }); break;
      case 59: tokens.push({ kind: 'semicolon', start, end: i, text: ';' }); break;
      case 44: tokens.push({ kind: 'comma', start, end: i, text: ',' }); break;
      case 123: tokens.push({ kind: 'lbrace', start, end: i, text: '{' }); break;
      case 125: tokens.push({ kind: 'rbrace', start, end: i, text: '}' }); break;
      case 40: tokens.push({ kind: 'lparen', start, end: i, text: '(' }); break;
      case 41: tokens.push({ kind: 'rparen', start, end: i, text: ')' }); break;
      case 91: tokens.push({ kind: 'lbracket', start, end: i, text: '[' }); break;
      case 93: tokens.push({ kind: 'rbracket', start, end: i, text: ']' }); break;
      default: tokens.push({ kind: 'delim', start, end: i, text: src.charAt(start) }); break;
    }
  }

  tokens.push({ kind: 'eof', start: len, end: len, text: '' });
  return { tokens, comments, errors };
}
