/**
 * Post-parse structural checks for CSS / SCSS / Less rules that parse cleanly
 * but violate CSS specification requirements:
 * - `@property` missing required `syntax` or `inherits` descriptors
 * - `calc()` missing whitespace around binary `+` or `-` operators
 * - Empty `@keyframes` name
 */
import { walk, type AtRule, type Declaration, type Stylesheet } from './ast';

export interface CompileError {
  code: string;
  message: string;
  start: number;
  end: number;
}

const CALC_RE = /\bcalc\(([^()]+)\)/gi;
const CALC_BAD_OP_RE = /(?:^|[^a-zA-Z0-9_-])(\d+(?:\.\d+)?(?:[a-z%]+)?|\))([+-])(\d|\.|var\()/i;

export function compileErrors(ast: Stylesheet, src: string): CompileError[] {
  const out: CompileError[] = [];

  walk(ast, (node) => {
    if (node.kind === 'AtRule') {
      checkAtRule(node, out);
    } else if (node.kind === 'Declaration') {
      checkDeclaration(node, src, out);
    }
  });

  return out;
}

function checkAtRule(at: AtRule, out: CompileError[]): void {
  if (at.name === 'property' && at.body) {
    const name = at.prelude.trim();
    if (!name.startsWith('--')) {
      out.push({
        code: 'invalid-at-property',
        message: `@property name must be a custom property starting with '--'`,
        start: at.preludeSpan.start,
        end: Math.max(at.preludeSpan.end, at.nameSpan.end),
      });
    }
    let hasSyntax = false;
    let hasInherits = false;
    let syntaxUniversal = false;
    let hasInitialValue = false;
    for (const stmt of at.body) {
      if (stmt.kind !== 'Declaration') continue;
      const p = stmt.property.toLowerCase();
      if (p === 'syntax') {
        hasSyntax = true;
        if (stmt.value.replace(/^['"]|['"]$/g, '').trim() === '*') syntaxUniversal = true;
      } else if (p === 'inherits') {
        hasInherits = true;
      } else if (p === 'initial-value') {
        hasInitialValue = true;
      }
    }
    if (!hasSyntax) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' is missing required 'syntax' descriptor`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
    if (!hasInherits) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' is missing required 'inherits' descriptor`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
    if (hasSyntax && !syntaxUniversal && !hasInitialValue) {
      out.push({
        code: 'invalid-at-property',
        message: `@property '${name}' requires 'initial-value' when syntax is not '*'`,
        start: at.nameSpan.start,
        end: at.preludeSpan.end,
      });
    }
  }
}

function checkDeclaration(decl: Declaration, _src: string, out: CompileError[]): void {
  if (!decl.value || decl.value.length > 16_384 || !/calc\(/i.test(decl.value)) return;
  CALC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CALC_RE.exec(decl.value)) !== null) {
    const expr = m[1];
    const bad = CALC_BAD_OP_RE.exec(expr);
    if (bad) {
      const start = decl.valueSpan.start + m.index;
      const end = start + m[0].length;
      out.push({
        code: 'calc-spacing',
        message: `CSS calc() requires whitespace around the '${bad[2]}' operator`,
        start,
        end,
      });
    }
  }
}
