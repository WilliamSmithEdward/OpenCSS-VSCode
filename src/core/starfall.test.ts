import { describe, expect, it } from 'vitest';
import { checkDoc } from './checks';
import { formatCss } from './format';
import { Index } from './index';
import { dialectForPath } from './lexer';
import { markupContextAt } from './markup';
import { documentLinks } from './ranges';
import { openDoc, Service } from './service';
import { explainDataSfToken, findAllDataSfContrastIssues, findDataSfContrastIssue, parseDataSfTokens, splitDataSfModifierPrefix } from './starfall';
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

  it('supports StarfallCSS v1.1.0-v1.2.1 features: @raw, @starting, @layer sf.*, @slot @name, pressed, arbitrary escape hatches, middle flex, and JSON CLI diagnostics', () => {
    const v12Src = `@layer sf.reset {
  [data-sf*="grid"] > * { min-width: 0; }
}
@raw(utilities) {
  .chart-tooltip { padding: $space.2; }
}
@template toggle-btn {
  @slot @label { @apply middle text:sm select:none; }
  @starting { opacity: 0; }
  @state pressed { background: $color.brand; }
}
`;
    const doc = openDoc('file:///app/v12.sf.css', v12Src);
    expect(doc.errors).toEqual([]);
    const index = new Index();
    index.set(doc.info);
    const service = new Service(index);

    // `@slot @label` indexes normalized slot name `label`
    expect(index.find('sf-slot', 'label')[0]?.context).toBe('toggle-btn');

    // `@state pressed`, `@raw`, and `@starting` hovers
    const pressedHover = service.hover(doc, v12Src.indexOf('@state pressed') + 8);
    expect(pressedHover?.markdown).toContain('aria-pressed="true"');
    const rawHover = service.hover(doc, v12Src.indexOf('@raw') + 2);
    expect(rawHover?.markdown).toContain('@layer sf.<tier>');
    const startingHover = service.hover(doc, v12Src.indexOf('@starting') + 3);
    expect(startingHover?.markdown).toContain('@starting-style');

    // `@layer ` and `@raw(` completions
    const layerDoc = openDoc('file:///app/l.sf.css', '@layer ');
    expect(service.complete(layerDoc, layerDoc.src.length).some((c) => c.label === 'sf.reset')).toBe(true);
    const rawDoc = openDoc('file:///app/r.sf.css', '@raw(');
    expect(service.complete(rawDoc, rawDoc.src.length).some((c) => c.label === 'utilities')).toBe(true);

    // `pressed:` modifier, `middle` flex centering, and Rung 4 escape hatches (`\_`, `_`, `$token`)
    const tokens = parseDataSfTokens('toggle-btn @label middle pressed:bg:brand w:[calc(100%_-_2rem)] [font-family:var(--brand\\_display)] [border-color:$color.primary]', 0);
    const explained = tokens.map((t) => explainDataSfToken(t, index));
    expect(explained[1].layer).toBe('sf.slots');
    expect(explained[1].detail).toContain('toggle-btn');
    expect(explained[2].detail).toContain('display: flex; align-items: center; justify-content: center;');
    expect(explained[3].layer).toBe('sf.states');
    expect(explained[4].detail).toContain('calc(100% - 2rem)');
    expect(explained[5].detail).toContain('font-family:var(--brand_display);');
    expect(explained[6].detail).toContain('border-color:var(--sf-color-primary);');

    // Structured `starfall check --json` output (v1.1.0+ / v1.2.0 diagnostics + conflicts)
    const jsonOut = JSON.stringify({
      ok: false,
      diagnostics: [
        { level: 'error', code: 'SF_VARIANT_MASKS_STATE', file: 'src/app.sf.css', line: 18, message: 'Variant masks pressed state.' },
        { level: 'warning', code: 'SF_TEMPLATE_CONTRAST', file: 'src/app.sf.css', line: 34, message: 'Contrast 3.1:1 < 4.5:1.' },
      ],
      conflicts: [
        { file: 'src/App.tsx', line: 9, property: 'padding', scope: 'base', tokens: ['pad:4', 'pad:6'], winner: 'pad:6' },
      ],
    });
    const parsed = parseStarfallCheckOutput(jsonOut);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ file: 'src/app.sf.css', line: 18, severity: 'error', rule: 'SF_VARIANT_MASKS_STATE' });
    expect(parsed[1]).toMatchObject({ file: 'src/app.sf.css', line: 34, severity: 'warning', rule: 'SF_TEMPLATE_CONTRAST' });
    expect(parsed[2]).toMatchObject({ file: 'src/App.tsx', line: 9, severity: 'warning', rule: 'SF_CONFLICT' });
    expect(parsed[2].message).toContain('pad:4, pad:6 (winner: pad:6)');
  });

  it('supports StarfallCSS v1.5.0-v1.7.0: @interface, @abstract template, implements, @contains, @slot required, logical/anchor/scroll utilities, @rtl/@forced-colors/@cq/@lang, and sfSlot()', () => {
    const v17Src = `@theme bridge {
  color { primary: #10b981; }
}
@interface focus-panel {
  @block surface;
  @slot required header;
  @require focus-visible;
}
@abstract template base-pane implements focus-panel {
  @contrast-bg $color.surface;
  @contains required item-row;
  @abstract @block surface;
  @slot required header { @apply ps:4 pe:4 border-s; }
  @rtl { padding-inline-start: $space.6; }
  @forced-colors { border-color: $sys.button-border; }
  @cq(sidebar < 420px) { @apply col; }
  @lang(ur) { line-height: 1.8; }
}
@template inspector-pane extends base-pane implements focus-panel {
  @block surface { background: $color.surface; }
}
`;
    const doc = openDoc('file:///app/v17.sf.css', v17Src);
    expect(doc.errors).toEqual([]);
    const index = new Index();
    index.set(doc.info);
    const service = new Service(index);

    // Zero false warnings on nested @theme group, @interface, @abstract, @require, @contrast-bg, @contains, @rtl, @forced-colors, @cq, @lang
    const problems = checkDoc(doc.ast, doc.src, doc.comments, index);
    expect(problems.filter((p) => p.code === 'unknown-property')).toEqual([]);

    // Indexed symbols: @interface, @abstract template, concrete template, required @slot
    expect(index.find('sf-interface', 'focus-panel')).toHaveLength(1);
    expect(index.find('sf-template', 'base-pane')[0]?.value).toBe('abstract; implements focus-panel');
    expect(index.find('sf-template', 'inspector-pane')[0]?.syntax).toBe('base-pane');
    expect(index.find('sf-slot', 'header').length).toBeGreaterThanOrEqual(2);

    // Go to Definition & hover from `implements focus-panel`
    const implOff = v17Src.indexOf('implements focus-panel') + 'implements '.length + 2;
    const ifaceDefs = service.definition(doc, implOff);
    expect(ifaceDefs).toHaveLength(1);
    expect(ifaceDefs[0].span.start).toBe(v17Src.indexOf('@interface focus-panel') + '@interface '.length);
    const ifaceHover = service.hover(doc, implOff);
    expect(ifaceHover?.markdown).toContain('@interface focus-panel');
    expect(ifaceHover?.markdown).toContain('compile-time template contract');

    // Completions for `implements `, `@theme `, and `@contains required `
    const implDoc = openDoc('file:///app/i.sf.css', '@template box implements ');
    expect(service.complete(implDoc, implDoc.src.length).some((c) => c.label === 'focus-panel')).toBe(true);
    const themeDoc = openDoc('file:///app/t.sf.css', '@theme ');
    expect(service.complete(themeDoc, themeDoc.src.length).some((c) => c.label === 'bridge')).toBe(true);
    const containsDoc = openDoc('file:///app/c.sf.css', '@template list { @contains required }');
    expect(service.complete(containsDoc, containsDoc.src.indexOf('required ') + 9).some((c) => c.label === 'inspector-pane')).toBe(true);

    // `sfSlot('@header | ps:4')` markup context detection
    const tsx = `const slot = sfSlot('@header | rtl:ps:4 @forced-colors:border @sidebar/sm:col z:modal anchor-name:menu scroll-timeline:page/y allow-discrete');`;
    const slotCtx = markupContextAt(tsx, tsx.indexOf('@header') + 2);
    expect(slotCtx?.kind).toBe('starfall');
    expect(slotCtx?.token).toBe('@header');

    const tokens = parseDataSfTokens(slotCtx!.attrValue!, 0);
    const explained = tokens.map((t) => explainDataSfToken(t, index));
    expect(explained[0]).toMatchObject({ layer: 'sf.slots' });
    expect(explained[1]).toMatchObject({ layer: 'sf.states' }); // rtl:ps:4
    expect(explained[2]).toMatchObject({ layer: 'sf.states' }); // @forced-colors:border
    expect(explained[3]).toMatchObject({ layer: 'sf.states' }); // @sidebar/sm:col
    expect(explained[4].detail).toContain('--sf-z-modal');
    expect(explained[5].detail).toContain('anchor-name: --menu;');
    expect(explained[6].detail).toContain('scroll-timeline: --page y;');
    expect(explained[7].detail).toContain('transition-behavior: allow-discrete;');

    // Structured CLI output preserves 1-based column metadata
    const colOut = JSON.stringify({
      diagnostics: [{ level: 'warning', code: 'SF_NO_RAW_Z_INDEX', file: 'src/app.sf.css', line: 12, column: 5, message: 'Use $z.* token.' }],
    });
    expect(parseStarfallCheckOutput(colOut)[0]).toMatchObject({ file: 'src/app.sf.css', line: 12, column: 5, rule: 'SF_NO_RAW_Z_INDEX' });
  });

  it('supports StarfallCSS v1.8.1-v1.8.3: @contrast-ignore, @contrast-role, $color.focus, nested @slot in @cq/@md, data-sf-slot, and generic sf.template/sfTemplate/sf.slot calls', () => {
    const v18Src = `@interface scroll-pane {
  @require min-height: 0 on @slot;
}
@template deck implements scroll-pane {
  @block surface {
    @contrast-ignore;
    @contrast-role non-text;
    outline-color: $color.focus;
  }
  @cq(deck >= 480px) {
    @slot header { @apply hstack between; }
  }
  @md {
    @slot footer { @apply pad:4; }
  }
}
`;
    const doc = openDoc('file:///app/v18.sf.css', v18Src);
    expect(doc.errors).toEqual([]);
    const index = new Index();
    index.set(doc.info);
    const service = new Service(index);

    // Zero false warnings on @contrast-ignore / @contrast-role / generalized @require / nested @slot
    const problems = checkDoc(doc.ast, doc.src, doc.comments, index);
    expect(problems.filter((p) => p.code === 'unknown-property')).toEqual([]);

    // Nested @slot inside @cq(...) and @md indexed under owning @template
    expect(index.find('sf-slot', 'header')[0]?.context).toBe('deck');
    expect(index.find('sf-slot', 'footer')[0]?.context).toBe('deck');

    // Hovers on @contrast-ignore and @contrast-role
    expect(service.hover(doc, v18Src.indexOf('@contrast-ignore') + 3)?.markdown).toContain('SF_TEMPLATE_CONTRAST');
    expect(service.hover(doc, v18Src.indexOf('@contrast-role') + 3)?.markdown).toContain('non-text');

    // Completion for `$color.focus`
    const tokDoc = openDoc('file:///app/tok.sf.css', '@template x { outline-color: $color. }');
    expect(service.complete(tokDoc, tokDoc.src.indexOf('$color.') + 7).some((c) => c.label === '$color.focus')).toBe(true);

    // `data-sf-slot` attribute and generic `sf.template<...>()`, `sfTemplate()`, `sf.slot()` calls
    const html = `<header data-sf-slot="@header | pad:4">Title</header>`;
    const slotAttrCtx = markupContextAt(html, html.indexOf('@header') + 2);
    expect(slotAttrCtx?.kind).toBe('starfall');
    expect(slotAttrCtx?.token).toBe('@header');

    const tsx1 = `const a = sf.template<'deck'>('deck | pad:6');`;
    expect(markupContextAt(tsx1, tsx1.indexOf("('deck") + 3)?.token).toBe('deck');

    const tsx2 = `const b = sfTemplate('ui-btn primary');`;
    expect(markupContextAt(tsx2, tsx2.indexOf('ui-btn') + 2)?.token).toBe('ui-btn');

    const tsx3 = `const c = sf.slot<'deck'>('@footer | pad:2');`;
    expect(markupContextAt(tsx3, tsx3.indexOf('@footer') + 2)?.token).toBe('@footer');

    // StarfallCSS v1.8.5 Twig hash, PHP FormBuilder array, and JS keyed object literals
    const twig = `{{ form_widget(form.name, { attr: { 'data-sf': 'ui-input | w:full' } }) }}`;
    expect(markupContextAt(twig, twig.indexOf('ui-input') + 2)?.token).toBe('ui-input');

    const php = `$builder->add('title', TextType::class, ['attr' => ['data-sf' => 'deck | pad:4', 'data-sf-slot' => '@header']]);`;
    expect(markupContextAt(php, php.indexOf('deck') + 2)?.token).toBe('deck');
    expect(markupContextAt(php, php.indexOf('@header') + 2)?.token).toBe('@header');

    // StarfallCSS v1.8.6 object-literal & PHP-array class properties (`className:`, `*ClassName:`, `class:`)
    const monaco = `const dec = { options: { inlineClassName: 'card-title active-row', className: 'deck-shell' } };`;
    expect(markupContextAt(monaco, monaco.indexOf('card-title') + 2)).toMatchObject({ kind: 'class', token: 'card-title' });
    expect(markupContextAt(monaco, monaco.indexOf('deck-shell') + 2)).toMatchObject({ kind: 'class', token: 'deck-shell' });

    const phpCls = `$opts = ['class' => 'hero-banner'];`;
    expect(markupContextAt(phpCls, phpCls.indexOf('hero-banner') + 2)).toMatchObject({ kind: 'class', token: 'hero-banner' });

    // QoL: stacked modifier prefix splitting, rich @template hover in data-sf, color conversion in $var/[prop], and .sf.css @slot/@variant compiled layer hovers
    expect(splitDataSfModifierPrefix('@md:hover:!pad')).toEqual({ modPrefix: '@md:hover:!', rest: 'pad' });
    expect(splitDataSfModifierPrefix('!pa')).toEqual({ modPrefix: '!', rest: 'pa' });
    expect(splitDataSfModifierPrefix('pad:4')).toEqual({ modPrefix: '', rest: 'pad:4' });

    const qolTokens = parseDataSfTokens('deck | $tint:#10b981 | [background:#0d1426]', 0);
    const qolExplained = qolTokens.map((t) => explainDataSfToken(t, index));
    expect(qolExplained[0].detail).toContain('Slots: `@header`, `@footer`');
    expect(qolExplained[1].detail).toContain('OKLCH');
    expect(qolExplained[2].detail).toContain('OKLCH');

    const slotHover = service.hover(doc, v18Src.indexOf('@slot header') + 7);
    expect(slotHover?.markdown).toContain('@layer sf.slots');
    expect(slotHover?.markdown).toContain('@scope ([data-sf~="deck"])');

    // Resolved @theme color previews on `data-sf` color utilities (`bg:primary/15`, `border:accent`)
    const themeDoc = openDoc('file:///app/t.sf.css', SAMPLE_SF);
    index.set(themeDoc.info);
    const themeUtilTokens = parseDataSfTokens('bg:primary/15 border:accent', 0);
    expect(explainDataSfToken(themeUtilTokens[0], index).detail).toContain('#10b981');
    expect(explainDataSfToken(themeUtilTokens[1], index).detail).toContain('#38bdf8');

    // Twig, PHP, JSX expression, and `sf(...)` WCAG contrast scanner
    const twigBad = `{{ form_widget(f, { attr: { 'data-sf': 'ui-btn | bg:primary text:white' } }) }}`;
    const phpBad = `$opts = ['data-sf' => 'ui-btn | bg:primary text:white'];`;
    const jsxBad = `<button data-sf={'ui-btn | bg:primary text:white'}>Bad</button>`;
    const sfCallBad = `const cls = sf('ui-btn | bg:primary text:white');`;
    expect(findAllDataSfContrastIssues(twigBad)).toHaveLength(1);
    expect(findAllDataSfContrastIssues(phpBad)).toHaveLength(1);
    expect(findAllDataSfContrastIssues(jsxBad)).toHaveLength(1);
    expect(findAllDataSfContrastIssues(sfCallBad)).toHaveLength(1);

    // Service.references finds `@interface` definition + `implements` usages
    const ifaceRefs = service.references(doc, v18Src.indexOf('scroll-pane') + 2, () => [doc]);
    expect(ifaceRefs.length).toBeGreaterThanOrEqual(2);
  });
});
