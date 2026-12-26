import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseColor } from './color';
import { formatCss } from './format';
import { lex } from './lexer';
import { markupContextAt } from './markup';
import { parse } from './parser';
import { computeSelectorSpecificity } from './specificity';
import { parseStylelintJson, splitCommandArgs } from './tools';

const RUNS = Number(process.env.OPENCSS_PROPERTY_RUNS) || 200;
const loadFc = () => import('fast-check');
let fc: Awaited<ReturnType<typeof loadFc>>;

describe('property-based parser & formatter invariants', () => {
  beforeAll(async () => {
    fc = await loadFc();
  });

  it('lexer and parser never throw and keep all offsets in bounds across dialects', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 300 }),
        fc.constantFrom('css' as const, 'scss' as const, 'less' as const, 'postcss' as const),
        (input, dialect) => {
          const l = lex(input, dialect);
          expect(l.tokens[l.tokens.length - 1].kind).toBe('eof');
          for (const tok of l.tokens) {
            expect(tok.start).toBeGreaterThanOrEqual(0);
            expect(tok.end).toBeLessThanOrEqual(input.length);
            expect(tok.end).toBeGreaterThanOrEqual(tok.start);
          }
          const p = parse(input, dialect);
          expect(p.ast.kind).toBe('Stylesheet');
          expect(p.ast.start).toBe(0);
          expect(p.ast.end).toBe(input.length);
        },
      ),
      { numRuns: RUNS },
    );
  }, 300_000);

  it('formatter preserves exact token stream whenever it returns output', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            '.card', '#app', '@media', '(width >= 40rem)', '{', '}', 'color', ':', '#264de4',
            ';', '--x', 'var(--x)', '&:hover', '/* c */', '1rem', '!important', ',', '\n',
          ),
          { minLength: 1, maxLength: 36 },
        ),
        (parts) => {
          const src = parts.join(' ');
          const out = formatCss(src, 'css', { tabSize: 2, insertSpaces: true });
          if (out !== undefined) {
            const a = lex(src, 'css').tokens.map((t) => `${t.kind}:${t.text}`);
            const b = lex(out, 'css').tokens.map((t) => `${t.kind}:${t.text}`);
            expect(b).toEqual(a);
          }
        },
      ),
      { numRuns: Math.max(100, Math.floor(RUNS / 2)) },
    );
  }, 300_000);

  it('color, specificity, markup, and tool parsers never throw on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (input) => {
        parseColor(input);
        const sp = computeSelectorSpecificity(input);
        expect(sp).toHaveLength(3);
        markupContextAt(input, Math.floor(input.length / 2));
        parseStylelintJson(input);
        splitCommandArgs(input);
      }),
      { numRuns: RUNS },
    );
  }, 300_000);

  it('has zero unresolved %key% placeholders in package.json against package.nls.json', () => {
    const root = join(__dirname, '..', '..');
    const pkgText = readFileSync(join(root, 'package.json'), 'utf8');
    const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8')) as Record<string, string>;
    const missing: string[] = [];
    for (const m of pkgText.matchAll(/"%([^%"]+)%"/g)) {
      if (!(m[1] in nls)) missing.push(m[1]);
    }
    expect(missing).toEqual([]);
  });
});
