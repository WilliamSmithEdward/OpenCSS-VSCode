/**
 * Zero-dependency, token-verified CSS / SCSS / Less formatter.
 * Refuses to return formatted output unless re-lexing the result produces the exact
 * same non-whitespace token stream (kind + text) as the original input.
 */
import { lex, type Dialect } from './lexer';

export interface FormatOptions {
  tabSize?: number;
  insertSpaces?: boolean;
  newlineBetweenRules?: boolean;
}

/**
 * Formats CSS / SCSS / Less source while preserving all comments and verifying
 * exact token-stream equivalence before returning. Returns `undefined` if input
 * has lex errors or if token verification fails.
 */
export function formatCss(src: string, dialect: Dialect = 'css', opts: FormatOptions = {}): string | undefined {
  const { tokens, comments, errors } = lex(src, dialect);
  if (errors.length > 0) return undefined;

  const indentUnit = opts.insertSpaces === false ? '\t' : ' '.repeat(opts.tabSize ?? 2);
  const blankBetweenRules = opts.newlineBetweenRules !== false;
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  // Merge tokens and comments in source order
  type Item =
    | { isComment: false; tok: (typeof tokens)[number] }
    | { isComment: true; comment: (typeof comments)[number] };

  const items: Item[] = [];
  let ti = 0;
  let ci = 0;
  while (ti < tokens.length - 1 || ci < comments.length) {
    if (ci >= comments.length) {
      items.push({ isComment: false, tok: tokens[ti++] });
    } else if (ti >= tokens.length - 1) {
      items.push({ isComment: true, comment: comments[ci++] });
    } else if (tokens[ti].start < comments[ci].start) {
      items.push({ isComment: false, tok: tokens[ti++] });
    } else {
      items.push({ isComment: true, comment: comments[ci++] });
    }
  }

  if (items.length === 0) return '';

  const out: string[] = [];
  let depth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let interpDepth = 0;
  let atLineStart = true;
  let cachedDelimPos = -1;
  let cachedDelimIsDecl = false;

  const MAX_INDENT_DEPTH = 64;

  const writeIndent = (): void => {
    if (atLineStart && depth > 0) {
      out.push(indentUnit.repeat(Math.min(depth, MAX_INDENT_DEPTH)));
    }
    atLineStart = false;
  };

  const writeNewline = (extraBlank = false): void => {
    // Trim trailing spaces on current line
    while (out.length > 0 && (out[out.length - 1] === ' ' || out[out.length - 1] === '\t')) {
      out.pop();
    }
    out.push(eol);
    if (extraBlank) out.push(eol);
    atLineStart = true;
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const prev = i > 0 ? items[i - 1] : undefined;
    const next = i + 1 < items.length ? items[i + 1] : undefined;

    if (item.isComment) {
      const c = item.comment;
      const hadBlankBefore = prev && !prev.isComment && src.slice(prev.tok.end, c.start).includes('\n\n');
      if (!atLineStart) {
        const sameLine = prev && !src.slice(prev.isComment ? prev.comment.end : prev.tok.end, c.start).includes('\n');
        if (sameLine) {
          out.push(' ');
          out.push(c.text);
          writeNewline();
          continue;
        }
        writeNewline(Boolean(hadBlankBefore));
      }
      writeIndent();
      out.push(c.text);
      writeNewline();
      continue;
    }

    const tok = item.tok;
    const prevTok = prev && !prev.isComment ? prev.tok : undefined;
    const nextTok = next && !next.isComment ? next.tok : undefined;

    if (tok.kind === 'interp-open') {
      if (!atLineStart && prevTok && src.slice(prevTok.end, tok.start).length > 0) out.push(' ');
      writeIndent();
      out.push(tok.text);
      interpDepth++;
      continue;
    }

    if (tok.kind === 'rbrace' && interpDepth > 0) {
      out.push('}');
      interpDepth--;
      continue;
    }

    if (tok.kind === 'lbrace') {
      if (!atLineStart && out[out.length - 1] !== ' ') out.push(' ');
      writeIndent();
      out.push('{');
      depth++;
      if (nextTok && nextTok.kind === 'rbrace') {
        // Keep empty `{}` compact
      } else {
        writeNewline();
      }
      continue;
    }

    if (tok.kind === 'rbrace') {
      depth = Math.max(0, depth - 1);
      if (!atLineStart && prevTok?.kind !== 'lbrace') {
        writeNewline();
      }
      writeIndent();
      out.push('}');
      if (next) {
        const nextIsRbrace = !next.isComment && next.tok.kind === 'rbrace';
        const needBlank = blankBetweenRules && depth === 0 && !nextIsRbrace;
        writeNewline(needBlank);
      } else {
        writeNewline();
      }
      continue;
    }

    if (tok.kind === 'semicolon') {
      out.push(';');
      if (parenDepth === 0 && bracketDepth === 0) {
        const nextIsCommentSameLine = next?.isComment && !src.slice(tok.end, next.comment.start).includes('\n');
        if (!nextIsCommentSameLine) {
          writeNewline();
        }
      } else {
        out.push(' ');
      }
      continue;
    }

    if (tok.kind === 'lparen') {
      // Preserve space before `(` if originally separated (e.g. `@media (width >= 40rem)` vs `var(--x)`)
      if (!atLineStart && prevTok && tok.start > prevTok.end && out[out.length - 1] !== ' ') {
        out.push(' ');
      }
      writeIndent();
      out.push('(');
      parenDepth++;
      continue;
    }

    if (tok.kind === 'rparen') {
      parenDepth = Math.max(0, parenDepth - 1);
      out.push(')');
      continue;
    }

    if (tok.kind === 'lbracket') {
      if (!atLineStart && prevTok && tok.start > prevTok.end && out[out.length - 1] !== ' ') {
        out.push(' ');
      }
      writeIndent();
      out.push('[');
      bracketDepth++;
      continue;
    }

    if (tok.kind === 'rbracket') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      out.push(']');
      continue;
    }

    if (tok.kind === 'colon') {
      writeIndent();
      out.push(':');
      // Space after `:` when originally separated OR when clearly a declaration (not pseudo `:hover`, `::before`)
      const origSpaceAfter = nextTok && nextTok.start > tok.end;
      let isDeclColon = false;
      if (!origSpaceAfter && depth > 0 && parenDepth === 0 && bracketDepth === 0 && nextTok && nextTok.kind !== 'colon') {
        if (prevTok && (prevTok.kind === 'ident' || prevTok.kind === 'var-scss' || prevTok.kind === 'at-keyword')) {
          // O(1) amortized lookahead to see if `;` or `}` appears before `{`
          if (i < cachedDelimPos) {
            isDeclColon = cachedDelimIsDecl;
          } else {
            let foundPos = items.length;
            let foundDecl = false;
            for (let j = i + 1; j < items.length; j++) {
              const it = items[j];
              if (it.isComment) continue;
              const k = it.tok.kind;
              if (k === 'semicolon' || k === 'rbrace') { foundPos = j; foundDecl = true; break; }
              if (k === 'lbrace') { foundPos = j; foundDecl = false; break; }
            }
            cachedDelimPos = foundPos;
            cachedDelimIsDecl = foundDecl;
            isDeclColon = foundDecl;
          }
        }
      }
      if ((origSpaceAfter || isDeclColon) && nextTok?.kind !== 'colon') {
        out.push(' ');
      }
      continue;
    }

    if (tok.kind === 'comma') {
      out.push(',');
      // Multi-line selector list at top-level or inside rule header
      const origNewlineAfter = nextTok && src.slice(tok.end, nextTok.start).includes('\n');
      if (origNewlineAfter && parenDepth === 0 && bracketDepth === 0) {
        writeNewline();
      } else if (nextTok) {
        out.push(' ');
      }
      continue;
    }

    // General token: preserve whitespace separation between adjacent tokens
    if (!atLineStart && prevTok && tok.start > prevTok.end) {
      const last = out[out.length - 1];
      if (last && last !== ' ' && last !== '(' && last !== '[' && last !== '\t') {
        out.push(' ');
      }
    }
    writeIndent();
    out.push(tok.text);
  }

  let result = out.join('');
  if (result.length > 0 && !result.endsWith(eol)) result += eol;

  // Token-stream verification gate (never corrupt code!) — reuse initial `tokens` without re-lexing `src`
  const afterTokens = lex(result, dialect).tokens;
  if (tokens.length !== afterTokens.length) return undefined;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== afterTokens[i].kind || tokens[i].text !== afterTokens[i].text) return undefined;
  }

  return result;
}

/** Formats a sub-range of a stylesheet if it is self-contained and token-verified. */
export function formatCssRange(
  src: string,
  start: number,
  end: number,
  dialect: Dialect = 'css',
  opts: FormatOptions = {},
): string | undefined {
  const slice = src.slice(start, end);
  if (!slice.trim()) return undefined;
  const formatted = formatCss(slice, dialect, opts);
  if (!formatted) return undefined;
  return formatted.trimEnd();
}
