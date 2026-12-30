/**
 * Pure, zero-dependency StarfallCSS specification tables and `data-sf` token parser/explainer.
 * Covers `.sf.css` / `.sf` directives, `@state` selector mappings, `|` pipe filters,
 * built-in `@import "starfall:ui";` primitives, canonical `data-sf` utilities/modifiers,
 * 8-tier `@layer` cascade resolution, and WCAG 2.1 AA contrast checks.
 */
import { formatHex, formatOklch, formatRgb, parseColor } from './color';
import type { Index } from './index';

export interface StarfallDirectiveInfo {
  name: string;
  syntax: string;
  description: string;
}

export interface StarfallStateInfo {
  name: string;
  selector: string;
  description: string;
}

export interface StarfallPipeInfo {
  name: string;
  signature: string;
  insertText: string;
  output: string;
  description: string;
}

export interface StarfallUiTemplateInfo {
  name: string;
  params?: string;
  extends?: string;
  variants: readonly string[];
  slots: readonly string[];
  blocks?: readonly string[];
  vars?: readonly string[];
  description: string;
}

export interface StarfallUtilityInfo {
  token: string;
  category: string;
  css: string;
}

export interface StarfallModifierInfo {
  prefix: string;
  layer: 'sf.states' | 'sf.overrides';
  description: string;
}

export interface DataSfToken {
  raw: string;
  base: string;
  start: number;
  end: number;
  modifiers: string[];
  isOverride: boolean;
  isSlot: boolean;
  isVar: boolean;
  isArbitrary: boolean;
  hasParams: boolean;
}

export interface ExplainedStarfallToken {
  token: string;
  layer: 'sf.tokens' | 'sf.templates' | 'sf.slots' | 'sf.variants' | 'sf.utilities' | 'sf.states' | 'sf.overrides' | 'unknown';
  detail: string;
}

export function isStarfallPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.sf.css') || lower.endsWith('.sf');
}

export const STARFALL_LAYERS: readonly { name: string; tier: string; description: string }[] = [
  { name: 'sf.reset', tier: 'reset', description: 'Baseline box-sizing and element resets (lowest cascade priority).' },
  { name: 'sf.tokens', tier: 'tokens', description: 'Design system `@theme` CSS custom properties.' },
  { name: 'sf.templates', tier: 'templates', description: 'Reusable `@template` base rules and `@default` variants.' },
  { name: 'sf.slots', tier: 'slots', description: 'Donut-scoped (`@scope`) `@slot` child rules.' },
  { name: 'sf.variants', tier: 'variants', description: 'Explicit `@variant` and compound variant overrides.' },
  { name: 'sf.utilities', tier: 'utilities', description: 'Inline `data-sf` utility tokens, arbitrary `key:[val]`, and `[prop:val]`.' },
  { name: 'sf.states', tier: 'states', description: 'Interactive `@state`, responsive `@md:`, container `@cq-md:`, and `@dark:` rules.' },
  { name: 'sf.overrides', tier: 'overrides', description: 'Top-tier `!` override tokens without CSS `!important` wars.' },
];

export const STARFALL_DIRECTIVES: readonly StarfallDirectiveInfo[] = [
  { name: 'template', syntax: '@template name(params) extends parent implements iface { ... }', description: 'Declares a reusable Twig-style StarfallCSS component template emitted into `@layer sf.templates`.' },
  { name: 'abstract', syntax: '@abstract template name { @abstract @block surface; }', description: 'Declares a zero-emission abstract base template or required `@abstract` block/slot/variant/state hook validated on concrete subclasses.' },
  { name: 'interface', syntax: '@interface name [extends parent] { @slot header; @require focus-visible; }', description: 'Declares a zero-emission compile-time contract validated on templates using `implements name`.' },
  { name: 'require', syntax: '@require focus-visible; | @require min-height: 0 on @slot; | @require <prop>[: <val>];', description: 'Declares a structural accessibility, layout, or property requirement inside `@interface` on `@slot`s or template roots.' },
  { name: 'contrast-bg', syntax: '@contrast-bg $color.surface;', description: 'Annotates an explicit surface background expression for static WCAG 2.1 AA contrast checks.' },
  { name: 'contrast-ignore', syntax: '@contrast-ignore;', description: 'Exempts the enclosing template, variant, state, or slot block from `SF_TEMPLATE_CONTRAST` checks.' },
  { name: 'contrast-role', syntax: '@contrast-role non-text;', description: 'Marks a decorative/non-text block as exempt from text WCAG contrast auditing.' },
  { name: 'contains', syntax: '@contains [required] child-template, @slot;', description: 'Declares companion child templates or required structural slots for a container `@template`.' },
  { name: 'block', syntax: '@block name { ... }', description: 'Declares a named overridable section inside a `@template` or `@slot`.' },
  { name: 'parent', syntax: '@parent;', description: 'Inherits the parent template\'s declarations for the current `@block` before appending overrides.' },
  { name: 'slot', syntax: '@slot [required] name { ... }', description: 'Declares a donut-scoped (`@scope`) child slot matching `data-sf="@name"` (use `@slot @name` for attribute-only matching).' },
  { name: 'variant', syntax: '@variant name { ... }', description: 'Declares a scoped, compound (`a + b`), or grouped variant emitted into `@layer sf.variants`.' },
  { name: 'default', syntax: '@default variant;', description: 'Splices default variant(s) into `@layer sf.templates` so explicit `sf.variants` override cleanly.' },
  { name: 'state', syntax: '@state name { ... }', description: 'Declares an interactive, ARIA, or Headless-UI state rule emitted into `@layer sf.states`.' },
  { name: 'vars', syntax: '@vars { $name: value; }', description: 'Declares template-scoped reactive CSS custom properties (`--sf-name`) overridable inline via `$name:value`.' },
  { name: 'macro', syntax: '@macro name(param: default) { ... }', description: 'Declares a parameterized StarfallCSS declaration macro invoked with `@include name(...)`.' },
  { name: 'theme', syntax: '@theme [dark|light|bridge|all|density:compact] { $color.primary: #...; }', description: 'Declares design tokens emitted into `@layer sf.tokens` (supports named themes, `bridge`, and `density:*` scopes).' },
  { name: 'use', syntax: '@use trait-name[(args)];', description: 'Composes a `@template` or `@macro` at top level or inside nested blocks/slots/variants/states.' },
  { name: 'include', syntax: '@include macro-name(args);', description: 'Expands a StarfallCSS `@macro` inline in source order inside the current block.' },
  { name: 'apply', syntax: '@apply hstack between pad:4;', description: 'Applies canonical StarfallCSS utility tokens inside a `.sf.css` template, block, slot, or variant.' },
  { name: 'for', syntax: '@for $i from 1 through 12 { ... }', description: 'Compile-time bounded loop (`<= 128` iterations) supporting `#{...}` interpolation.' },
  { name: 'each', syntax: '@each $tone in primary, accent, danger { ... }', description: 'Compile-time bounded list loop (`<= 128` iterations) supporting `#{...}` interpolation.' },
  { name: 'starfall', syntax: '@starfall;', description: 'PostCSS injection marker where compiled StarfallCSS layers are emitted.' },
  { name: 'raw', syntax: '@raw(utilities) { ... }', description: 'Layer-safe raw CSS block emitted inside `@layer sf.<tier>` (defaults to `sf.utilities`).' },
  { name: 'starting', syntax: '@starting { ... }', description: 'Shorthand for `@starting-style { ... }` entry transitions inside `.sf.css` templates.' },
  { name: 'dark', syntax: '@dark { ... }', description: 'Scoped dark-theme override block inside a `.sf.css` template.' },
  { name: 'light', syntax: '@light { ... }', description: 'Scoped light-theme override block inside a `.sf.css` template.' },
  { name: 'rtl', syntax: '@rtl { ... }', description: 'Right-to-left directional block (`:dir(rtl)` / `[dir="rtl"]`).' },
  { name: 'ltr', syntax: '@ltr { ... }', description: 'Left-to-right directional block (`:dir(ltr)` / `[dir="ltr"]`).' },
  { name: 'cq', syntax: '@cq(name < 420px) { ... }', description: 'First-class named or comparison container query with `$container.*` token resolution.' },
  { name: 'lang', syntax: '@lang(ur) { ... }', description: 'Script-aware `:lang(...)` modifier block (supports comma-separated language tags).' },
  { name: 'sm', syntax: '@sm { ... }', description: 'Responsive `@media (width >= 640px)` block inside a `.sf.css` template.' },
  { name: 'md', syntax: '@md { ... }', description: 'Responsive `@media (width >= 768px)` block inside a `.sf.css` template.' },
  { name: 'lg', syntax: '@lg { ... }', description: 'Responsive `@media (width >= 1024px)` block inside a `.sf.css` template.' },
  { name: 'xl', syntax: '@xl { ... }', description: 'Responsive `@media (width >= 1280px)` block inside a `.sf.css` template.' },
  { name: '2xl', syntax: '@2xl { ... }', description: 'Responsive `@media (width >= 1536px)` block inside a `.sf.css` template.' },
  { name: 'cq-xs', syntax: '@cq-xs { ... }', description: 'Container query `@container (width >= 240px)` block.' },
  { name: 'cq-sm', syntax: '@cq-sm { ... }', description: 'Container query `@container (width >= 340px)` block.' },
  { name: 'cq-md', syntax: '@cq-md { ... }', description: 'Container query `@container (width >= 480px)` block.' },
  { name: 'cq-lg', syntax: '@cq-lg { ... }', description: 'Container query `@container (width >= 640px)` block.' },
  { name: 'cq-xl', syntax: '@cq-xl { ... }', description: 'Container query `@container (width >= 800px)` block.' },
  { name: 'motion-safe', syntax: '@motion-safe { ... }', description: 'Applies styles only when `prefers-reduced-motion: no-preference`.' },
  { name: 'motion-reduce', syntax: '@motion-reduce { ... }', description: 'Applies styles when `prefers-reduced-motion: reduce`.' },
  { name: 'forced-colors', syntax: '@forced-colors { ... }', description: 'Applies styles inside `@media (forced-colors: active)` (Windows High Contrast).' },
  { name: 'contrast-more', syntax: '@contrast-more { ... }', description: 'Applies styles inside `@media (prefers-contrast: more)`.' },
  { name: 'contrast-less', syntax: '@contrast-less { ... }', description: 'Applies styles inside `@media (prefers-contrast: less)`.' },
  { name: 'print', syntax: '@print { ... }', description: 'Applies styles inside `@media print`.' },
];

