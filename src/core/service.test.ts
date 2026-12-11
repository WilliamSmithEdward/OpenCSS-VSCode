import { describe, expect, it } from 'vitest';
import { Index } from './index';
import { computePasteImports } from './paste';
import { openDoc, Service } from './service';

describe('Service language intelligence', () => {
  const tokensCss = `
:root {
  --brand-primary: oklch(0.55 0.22 262);
  --space-md: 1.5rem;
}
@keyframes fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
`;
  const appCss = `
.card {
  color: #111827;
  background-color: #ffffff;
  padding: var(--space-md);
  font-size: 1.25rem;
  animation-name: fade-in;
  &:hover {
    color: var(--brand-primary);
  }
}
`;

  function setup() {
    const index = new Index();
    const tDoc = openDoc('file:///tokens.css', tokensCss);
    const aDoc = openDoc('file:///app.css', appCss);
    index.set(tDoc.info);
    index.set(aDoc.info);
    return { index, service: new Service(index), tDoc, aDoc };
  }

  it('provides hover with specificity, color conversions + WCAG contrast, rem->px, and var() values', () => {
    const { service, aDoc } = setup();

    // Nested selector specificity hover
    const hoverSel = service.hover(aDoc, appCss.indexOf('&:hover') + 2);
    expect(hoverSel?.markdown).toContain('.card:hover');
    expect(hoverSel?.markdown).toContain('(0, 2, 0)');

    // Color hover with WCAG contrast against background-color (compact lines matching color picker width)
    const colorHover = service.hover(aDoc, appCss.indexOf('#111827') + 2);
    expect(colorHover?.markdown).toContain('OKLCH');
    expect(colorHover?.markdown).toContain('WCAG 2.1 Contrast');
    expect(colorHover?.markdown).toContain('AAA');
    expect(colorHover?.markdown).toContain('\n\n**WCAG 2.1 Contrast:**');
    for (const line of (colorHover?.markdown ?? '').split('\n')) {
      const visible = line.replace(/[*`]/g, '').trim();
      expect(visible.length).toBeLessThanOrEqual(36);
    }

    // rem -> px hover
    const remHover = service.hover(aDoc, appCss.indexOf('1.25rem') + 2, { rootFontSize: 16 });
    expect(remHover?.markdown).toContain('20px');

    // Custom property var(--brand-primary) hover
    const varHover = service.hover(aDoc, appCss.indexOf('--brand-primary') + 3);
    expect(varHover?.markdown).toContain('oklch(0.55 0.22 262)');
  });

  it('resolves cross-file definitions, references, and renames for custom properties and keyframes', () => {
    const { service, tDoc, aDoc } = setup();

    const defs = service.definition(aDoc, appCss.indexOf('--brand-primary') + 2);
    expect(defs).toHaveLength(1);
    expect(defs[0].uri).toBe('file:///tokens.css');

    const kfDefs = service.definition(aDoc, appCss.indexOf('fade-in') + 2);
    expect(kfDefs).toHaveLength(1);
    expect(kfDefs[0].uri).toBe('file:///tokens.css');

    const refs = service.references(aDoc, appCss.indexOf('--brand-primary') + 2, () => [tDoc, aDoc]);
    expect(refs).toHaveLength(2);

    const renameEdits = service.rename(aDoc, appCss.indexOf('--brand-primary') + 2, 'accent-primary', () => [tDoc, aDoc]);
    expect(renameEdits.get('file:///tokens.css')?.[0].newText).toBe('--accent-primary');
    expect(renameEdits.get('file:///app.css')?.[0].newText).toBe('--accent-primary');
  });

  it('provides completions, signature help, inlay hints, document colors, and workspace symbols', () => {
    const { service, aDoc } = setup();

    // var(-- completion
    const varDoc = openDoc('file:///v.css', '.x { color: var(-- }');
    const comps = service.complete(varDoc, varDoc.src.indexOf('--') + 2);
    expect(comps.some((c) => c.label === '--brand-primary' && c.kind === 'color')).toBe(true);

    // Signature help inside clamp()
    const clampDoc = openDoc('file:///c.css', '.x { font-size: clamp(1rem, 2vw, 2rem); }');
    const sig = service.signatureHelp(clampDoc, clampDoc.src.indexOf('2vw') + 1);
    expect(sig?.label).toContain('clamp(');
    expect(sig?.activeParameter).toBe(1);

    // Inlay hints for var() and rem
    const hints = service.inlayHints(aDoc, { start: 0, end: aDoc.src.length }, { customPropertyValues: true, pxEquivalent: true, rootFontSize: 16 });
    expect(hints.some((h) => h.label.includes('1.5rem'))).toBe(true);
    expect(hints.some((h) => h.label.includes('20px'))).toBe(true);

    // Document colors include both literal hex colors and resolved var(--brand-primary)
    const colors = service.documentColors(aDoc);
    expect(colors.length).toBeGreaterThanOrEqual(3);
    expect(colors.some((c) => c.isVarRef)).toBe(true);

    // Fuzzy workspace symbols
    const ws = service.workspaceSymbols('brpr');
    expect(ws.some((s) => s.name === '--brand-primary')).toBe(true);

    // Bare `--` inside declaration value auto-wraps in `var(--...)`
    const bareDoc = openDoc('file:///bare.css', '.x { color: --brand }');
    const bareComps = service.complete(bareDoc, bareDoc.src.indexOf('--brand') + 7);
    const brandItem = bareComps.find((c) => c.label === '--brand-primary');
    expect(brandItem?.insertText).toBe('var(--brand-primary)');

    // Chained custom property resolution + WCAG contrast on var() pairs
    const chainIndex = new Index();
    const chainDoc = openDoc('file:///chain.css', ':root { --fg-base: #111827; --fg: var(--fg-base); --bg: #ffffff; }\n.x { color: var(--fg); background-color: var(--bg); }');
    chainIndex.set(chainDoc.info);
    const chainSvc = new Service(chainIndex);
    const chainHover = chainSvc.hover(chainDoc, chainDoc.src.indexOf('var(--fg)') + 5);
    expect(chainHover?.markdown).toContain('--fg-base');
    expect(chainHover?.markdown).toContain('#111827');
    expect(chainHover?.markdown).toContain('WCAG 2.1 Contrast');
    expect(chainHover?.markdown).toContain('AAA');

    // SCSS module call `math.div(...)` is not misidentified as class `.div`
    const scssDoc = openDoc('file:///m.scss', '.div { width: math.div(10px, 2); }', 'scss');
    expect(service.targetAt(scssDoc, scssDoc.src.indexOf('math.div') + 6)).toBeUndefined();

    // Media feature completion inside `@media (...)`
    const mediaDoc = openDoc('file:///mq.css', '@media (prefers-) { .a { color: red; } }');
    const mqComps = service.complete(mediaDoc, mediaDoc.src.indexOf('prefers-') + 8);
    expect(mqComps.some((c) => c.label === 'prefers-color-scheme')).toBe(true);

    // Fallback-aware hover on undefined var(--missing, #264de4)
    const fbDoc = openDoc('file:///fb.css', '.a { color: var(--missing, #264de4); }');
    const fbHover = service.hover(fbDoc, fbDoc.src.indexOf('--missing') + 3);
    expect(fbHover?.markdown).toContain('#264de4');
    expect(fbHover?.markdown).toContain('Fallback Color');

    // @keyframes hover on animation-name
    const kfHover = service.hover(aDoc, appCss.indexOf('fade-in') + 2);
    expect(kfHover?.markdown).toContain('@keyframes fade-in');

    // Relative @import path completion
    const impDoc = openDoc('file:///main.css', "@import './tok");
    const impComps = service.complete(impDoc, impDoc.src.length);
    expect(impComps.some((c) => c.label === './tokens.css')).toBe(true);

    // Pseudo-class hover documentation inside selector hover
    const pseudoDoc = openDoc('file:///p.css', '.card:where(.a) { color: red; }');
    const pHover = service.hover(pseudoDoc, pseudoDoc.src.indexOf('where') + 2);
    expect(pHover?.markdown).toContain(':where()');
    expect(pHover?.markdown).toContain('zero specificity');

    // Live color-mix() with var(--brand-primary) produces a color swatch
    const cmDoc = openDoc('file:///cm.css', '.x { background: color-mix(in oklch, var(--brand-primary) 80%, #ffffff); }');
    const cmColors = service.documentColors(cmDoc);
    expect(cmColors.some((c) => c.isVarRef && c.span.end - c.span.start > 20)).toBe(true);

    // Paste with @import computes missing stylesheet import
    const pasteImports = computePasteImports(
      'color: var(--brand-primary);',
      aDoc,
      '/repo/styles/app.css',
      service.index,
      (u) => (u === 'file:///tokens.css' ? '/repo/styles/tokens.css' : undefined),
    );
    expect(pasteImports).toEqual(["@import './tokens.css';"]);
  });
});
