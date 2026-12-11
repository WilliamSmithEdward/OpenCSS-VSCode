import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pathAt } from './ast';
import { lex } from './lexer';
import { parse } from './parser';

describe('lexer & parser', () => {
  it('parses SyntaxZoo.css with zero syntax errors', () => {
    const zooPath = join(__dirname, '..', '..', 'fixtures', 'workspace', 'styles', 'SyntaxZoo.css');
    const src = readFileSync(zooPath, 'utf8');
    const res = parse(src, 'css');
    expect(res.errors).toEqual([]);
    expect(res.ast.body.length).toBeGreaterThanOrEqual(7);
  });

  it('handles CSS backslash escapes (Tailwind utilities)', () => {
    const src = '.sm\\:grid-cols-2, .hover\\:bg-blue-500\\/50 { width: 50%; }';
    const res = parse(src, 'css');
    expect(res.errors).toEqual([]);
    expect(res.ast.body).toHaveLength(1);
    expect(res.ast.body[0].kind).toBe('Rule');
  });

  it('parses modern CSS nesting without confusing declarations and nested rules', () => {
    const src = `
      .card {
        color: #111;
        a:hover {
          color: #264de4;
        }
        &:focus-visible {
          outline: 2px solid currentColor;
        }
      }
    `;
    const res = parse(src, 'css');
    expect(res.errors).toEqual([]);
    const card = res.ast.body[0];
    expect(card.kind).toBe('Rule');
    if (card.kind === 'Rule') {
      expect(card.body.map((s) => s.kind)).toEqual(['Declaration', 'Rule', 'Rule']);
    }
  });

  it('parses SCSS variables, mixins, interpolation, line comments, and nested properties', () => {
    const src = `
      // comment
      $accent: #264de4 !default;
      @mixin box($p: 1rem) {
        padding: $p;
        font: {
          size: 1rem;
          weight: 600;
        }
      }
      .btn-#{$name} {
        @include box(0.5rem);
        color: $accent;
      }
    `;
    const res = parse(src, 'scss');
    expect(res.errors).toEqual([]);
    expect(res.comments).toHaveLength(1);
    expect(res.comments[0].kind).toBe('line');
  });

  it('parses Less variables and rules cleanly', () => {
    const src = '@primary: #1e3a8a;\n.box { background: @primary; }';
    const res = parse(src, 'less');
    expect(res.errors).toEqual([]);
    expect(res.ast.body[0].kind).toBe('Declaration');
    expect(res.ast.body[1].kind).toBe('Rule');
  });

  it('reports unclosed blocks and unterminated strings/comments cleanly', () => {
    expect(parse('.a { color: red;', 'css').errors.length).toBeGreaterThan(0);
    expect(lex('/* unclosed', 'css').errors.length).toBe(1);
    expect(lex('.a { content: "unclosed\n }', 'css').errors.length).toBe(1);
  });

  it('finds exact AST path with binary search pathAt', () => {
    const src = '.a { color: red; }\n.b { padding: 1rem; }';
    const res = parse(src, 'css');
    const path = pathAt(res.ast, src.indexOf('padding') + 2);
    expect(path.map((n) => n.kind)).toEqual(['Stylesheet', 'Rule', 'Declaration']);
  });
});