export const STARFALL_DIRECTIVE_MAP: ReadonlyMap<string, StarfallDirectiveInfo> = new Map(
  STARFALL_DIRECTIVES.map((d) => [d.name, d]),
);

export const STARFALL_STATES: readonly StarfallStateInfo[] = [
  { name: 'hover', selector: ':hover', description: 'Pointer hover state.' },
  { name: 'active', selector: ':active', description: 'Active press state.' },
  { name: 'focus', selector: ':focus-visible', description: 'Keyboard-accessible focus ring state.' },
  { name: 'focus-within', selector: ':focus-within', description: 'Matches when any descendant has focus.' },
  { name: 'disabled', selector: ':is(:disabled, [aria-disabled="true"], [data-disabled])', description: 'Native, ARIA, or data-attribute disabled state.' },
  { name: 'busy', selector: '[aria-busy="true"]', description: 'ARIA busy state.' },
  { name: 'loading', selector: ':is([aria-busy="true"], [data-loading="true"])', description: 'Loading or busy state.' },
  { name: 'open', selector: ':is([open], :popover-open, [aria-expanded="true"], [data-state="open"], [data-open="true"])', description: 'Native `<details>`/`[popover]`, ARIA, or Headless-UI open state.' },
  { name: 'closed', selector: ':is([aria-expanded="false"], [data-state="closed"])', description: 'Collapsed or closed disclosure state.' },
  { name: 'selected', selector: ':is([aria-selected="true"], [data-selected="true"], [data-state="active"])', description: 'Selected tab, option, or listbox item.' },
  { name: 'pressed', selector: ':is([aria-pressed="true"], [data-pressed="true"])', description: 'WAI-ARIA toggle button pressed state.' },
  { name: 'checked', selector: ':is(:checked, [aria-checked="true"], [data-state="checked"])', description: 'Checked checkbox, radio, or switch state.' },
  { name: 'current', selector: ':is([aria-current="page"], [aria-current="true"], [data-active="true"])', description: 'Current navigation item or active route.' },
  { name: 'invalid', selector: ':is(:invalid, [aria-invalid="true"], [data-invalid])', description: 'Invalid form control state.' },
  { name: 'has-checked', selector: ':has(:checked, [aria-checked="true"])', description: 'Relational parent state when a child control is checked.' },
  { name: 'has-focus', selector: ':has(:focus-visible)', description: 'Relational parent state when a child has keyboard focus.' },
  { name: 'has-invalid', selector: ':has(:invalid, [aria-invalid="true"])', description: 'Relational parent state when a child is invalid.' },
  { name: 'has-open', selector: ':has([open], [aria-expanded="true"], [data-state="open"])', description: 'Relational parent state when a child disclosure is open.' },
  { name: 'first', selector: ':first-child', description: 'First child pseudo-class.' },
  { name: 'last', selector: ':last-child', description: 'Last child pseudo-class.' },
  { name: 'odd', selector: ':nth-child(odd)', description: 'Odd child pseudo-class.' },
  { name: 'even', selector: ':nth-child(even)', description: 'Even child pseudo-class.' },
  { name: 'empty', selector: ':empty', description: 'Element with no children.' },
  { name: 'placeholder', selector: '::placeholder', description: 'Form input placeholder pseudo-element.' },
];

export const STARFALL_STATE_MAP: ReadonlyMap<string, StarfallStateInfo> = new Map(
  STARFALL_STATES.map((s) => [s.name, s]),
);

export const STARFALL_PIPES: readonly StarfallPipeInfo[] = [
  { name: 'alpha', signature: 'alpha(pct)', insertText: 'alpha($1%)', output: 'color-mix(in oklab, <color> <pct>, transparent)', description: 'Adjusts color transparency in perceptual OKLab space.' },
  { name: 'lighten', signature: 'lighten(pct)', insertText: 'lighten($1%)', output: 'color-mix(in oklab, <color>, white <pct>)', description: 'Mixes a color toward white in OKLab space.' },
  { name: 'darken', signature: 'darken(pct)', insertText: 'darken($1%)', output: 'color-mix(in oklab, <color>, black <pct>)', description: 'Mixes a color toward black in OKLab space.' },
  { name: 'mix', signature: 'mix(color, pct)', insertText: 'mix($1, $2%)', output: 'color-mix(in oklab, <color>, <other> <pct>)', description: 'Blends two colors in OKLab space.' },
  { name: 'scale', signature: 'scale(factor)', insertText: 'scale($1)', output: 'calc(<value> * <factor>)', description: 'Multiplies a spacing, sizing, or duration value.' },
  { name: 'div', signature: 'div(divisor)', insertText: 'div($1)', output: 'calc(<value> / <divisor>)', description: 'Divides a spacing, sizing, or duration value.' },
  { name: 'add', signature: 'add(delta)', insertText: 'add($1)', output: 'calc(<value> + <delta>)', description: 'Adds a CSS length or duration.' },
  { name: 'sub', signature: 'sub(delta)', insertText: 'sub($1)', output: 'calc(<value> - <delta>)', description: 'Subtracts a CSS length or duration.' },
  { name: 'clamp', signature: 'clamp(min, max)', insertText: 'clamp($1, $2)', output: 'clamp(<min>, <value>, <max>)', description: 'Bounds a length between minimum and maximum values.' },
  { name: 'min', signature: 'min(bound)', insertText: 'min($1)', output: 'min(<value>, <bound>)', description: 'Clamps to the smaller of two CSS values.' },
  { name: 'max', signature: 'max(bound)', insertText: 'max($1)', output: 'max(<value>, <bound>)', description: 'Clamps to the larger of two CSS values.' },
  { name: 'fluid', signature: 'fluid(maxVal)', insertText: 'fluid($1)', output: 'clamp(<min>, calc(... + ...vw), <max>)', description: 'Viewport-interpolated fluid `clamp()` between 360px and 1280px.' },
  { name: 'autofit', signature: 'autofit', insertText: 'autofit', output: 'repeat(auto-fit, minmax(min(100%, <track>), 1fr))', description: 'Intrinsic mobile-safe responsive `auto-fit` CSS Grid tracks.' },
  { name: 'autofill', signature: 'autofill', insertText: 'autofill', output: 'repeat(auto-fill, minmax(min(100%, <track>), 1fr))', description: 'Intrinsic mobile-safe responsive `auto-fill` CSS Grid tracks.' },
  { name: 'ease', signature: 'ease(spring|snappy|bounce|out|in-out|linear)', insertText: 'ease(${1|spring,snappy,bounce,out,in-out,linear|})', output: 'cubic-bezier(...)', description: 'Attaches a curated StarfallCSS easing curve to a transition duration.' },
  { name: 'delay', signature: 'delay(ms)', insertText: 'delay($1ms)', output: '<duration> <easing> <delay>', description: 'Appends a transition delay.' },
  { name: 'for', signature: 'for(prop1, prop2)', insertText: 'for($1)', output: '<prop1> <timing>, <prop2> <timing>', description: 'Expands a transition timing across one or more CSS properties.' },
  { name: 'blur', signature: 'blur', insertText: 'blur', output: 'blur(<radius>)', description: 'Wraps a length into a CSS `blur(...)` filter.' },
  { name: 'saturate', signature: 'saturate(pct)', insertText: 'saturate($1%)', output: '... saturate(<pct>)', description: 'Appends `saturate()` to an optical filter/backdrop-filter pipeline.' },
  { name: 'contrast', signature: 'contrast(pct)', insertText: 'contrast($1%)', output: '... contrast(<pct>)', description: 'Appends `contrast()` to an optical filter pipeline.' },
  { name: 'brightness', signature: 'brightness(pct)', insertText: 'brightness($1%)', output: '... brightness(<pct>)', description: 'Appends `brightness()` to an optical filter pipeline.' },
  { name: 'fallback', signature: 'fallback(value)', insertText: 'fallback($1)', output: 'var(--sf-..., <fallback>)', description: 'Provides a CSS custom property fallback value.' },
  { name: 'elevation', signature: 'elevation(sm|md|lg|xl)', insertText: 'elevation(${1|sm,md,lg,xl|})', output: 'multi-layer oklab box-shadow', description: 'Generates a multi-layer OKLab tinted elevation shadow.' },
  { name: 'bevel', signature: 'bevel(color, pct)', insertText: 'bevel(white, $1%)', output: 'inset 0 1px 0 color-mix(...)', description: 'Adds a specular top bevel highlight to a `box-shadow`.' },
  { name: 'ring', signature: 'ring(color, pct)', insertText: 'ring($1, $2%)', output: '0 0 0 1px color-mix(...)', description: 'Adds an inset/outer OKLab ring to a `box-shadow`.' },
  { name: 'glow', signature: 'glow(radius, pct)', insertText: 'glow($1px, $2%)', output: '0 0 <radius> -4px color-mix(...)', description: 'Generates an OKLab ambient glow `box-shadow`.' },
  { name: 'drop-shadow', signature: 'drop-shadow(radius, pct)', insertText: 'drop-shadow($1px, $2%)', output: 'drop-shadow(0 4px <radius> color-mix(...))', description: 'Generates an OKLab `drop-shadow(...)` for CSS `filter`.' },
  { name: 'important', signature: 'important', insertText: 'important', output: '<value> !important', description: 'Appends `!important` when overriding third-party styles.' },
];

