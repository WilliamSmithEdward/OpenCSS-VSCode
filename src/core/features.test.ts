import { describe, expect, it } from 'vitest';
import { codeActions, convertPxRemEdits, fixAllEdits, organizeImportsEdits, sortAllProperties, sortPropertiesAndRules } from './actions';
import { checkDoc, DEFAULT_SEVERITY } from './checks';
import { contrastRatio, findColorsInValue, formatHex, formatHsl, formatOklch, formatRgb, parseColor, wcagRating } from './color';
import { compileErrors } from './compile';
import { formatCss } from './format';
import { globToRegExp } from './glob';
import { Index } from './index';
import { lex } from './lexer';
import { markupContextAt } from './markup';
import { computeMoveEdits } from './move';
import { computePasteImports } from './paste';
import { documentLinks, foldingRanges } from './ranges';
import { openDoc } from './service';
import { computeSelectorSpecificity, formatSpecificity, resolveNestedSelector } from './specificity';
import { parseStylelintJson } from './tools';
import { versionErrors } from './versions';
import { countWordOccurrencesAtLeast, mayMention, wordFilter, WordIndex } from './words';

describe('CSS Color 4, Specificity, Diagnostics, Actions, Formatter & Adjacencies', () => {
  it('parses and converts colors across Hex, RGB, HSL, OKLCH and computes WCAG contrast', () => {
    const c = parseColor('#264de4')!;
    expect(formatHex(c)).toBe('#264de4');
    expect(formatRgb(c)).toBe('rgb(38 77 228)');
    expect(formatHsl(c)).toMatch(/^hsl\(228 /);
    expect(formatOklch(c)).toMatch(/^oklch\(/);

    const black = parseColor('#000000')!;
    const white = parseColor('#ffffff')!;
    expect(contrastRatio(black, white)).toBeCloseTo(21, 1);
    expect(wcagRating(21)).toBe('AAA');
    expect(wcagRating(2.1)).toBe('Fail');

    // CSS Color 4 lab(), lch(), color-mix(), and color(display-p3 ...)
    expect(parseColor('lab(50% 40 59.5)')).toBeDefined();
    expect(parseColor('lch(52.2% 72.2 50)')).toBeDefined();
    expect(parseColor('color(display-p3 0.2 0.4 0.9)')).toBeDefined();
    const mixed = parseColor('color-mix(in srgb, #ff0000 50%, #0000ff 50%)');
    expect(mixed).toBeDefined();
    expect(mixed!.r).toBeCloseTo(0.5, 2);
    expect(mixed!.b).toBeCloseTo(0.5, 2);
  });

  it('calculates Selectors Level 4 specificity accurately', () => {
    expect(formatSpecificity(computeSelectorSpecificity('#nav .item:hover > a::before'))).toBe('(1, 2, 2)');
    expect(formatSpecificity(computeSelectorSpecificity(':where(#id .cls)'))).toBe('(0, 0, 0)');
    expect(formatSpecificity(computeSelectorSpecificity(':is(.a, #b, span)'))).toBe('(1, 0, 0)');
    expect(formatSpecificity(computeSelectorSpecificity('li:nth-child(2n of .featured)'))).toBe('(0, 2, 1)');
    expect(resolveNestedSelector(['.card', '&:hover', '.title'])).toBe('.card:hover .title');
  });

  it('detects structural, Baseline, and semantic diagnostics and respects ignore comments', () => {
    const index = new Index();
    const src = `
@property --bad {
  syntax: '<color>';
}
@starting-style {
  .a { opacity: 0; }
}
.box {
  colr: red;
  margin-top: 8px;
  margin: 0px;
  /* opencss-ignore-next-line unknown-property */
  not-a-prop: 1;
  color: #bbbbbb;
  background-color: #ffffff;
}
.empty {}
`;
    const doc = openDoc('file:///test.css', src);
    index.set(doc.info);

    const comp = compileErrors(doc.ast, doc.src);
    expect(comp.some((e) => e.code === 'invalid-at-property')).toBe(true);

    const ver = versionErrors(doc.ast, 'widely-available');
    expect(ver.some((v) => v.message.includes('@starting-style'))).toBe(true);

    const probs = checkDoc(doc.ast, doc.src, doc.comments, index);
    expect(probs.some((p) => p.code === 'unknown-property' && p.suggestion === 'color')).toBe(true);
    expect(probs.some((p) => p.code === 'shorthand-override')).toBe(true);
    expect(probs.some((p) => p.code === 'zero-unit')).toBe(true);
    expect(probs.some((p) => p.code === 'empty-ruleset')).toBe(true);
    expect(probs.some((p) => p.code === 'low-contrast')).toBe(true);
    // Ignored line must not be reported
    expect(probs.some((p) => p.message.includes('not-a-prop'))).toBe(false);
  });

  it('provides quick fixes, property sorting, px/rem conversion, and import organizing', () => {
    const src = `@import './z.css';\n@import './a.css';\n.card {\n  color: #264de4;\n  display: flex;\n  padding: 16px;\n}\n`;
    const doc = openDoc('file:///a.css', src);
    const sortEdits = sortAllProperties(doc, 'concentric');
    expect(sortEdits).toHaveLength(1);
    expect(sortEdits[0].newText.indexOf('display: flex;')).toBeLessThan(sortEdits[0].newText.indexOf('color: #264de4;'));

    const remEdits = convertPxRemEdits(doc, 'px-to-rem', 16);
    expect(remEdits).toHaveLength(1);
    expect(remEdits[0].newText).toBe('1rem');

    const impEdits = organizeImportsEdits(doc);
    expect(impEdits).toHaveLength(1);
    expect(impEdits[0].newText.startsWith("@import './a.css'")).toBe(true);

    const colorOffset = src.indexOf('#264de4') + 1;
    const acts = codeActions(doc, { start: colorOffset, end: colorOffset }, []);
    expect(acts.some((a) => a.title.includes('OKLCH'))).toBe(true);
    expect(acts.some((a) => a.title.includes('Extract'))).toBe(true);
  });

  it('formats CSS with strict token-stream verification including minified declarations', () => {
    const messy = '.card{color:red;display:flex;&:hover{opacity:0.8;}}';
    const formatted = formatCss(messy, 'css', { tabSize: 2, insertSpaces: true });
    expect(formatted).toBeDefined();
    expect(formatted).toContain('\n  color: red;');
    expect(formatted).toContain('\n  display: flex;');
    expect(formatted).toContain('\n  &:hover {\n');
  });

  it('combines all 4 box longhands, expands shorthands, inlines unique vars, and runs Fix All', () => {
    const src = `:root { --pad: 12px; }\n.box {\n  margin-top: 8px;\n  margin-right: 16px;\n  margin-bottom: 8px;\n  margin-left: 16px;\n  padding: 1rem 2rem;\n  gap: var(--pad);\n  colr: 0px;\n}\n`;
    const index = new Index();
    const doc = openDoc('file:///box.css', src);
    index.set(doc.info);

    // Combine margin-* produces 4 edits (1 replace + 3 deletes)
    const mOff = src.indexOf('margin-top') + 2;
    const mActs = codeActions(doc, { start: mOff, end: mOff }, [], { index });
    const combine = mActs.find((a) => a.title.includes('Combine margin-*'));
    expect(combine?.edits).toHaveLength(4);
    expect(combine?.edits[0].newText).toBe('margin: 8px 16px;');

    // Expand padding shorthand
    const pOff = src.indexOf('padding: 1rem') + 2;
    const pActs = codeActions(doc, { start: pOff, end: pOff }, [], { index });
    const expand = pActs.find((a) => a.title.includes("Expand 'padding'"));
    expect(expand?.edits[0].newText).toContain('padding-top: 1rem;');
    expect(expand?.edits[0].newText).toContain('padding-right: 2rem;');

    // Inline unique var(--pad)
    const vOff = src.indexOf('var(--pad)') + 2;
    const vActs = codeActions(doc, { start: vOff, end: vOff }, [], { index });
    const inlineVar = vActs.find((a) => a.title.includes("Inline '--pad'"));
    expect(inlineVar?.edits[0].newText).toBe('12px');

    // Fix All
    const probs = checkDoc(doc.ast, doc.src, doc.comments, index);
    const allFixes = fixAllEdits(doc, probs);
    expect(allFixes.some((e) => e.newText === 'color')).toBe(true);
    expect(allFixes.some((e) => e.newText === '0')).toBe(true);
  });

  it('extracts markup class and var() contexts, document links, folds, move edits, and Stylelint JSON', () => {
    const html = '<div class="card hero" style="color: var(--brand-primary)"></div>';
    expect(markupContextAt(html, html.indexOf('hero') + 1)).toMatchObject({ kind: 'class', token: 'hero' });
    expect(markupContextAt(html, html.indexOf('--brand') + 2)).toMatchObject({ kind: 'custom-property', token: '--brand-primary' });
    const jsx = "<Button className={'btn-primary'} />";
    expect(markupContextAt(jsx, jsx.indexOf('btn-primary') + 2)).toMatchObject({ kind: 'class', token: 'btn-primary' });

    // calc() missing whitespace around '-' operator + 1-click quick fix
    const badCalc = openDoc('file:///calc.css', '.x { width: calc(100%-10px); word-wrap: break-word; }');
    expect(compileErrors(badCalc.ast, badCalc.src).some((e) => e.code === 'calc-spacing')).toBe(true);
    const calcOff = badCalc.src.indexOf('calc(') + 6;
    const calcFix = codeActions(badCalc, { start: calcOff, end: calcOff }, []).find((a) => a.title.includes('calc()'));
    expect(calcFix?.edits[0].newText).toBe('calc(100% - 10px)');
    const depProbs = checkDoc(badCalc.ast, badCalc.src, badCalc.comments, new Index());
    const wwOff = badCalc.src.indexOf('word-wrap') + 2;
    const depFix = codeActions(badCalc, { start: wwOff, end: wwOff }, depProbs).find((a) => a.title.includes('overflow-wrap'));
    expect(depFix?.edits[0].newText).toBe('overflow-wrap');

    const css = "@import './a.css';\n@import './b.css';\n.bg { background: url('./img.png'); }\n";
    const doc = openDoc('file:///src/main.css', css);
    expect(documentLinks(doc.ast, doc.src).map((l) => l.target)).toEqual(['./a.css', './b.css', './img.png']);
    expect(foldingRanges(doc.ast, doc.comments, doc.src).some((f) => f.kind === 'imports')).toBe(true);

    const moveEdits = computeMoveEdits('/repo/src/a.css', '/repo/src/tokens/a.css', new Map([
      ['file:///repo/src/main.css', { fsPath: '/repo/src/main.css', info: doc.info }],
    ]));
    expect(moveEdits).toHaveLength(1);
    expect(moveEdits[0].newText).toBe('./tokens/a.css');

    const sl = parseStylelintJson(JSON.stringify([{ source: '/a.css', warnings: [{ line: 2, column: 3, severity: 'error', rule: 'color-no-invalid-hex', text: 'Bad hex' }] }]));
    expect(sl).toHaveLength(1);
    expect(sl[0].rule).toBe('color-no-invalid-hex');

    // SCSS nested properties resolve against parent prefix (no false unknown-property)
    const scssDoc = openDoc('file:///nested.scss', '.btn { font: { size: 1rem; weight: 600; } }', 'scss');
    const scssProbs = checkDoc(scssDoc.ast, scssDoc.src, scssDoc.comments, new Index());
    expect(scssProbs.filter((p) => p.code === 'unknown-property')).toEqual([]);

    // Attribute selector strings like [href$=".pdf"] do not pollute class symbols
    const attrDoc = openDoc('file:///attr.css', 'a[href$=".pdf"].download { color: blue; }');
    const classNames = attrDoc.info.symbols.filter((s) => s.kind === 'class').map((s) => s.name);
    expect(classNames).toEqual(['.download']);

    // Extract to custom property inserts into existing :root rather than duplicating it
    const rootDoc = openDoc('file:///root.css', ':root {\n  --a: 1px;\n}\n.c { color: #264de4; }\n');
    const extOff = rootDoc.src.indexOf('#264de4') + 1;
    const extAct = codeActions(rootDoc, { start: extOff, end: extOff }, []).find((a) => a.title.includes('Extract'));
    expect(extAct?.edits[0].newText).not.toContain(':root');
    expect(extAct?.edits[0].span.start).toBe(rootDoc.src.indexOf('}'));

    // Bloom filter matches escaped Tailwind class identifiers without false negatives
    const bf = wordFilter('.sm\\:grid-cols-2 { width: 50%; }');
    expect(mayMention(bf, 'sm\\:grid-cols-2')).toBe(true);
    expect(mayMention(bf, 'nonexistent-token-xyz')).toBe(false);
  });

  it('guards against exponential nesting, deep formatter braces, glob ReDoS, and huge color values', () => {
    // 1. Exponential Cartesian + `&` expansion stays bounded
    const expChain = ['.a, .b, .c, .d', ...Array.from({ length: 12 }, () => '& &, & + &')];
    const resolved = resolveNestedSelector(expChain);
    expect(resolved.length).toBeLessThanOrEqual(4096);

    // 2. Deeply nested braces stay linear (capped indent depth) rather than quadratic
    const deepCss = '{'.repeat(500) + 'color: red;' + '}'.repeat(500);
    const formatted = formatCss(deepCss);
    expect(formatted).toBeDefined();
    expect(formatted!.length).toBeLessThan(150_000);

    // 3. Repeated `**/` globs collapse cleanly without ReDoS
    const re = globToRegExp('**/**/**/**/**/**/**/*.css');
    const t0 = performance.now();
    expect(re.test('a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z.txt')).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);

    // 4. Huge data URI values skip color scanning
    const hugeUri = `url("data:image/svg+xml,${'#fff '.repeat(5000)}")`;
    expect(findColorsInValue(hugeUri, 0)).toEqual([]);

    // 5. Huge declaration values do not bloat symbol previews or stored custom-property values
    const bigRuleDoc = openDoc('file:///big.css', `:root { --img: ${hugeUri}; } .hero { background-image: ${hugeUri}; }`);
    const heroSym = bigRuleDoc.info.symbols.find((s) => s.name === '.hero');
    expect((heroSym?.preview?.length ?? 0)).toBeLessThanOrEqual(200);
    const varSym = bigRuleDoc.info.symbols.find((s) => s.name === '--img');
    expect((varSym?.value?.length ?? 0)).toBeLessThanOrEqual(2051);

    // 6. Ignore-comment regex does not backtrack on long whitespace comments
    const wsComment = `/* opencss-ignore${' '.repeat(5000)}! */\n.a { unknown-x: 1; }`;
    const wsDoc = openDoc('file:///ws.css', wsComment);
    const t1 = performance.now();
    checkDoc(wsDoc.ast, wsDoc.src, wsDoc.comments, new Index());
    expect(performance.now() - t1).toBeLessThan(50);

    // 7. Huge paste payloads skip import scanning
    expect(computePasteImports('var(--x)'.repeat(20_000), bigRuleDoc, '/a.css', new Index(), () => '/b.css')).toEqual([]);

    // 8. Repeated unclosed `url(` stays O(N) in lexer (no quadratic rescanning)
    const t2 = performance.now();
    lex('url(a '.repeat(5000));
    expect(performance.now() - t2).toBeLessThan(100);

    // 9. Zero/negative rootFontSize falls back to 16px (never Infinity/NaN)
    const pxDoc = openDoc('file:///px.css', '.a { font-size: 32px; }');
    expect(convertPxRemEdits(pxDoc, 'px-to-rem', 0)[0]?.newText).toBe('2rem');
    expect(convertPxRemEdits(pxDoc, 'px-to-rem', -4)[0]?.newText).toBe('2rem');

    // 10. CodeAction titles stay short even on long declaration values
    const longValDoc = openDoc('file:///long.css', `.a { content: "${'x'.repeat(3000)}"; }`);
    const acts = codeActions(longValDoc, { start: 18, end: 18 }, []);
    for (const a of acts) expect(a.title.length).toBeLessThan(120);

    // 11. Formatter colon lookahead stays O(N) on thousands of colons in a single block
    const t3 = performance.now();
    formatCss(`.a { ${'a:b '.repeat(3000)} }`);
    expect(performance.now() - t3).toBeLessThan(200);
  });

  it('detects dead code and expanded lint issues without false warnings', () => {
    const css = `
:root { --w: 20px; }
@keyframes used-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes dead-spin { to { transform: rotate(360deg); } }
@medai (width >= 40rem) { .r { color: #12345; } }
.card:hovr {
  animation: typo-kf 300ms ease, used-fade 150ms linear;
  width: calc(var(--w)+10px);
  color: #ccc;
  background: #fff;
}
.noop-static {
  position: static;
  z-index: 10;
  top: 4px;
}
.noop-inline {
  display: inline;
  width: 100px;
  gap: 8px;
}
.noop-ellipsis {
  text-overflow: ellipsis;
}
.ok-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--missing-tok);
  border-color: var(--has-fallback, #000);
  outline-color: var(--sf-color-primary);
}
`;
    const doc = openDoc('file:///lint.css', css);
    const index = new Index();
    index.set(doc.info);

    // 1. Nested-paren calc-spacing detection + quick fix
    const comp = compileErrors(doc.ast, doc.src);
    expect(comp.some((e) => e.code === 'calc-spacing')).toBe(true);
    const calcOff = css.indexOf('calc(var(--w)+10px)') + 2;
    const calcFix = codeActions(doc, { start: calcOff, end: calcOff }, []).find((a) => a.title.includes('calc()'));
    expect(calcFix?.edits[0].newText).toBe('calc(var(--w) + 10px)');

    // 2. Semantic + dead-code diagnostics
    const probs = checkDoc(doc.ast, doc.src, doc.comments, index, {
      workspaceIndexed: true,
      isSymbolUsed: (_kind, name) => name === 'used-fade',
    });

    // Unused @keyframes (`dead-spin` flagged with unnecessary=true, `used-fade` not flagged) + quick fix
    const unused = probs.filter((p) => p.code === 'unused-symbol');
    expect(unused).toHaveLength(1);
    expect(unused[0].message).toContain('dead-spin');
    expect(unused[0].unnecessary).toBe(true);
    const rmUnused = codeActions(doc, { start: unused[0].start, end: unused[0].end }, probs).find((a) => a.title.includes('Remove unused @keyframes'));
    expect(rmUnused?.edits[0].newText).toBe('');

    // Unknown at-rule (`@medai` -> `@media`) + quick fix
    const badAt = probs.find((p) => p.code === 'unknown-at-rule');
    expect(badAt?.suggestion).toBe('@media');
    const atFix = codeActions(doc, { start: badAt!.start, end: badAt!.end }, probs).find((a) => a.title.includes('@media'));
    expect(atFix?.edits[0].newText).toBe('@media');

    // Unknown pseudo (`:hovr` -> `:hover`) + quick fix
    const badPseudo = probs.find((p) => p.code === 'unknown-pseudo');
    expect(badPseudo?.suggestion).toBe(':hover');
    const pseudoFix = codeActions(doc, { start: badPseudo!.start, end: badPseudo!.end }, probs).find((a) => a.title.includes(':hover'));
    expect(pseudoFix?.edits[0].newText).toBe(':hover');

    // Invalid hex color (`#12345`)
    expect(probs.some((p) => p.code === 'invalid-hex-color' && p.message.includes('#12345'))).toBe(true);

    // `animation:` shorthand catches `typo-kf` without flagging `used-fade` or keywords/durations
    const badKf = probs.filter((p) => p.code === 'unknown-keyframe');
    expect(badKf).toHaveLength(1);
    expect(badKf[0].message).toContain('typo-kf');

    // `low-contrast` catches `color: #ccc` + `background: #fff` shorthand
    expect(probs.some((p) => p.code === 'low-contrast')).toBe(true);

    // `ineffective-property` catches static z-index/top, inline width/gap, and ellipsis without overflow (not `.ok-ellipsis`) + quick fix
    const ineff = probs.filter((p) => p.code === 'ineffective-property');
    expect(ineff.length).toBe(5);
    const rmIneff = codeActions(doc, { start: ineff[0].start, end: ineff[0].end }, probs).find((a) => a.title.includes('Remove ineffective'));
    expect(rmIneff?.edits[0].newText).toBe('');

    // `unknown-custom-property` flags `--missing-tok`, skips `--has-fallback` and `--sf-color-primary`
    const unkVar = probs.filter((p) => p.code === 'unknown-custom-property');
    expect(unkVar).toHaveLength(1);
    expect(unkVar[0].message).toContain('--missing-tok');

    // `fixAllEdits` includes both `calc-spacing` and unnecessary `ineffective-property` fixes
    const allFixes = fixAllEdits(doc, probs);
    expect(allFixes.some((e) => e.newText === 'calc(var(--w) + 10px)')).toBe(true);
    expect(allFixes.some((e) => e.newText === '')).toBe(true);

    // Unused SCSS `%placeholder` detection (and no false positive inside `[href*="%af"]`)
    const scssPhDoc = openDoc(
      'file:///ph.scss',
      `@layer utils {\n  %dead-ph { color: red; }\n}\n%live-ph { color: blue; }\n.a { @extend %live-ph; }\na[href*="%af"] { color: green; }\n`,
      'scss',
    );
    const phProbs = checkDoc(scssPhDoc.ast, scssPhDoc.src, scssPhDoc.comments, new Index(), {
      workspaceIndexed: true,
      isSymbolUsed: (_kind, name) => name === '%live-ph',
    });
    const unusedPh = phProbs.filter((p) => p.code === 'unused-symbol');
    expect(unusedPh).toHaveLength(1);
    expect(unusedPh[0].message).toContain('%dead-ph');
    // Quick fix on nested %placeholder removes ONLY %dead-ph, NOT the enclosing @layer!
    const phActions = codeActions(scssPhDoc, { start: unusedPh[0].start, end: unusedPh[0].end }, phProbs);
    const rmPh = phActions.find((a) => a.title.includes('%dead-ph'));
    expect(rmPh).toBeDefined();
    expect(phActions.some((a) => a.title.includes('@layer'))).toBe(false);
    const afterPhFix =
      scssPhDoc.src.slice(0, rmPh!.edits[0].span.start) + rmPh!.edits[0].newText + scssPhDoc.src.slice(rmPh!.edits[0].span.end);
    expect(afterPhFix).toContain('@layer utils');
    expect(afterPhFix).not.toContain('%dead-ph');

    // Nested empty ruleset quick fix & fixAll remove ONLY the inner `.child {}`, preserving `.parent`
    const nestedEmptyDoc = openDoc('file:///nested.css', `.parent {\n  color: red;\n  .child {}\n}\n`);
    const nestedProbs = checkDoc(nestedEmptyDoc.ast, nestedEmptyDoc.src, nestedEmptyDoc.comments, new Index());
    const emptyProb = nestedProbs.find((p) => p.code === 'empty-ruleset');
    expect(emptyProb).toBeDefined();
    const rmEmpty = codeActions(nestedEmptyDoc, { start: emptyProb!.start, end: emptyProb!.end }, nestedProbs).find((a) => a.title.includes('Remove empty ruleset'));
    const afterEmpty =
      nestedEmptyDoc.src.slice(0, rmEmpty!.edits[0].span.start) + rmEmpty!.edits[0].newText + nestedEmptyDoc.src.slice(rmEmpty!.edits[0].span.end);
    expect(afterEmpty).toContain('.parent');
    expect(afterEmpty).toContain('color: red;');
    expect(afterEmpty).not.toContain('.child');

    // Single-line rule quick fix removes ONLY `z-index: 5;` without corrupting `.box { position: static; }`
    const singleLineDoc = openDoc('file:///oneline.css', '.box { position: static; z-index: 5; }');
    const singleProbs = checkDoc(singleLineDoc.ast, singleLineDoc.src, singleLineDoc.comments, new Index());
    const singleIneff = singleProbs.find((p) => p.code === 'ineffective-property');
    const rmSingle = codeActions(singleLineDoc, { start: singleIneff!.start, end: singleIneff!.end }, singleProbs).find((a) => a.title.includes('Remove ineffective'));
    const afterSingle =
      singleLineDoc.src.slice(0, rmSingle!.edits[0].span.start) + rmSingle!.edits[0].newText + singleLineDoc.src.slice(rmSingle!.edits[0].span.end);
    expect(afterSingle).toBe('.box { position: static; }');
  });

  it('detects empty wrapper at-rules, unused SCSS @use/$_var, container-name/shorthand, dead sibling overrides, expanded no-ops, CSS Modules, and opt-in global selectors', () => {
    // 1. Empty wrapper at-rules (not @layer ordering) + expanded ineffective-property + sibling rule dead overrides
    const cssDoc = openDoc(
      'file:///dead-suite.css',
      `@layer base, components;\n@media (min-width: 768px) {}\n@supports (display: grid) {}\n.card { padding: 8px; color: red; }\n.card { padding: 16px; }\n.imp { padding: 8px !important; }\n.imp { padding: 16px; }\n.prog { padding-bottom: 16px; }\n.prog { padding-bottom: env(safe-area-inset-bottom); }\n.va-bad { display: block; vertical-align: middle; }\n.va-ok { display: inline-flex; vertical-align: middle; }\n.fl-bad { position: absolute; float: left; }\n.fl-ok { display: flex; float: left; }\n.cnt { display: contents; margin: 12px; background: red; }\n.ell-vis { overflow: visible; text-overflow: ellipsis; resize: both; }\n.ell-2v-bad { overflow: visible hidden; text-overflow: ellipsis; }\n.ell-2v-ok { overflow: hidden visible; text-overflow: ellipsis; }\n.brd-none { border-style: none; border-width: 2px; border-color: red; }\n.ct-orphan { container-name: dead-box; }\n.ct-sh { container: dead-sh / inline-size; }\n.ct-live { container-name: live-box; }\n@container live-box (min-width: 400px) { .a { color: blue; } }\n`,
    );
    const probs = checkDoc(cssDoc.ast, cssDoc.src, cssDoc.comments, new Index(), {
      workspaceIndexed: true,
      isSymbolUsed: (_kind, name) => name === 'live-box',
    });

    const emptyAts = probs.filter((p) => p.code === 'empty-ruleset');
    expect(emptyAts).toHaveLength(2);
    const rmMedia = codeActions(cssDoc, { start: emptyAts[0].start, end: emptyAts[0].end }, probs).find((a) => a.title === 'Remove empty @media');
    expect(rmMedia).toBeDefined();

    // Dead sibling override flags `.card`'s earlier `padding: 8px` (NOT `.imp` where `!important` wins, and NOT `.prog` progressive `env()` fallback!)
    const sibDups = probs.filter((p) => p.code === 'duplicate-property' && p.unnecessary);
    expect(sibDups).toHaveLength(1);
    expect(sibDups[0].message).toContain('.card');

    // Expanded ineffective-property no-ops (vertical-align, float, contents, overflow:visible + ellipsis + resize, border-style:none)
    const ineffMsgs = probs.filter((p) => p.code === 'ineffective-property').map((p) => p.message);
    expect(ineffMsgs.some((m) => m.includes('vertical-align'))).toBe(true);
    expect(ineffMsgs.some((m) => m.includes('float') && m.includes('absolute'))).toBe(true);
    expect(ineffMsgs.filter((m) => m.includes('display: contents'))).toHaveLength(2);
    expect(ineffMsgs.filter((m) => m.includes('text-overflow: ellipsis'))).toHaveLength(2);
    expect(ineffMsgs.some((m) => m.includes('resize'))).toBe(true);
    expect(ineffMsgs.filter((m) => m.includes('border-style: none'))).toHaveLength(2);
    // Zero false positives on `.va-ok` and `.fl-ok`
    expect(ineffMsgs.filter((m) => m.includes('vertical-align'))).toHaveLength(1);
    expect(ineffMsgs.filter((m) => m.includes('float'))).toHaveLength(1);

    // Unused `container-name: dead-box` AND `container: dead-sh / inline-size` (not `live-box`)
    const unusedContainers = probs.filter((p) => p.code === 'unused-symbol');
    expect(unusedContainers).toHaveLength(2);
    expect(unusedContainers.some((u) => u.message.includes('dead-box'))).toBe(true);
    expect(unusedContainers.some((u) => u.message.includes('dead-sh'))).toBe(true);

    // 2. Unused SCSS `@use` (`sass:*` built-ins & explicit `as` aliases ONLY, never side-effect `@use './reset.scss';`!) + private `$_*` vars
    const scssDoc = openDoc(
      'file:///mod.scss',
      `@use 'sass:math';\n@use './colors.scss' as cols;\n@use './reset.scss';\n@use 'sass:color';\n@use './global-utils' as *;\n@use './theme' with ($x: 1);\n$_dead-priv: 12px;\n$_live-priv: 8px;\n/* math.div(1, 2) commented out */\n.btn {\n  padding: $_live-priv;\n  background: color.mix(red, blue, 50%);\n}\n`,
      'scss',
    );
    const scssProbs = checkDoc(scssDoc.ast, scssDoc.src, scssDoc.comments, new Index(), {
      workspaceIndexed: true,
      isSymbolUsed: (_kind, name) => name === '$_live-priv',
    });
    const scssUnused = scssProbs.filter((p) => p.code === 'unused-symbol').map((p) => p.message);
    expect(scssUnused.some((m) => m.includes("'math'"))).toBe(true);
    expect(scssUnused.some((m) => m.includes("'cols'"))).toBe(true);
    expect(scssUnused.some((m) => m.includes("'reset'"))).toBe(false);
    expect(scssUnused.some((m) => m.includes("'color'"))).toBe(false);
    expect(scssUnused.some((m) => m.includes('$_dead-priv'))).toBe(true);
    expect(scssUnused.some((m) => m.includes('$_live-priv'))).toBe(false);

    // 3. CSS Module dead classes (camelCase, element/chained selectors, and all 3 `:global` forms skipped)
    const modDoc = openDoc(
      'file:///Button.module.css',
      `.btn-primary { color: white; }\nbutton.dead-btn { color: gray; }\n.btn-primary.dead-chained { opacity: 0.5; }\n:global(.external-fn) { display: block; }\n:global .external-switch { display: block; }\n:global { .external-block { display: block; } }\n`,
    );
    const modProbs = checkDoc(modDoc.ast, modDoc.src, modDoc.comments, new Index(), {
      workspaceIndexed: true,
      isCssModule: true,
      isCodeWordUsed: (w) => w === 'btnPrimary',
      isWordInOtherStylesheets: () => false,
    });
    const deadMod = modProbs.filter((p) => p.code === 'unused-symbol');
    expect(deadMod).toHaveLength(2);
    expect(deadMod.some((d) => d.message.includes('.dead-btn'))).toBe(true);
    expect(deadMod.some((d) => d.message.includes('.dead-chained'))).toBe(true);
    const rmMod = codeActions(modDoc, { start: deadMod[0].start, end: deadMod[0].end }, modProbs).find((a) => a.title.includes('.dead-btn'));
    expect(rmMod).toBeDefined();

    // 4. Opt-in global `unused-selector` (Starfall `@template`/`@variant`/`@slot`/`@interface`, respecting `@default` & `@use`)
    const sfDoc = openDoc(
      'file:///ui.sf.css',
      `@interface dead-iface { @slot body; }\n@template base-tpl { color: red; }\n@template live-card {\n  @use base-tpl;\n  @default auto-on;\n  @variant auto-on { font-weight: 600; }\n  @variant compact { padding: 4px; }\n  @variant dead-var { opacity: 0.5; }\n}\n@template dead-card { padding: 8px; }\n`,
    );
    const sfIdx = new Index();
    sfIdx.set(sfDoc.info);
    const sfProbs = checkDoc(sfDoc.ast, sfDoc.src, sfDoc.comments, sfIdx, {
      workspaceIndexed: true,
      severityOverrides: { 'unused-selector': 'hint' },
      isSymbolUsed: (_kind, name) => countWordOccurrencesAtLeast(sfDoc.src, name, 2),
      isCodeWordUsed: (w) => w === 'live-card' || w === 'compact',
      isWordInOtherStylesheets: () => false,
    });
    expect(sfProbs.some((p) => p.code === 'unused-symbol' && p.message.includes('dead-iface'))).toBe(true);
    expect(sfProbs.some((p) => p.code === 'unused-selector' && p.message.includes('dead-card'))).toBe(true);
    expect(sfProbs.some((p) => p.code === 'unused-selector' && p.message.includes('dead-var'))).toBe(true);
    expect(sfProbs.some((p) => p.code === 'unused-selector' && p.message.includes('live-card'))).toBe(false);
    expect(sfProbs.some((p) => p.code === 'unused-selector' && p.message.includes('base-tpl'))).toBe(false);
    expect(sfProbs.some((p) => p.code === 'unused-selector' && p.message.includes('auto-on'))).toBe(false);

    // 5. Exact 53-bit `WordIndex.fileHas` + JS-triggered `@keyframes` guard
    const kfDoc = openDoc('file:///anim.css', '@keyframes js-spin { to { transform: rotate(360deg); } }\n@keyframes dead-spin { to { opacity: 0; } }\n');
    const kfProbs = checkDoc(kfDoc.ast, kfDoc.src, kfDoc.comments, new Index(), {
      workspaceIndexed: true,
      isSymbolUsed: () => false,
      isCodeWordUsed: (w) => w === 'js-spin',
    });
    expect(kfProbs.some((p) => p.code === 'unused-symbol' && p.message.includes('dead-spin'))).toBe(true);
    expect(kfProbs.some((p) => p.code === 'unused-symbol' && p.message.includes('js-spin'))).toBe(false);

    const wi = new WordIndex();
    wi.set('file:///a.css', '.alpha { color: red; }');
    wi.set('file:///b.css', '.beta { color: blue; }');
    expect(wi.fileHas('file:///a.css', 'alpha')).toBe(true);
    expect(wi.fileHas('file:///a.css', 'beta')).toBe(false);
    expect(wi.hasInOtherFile('alpha', 'file:///b.css')).toBe(true);
    expect(wi.hasInOtherFile('alpha', 'file:///a.css')).toBe(false);
  });

  it('defaults dead-CSS rules to Problems-pane severities, gates cross-stack checks on complete code index, and hardens low-contrast', () => {
    // VS Code's Problems pane hides `Hint` severity; dead-CSS rules must default to `warning` or `info`
    for (const code of ['empty-ruleset', 'ineffective-property', 'unused-symbol', 'unused-custom-property', 'unused-selector'] as const) {
      expect(['warning', 'info']).toContain(DEFAULT_SEVERITY[code]);
    }

    const deadDoc = openDoc(
      'file:///app.css',
      `:root {\n  --orphan-token: 12px;\n  --sf-btn-radius: 999px;\n  --vscode-editor-background: #000;\n}\n.orphan-cls { color: red; }\n#orphan-id { color: blue; }\n.used-cls { color: green; }\n.w-1\\/2 { width: 50%; }\n`,
    );
    const deadIdx = new Index();
    deadIdx.set(deadDoc.info);

    // Complete workspace code index -> surfaces unused selectors & custom properties at `info` (skipping --sf-*, --vscode-*, and escaped tokens)
    const completeProbs = checkDoc(deadDoc.ast, deadDoc.src, deadDoc.comments, deadIdx, {
      docUri: deadDoc.uri,
      workspaceIndexed: true,
      hasCompleteCodeIndex: true,
      isSymbolUsed: () => false,
      isCodeWordUsed: (w) => w === 'used-cls',
      isWordInOtherStylesheets: () => false,
    });
    expect(completeProbs.some((p) => p.code === 'unused-selector' && p.severity === 'info' && p.message.includes('.orphan-cls'))).toBe(true);
    expect(completeProbs.some((p) => p.code === 'unused-selector' && p.severity === 'info' && p.message.includes('#orphan-id'))).toBe(true);
    expect(completeProbs.some((p) => p.code === 'unused-selector' && p.message.includes('.used-cls'))).toBe(false);
    expect(completeProbs.some((p) => p.code === 'unused-selector' && p.message.includes('w-1'))).toBe(false);
    expect(completeProbs.some((p) => p.code === 'unused-custom-property' && p.severity === 'info' && p.message.includes('--orphan-token'))).toBe(true);
    expect(completeProbs.some((p) => p.code === 'unused-custom-property' && p.message.includes('--sf-btn-radius'))).toBe(false);
    expect(completeProbs.some((p) => p.code === 'unused-custom-property' && p.message.includes('--vscode-editor-background'))).toBe(false);

    // Pure CSS library / truncated code index (`hasCompleteCodeIndex: false`) -> stays silent on cross-stack selector/var/module checks
    const pureCssProbs = checkDoc(deadDoc.ast, deadDoc.src, deadDoc.comments, deadIdx, {
      docUri: deadDoc.uri,
      workspaceIndexed: true,
      hasCompleteCodeIndex: false,
      isCssModule: true,
      isSymbolUsed: () => false,
      isCodeWordUsed: () => false,
      isWordInOtherStylesheets: () => false,
    });
    expect(pureCssProbs.some((p) => p.code === 'unused-selector' || p.code === 'unused-custom-property' || p.code === 'unused-symbol')).toBe(false);

    // Contrast hardening: `@contrast-ignore`, `@contrast-role non-text`, non-static override invalidation, and `docUri` / `@theme dark` preference
    const contrastIndex = new Index();
    const otherTokens = openDoc('file:///old.sf.css', `@theme {\n  $color.fg: #777777;\n  $color.surface: #888888;\n}\n`, 'starfall');
    const curSf = openDoc(
      'file:///cur.sf.css',
      `@theme {\n  $color.fg: #111111;\n  $color.surface: #ffffff;\n}\n@theme dark {\n  $color.fg: #ffffff;\n  $color.surface: #111111;\n}\n@template ok-card {\n  color: $color.fg;\n  background-color: $color.surface;\n  @dark {\n    color: $color.fg;\n    background-color: $color.surface;\n  }\n}\n@template ignored-icon {\n  @contrast-ignore;\n  color: #777777;\n  background-color: #888888;\n}\n@template non-text-bar {\n  @contrast-role non-text;\n  color: #777777;\n  background-color: #888888;\n}\n@template overridden {\n  color: #777777;\n  color: currentColor;\n  background-color: #888888;\n}\n@template genuinely-bad {\n  color: #777777;\n  background-color: #888888;\n}\n`,
      'starfall',
    );
    contrastIndex.set(otherTokens.info);
    contrastIndex.set(curSf.info);
    const contrastProbs = checkDoc(curSf.ast, curSf.src, curSf.comments, contrastIndex, { docUri: curSf.uri }).filter((p) => p.code === 'low-contrast');
    expect(contrastProbs).toHaveLength(1);
    expect(curSf.src.slice(contrastProbs[0].start - 20, contrastProbs[0].end + 20)).toContain('#777777');
    expect(contrastProbs[0].start).toBeGreaterThan(curSf.src.indexOf('genuinely-bad'));
  });

  it('sorts CSS/SCSS/StarfallCSS properties and rules logically while preserving cascade invariants and comments', () => {
    // 1. Full stylesheet logical tiers: license header, @charset, @layer order, @import, :root, element LVHA,
    //    BEM component grouping + LVHA pseudos, IDs, @media mobile-first ascending + print last, @keyframes alphabetical
    const messyCss = [
      '/*! License Header */',
      '',
      '@keyframes zoom-in { to { transform: scale(1); } from { transform: scale(0.9); } }',
      '',
      '@media print { .card { color: black; } }',
      '@media (min-width: 1024px) { .card { padding: 24px; display: grid; } }',
      '@media (min-width: 640px) { .card { padding: 16px; display: flex; } }',
      '',
      '#app { margin: 0; display: block; }',
      '',
      '.card__body { color: gray; display: block; }',
      '/* Primary button */',
      '.btn:active { opacity: 0.8; }',
      '.btn:hover { opacity: 0.9; }',
      '.btn--primary { color: white; background: blue; }',
      '.btn { padding: 8px; display: inline-flex; }',
      '.card { z-index: 2; position: relative; }',
      '',
      'a:hover { text-decoration: underline; }',
      'a { color: blue; }',
      '',
      ':root { --space: 8px; --accent: blue; }',
      '@import "./reset.css";',
      '@layer reset, base, components;',
      '@charset "UTF-8";',
      '',
    ].join('\n');

    const doc = openDoc('file:///messy.css', messyCss);
    const edit = sortPropertiesAndRules(doc, 'concentric');
    expect(edit).toBeDefined();
    const sorted = edit!.newText;

    // Pinned license header stays at top, leading comment moves with `.btn:active`
    expect(sorted.startsWith('/*! License Header */')).toBe(true);
    expect(sorted.indexOf('/* Primary button */')).toBeLessThan(sorted.indexOf('.btn:active'));

    // Tier order: @charset -> @layer order -> @import -> :root -> a -> a:hover -> .btn -> .btn:hover -> .btn:active -> .btn--primary -> .card -> .card__body -> #app -> @media 640 -> @media 1024 -> @media print -> @keyframes
    const orderMarkers = [
      '@charset "UTF-8";',
      '@layer reset, base, components;',
      '@import "./reset.css";',
      ':root {',
      'a {',
      'a:hover {',
      '.btn {',
      '.btn:hover {',
      '.btn:active {',
      '.btn--primary {',
      '.card {',
      '.card__body {',
      '#app {',
      '@media (min-width: 640px)',
      '@media (min-width: 1024px)',
      '@media print',
      '@keyframes zoom-in',
    ];
    for (let i = 1; i < orderMarkers.length; i++) {
      const prevIdx = sorted.indexOf(orderMarkers[i - 1]);
      const curIdx = sorted.indexOf(orderMarkers[i]);
      expect(prevIdx, `Missing '${orderMarkers[i - 1]}'`).toBeGreaterThanOrEqual(0);
      expect(curIdx, `Missing '${orderMarkers[i]}'`).toBeGreaterThan(prevIdx);
    }

    // Properties inside rules AND inside @media are sorted concentrically (`position` before `z-index`, `display` before `padding`)
    expect(sorted.indexOf('position: relative;')).toBeLessThan(sorted.indexOf('z-index: 2;'));
    expect(sorted.indexOf('display: inline-flex;')).toBeLessThan(sorted.indexOf('padding: 8px;'));
    // Keyframe stops `to` / `from` keep their original order inside @keyframes
    expect(sorted.indexOf('to {')).toBeLessThan(sorted.indexOf('from {'));

    // Idempotent: running a second time produces no further edits
    const second = sortPropertiesAndRules(openDoc('file:///messy.css', sorted), 'concentric');
    expect(second).toBeUndefined();

    // 2. Duplicate selectors preserve original cascade order; #region barriers keep sections intact
    const dupAndRegion = [
      '/* #region Buttons */',
      '.z { color: red; }',
      '.a { color: blue; }',
      '/* #endregion */',
      '.dup { color: red; }',
      '.dup { color: green; }',
    ].join('\n');
    const dupRes = sortPropertiesAndRules(openDoc('file:///reg.css', dupAndRegion), 'concentric')!.newText;
    expect(dupRes.indexOf('.a {')).toBeLessThan(dupRes.indexOf('.z {'));
    expect(dupRes.indexOf('.z {')).toBeLessThan(dupRes.indexOf('/* #endregion */'));
    expect(dupRes.indexOf('color: red;')).toBeLessThan(dupRes.indexOf('color: green;'));

    // 3. StarfallCSS `.sf.css`: parent @template before extending child, and logical @slot -> @variant -> @state LVHA -> @md -> @dark
    const sfMessy = [
      '@template child-card extends base-card {',
      '  @dark { color: white; }',
      '  @md { padding: 24px; }',
      '  @state disabled { opacity: 0.5; }',
      '  @state hover { opacity: 0.9; }',
      '  @variant primary + lg { padding: 12px; }',
      '  @variant primary { color: blue; }',
      '  @slot header { font-weight: 700; display: flex; }',
      '}',
      '@template base-card {',
      '  padding: 8px;',
      '  display: block;',
      '}',
    ].join('\n');
    const sfSorted = sortPropertiesAndRules(openDoc('file:///ui.sf.css', sfMessy, 'starfall'), 'concentric')!.newText;
    expect(sfSorted.indexOf('@template base-card')).toBeLessThan(sfSorted.indexOf('@template child-card'));
    expect(sfSorted.indexOf('@slot header')).toBeLessThan(sfSorted.indexOf('@variant primary {'));
    expect(sfSorted.indexOf('@variant primary {')).toBeLessThan(sfSorted.indexOf('@variant primary + lg'));
    expect(sfSorted.indexOf('@variant primary + lg')).toBeLessThan(sfSorted.indexOf('@state hover'));
    expect(sfSorted.indexOf('@state hover')).toBeLessThan(sfSorted.indexOf('@state disabled'));
    expect(sfSorted.indexOf('@state disabled')).toBeLessThan(sfSorted.indexOf('@md'));
    expect(sfSorted.indexOf('@md')).toBeLessThan(sfSorted.indexOf('@dark'));
    expect(sfSorted.indexOf('display: block;')).toBeLessThan(sfSorted.indexOf('padding: 8px;'));

    // 4. Comment-preserving `sortAllProperties` across rules and at-rules, alphabetical shorthand safety (`all`, `gap`, `inset`, `place-items`),
    //    single-line `@media` preservation, and `:is()`/`:where()` component classification
    const propsWithComments = [
      '@template box {',
      '  /* keep color comment */',
      '  color: red;',
      '  display: flex;',
      '}',
      '.z { z-index: 2; }',
      '.a {',
      '  gap: 8px;',
      '  column-gap: 16px;',
      '  place-items: center;',
      '  align-items: start;',
      '  inset: 0;',
      '  bottom: 10px;',
      '  all: unset;',
      '  accent-color: blue;',
      '}',
    ].join('\n');
    const propsDoc = openDoc('file:///props.sf.css', propsWithComments, 'starfall');
    const propsOnly = sortAllProperties(propsDoc, 'alphabetical');
    expect(propsOnly).toHaveLength(1);
    const propsOut = propsOnly[0].newText;
    // Rule order unchanged (`.z` stays before `.a`), comment preserved, Starfall `@template` declarations sorted
    expect(propsOut.indexOf('.z {')).toBeLessThan(propsOut.indexOf('.a {'));
    expect(propsOut).toContain('/* keep color comment */');
    expect(propsOut.indexOf('color: red;')).toBeLessThan(propsOut.indexOf('display: flex;'));
    // Alphabetical cascade safety: `all` stays before `accent-color`, and shorthands stay before their longhands
    expect(propsOut.indexOf('all: unset;')).toBeLessThan(propsOut.indexOf('accent-color: blue;'));
    expect(propsOut.indexOf('gap: 8px;')).toBeLessThan(propsOut.indexOf('column-gap: 16px;'));
    expect(propsOut.indexOf('inset: 0;')).toBeLessThan(propsOut.indexOf('bottom: 10px;'));
    expect(propsOut.indexOf('place-items: center;')).toBeLessThan(propsOut.indexOf('align-items: start;'));

    // Single-line `@media` stays single-line, and `:is(.btn, .link)` / `:where(.card) .title` land in Component tier after elements (`p`)
    const singleAndIs = [
      ':is(.btn, .link) { color: blue; }',
      ':where(.card) .title { font-weight: 700; }',
      'p { margin: 0; }',
      '@media (min-width: 640px) { .b { color: red; } .a { color: blue; } }',
    ].join('\n');
    const singleSorted = sortPropertiesAndRules(openDoc('file:///single.css', singleAndIs), 'concentric')!.newText;
    expect(singleSorted.indexOf('p {')).toBeLessThan(singleSorted.indexOf(':is(.btn, .link)'));
    expect(singleSorted.indexOf(':is(.btn, .link)')).toBeLessThan(singleSorted.indexOf(':where(.card) .title'));
    expect(singleSorted).toContain('@media (min-width: 640px) { .a { color: blue; } .b { color: red; } }');

    // 5. Rule quick-fix sort uses exact `rule.bodySpan` even when a leading comment contains `{`, and handles large `:root` blocks in O(n)
    const braceInComment = '.box { /* { brace in comment */ color: red; display: flex; }';
    const braceDoc = openDoc('file:///brace.css', braceInComment);
    const braceAct = codeActions(braceDoc, { start: braceInComment.indexOf('color'), end: braceInComment.indexOf('color') }, [])
      .find((a) => a.title.startsWith('Sort properties in rule'));
    expect(braceAct).toBeDefined();
    const braceEdit = braceAct!.edits[0];
    const braceResult = `${braceInComment.slice(0, braceEdit.span.start)}${braceEdit.newText}${braceInComment.slice(braceEdit.span.end)}`;
    expect(braceResult).toBe('.box { display: flex; /* { brace in comment */ color: red; }');

    const bigRoot = `:root {\n${Array.from({ length: 1200 }, (_, i) => `  --tok-${String(1200 - i).padStart(4, '0')}: ${i}px;`).join('\n')}\n}\n`;
    const bigSorted = sortPropertiesAndRules(openDoc('file:///big.css', bigRoot), 'concentric')!.newText;
    expect(bigSorted.indexOf('--tok-0001:')).toBeLessThan(bigSorted.indexOf('--tok-1200:'));
  });
});
