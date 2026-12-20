import { describe, expect, it } from 'vitest';
import { checkDoc } from './checks';
import { formatCss } from './format';
import { Index } from './index';
import { dialectForPath } from './lexer';
import { markupContextAt } from './markup';
import { documentLinks } from './ranges';
import { openDoc, Service } from './service';
import { explainDataSfToken, findAllDataSfContrastIssues, findDataSfContrastIssue, parseDataSfTokens } from './starfall';
import { parseStarfallCheckOutput } from './tools';

const SAMPLE_SF = `// StarfallCSS sample template
@import "starfall:ui";

@theme {
  $color.primary: #10b981;
  $color.accent: #38bdf8;
  $radius.xl: 1.25rem;
}

@macro soft-ring(hue: $color.primary) {
  box-shadow: 0 0 0 2px ($hue | alpha(40%));
}

@template panel(pad: 6) {
  @block layout {
    @apply col gap:4;
    padding: $space(pad);
  }
  @slot header {
    @apply hstack between pb:3 border-b;
  }
  @variant compact {
    padding: $space.3;
  }
  @variant tone {
    subtle {
      background: $color.surface-2;
    }
  }
  @state open {
    border-color: $color.accent | alpha(50%);
  }
  @state hover {
    @include soft-ring($color.primary);
  }
}

@template glass-panel extends panel {
  @block surface {
    @parent;
    background: $color.primary | alpha(72%);
  }
}
`;