export const STARFALL_PIPE_MAP: ReadonlyMap<string, StarfallPipeInfo> = new Map(
  STARFALL_PIPES.map((p) => [p.name, p]),
);

export const STARFALL_UI_TEMPLATES: readonly StarfallUiTemplateInfo[] = [
  { name: 'ui-btn', variants: ['primary', 'accent', 'ghost', 'outline', 'danger', 'xs', 'sm', 'lg', 'icon'], slots: [], blocks: ['layout', 'surface'], description: 'Accessible button primitive with hover, active, disabled, `aria-busy="true"` states, and `--sf-btn-radius` hook.' },
  { name: 'ui-card', params: '(pad, radius)', variants: ['glass', 'interactive'], slots: ['header', 'footer'], blocks: ['layout', 'surface', 'motion'], description: 'Surface card with `layout`, `surface`, and `motion` blocks plus `@header`/`@footer` slots.' },
  { name: 'ui-spotlight', extends: 'ui-card', variants: ['glass', 'interactive'], slots: ['header', 'footer'], blocks: ['layout', 'surface', 'motion'], vars: ['$mx', '$my'], description: 'Cursor-tracking OKLab beam card using `@vars { $mx; $my; }` + `sf.pointer(el)`.' },
  { name: 'ui-badge', variants: ['primary', 'accent', 'success', 'warning', 'danger'], slots: [], description: 'Compact pill status chip (`nowrap-text shrink:0`).' },
  { name: 'ui-input', variants: [], slots: [], description: 'Text input with focus ring and automatic `aria-invalid="true"` danger state.' },
  { name: 'ui-select', extends: 'ui-input', variants: [], slots: [], description: 'Styled native `<select>` inheriting `ui-input` with custom chevron.' },
  { name: 'ui-textarea', extends: 'ui-input', variants: [], slots: [], description: 'Styled resizable `<textarea>` inheriting `ui-input`.' },
  { name: 'ui-checkbox', variants: [], slots: [], description: 'Pure-CSS accessible checkbox with animated checkmark.' },
  { name: 'ui-table', variants: ['striped', 'compact'], slots: ['th', 'td'], description: 'Donut-scoped table primitive for `<table data-sf="ui-table">`.' },
  { name: 'ui-progress', variants: ['sm', 'lg', 'success', 'warning', 'danger'], slots: ['bar'], vars: ['$value'], description: 'Reactive progress bar driven by `@vars { $value: 50%; }`.' },
  { name: 'ui-accordion', variants: [], slots: ['summary', 'trigger', 'chevron', 'panel'], description: 'Zero-JS disclosure accordion for native `<details>` or `aria-expanded`.' },
  { name: 'ui-tabs', variants: [], slots: ['list', 'tab', 'panel'], description: 'Tablist primitive auto-highlighting `@tab` on `aria-selected="true"` or `data-state="active"`.' },
  { name: 'ui-alert', variants: ['success', 'warning', 'danger'], slots: ['icon', 'title', 'body'], description: 'Semantic status callout with tinted `@icon`.' },
  { name: 'ui-avatar', variants: ['sm', 'lg', 'ring'], slots: [], description: 'Circular monogram or avatar frame.' },
  { name: 'ui-switch', variants: [], slots: [], description: 'Pure-CSS toggle switch for `<input type="checkbox" role="switch">`.' },
  { name: 'ui-popover', variants: [], slots: [], description: 'Native HTML5 `[popover]` card with `@starting-style` entrance.' },
  { name: 'ui-dialog', variants: ['sm', 'lg', 'xl', 'full', 'drawer', 'sheet', 'glass', 'danger'], slots: ['header', 'body', 'footer'], blocks: ['layout', 'surface', 'motion'], description: 'Native `<dialog>` modal/drawer/sheet with scrollable `@body` and frosted `::backdrop`.' },
  { name: 'ui-toast-stack', variants: ['top-right', 'top-center', 'bottom-center', 'bottom-left'], slots: [], description: 'Fixed viewport toast stack container (default `bottom-right`).' },
  { name: 'ui-toast', variants: ['glass', 'primary', 'success', 'warning', 'danger'], slots: ['icon', 'title', 'body', 'action', 'close'], description: 'Stacked notification card with `@starting-style` entrance and smooth close transition.' },
  { name: 'ui-tooltip', variants: ['bottom', 'left', 'right', 'tip-accent', 'rich'], slots: [], description: 'Zero-JS hover/focus tooltip (`data-tooltip="..."`) with programmatic `sf.tooltip()` support.' },
  { name: 'ui-prose', variants: [], slots: ['h1', 'h2', 'h3', 'h4', 'p', 'ul', 'ol', 'a', 'blockquote', 'code'], description: 'Typographic prose container styling rendered Markdown/CMS content from one attribute.' },
  { name: 'ui-skeleton', variants: [], slots: [], description: 'Animated `sf-shimmer` loading placeholder.' },
  { name: 'ui-kbd', variants: [], slots: [], description: 'Keyboard shortcut keycap.' },
];

export const STARFALL_UI_MAP: ReadonlyMap<string, StarfallUiTemplateInfo> = new Map(
  STARFALL_UI_TEMPLATES.map((t) => [t.name, t]),
);

