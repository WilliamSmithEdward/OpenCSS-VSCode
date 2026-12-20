/**
 * Tolerant, depth-guarded recursive-descent parser for CSS, SCSS, Less, PostCSS, and Tailwind CSS.
 * Handles modern CSS Nesting (`&`, relative selectors, `a:hover { ... }`), `@layer`, `@container`,
 * `@scope`, `@starting-style`, `@property`, SCSS `$vars`/`@mixin`/`#{...}`/nested properties,
 * and Less `@vars`/`.mixin()`/`@{...}` without throwing on malformed input.
 */
import type { AtRule, Declaration, Rule, Statement, Stylesheet } from './ast';
import { lex, type Comment, type Dialect, type Token } from './lexer';

export interface ParseError {
  message: string;
  start: number;
  end: number;
}

export interface ParseResult {
  ast: Stylesheet;
  tokens: Token[];
  comments: Comment[];
  errors: ParseError[];
}

const MAX_DEPTH = 128;

export function parse(src: string, dialect: Dialect = 'css'): ParseResult {
  const { tokens, comments, errors: lexErrors } = lex(src, dialect);
  const errors: ParseError[] = lexErrors.map((e) => ({ ...e }));
  const n = tokens.length;
  let pos = 0;

  const peek = (offset = 0): Token => tokens[Math.min(pos + offset, n - 1)];
  const eof = (): boolean => peek().kind === 'eof';

  /** Skips balanced `(...)`, `[...]`, or `#{...}` / `@{...}` starting at `idx`. Returns index after closing token. */
  function skipBalanced(idx: number): number {
    const open = tokens[idx].kind;
    const close =
      open === 'lparen' ? 'rparen'
        : open === 'lbracket' ? 'rbracket'
          : open === 'interp-open' ? 'rbrace'
            : undefined;
    if (!close) return idx + 1;
    let depth = 1;
    let i = idx + 1;
    while (i < n - 1 && depth > 0) {
      const k = tokens[i].kind;
      if (k === open || (open === 'interp-open' && k === 'lbrace')) depth++;
      else if (k === close) depth--;
      i++;
    }
    return i;
  }

  /**
   * Lookahead inside a block to decide whether the current statement is a Declaration or a Nested Rule.
   * Returns `'decl'`, `'nested-prop'`, or `'rule'`.
   */
  function classifyStatement(inBlock: boolean): 'decl' | 'nested-prop' | 'rule' {
    const t0 = peek(0);
    const t1 = peek(1);

    // SCSS / Starfall variable declaration: `$foo: value;` (in Starfall `@vars`, bare `$mx;` is also valid)
    if (t0.kind === 'var-scss' && (t1.kind === 'colon' || (dialect === 'starfall' && (t1.kind === 'semicolon' || t1.kind === 'rbrace')))) {
      return 'decl';
    }

    // Less variable declaration: `@foo: value;` (not `@media` etc.)
    if (dialect === 'less' && t0.kind === 'at-keyword' && t1.kind === 'colon') return 'decl';

    // Custom property declaration: `--foo: ...;`
    if (t0.kind === 'ident' && t0.text.startsWith('--') && t1.kind === 'colon') return 'decl';

    // At top-level, anything else (non-at-rule) is a rule unless it's clearly a stray declaration
    if (!inBlock) return 'rule';

    // SCSS nested property: `font: { size: 14px; }` or `border: 1px solid { color: red; }`
    if (dialect === 'scss' && t0.kind === 'ident' && t1.kind === 'colon') {
      const t2 = peek(2);
      if (t2.kind === 'lbrace') return 'nested-prop';
      // Check if colon is followed by whitespace (in CSS selectors `a:hover` has no space after `:`,
      // whereas `border: 1px { ... }` has space after `:`)
      if (t2.start > t1.end) {
        let j = pos + 2;
        while (j < n - 1) {
          const k = tokens[j].kind;
          if (k === 'lparen' || k === 'lbracket' || k === 'interp-open') {
            j = skipBalanced(j);
            continue;
          }
          if (k === 'semicolon' || k === 'rbrace') return 'decl';
          if (k === 'lbrace') return 'nested-prop';
          j++;
        }
      }
    }

    // Scan to the first top-level `;`, `{`, or `}`
    let i = pos;
    let sawColon = false;
    while (i < n - 1) {
      const k = tokens[i].kind;
      if (k === 'lparen' || k === 'lbracket' || k === 'interp-open') {
        i = skipBalanced(i);
        continue;
      }
      if (k === 'colon' && !sawColon) {
        sawColon = true;
      } else if (k === 'lbrace') {
        return 'rule';
      } else if (k === 'semicolon' || k === 'rbrace') {
        return sawColon ? 'decl' : 'rule';
      }
      i++;
    }
    return sawColon ? 'decl' : 'rule';
  }

  function parseBlock(depth: number): { body: Statement[]; bodySpan: { start: number; end: number } } {
    const openTok = peek();
    const start = openTok.start;
    if (openTok.kind === 'lbrace') pos++;

    const body: Statement[] = [];
    if (depth >= MAX_DEPTH) {
      // Fast-skip overly deep blocks without crashing
      let braceDepth = 1;
      while (!eof() && braceDepth > 0) {
        if (peek().kind === 'lbrace' || peek().kind === 'interp-open') braceDepth++;
        else if (peek().kind === 'rbrace') braceDepth--;
        pos++;
      }
      const end = tokens[Math.max(0, pos - 1)].end;
      return { body, bodySpan: { start, end } };
    }

    while (!eof() && peek().kind !== 'rbrace') {
      if (peek().kind === 'semicolon') {
        pos++;
        continue;
      }
      const before = pos;
      const stmt = parseStatement(true, depth + 1);
      if (stmt) body.push(stmt);
      if (pos === before) pos++; // guaranteed forward progress
    }

    let end: number;
    if (peek().kind === 'rbrace') {
      end = peek().end;
      pos++;
    } else {
      end = src.length;
      errors.push({ message: 'Unclosed block: expected `}`', start, end: start + 1 });
    }
    return { body, bodySpan: { start, end } };
  }

  function parseAtRule(depth: number): AtRule {
    const nameTok = peek();
    pos++;
    const rawName = nameTok.text;
    const name = rawName.slice(1).toLowerCase();
    const preludeStart = peek().start;
    let preludeEnd = nameTok.end;

    // Scan prelude until `;`, `{`, or `}` at depth 0
    while (!eof()) {
      const k = peek().kind;
      if (k === 'semicolon' || k === 'lbrace' || k === 'rbrace') break;
      if (k === 'lparen' || k === 'lbracket' || k === 'interp-open') {
        pos = skipBalanced(pos);
        preludeEnd = tokens[pos - 1].end;
        continue;
      }
      preludeEnd = peek().end;
      pos++;
    }

    const prelude = preludeEnd > preludeStart ? src.slice(preludeStart, preludeEnd).trim() : '';
    const preludeSpan = preludeEnd > preludeStart
      ? { start: preludeStart, end: preludeEnd }
      : { start: nameTok.end, end: nameTok.end };

    if (peek().kind === 'lbrace') {
      const { body, bodySpan } = parseBlock(depth);
      return {
        kind: 'AtRule',
        name,
        rawName,
        nameSpan: { start: nameTok.start, end: nameTok.end },
        prelude,
        preludeSpan,
        bodySpan,
        body,
        start: nameTok.start,
        end: bodySpan.end,
      };
    }

    let end = preludeEnd;
    if (peek().kind === 'semicolon') {
      end = peek().end;
      pos++;
    }
    return {
      kind: 'AtRule',
      name,
      rawName,
      nameSpan: { start: nameTok.start, end: nameTok.end },
      prelude,
      preludeSpan,
      start: nameTok.start,
      end,
    };
  }

  function parseDeclaration(nestedProp: boolean, depth: number): Declaration {
    const startTok = peek();
    const propStart = startTok.start;
    let propEnd = startTok.end;

    // Property name may contain SCSS/Less interpolation (e.g. `#{$prop}: 1px;` or `border-#{$side}: 0;`)
    while (!eof() && peek().kind !== 'colon' && peek().kind !== 'semicolon' && peek().kind !== 'rbrace' && peek().kind !== 'lbrace') {
      if (peek().kind === 'interp-open') {
        pos = skipBalanced(pos);
        propEnd = tokens[pos - 1].end;
        continue;
      }
      propEnd = peek().end;
      pos++;
    }

    const property = src.slice(propStart, propEnd).trim();
    const propertySpan = { start: propStart, end: propEnd };

    if (peek().kind === 'colon') {
      pos++;
    } else if (dialect === 'starfall' && property.startsWith('$') && (peek().kind === 'semicolon' || peek().kind === 'rbrace')) {
      // Bare reactive variable declaration in Starfall `@vars { $mx; }`
      const stmtEnd = peek().kind === 'semicolon' ? peek().end : propEnd;
      if (peek().kind === 'semicolon') pos++;
      return {
        kind: 'Declaration',
        property,
        propertySpan,
        value: '',
        valueSpan: { start: propEnd, end: propEnd },
        important: false,
        start: propStart,
        end: stmtEnd,
      };
    } else {
      errors.push({ message: 'Expected `:` after property name', start: propStart, end: propEnd });
    }

    const valStart = peek().start;
    let valEnd = valStart;
    let important = false;
    let importantSpan: { start: number; end: number } | undefined;
    let nestedBody: Statement[] | undefined;
    let stmtEnd = propEnd;

    const isCustomProp = property.startsWith('--');

    while (!eof()) {
      const k = peek().kind;
      if (k === 'semicolon') {
        stmtEnd = peek().end;
        pos++;
        break;
      }
      if (k === 'rbrace') {
        stmtEnd = valEnd > valStart ? valEnd : propEnd;
        break;
      }
      if (k === 'lbrace') {
        if (nestedProp) {
          const blk = parseBlock(depth);
          nestedBody = blk.body;
          stmtEnd = blk.bodySpan.end;
          break;
        }
        if (isCustomProp) {
          // CSS custom properties can contain balanced `{ ... }` blocks
          let bDepth = 1;
          pos++;
          while (!eof() && bDepth > 0) {
            if (peek().kind === 'lbrace') bDepth++;
            else if (peek().kind === 'rbrace') bDepth--;
            valEnd = peek().end;
            pos++;
          }
          continue;
        }
        // Stray `{` inside a normal declaration (likely missing `;` before nested rule)
        stmtEnd = valEnd > valStart ? valEnd : propEnd;
        break;
      }
      if (k === 'lparen' || k === 'lbracket' || k === 'interp-open') {
        pos = skipBalanced(pos);
        valEnd = tokens[pos - 1].end;
        continue;
      }
      if (k === 'delim' && peek().text === '!' && peek(1).kind === 'ident' && peek(1).text.toLowerCase() === 'important') {
        important = true;
        importantSpan = { start: peek().start, end: peek(1).end };
        valEnd = peek(1).end;
        pos += 2;
        continue;
      }
      valEnd = peek().end;
      pos++;
    }

    if (eof() && stmtEnd < valEnd) stmtEnd = valEnd;

    const rawValue = valEnd > valStart ? src.slice(valStart, valEnd).trim() : '';
    const value = important
      ? rawValue.replace(/\s*!important\s*$/i, '').trim()
      : rawValue;

    return {
      kind: 'Declaration',
      property,
      propertySpan,
      value,
      valueSpan: { start: valStart, end: Math.max(valStart, importantSpan ? importantSpan.start : valEnd) },
      important,
      importantSpan,
      nestedBody,
      start: propStart,
      end: Math.max(propEnd, stmtEnd),
    };
  }

  function parseRule(depth: number): Rule | undefined {
    const startTok = peek();
    const selStart = startTok.start;
    let selEnd = startTok.end;

    while (!eof()) {
      const k = peek().kind;
      if (k === 'lbrace') break;
      if (k === 'rbrace') {
        // Unexpected stray tokens before `}` (e.g. Less mixin call without `;`)
        return undefined;
      }
      if (k === 'semicolon') {
        // Less mixin call `.mixin();` or stray statement terminated by `;`
        pos++;
        return undefined;
      }
      if (k === 'lparen' || k === 'lbracket' || k === 'interp-open') {
        pos = skipBalanced(pos);
        selEnd = tokens[pos - 1].end;
        continue;
      }
      selEnd = peek().end;
      pos++;
    }

    if (peek().kind !== 'lbrace') {
      if (selEnd > selStart) {
        errors.push({ message: 'Expected `{` after selector', start: selStart, end: selEnd });
      }
      return undefined;
    }

    const selector = src.slice(selStart, selEnd).trim();
    const { body, bodySpan } = parseBlock(depth);
    return {
      kind: 'Rule',
      selector,
      selectorSpan: { start: selStart, end: selEnd },
      bodySpan,
      body,
      start: selStart,
      end: bodySpan.end,
    };
  }

  function parseStatement(inBlock: boolean, depth: number): Statement | undefined {
    const t0 = peek();
    if (t0.kind === 'rbrace') {
      errors.push({ message: 'Unexpected `}`', start: t0.start, end: t0.end });
      pos++;
      return undefined;
    }
    if (t0.kind === 'at-keyword') {
      // In Less, `@var: value;` is a variable declaration, not an at-rule
      if (dialect === 'less' && peek(1).kind === 'colon') {
        return parseDeclaration(false, depth);
      }
      return parseAtRule(depth);
    }

    const cls = classifyStatement(inBlock);
    if (cls === 'decl') return parseDeclaration(false, depth);
    if (cls === 'nested-prop') return parseDeclaration(true, depth);
    return parseRule(depth);
  }

  const body: Statement[] = [];
  while (!eof()) {
    if (peek().kind === 'semicolon') {
      pos++;
      continue;
    }
    const before = pos;
    const stmt = parseStatement(false, 0);
    if (stmt) body.push(stmt);
    if (pos === before) pos++;
  }

  const ast: Stylesheet = {
    kind: 'Stylesheet',
    dialect,
    body,
    start: 0,
    end: src.length,
  };

  return { ast, tokens, comments, errors };
}