describe('StarfallCSS integration', () => {
  it('detects .sf.css and .sf dialects and extracts templates, macros, slots, variants, and tokens with zero false warnings', () => {
    expect(dialectForPath('/app/styles.sf.css')).toBe('starfall');
    expect(dialectForPath('/app/design.sf')).toBe('starfall');

    const doc = openDoc('file:///app/styles.sf.css', SAMPLE_SF);
    expect(doc.dialect).toBe('starfall');
    expect(doc.errors).toEqual([]);

    const index = new Index();
    index.set(doc.info);

    expect(index.find('sf-template', 'panel')).toHaveLength(1);
    expect(index.find('sf-template', 'glass-panel')[0]?.syntax).toBe('panel');
    expect(index.find('sf-macro', 'soft-ring')).toHaveLength(1);
    expect(index.find('sf-slot', 'header')[0]?.context).toBe('panel');
    expect(index.find('sf-variant', 'compact')[0]?.context).toBe('panel');
    expect(index.find('sf-variant', 'subtle')[0]?.context).toBe('panel (tone)');
    expect(index.find('scss-var', '$color.primary')[0]?.value).toBe('#10b981');

    // No broken document link for built-in `@import "starfall:ui";`
    expect(documentLinks(doc.ast, doc.src)).toEqual([]);

    // Zero false warnings on valid StarfallCSS
    const problems = checkDoc(doc.ast, doc.src, doc.comments, index);
    expect(problems.filter((p) => p.code === 'unknown-property' || p.code === 'empty-ruleset')).toEqual([]);
  });

  it('provides .sf.css hover, completion, definition, and live $color.* swatches', () => {
    const doc = openDoc('file:///app/styles.sf.css', SAMPLE_SF);
    const index = new Index();
    index.set(doc.info);
    const service = new Service(index);

    // Hover on `@state open` shows compiled CSS selector
    const stateHover = service.hover(doc, SAMPLE_SF.indexOf('@state open') + 8);
    expect(stateHover?.markdown).toContain(':popover-open');

    // Hover on `| alpha(50%)` shows OKLab color-mix explanation
    const pipeHover = service.hover(doc, SAMPLE_SF.indexOf('alpha(50%)') + 2);
    expect(pipeHover?.markdown).toContain('color-mix(in oklab');

    // Hover on `$color.primary` shows resolved color + Hex/OKLCH
    const tokHover = service.hover(doc, SAMPLE_SF.indexOf('$color.primary | alpha') + 3);
    expect(tokHover?.markdown).toContain('#10b981');
    expect(tokHover?.markdown).toContain('OKLCH');

    // Hover on `extends panel` shows panel variants & slots
    const extHover = service.hover(doc, SAMPLE_SF.indexOf('extends panel') + 9);
    expect(extHover?.markdown).toContain('compact');
    expect(extHover?.markdown).toContain('@header');

    // Go to Definition from `extends panel` jumps to `@template panel`
    const defs = service.definition(doc, SAMPLE_SF.indexOf('extends panel') + 9);
    expect(defs).toHaveLength(1);
    expect(defs[0].span.start).toBe(SAMPLE_SF.indexOf('@template panel') + '@template '.length);

    // Live color swatches for `$color.primary` / `$color.accent` usages
    const colors = service.documentColors(doc);
    expect(colors.some((c) => c.isVarRef)).toBe(true);

    // Completions after `| `, `@state `, and `extends `
    const pipeDoc = openDoc('file:///app/a.sf.css', '@template x { color: $color.primary | }');
    expect(service.complete(pipeDoc, pipeDoc.src.indexOf('| ') + 2).some((c) => c.label === 'alpha')).toBe(true);

    const extDoc = openDoc('file:///app/b.sf.css', '@template child extends ');
    const extItems = service.complete(extDoc, extDoc.src.length);
    expect(extItems.some((c) => c.label === 'panel')).toBe(true);
    expect(extItems.some((c) => c.label === 'ui-card')).toBe(true);
  });

  it('parses data-sf and sf() markup, explains @layer tiers, detects WCAG contrast issue, and parses starfall check CLI', () => {
    const doc = openDoc('file:///app/styles.sf.css', SAMPLE_SF);
    const index = new Index();
    index.set(doc.info);

    const html = `<button data-sf="glass-panel compact | @md:(w:auto px:8) | hover:(lift ring:accent) | $tint:#10b981 | !pad:0">Go</button>`;
    const ctx = markupContextAt(html, html.indexOf('glass-panel') + 3);
    expect(ctx?.kind).toBe('starfall');
    expect(ctx?.token).toBe('glass-panel');

    const tokens = parseDataSfTokens(ctx!.attrValue!, 0);
    expect(tokens.map((t) => t.base)).toEqual(['glass-panel', 'compact', 'w:auto', 'px:8', 'lift', 'ring:accent', '$tint:#10b981', 'pad:0']);

    const explained = tokens.map((t) => explainDataSfToken(t, index));
    expect(explained[0].layer).toBe('sf.templates');
    expect(explained[1].layer).toBe('sf.variants');
    expect(explained[2].layer).toBe('sf.states'); // inside @md:(...)
    expect(explained[6].layer).toBe('sf.tokens'); // $tint:#10b981
    expect(explained[7].layer).toBe('sf.overrides'); // !pad:0

    // `sf('...')` helper detection
    const tsx = `const cls = sf('ui-btn primary | pad:4');`;
    const sfCtx = markupContextAt(tsx, tsx.indexOf('ui-btn') + 2);
    expect(sfCtx?.kind).toBe('starfall');
    expect(sfCtx?.token).toBe('ui-btn');

    // WCAG 2.1 AA contrast issue detection (`bg:primary` + `text:white`)
    const badAttr = 'ui-btn | bg:primary text:white px:4';
    const issue = findDataSfContrastIssue(badAttr, 100);
    expect(issue).toBeDefined();
    expect(badAttr.slice(issue!.bgSpan.start - 100, issue!.bgSpan.end - 100)).toBe('bg:primary');
    expect(badAttr.slice(issue!.textSpan.start - 100, issue!.textSpan.end - 100)).toBe('text:white');

    // CLI output parser
    const cliOut = '[src/App.tsx:42] Unknown token "padd:4". Did you mean "pad:4"?\n[template] ok';
    const diags = parseStarfallCheckOutput(cliOut);
    expect(diags).toHaveLength(1);
    expect(diags[0].file).toBe('src/App.tsx');
    expect(diags[0].line).toBe(42);
    expect(diags[0].message).toContain('Did you mean "pad:4"?');
  });

  it('supports bare @vars, compound @variant, parent @block & @default completions, file-wide data-sf diagnostics, and .sf.css formatting', () => {
    const sfSrc = `@template card {
  @vars {
    $tint: $color.primary;
    $mx;
  }
  @block layout { @apply col gap:4; }
  @block surface { background: $color.surface; }
  @variant outline + compact { border: 1px solid $color.primary; }
}
`;
    const baseDoc = openDoc('file:///app/card.sf.css', sfSrc);
    expect(baseDoc.errors).toEqual([]);
    const index = new Index();
    index.set(baseDoc.info);
    const service = new Service(index);

    // Bare `$mx;` and `$tint` both indexed cleanly
    expect(index.find('scss-var', '$mx')).toHaveLength(1);
    expect(index.find('scss-var', '$tint')).toHaveLength(1);
    // Compound `@variant outline + compact` indexes both `outline` and `compact`
    expect(index.find('sf-variant', 'outline')).toHaveLength(1);
    expect(index.find('sf-variant', 'compact')).toHaveLength(1);

    // `@block ` completion inside `@template child extends card` suggests parent blocks
    const childDoc = openDoc('file:///app/child.sf.css', '@template child extends card {\n  @block \n}');
    const blockItems = service.complete(childDoc, childDoc.src.indexOf('@block ') + 7);
    expect(blockItems.some((c) => c.label === 'layout')).toBe(true);
    expect(blockItems.some((c) => c.label === 'surface')).toBe(true);

    // `@default ` completion inside `@template card` suggests its variants
    const defDoc = openDoc('file:///app/def.sf.css', '@template card {\n  @default \n}');
    const defItems = service.complete(defDoc, defDoc.src.indexOf('@default ') + 9);
    expect(defItems.some((c) => c.label === 'outline')).toBe(true);
    expect(defItems.some((c) => c.label === 'compact')).toBe(true);

    // File-wide `data-sf` WCAG contrast diagnostic scanner
    const markup = `<button data-sf="ui-btn | bg:primary text:white">Bad</button>\n<button data-sf="ui-btn | bg:brand text:on-brand">Good</button>`;
    expect(findAllDataSfContrastIssues(markup)).toHaveLength(1);

    // Token-verified formatter formats `.sf.css` cleanly without refusal
    const formatted = formatCss(SAMPLE_SF, 'starfall');
    expect(formatted).toBeDefined();
    expect(formatted).toContain('@template glass-panel extends panel');
    expect(formatted).toContain('$color.primary | alpha(72%)');
  });
});