export const STARFALL_DEFAULT_TOKENS: readonly { name: string; description: string }[] = [
  { name: '$color.primary', description: 'Foreground accent color tuned for >= 4.5:1 contrast on dark/light cards.' },
  { name: '$color.focus', description: 'Focus ring outline color (`ui-focus` / `includeFocusReset`, falls back to `$color.primary`).' },
  { name: '$color.accent', description: 'Secondary accent color.' },
  { name: '$color.brand', description: 'Solid CTA fill color paired with `$color.on-brand` for WCAG AA contrast.' },
  { name: '$color.on-brand', description: 'Accessible ink color on `$color.brand` fills.' },
  { name: '$color.bg', description: 'Base page background surface.' },
  { name: '$color.surface', description: 'Primary card/panel surface.' },
  { name: '$color.surface-2', description: 'Elevated secondary surface.' },
  { name: '$color.surface-3', description: 'Tertiary recessed/hover surface.' },
  { name: '$color.fg', description: 'Primary body copy foreground (>= 4.5:1).' },
  { name: '$color.muted', description: 'Secondary copy foreground (>= 4.5:1).' },
  { name: '$color.subtle', description: 'Caption/metadata foreground (>= 4.5:1).' },
  { name: '$color.border', description: 'Default hairline border color.' },
  { name: '$color.border-strong', description: 'Higher-contrast emphasized border color.' },
  { name: '$color.success', description: 'Semantic success color.' },
  { name: '$color.warning', description: 'Semantic warning color.' },
  { name: '$color.danger', description: 'Semantic danger/error color.' },
  { name: '$shadow.sm', description: 'Subtle small elevation box-shadow token.' },
  { name: '$shadow.md', description: 'Medium elevation box-shadow token.' },
  { name: '$shadow.lg', description: 'Large elevation box-shadow token.' },
  { name: '$radius.sm', description: 'Small border radius token.' },
  { name: '$radius.md', description: 'Medium border radius token.' },
  { name: '$radius.lg', description: 'Large border radius token.' },
  { name: '$radius.xl', description: 'Extra-large border radius token.' },
  { name: '$radius.2xl', description: '2XL border radius token.' },
  { name: '$space.2', description: '0.5rem spacing token.' },
  { name: '$space.4', description: '1rem spacing token.' },
  { name: '$space.6', description: '1.5rem spacing token.' },
  { name: '$space.8', description: '2rem spacing token.' },
  { name: '$text.xs', description: 'Extra-small font size token.' },
  { name: '$text.sm', description: 'Small font size token.' },
  { name: '$text.base', description: 'Base font size token.' },
  { name: '$text.lg', description: 'Large font size token.' },
  { name: '$text.xl', description: 'Extra-large font size token.' },
  { name: '$text.2xl', description: '2XL font size token.' },
  { name: '$text.3xl', description: '3XL font size token.' },
  { name: '$font.sans', description: 'Sans-serif font stack.' },
  { name: '$font.mono', description: 'Monospace font stack.' },
  // Semantic z-index scale (v1.6.0)
  { name: '$z.base', description: 'Base stacking layer (`0`).' },
  { name: '$z.raised', description: 'Raised card/surface layer (`10`).' },
  { name: '$z.sticky', description: 'Sticky header/bar layer (`20`).' },
  { name: '$z.dropdown', description: 'Dropdown/menu layer (`30`).' },
  { name: '$z.overlay', description: 'Backdrop/overlay layer (`40`).' },
  { name: '$z.modal', description: 'Modal dialog layer (`50`).' },
  { name: '$z.popover', description: 'Popover layer (`60`).' },
  { name: '$z.toast', description: 'Toast notification layer (`70`).' },
  { name: '$z.tooltip', description: 'Tooltip layer (`80`).' },
  // CSS system color tokens for @forced-colors (v1.5.0)
  { name: '$sys.canvas', description: 'CSS system color `Canvas` (forced-colors background).' },
  { name: '$sys.canvas-text', description: 'CSS system color `CanvasText` (forced-colors foreground).' },
  { name: '$sys.button-face', description: 'CSS system color `ButtonFace`.' },
  { name: '$sys.button-text', description: 'CSS system color `ButtonText`.' },
  { name: '$sys.button-border', description: 'CSS system color `ButtonBorder`.' },
  { name: '$sys.highlight', description: 'CSS system color `Highlight`.' },
  { name: '$sys.highlight-text', description: 'CSS system color `HighlightText`.' },
  { name: '$sys.link-text', description: 'CSS system color `LinkText`.' },
  { name: '$sys.field', description: 'CSS system color `Field`.' },
  { name: '$sys.field-text', description: 'CSS system color `FieldText`.' },
  { name: '$sys.mark', description: 'CSS system color `Mark`.' },
  { name: '$sys.mark-text', description: 'CSS system color `MarkText`.' },
];

export const STARFALL_UTILITIES: readonly StarfallUtilityInfo[] = [
  // Flex & Stack
  { token: 'row', category: 'Flex', css: 'display: flex; flex-direction: row;' },
  { token: 'inline-row', category: 'Flex', css: 'display: inline-flex; flex-direction: row;' },
  { token: 'col', category: 'Flex', css: 'display: flex; flex-direction: column;' },
  { token: 'stack', category: 'Flex', css: 'display: flex; flex-direction: column;' },
  { token: 'vstack', category: 'Flex', css: 'display: flex; flex-direction: column;' },
  { token: 'hstack', category: 'Flex', css: 'display: flex; flex-direction: row; align-items: center;' },
  { token: 'wrap', category: 'Flex', css: 'flex-wrap: wrap;' },
  { token: 'nowrap', category: 'Flex', css: 'flex-wrap: nowrap;' },
  { token: 'center', category: 'Flex', css: 'align-items: center;' },
  { token: 'middle', category: 'Flex', css: 'display: flex; align-items: center; justify-content: center;' },
  { token: 'place-center', category: 'Flex', css: 'place-items: center;' },
  { token: 'between', category: 'Flex', css: 'justify-content: space-between;' },
  { token: 'around', category: 'Flex', css: 'justify-content: space-around;' },
  { token: 'evenly', category: 'Flex', css: 'justify-content: space-evenly;' },
  { token: 'start', category: 'Flex', css: 'align-items: flex-start;' },
  { token: 'end', category: 'Flex', css: 'align-items: flex-end;' },
  { token: 'stretch', category: 'Flex', css: 'align-items: stretch;' },
  { token: 'grow', category: 'Flex', css: 'flex: 1 1 0%;' },
  { token: 'shrink:0', category: 'Flex', css: 'flex-shrink: 0;' },
  // Grid & Container
  { token: 'grid', category: 'Grid', css: 'display: grid;' },
  { token: 'subgrid', category: 'Grid', css: 'grid-template-rows: subgrid;' },
  { token: 'cols:2', category: 'Grid', css: 'grid-template-columns: repeat(2, minmax(0, 1fr));' },
  { token: 'cols:3', category: 'Grid', css: 'grid-template-columns: repeat(3, minmax(0, 1fr));' },
  { token: 'cols:4', category: 'Grid', css: 'grid-template-columns: repeat(4, minmax(0, 1fr));' },
  { token: 'cols:auto-fit', category: 'Grid', css: 'grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));' },
  { token: 'auto-grid', category: 'Grid', css: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));' },
  { token: 'span:full', category: 'Grid', css: 'grid-column: 1 / -1;' },
  { token: 'container', category: 'Grid', css: 'container-type: inline-size;' },
  // Spacing
  { token: 'pad:4', category: 'Spacing', css: 'padding: var(--sf-space-4);' },
  { token: 'pad:6', category: 'Spacing', css: 'padding: var(--sf-space-6);' },
  { token: 'pad:8', category: 'Spacing', css: 'padding: var(--sf-space-8);' },
  { token: 'px:4', category: 'Spacing', css: 'padding-inline: var(--sf-space-4);' },
  { token: 'py:2', category: 'Spacing', css: 'padding-block: var(--sf-space-2);' },
  { token: 'ps:4', category: 'Spacing', css: 'padding-inline-start: var(--sf-space-4);' },
  { token: 'pe:4', category: 'Spacing', css: 'padding-inline-end: var(--sf-space-4);' },
  { token: 'm:0', category: 'Spacing', css: 'margin: 0;' },
  { token: 'mx:auto', category: 'Spacing', css: 'margin-inline: auto;' },
  { token: 'ms:4', category: 'Spacing', css: 'margin-inline-start: var(--sf-space-4);' },
  { token: 'me:4', category: 'Spacing', css: 'margin-inline-end: var(--sf-space-4);' },
  { token: 'gap:2', category: 'Spacing', css: 'gap: var(--sf-space-2);' },
  { token: 'gap:4', category: 'Spacing', css: 'gap: var(--sf-space-4);' },
  { token: 'gap:6', category: 'Spacing', css: 'gap: var(--sf-space-6);' },
  { token: 'space-y:4', category: 'Spacing', css: 'vertical stack spacing between direct children' },
  { token: 'fluid-pad:4:8', category: 'Spacing', css: 'padding: clamp(1rem, ..., 2rem);' },
  { token: 'fluid-gap:3:6', category: 'Spacing', css: 'gap: clamp(0.75rem, ..., 1.5rem);' },
  // Sizing
  { token: 'w:full', category: 'Sizing', css: 'width: 100%;' },
  { token: 'w:fit', category: 'Sizing', css: 'width: fit-content;' },
  { token: 'w:auto', category: 'Sizing', css: 'width: auto;' },
  { token: 'max-w:prose', category: 'Sizing', css: 'max-width: 65ch;' },
  { token: 'h:full', category: 'Sizing', css: 'height: 100%;' },
  { token: 'min-h:screen', category: 'Sizing', css: 'min-height: 100svh;' },
  { token: 'circle', category: 'Sizing', css: 'border-radius: 9999px;' },
  { token: 'aspect:video', category: 'Sizing', css: 'aspect-ratio: 16 / 9;' },
  { token: 'aspect:square', category: 'Sizing', css: 'aspect-ratio: 1 / 1;' },
  { token: 'cover', category: 'Sizing', css: 'width: 100%; height: 100%; object-fit: cover;' },
  // Surfaces & Borders
  { token: 'bg:bg', category: 'Surface', css: 'background-color: var(--sf-color-bg);' },
  { token: 'bg:surface', category: 'Surface', css: 'background-color: var(--sf-color-surface);' },
  { token: 'bg:surface-2', category: 'Surface', css: 'background-color: var(--sf-color-surface-2);' },
  { token: 'bg:brand', category: 'Surface', css: 'background-color: var(--sf-color-brand);' },
  { token: 'bg:primary/15', category: 'Surface', css: 'background-color: color-mix(in oklab, var(--sf-color-primary) 15%, transparent);' },
  { token: 'border', category: 'Border', css: 'border: 1px solid var(--sf-color-border);' },
  { token: 'border-b', category: 'Border', css: 'border-bottom: 1px solid var(--sf-color-border);' },
  { token: 'border-t', category: 'Border', css: 'border-top: 1px solid var(--sf-color-border);' },
  { token: 'border-s', category: 'Border', css: 'border-inline-start: 1px solid var(--sf-color-border);' },
  { token: 'border-e', category: 'Border', css: 'border-inline-end: 1px solid var(--sf-color-border);' },
  { token: 'divide-y', category: 'Border', css: 'hairline dividers between stacked children' },
  { token: 'divide-inline', category: 'Border', css: 'logical inline hairline dividers between children' },
  { token: 'rounded', category: 'Border', css: 'border-radius: var(--sf-radius-lg);' },
  { token: 'rounded-s:lg', category: 'Border', css: 'logical inline-start border-radius' },
  { token: 'rounded-e:lg', category: 'Border', css: 'logical inline-end border-radius' },
  { token: 'radius:xl', category: 'Border', css: 'border-radius: var(--sf-radius-xl);' },
  { token: 'radius:2xl', category: 'Border', css: 'border-radius: var(--sf-radius-2xl);' },
  { token: 'pill', category: 'Border', css: 'border-radius: 9999px;' },
  { token: 'glass', category: 'Surface', css: 'translucent surface with backdrop-filter blur' },
  { token: 'ring', category: 'Surface', css: 'box-shadow: 0 0 0 2px var(--sf-color-primary);' },
  { token: 'ring:accent', category: 'Surface', css: 'box-shadow: 0 0 0 2px var(--sf-color-accent);' },
  { token: 'shadow:md', category: 'Surface', css: 'OKLab tinted medium elevation shadow' },
  { token: 'shadow:lg', category: 'Surface', css: 'OKLab tinted large elevation shadow' },
  { token: 'glow', category: 'Surface', css: 'OKLab ambient primary glow' },
  { token: 'glow:accent', category: 'Surface', css: 'OKLab ambient accent glow' },
  // Typography
  { token: 'text:xs', category: 'Typography', css: 'font-size: var(--sf-text-xs);' },
  { token: 'text:sm', category: 'Typography', css: 'font-size: var(--sf-text-sm);' },
  { token: 'text:base', category: 'Typography', css: 'font-size: var(--sf-text-base);' },
  { token: 'text:lg', category: 'Typography', css: 'font-size: var(--sf-text-lg);' },
  { token: 'text:xl', category: 'Typography', css: 'font-size: var(--sf-text-xl);' },
  { token: 'text:2xl', category: 'Typography', css: 'font-size: var(--sf-text-2xl);' },
  { token: 'fluid-text:lg:4xl', category: 'Typography', css: 'font-size: clamp(var(--sf-text-lg), ..., var(--sf-text-4xl));' },
  { token: 'text:fg', category: 'Typography', css: 'color: var(--sf-color-fg);' },
  { token: 'text:muted', category: 'Typography', css: 'color: var(--sf-color-muted);' },
  { token: 'text:subtle', category: 'Typography', css: 'color: var(--sf-color-subtle);' },
  { token: 'text:primary', category: 'Typography', css: 'color: var(--sf-color-primary);' },
  { token: 'text:accent', category: 'Typography', css: 'color: var(--sf-color-accent);' },
  { token: 'text:on-brand', category: 'Typography', css: 'color: var(--sf-color-on-brand);' },
  { token: 'text:start', category: 'Typography', css: 'text-align: start;' },
  { token: 'text:end', category: 'Typography', css: 'text-align: end;' },
  { token: 'bold', category: 'Typography', css: 'font-weight: 700;' },
  { token: 'semibold', category: 'Typography', css: 'font-weight: 600;' },
  { token: 'medium', category: 'Typography', css: 'font-weight: 500;' },
  { token: 'mono', category: 'Typography', css: 'font-family: var(--sf-font-mono);' },
  { token: 'sans', category: 'Typography', css: 'font-family: var(--sf-font-sans);' },
  { token: 'tabular-nums', category: 'Typography', css: 'font-variant-numeric: tabular-nums;' },
  { token: 'balance', category: 'Typography', css: 'text-wrap: balance;' },
  { token: 'pretty', category: 'Typography', css: 'text-wrap: pretty;' },
  { token: 'truncate', category: 'Typography', css: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' },
  { token: 'nowrap-text', category: 'Typography', css: 'white-space: nowrap;' },
  { token: 'uppercase', category: 'Typography', css: 'text-transform: uppercase;' },
  { token: 'gradient-text', category: 'Typography', css: 'background-clip: text; color: transparent;' },
  { token: 'sr-only', category: 'Accessibility', css: 'visually hidden, accessible to screen readers' },
  // Positioning & Interaction
  { token: 'relative', category: 'Layout', css: 'position: relative;' },
  { token: 'absolute', category: 'Layout', css: 'position: absolute;' },
  { token: 'fixed', category: 'Layout', css: 'position: fixed;' },
  { token: 'sticky', category: 'Layout', css: 'position: sticky;' },
  { token: 'isolate', category: 'Layout', css: 'isolation: isolate;' },
  { token: 'inset:0', category: 'Layout', css: 'inset: 0;' },
  { token: 'inset-inline:0', category: 'Layout', css: 'inset-inline: 0;' },
  { token: 'inset-block:0', category: 'Layout', css: 'inset-block: 0;' },
  { token: 'start:0', category: 'Layout', css: 'inset-inline-start: 0;' },
  { token: 'end:0', category: 'Layout', css: 'inset-inline-end: 0;' },
  { token: 'z:modal', category: 'Layout', css: 'z-index: var(--sf-z-modal);' },
  { token: 'z:tooltip', category: 'Layout', css: 'z-index: var(--sf-z-tooltip);' },
  { token: 'container:sidebar', category: 'Grid', css: 'container: sidebar / inline-size;' },
  { token: 'anchor-name:menu', category: 'Layout', css: 'anchor-name: --menu;' },
  { token: 'anchor:menu', category: 'Layout', css: 'position-anchor: --menu;' },
  { token: 'anchor-area:bottom-start', category: 'Layout', css: 'position-area: bottom span-right;' },
  { token: 'anchor-try:flip-both', category: 'Layout', css: 'position-try-fallbacks: flip-block, flip-inline;' },
  { token: 'overflow:hidden', category: 'Layout', css: 'overflow: hidden;' },
  { token: 'overflow:auto', category: 'Layout', css: 'overflow: auto;' },
  { token: 'pointer', category: 'Interaction', css: 'cursor: pointer;' },
  { token: 'no-select', category: 'Interaction', css: 'user-select: none;' },
  { token: 'select:none', category: 'Interaction', css: 'user-select: none;' },
  // Motion
  { token: 'transition', category: 'Motion', css: 'smooth curated transition on color, transform, and shadow' },
  { token: 'lift', category: 'Motion', css: 'transform: translateY(-2px);' },
  { token: 'press', category: 'Motion', css: 'transform: scale(0.98);' },
  { token: 'animate:rise', category: 'Motion', css: 'entrance rise keyframe animation' },
  { token: 'animate:fade', category: 'Motion', css: 'entrance fade keyframe animation' },
  { token: 'animate:pop', category: 'Motion', css: 'spring pop keyframe animation' },
  { token: 'stagger', category: 'Motion', css: 'pure-CSS :nth-child(2..12) 65ms staggered entrance delays' },
  { token: 'collapse-rows', category: 'Motion', css: 'grid-template-rows: 0fr;' },
  { token: 'expand-rows', category: 'Motion', css: 'grid-template-rows: 1fr;' },
  { token: 'allow-discrete', category: 'Motion', css: 'transition-behavior: allow-discrete;' },
  { token: 'interpolate-size', category: 'Motion', css: 'interpolate-size: allow-keywords;' },
  { token: 'scroll-timeline:page/y', category: 'Motion', css: 'scroll-timeline: --page y;' },
  { token: 'view-timeline:reveal', category: 'Motion', css: 'view-timeline-name: --reveal;' },
  { token: 'anim-timeline:view', category: 'Motion', css: 'animation-timeline: view();' },
  { token: 'anim-range:entry', category: 'Motion', css: 'animation-range: entry;' },
  { token: 'group', category: 'Relational', css: 'marks ancestor for `group-hover:` / `group-open:`' },
  { token: 'peer', category: 'Relational', css: 'marks sibling for `peer-invalid:` / `peer-checked:` / `peer-focus:`' },
];

export const STARFALL_UTILITY_MAP: ReadonlyMap<string, StarfallUtilityInfo> = new Map(
  STARFALL_UTILITIES.map((u) => [u.token, u]),
);

export const STARFALL_MODIFIERS: readonly StarfallModifierInfo[] = [
  { prefix: '@sm:', layer: 'sf.states', description: 'Responsive breakpoint (`width >= 640px`).' },
  { prefix: '@md:', layer: 'sf.states', description: 'Responsive breakpoint (`width >= 768px`).' },
  { prefix: '@lg:', layer: 'sf.states', description: 'Responsive breakpoint (`width >= 1024px`).' },
  { prefix: '@xl:', layer: 'sf.states', description: 'Responsive breakpoint (`width >= 1280px`).' },
  { prefix: '@2xl:', layer: 'sf.states', description: 'Responsive breakpoint (`width >= 1536px`).' },
  { prefix: '@cq-xs:', layer: 'sf.states', description: 'Container query (`width >= 240px`).' },
  { prefix: '@cq-sm:', layer: 'sf.states', description: 'Container query (`width >= 340px`).' },
  { prefix: '@cq-md:', layer: 'sf.states', description: 'Container query (`width >= 480px`).' },
  { prefix: '@cq-lg:', layer: 'sf.states', description: 'Container query (`width >= 640px`).' },
  { prefix: '@cq-xl:', layer: 'sf.states', description: 'Container query (`width >= 800px`).' },
  { prefix: '@dark:', layer: 'sf.states', description: 'Dark theme modifier.' },
  { prefix: '@light:', layer: 'sf.states', description: 'Light theme modifier.' },
  { prefix: '@rtl:', layer: 'sf.states', description: 'Right-to-left directional modifier (`:dir(rtl)` / `[dir="rtl"]`).' },
  { prefix: '@ltr:', layer: 'sf.states', description: 'Left-to-right directional modifier (`:dir(ltr)` / `[dir="ltr"]`).' },
  { prefix: 'rtl:', layer: 'sf.states', description: 'Inline right-to-left directional modifier.' },
  { prefix: 'ltr:', layer: 'sf.states', description: 'Inline left-to-right directional modifier.' },
  { prefix: '@motion-safe:', layer: 'sf.states', description: 'Applies when `prefers-reduced-motion: no-preference`.' },
  { prefix: '@motion-reduce:', layer: 'sf.states', description: 'Applies when `prefers-reduced-motion: reduce`.' },
  { prefix: '@forced-colors:', layer: 'sf.states', description: 'Applies when `forced-colors: active` (High Contrast).' },
  { prefix: '@contrast-more:', layer: 'sf.states', description: 'Applies when `prefers-contrast: more`.' },
  { prefix: '@contrast-less:', layer: 'sf.states', description: 'Applies when `prefers-contrast: less`.' },
  { prefix: '@print:', layer: 'sf.states', description: 'Applies inside `@media print`.' },
  { prefix: 'hover:', layer: 'sf.states', description: 'Pointer `:hover` modifier.' },
  { prefix: 'focus:', layer: 'sf.states', description: 'Keyboard `:focus-visible` modifier.' },
  { prefix: 'active:', layer: 'sf.states', description: 'Pointer `:active` modifier.' },
  { prefix: 'disabled:', layer: 'sf.states', description: 'Matches `:disabled`, `[aria-disabled="true"]`, or `[data-disabled]`.' },
  { prefix: 'busy:', layer: 'sf.states', description: 'Matches `[aria-busy="true"]`.' },
  { prefix: 'open:', layer: 'sf.states', description: 'Matches `[open]`, `:popover-open`, `[aria-expanded="true"]`, `[data-state="open"]`.' },
  { prefix: 'closed:', layer: 'sf.states', description: 'Matches `[aria-expanded="false"]`, `[data-state="closed"]`.' },
  { prefix: 'selected:', layer: 'sf.states', description: 'Matches `[aria-selected="true"]`, `[data-selected="true"]`, `[data-state="active"]`.' },
  { prefix: 'pressed:', layer: 'sf.states', description: 'Matches `[aria-pressed="true"]`, `[data-pressed="true"]` (WAI-ARIA toggle buttons).' },
  { prefix: 'checked:', layer: 'sf.states', description: 'Matches `:checked`, `[aria-checked="true"]`, `[data-state="checked"]`.' },
  { prefix: 'invalid:', layer: 'sf.states', description: 'Matches `:invalid`, `[aria-invalid="true"]`, `[data-invalid]`.' },
  { prefix: 'not-disabled:', layer: 'sf.states', description: 'Negated `disabled` state (`:not(...)`).' },
  { prefix: 'not-last:', layer: 'sf.states', description: 'Negated `last` state (`:not(:last-child)`).' },
  { prefix: 'group-hover:', layer: 'sf.states', description: 'Applies when an ancestor with `group` is hovered.' },
  { prefix: 'group-open:', layer: 'sf.states', description: 'Applies when an ancestor with `group` is open.' },
  { prefix: 'peer-invalid:', layer: 'sf.states', description: 'Applies when a preceding `peer` sibling is invalid.' },
  { prefix: 'peer-checked:', layer: 'sf.states', description: 'Applies when a preceding `peer` sibling is checked.' },
  { prefix: 'peer-focus:', layer: 'sf.states', description: 'Applies when a preceding `peer` sibling has focus.' },
  { prefix: '!', layer: 'sf.overrides', description: 'Routes token to `@layer sf.overrides` without CSS `!important` wars.' },
];

const UTILITY_PREFIX_HINTS: Readonly<Record<string, string>> = {
  pad: 'padding', p: 'padding', px: 'padding-inline', py: 'padding-block', ps: 'padding-inline-start', pe: 'padding-inline-end',
  pt: 'padding-top', pr: 'padding-right', pb: 'padding-bottom', pl: 'padding-left',
  m: 'margin', mx: 'margin-inline', my: 'margin-block', ms: 'margin-inline-start', me: 'margin-inline-end', mt: 'margin-top', mr: 'margin-right', mb: 'margin-bottom', ml: 'margin-left',
  gap: 'gap', 'gap-x': 'column-gap', 'gap-y': 'row-gap', 'space-x': 'horizontal child spacing', 'space-y': 'vertical child spacing', 'space-inline': 'logical inline child spacing',
  'fluid-pad': 'fluid clamp() padding', 'fluid-px': 'fluid clamp() padding-inline', 'fluid-py': 'fluid clamp() padding-block', 'fluid-gap': 'fluid clamp() gap', 'fluid-text': 'fluid clamp() font-size',
  w: 'width', 'min-w': 'min-width', 'max-w': 'max-width', h: 'height', 'min-h': 'min-height', 'max-h': 'max-height', size: 'width & height', square: 'width & height', circle: 'circular width & height',
  cols: 'grid-template-columns', rows: 'grid-template-rows', span: 'grid-column span', 'row-span': 'grid-row span', 'auto-grid': 'intrinsic auto-fit grid', order: 'flex/grid order', container: 'named CSS container',
  bg: 'background-color', fg: 'color', color: 'color', 'bg-gradient': 'OKLab gradient background', from: 'OKLab gradient start stop', via: 'OKLab gradient middle stop', to: 'OKLab gradient end stop', gradient: 'OKLab gradient direction',
  text: 'color / font-size / alignment', font: 'font-weight / family', leading: 'line-height', tracking: 'letter-spacing', align: 'text-align', truncate: 'line-clamp / ellipsis', 'line-clamp': 'line-clamp', whitespace: 'white-space',
  border: 'border', 'border-t': 'border-top', 'border-r': 'border-right', 'border-b': 'border-bottom', 'border-l': 'border-left', 'border-x': 'border-inline', 'border-y': 'border-block', 'border-s': 'border-inline-start', 'border-e': 'border-inline-end',
  radius: 'border-radius', 'radius-t': 'top border-radius', 'radius-b': 'bottom border-radius', 'radius-l': 'left border-radius', 'radius-r': 'right border-radius', 'radius-s': 'inline-start border-radius', 'radius-e': 'inline-end border-radius', 'rounded-s': 'inline-start border-radius', 'rounded-e': 'inline-end border-radius',
  ring: 'focus/accent ring box-shadow', shadow: 'OKLab elevation shadow', glow: 'OKLab ambient glow', blur: 'filter blur',
  z: 'z-index', inset: 'inset', 'inset-inline': 'inset-inline', 'inset-block': 'inset-block', start: 'inset-inline-start', end: 'inset-inline-end', top: 'top', right: 'right', bottom: 'bottom', left: 'left',
  overflow: 'overflow', 'overflow-x': 'overflow-x', 'overflow-y': 'overflow-y', scrollbar: 'scrollbar styling',
  outline: 'outline', 'outline-offset': 'outline-offset', accent: 'accent-color', caret: 'caret-color', resize: 'resize', opacity: 'opacity', backdrop: 'backdrop-filter blur',
  animate: 'keyframe animation', delay: 'transition/animation delay', duration: 'transition duration', stagger: 'staggered child entrance delay',
  'anchor-name': 'CSS anchor-name', anchor: 'CSS position-anchor', 'anchor-area': 'CSS position-area', 'anchor-try': 'CSS position-try-fallbacks', 'anchor-visible': 'CSS position-visibility',
  'scroll-timeline': 'CSS scroll-timeline', 'view-timeline': 'CSS view-timeline', 'anim-timeline': 'CSS animation-timeline', 'anim-range': 'CSS animation-range',
  aspect: 'aspect-ratio', fit: 'object-fit', object: 'object-fit', justify: 'justify-content', items: 'align-items', self: 'align-self', shrink: 'flex-shrink',
  cursor: 'cursor', select: 'user-select', pointer: 'pointer-events', isolation: 'isolation', appearance: 'appearance', table: 'table-layout', list: 'list-style-type',
};

/** Expands StarfallCSS `[...]` escape syntax: `\_` -> literal `_`, unescaped `_` -> space, `$foo.bar` -> `var(--sf-foo-bar)`. */
function expandArbitraryCss(raw: string): string {
  const withTokens = raw.replace(/\$([a-zA-Z0-9_.-]+)/g, (_, name: string) => `var(--sf-${name.replace(/\./g, '-')})`);
  let out = '';
  for (let i = 0; i < withTokens.length; i++) {
    if (withTokens[i] === '\\' && withTokens[i + 1] === '_') {
      out += '_';
      i++;
    } else if (withTokens[i] === '_') {
      out += ' ';
    } else {
      out += withTokens[i];
    }
  }
  return out;
}

/**
 * Parses a `data-sf` attribute value into individual tokens with exact character offsets,
 * expanding grouped modifiers like `@md:(hstack between)` and ignoring visual `|` pipes.
 */
export function parseDataSfTokens(attrValue: string, baseOffset = 0): DataSfToken[] {
  const out: DataSfToken[] = [];
  const len = attrValue.length;
  let i = 0;

  const parseChunk = (startIdx: number, endIdx: number, inheritedMods: string[]): void => {
    let pos = startIdx;
    while (pos < endIdx) {
      while (pos < endIdx && /[\s|]/.test(attrValue[pos])) pos++;
      if (pos >= endIdx) break;
      const tokStart = pos;
      let parenDepth = 0;
      let bracketDepth = 0;
      while (pos < endIdx) {
        const ch = attrValue[pos];
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (parenDepth === 0 && bracketDepth === 0 && /[\s|]/.test(ch)) break;
        pos++;
      }
      const raw = attrValue.slice(tokStart, pos);
      if (!raw) continue;

      // Grouped modifiers: `@md:(w:auto px:8)` or `hover:(lift ring:accent)`
      const groupMatch = /^((?:[a-zA-Z0-9_@-]+:)+)\(([\s\S]*)\)$/.exec(raw);
      if (groupMatch) {
        const mods = groupMatch[1].split(':').filter(Boolean);
        const innerStart = tokStart + groupMatch[1].length + 1;
        const innerEnd = pos - 1;
        parseChunk(innerStart, innerEnd, [...inheritedMods, ...mods]);
        continue;
      }

      const mods = [...inheritedMods];
      let rest = raw;
      let isOverride = false;
      if (rest.startsWith('!')) {
        isOverride = true;
        rest = rest.slice(1);
      }

      // Extract leading modifier prefixes (`hover:`, `@md:`, `not-disabled:`, `group-hover:`)
      // while preserving utility `prop:val` colons (`pad:4`, `bg:primary/15`, `$tint:#fff`)
      while (!rest.startsWith('[') && !rest.startsWith('$') && !rest.startsWith('@slot')) {
        const m = /^(@(?:sm|md|lg|xl|2xl|cq-xs|cq-sm|cq-md|cq-lg|cq-xl|dark|light|rtl|ltr|motion-safe|motion-reduce|forced-colors|contrast-more|contrast-less|print|lang\([^)]+\)|[a-zA-Z_-][a-zA-Z0-9_-]*\/(?:xs|sm|md|lg|xl))|cq-(?:xs|sm|md|lg|xl)|rtl|ltr|(?:not-|group-|peer-)?(?:hover|focus|focus-within|active|disabled|busy|loading|open|closed|selected|pressed|checked|current|invalid|has-checked|has-focus|has-invalid|has-open|first|last|odd|even|empty|placeholder)):(.*)$/.exec(rest);
        if (!m) break;
        mods.push(m[1]);
        rest = m[2];
        if (rest.startsWith('!')) {
          isOverride = true;
          rest = rest.slice(1);
        }
      }

      const isArbitrary = rest.startsWith('[') && rest.endsWith(']');
      const isVar = rest.startsWith('$') && rest.includes(':');
      const isSlot = rest.startsWith('@') && !rest.includes(':');
      const parenIdx = !isArbitrary ? rest.indexOf('(') : -1;
      const hasParams = parenIdx > 0 && rest.endsWith(')');
      const base = hasParams ? rest.slice(0, parenIdx) : rest;

      out.push({
        raw,
        base,
        start: baseOffset + tokStart,
        end: baseOffset + pos,
        modifiers: mods,
        isOverride,
        isSlot,
        isVar,
        isArbitrary,
        hasParams,
      });
    }
  };

  parseChunk(i, len, []);
  return out;
}

const MOD_PREFIX_RE = /^(@(?:sm|md|lg|xl|2xl|cq-xs|cq-sm|cq-md|cq-lg|cq-xl|dark|light|rtl|ltr|motion-safe|motion-reduce|forced-colors|contrast-more|contrast-less|print|lang\([^)]+\)|[a-zA-Z_-][a-zA-Z0-9_-]*\/(?:xs|sm|md|lg|xl))|cq-(?:xs|sm|md|lg|xl)|rtl|ltr|(?:not-|group-|peer-)?(?:hover|focus|focus-within|active|disabled|busy|loading|open|closed|selected|pressed|checked|current|invalid|has-checked|has-focus|has-invalid|has-open|first|last|odd|even|empty|placeholder)):(.*)$/;

/** Splits leading `!` and stacked StarfallCSS modifier prefixes (e.g. `@md:hover:!`) from the trailing token stem. */
export function splitDataSfModifierPrefix(raw: string): { modPrefix: string; rest: string } {
  let rest = raw;
  let modPrefix = '';
  if (rest.startsWith('!')) {
    modPrefix += '!';
    rest = rest.slice(1);
  }
  while (!rest.startsWith('[') && !rest.startsWith('$')) {
    const m = MOD_PREFIX_RE.exec(rest);
    if (!m) break;
    modPrefix += `${m[1]}:`;
    rest = m[2];
    if (rest.startsWith('!')) {
      modPrefix += '!';
      rest = rest.slice(1);
    }
  }
  return { modPrefix, rest };
}

function formatColorSuffix(val: string): string {
  const c = parseColor(val.trim());
  if (!c) return '';
  return ` · **Hex** \`${formatHex(c)}\` · **RGB** \`${formatRgb(c)}\` · **OKLCH** \`${formatOklch(c)}\``;
}

/** Explains a single parsed `data-sf` token with its exact StarfallCSS `@layer` tier and CSS/template details. */
export function explainDataSfToken(tok: DataSfToken, index: Index): ExplainedStarfallToken {
  const modNote = tok.modifiers.length > 0 ? ` (${tok.modifiers.join(':')})` : '';

  if (tok.isVar) {
    const colon = tok.base.indexOf(':');
    const name = tok.base.slice(1, colon);
    const val = tok.base.slice(colon + 1);
    return {
      token: tok.raw,
      layer: 'sf.tokens',
      detail: `Inline reactive variable: \`--sf-${name}: ${val};\`${formatColorSuffix(val)}`,
    };
  }

  if (tok.isArbitrary) {
    const inner = expandArbitraryCss(tok.base.slice(1, -1));
    const colon = inner.indexOf(':');
    const colorNote = colon > 0 ? formatColorSuffix(inner.slice(colon + 1)) : '';
    return {
      token: tok.raw,
      layer: tok.isOverride ? 'sf.overrides' : tok.modifiers.length > 0 ? 'sf.states' : 'sf.utilities',
      detail: `Arbitrary declaration: \`${inner};\`${modNote}${colorNote}`,
    };
  }

  if (tok.isSlot) {
    const slotName = tok.base.slice(1);
    const wsSlots = index.find('sf-slot', slotName);
    if (wsSlots.length > 0) {
      return {
        token: tok.raw,
        layer: 'sf.slots',
        detail: `Workspace \`@slot ${slotName}\`${wsSlots[0].context ? ` in \`${wsSlots[0].context}\`` : ''}`,
      };
    }
    const uiOwner = STARFALL_UI_TEMPLATES.find((t) => t.slots.includes(slotName));
    if (uiOwner) {
      return {
        token: tok.raw,
        layer: 'sf.slots',
        detail: `Built-in \`@slot ${slotName}\` of \`${uiOwner.name}\` (\`starfall:ui\`)`,
      };
    }
    return { token: tok.raw, layer: 'sf.slots', detail: `Donut-scoped slot \`@slot ${slotName}\`` };
  }

  // 1. Workspace `@template` (with inherited variants, slots, and reactive `@vars`)
  const wsTpl = index.find('sf-template', tok.base)[0];
  if (wsTpl) {
    const ext = wsTpl.syntax ? ` extends ${wsTpl.syntax}` : '';
    const lineage = new Set<string>([tok.base]);
    const queue = [tok.base];
    for (let hop = 0; hop < 6 && queue.length > 0; hop++) {
      const cur = queue.shift()!;
      const t = index.find('sf-template', cur)[0];
      if (t?.syntax) {
        for (const p of t.syntax.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!lineage.has(p)) { lineage.add(p); queue.push(p); }
        }
      }
    }
    const variants = [...new Set(index.allOfKind('sf-variant').filter((v) => v.context && [...lineage].some((n) => v.context === n || v.context!.startsWith(`${n} (`))).map((v) => v.name))];
    const slots = [...new Set(index.allOfKind('sf-slot').filter((s) => s.context && lineage.has(s.context)).map((s) => `@${s.name}`))];
    const vars = [...new Set(index.allOfKind('scss-var').filter((v) => v.context && [...lineage].some((n) => v.context!.includes(`@template ${n}`))).map((v) => v.name))];
    const extras: string[] = [];
    if (variants.length > 0) extras.push(`Variants: ${variants.slice(0, 8).map((v) => `\`${v}\``).join(', ')}`);
    if (slots.length > 0) extras.push(`Slots: ${slots.slice(0, 8).map((s) => `\`${s}\``).join(', ')}`);
    if (vars.length > 0) extras.push(`Vars: ${vars.slice(0, 8).map((v) => `\`${v}\``).join(', ')}`);
    const suffix = extras.length > 0 ? ` (${extras.join(' · ')})` : '';
    return {
      token: tok.raw,
      layer: 'sf.templates',
      detail: `Workspace \`@template ${tok.base}${wsTpl.params ?? ''}${ext}\`${suffix}`,
    };
  }

  // 2. Built-in `starfall:ui` template
  const uiTpl = STARFALL_UI_MAP.get(tok.base);
  if (uiTpl) {
    return {
      token: tok.raw,
      layer: 'sf.templates',
      detail: `\`starfall:ui\` template \`${uiTpl.name}${uiTpl.params ?? ''}\`: ${uiTpl.description}`,
    };
  }

const COLOR_UTIL_PREFIXES = new Set([
  'bg', 'fg', 'color', 'text', 'border', 'border-t', 'border-r', 'border-b', 'border-l',
  'border-x', 'border-y', 'border-s', 'border-e', 'ring', 'outline', 'accent', 'caret', 'from', 'via', 'to', 'glow',
]);

function resolveThemeColorSuffix(tokenBase: string, index: Index): string {
  const colonIdx = tokenBase.indexOf(':');
  if (colonIdx <= 0) return '';
  const prefix = tokenBase.slice(0, colonIdx);
  if (!COLOR_UTIL_PREFIXES.has(prefix)) return '';
  const rawVal = tokenBase.slice(colonIdx + 1);
  const slashIdx = rawVal.indexOf('/');
  const colorName = (slashIdx > 0 ? rawVal.slice(0, slashIdx) : rawVal).trim();
  if (!colorName || colorName.startsWith('[')) return '';
  const sym = index.find('scss-var', `$color.${colorName}`)[0];
  return sym?.value ? formatColorSuffix(sym.value) : '';
}

  // 3. Canonical utility exact match
  const exactUtil = STARFALL_UTILITY_MAP.get(tok.base);
  if (exactUtil) {
    const colorNote = resolveThemeColorSuffix(tok.base, index);
    return {
      token: tok.raw,
      layer: tok.isOverride ? 'sf.overrides' : tok.modifiers.length > 0 ? 'sf.states' : 'sf.utilities',
      detail: `${exactUtil.category} utility: \`${exactUtil.css}\`${modNote}${colorNote}`,
    };
  }

  // 4. Parameterized utility (`pad:8`, `bg:primary/15`, `-mt:2`, `fluid-text:lg:3xl`, `w:[calc(100%_-_2rem)]`)
  const colonIdx = tok.base.indexOf(':');
  if (colonIdx > 0) {
    const prefix = tok.base.slice(0, colonIdx).replace(/^-/, '');
    const rawVal = tok.base.slice(colonIdx + 1);
    const val = rawVal.startsWith('[') && rawVal.endsWith(']') ? expandArbitraryCss(rawVal.slice(1, -1)) : rawVal;
    if (Object.hasOwn(UTILITY_PREFIX_HINTS, prefix)) {
      const colorNote = resolveThemeColorSuffix(tok.base, index);
      return {
        token: tok.raw,
        layer: tok.isOverride ? 'sf.overrides' : tok.modifiers.length > 0 ? 'sf.states' : 'sf.utilities',
        detail: `Utility \`${UTILITY_PREFIX_HINTS[prefix]}\` = \`${val}\`${modNote}${colorNote}`,
      };
    }
  }

  // 5. Workspace `@variant` or built-in `starfall:ui` variant
  const wsVar = index.find('sf-variant', tok.base)[0];
  if (wsVar) {
    return {
      token: tok.raw,
      layer: 'sf.variants',
      detail: `Workspace \`@variant ${tok.base}\`${wsVar.context ? ` on \`${wsVar.context}\`` : ''}`,
    };
  }
  const uiVarOwner = STARFALL_UI_TEMPLATES.find((t) => t.variants.includes(tok.base));
  if (uiVarOwner) {
    return {
      token: tok.raw,
      layer: 'sf.variants',
      detail: `Built-in variant \`${tok.base}\` (e.g. \`${uiVarOwner.name}\`)`,
    };
  }

  return { token: tok.raw, layer: 'unknown', detail: 'Unrecognized StarfallCSS token' };
}

/**
 * Checks a `data-sf` attribute value for the mandatory WCAG 2.1 AA anti-pattern:
 * pairing `bg:primary` with `text:white` (which fails contrast in dark mode).
 */
export function findDataSfContrastIssue(attrValue: string, attrValueStart: number): {
  bgSpan: { start: number; end: number };
  textSpan: { start: number; end: number };
} | undefined {
  const tokens = parseDataSfTokens(attrValue, attrValueStart);
  const bg = tokens.find((t) => t.modifiers.length === 0 && t.base === 'bg:primary');
  const txt = tokens.find((t) => t.modifiers.length === 0 && t.base === 'text:white');
  if (bg && txt) {
    return {
      bgSpan: { start: bg.start, end: bg.end },
      textSpan: { start: txt.start, end: txt.end },
    };
  }
  return undefined;
}

const DATA_SF_DIAG_RE = /\bdata-sf\s*=\s*(?:\{\s*)?(?:"([^"]*)"|'([^']*)')/g;
const DATA_SF_KEYED_DIAG_RE = /['"]data-sf['"]\s*(?::|=>)\s*(?:"([^"]*)"|'([^']*)')/g;
const SF_CALL_DIAG_RE = /\bsf\s*\(\s*(?:"([^"]*)"|'([^']*)')/g;

/** Finds all `bg:primary` + `text:white` WCAG 2.1 AA contrast issues across `data-sf` attributes, JSX `data-sf={'...'}`, Twig/PHP keyed `'data-sf'` entries, and `sf('...')` calls. */
export function findAllDataSfContrastIssues(src: string): { bgSpan: { start: number; end: number }; textSpan: { start: number; end: number } }[] {
  if (src.length > 2_000_000 || !src.includes('bg:primary') || !src.includes('text:white')) return [];
  const out: { bgSpan: { start: number; end: number }; textSpan: { start: number; end: number } }[] = [];
  const regexes: RegExp[] = [];
  if (src.includes('data-sf')) regexes.push(DATA_SF_DIAG_RE, DATA_SF_KEYED_DIAG_RE);
  if (src.includes('sf(') || src.includes('sf (')) regexes.push(SF_CALL_DIAG_RE);
  for (const re of regexes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      if (out.length >= 200) break;
      const content = m[1] ?? m[2] ?? '';
      if (!content.includes('bg:primary') || !content.includes('text:white')) continue;
      let contentStart: number;
      if (re === DATA_SF_KEYED_DIAG_RE) {
        const sep = /['"]\s*(?::|=>)\s*["']/.exec(m[0]);
        contentStart = m.index + (sep ? sep.index + sep[0].length : 0);
      } else {
        const quoteIdx = m[1] !== undefined ? m[0].indexOf('"') : m[0].indexOf("'");
        contentStart = m.index + quoteIdx + 1;
      }
      const issue = findDataSfContrastIssue(content, contentStart);
      if (issue) out.push(issue);
    }
  }
  return out;
}
