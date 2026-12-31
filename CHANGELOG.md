# Changelog

All notable changes to OpenCSS will be documented in this file.

## Unreleased

- **Eliminate remaining stale contrast lints during uncommitted Copilot edits**:
  - Guarded disk-based `starfall check` runs when any stylesheet (`.sf.css`, `.sf`, `.css`) or `starfall.config.*` in the folder has uncommitted (`isDirty`) edits, broadened invalidation and `onSave` triggers to include `.css` and `starfall.config.*`, added per-file mutation sequence tracking (`fileLastMutated`) and superseded-run cancellation (`starfallPending`), cleared stale CLI diagnostics when already-dirty files open, and triggered automatic debounced re-checks on clean rollbacks (`Undo` / `Discard` or closing a dirty tab without saving).
  - Normalized Windows file URI casing across `Workspace` (`openDocs`, `index`, `styleWordIndex`, `diskDocs`) and `DiagnosticCollection` (`setDiags`, `sweepWorkspaceDiagnostics`) so differing drive-letter or path casings never leave zombie disk-backed contrast diagnostics or stale `$color.*` / `--*` token entries alongside open edits; tightened `isRealDocumentUri` to reject query/fragment virtual URIs.
  - Hardened built-in `low-contrast` checks to prefer current-document and `@theme` / `@theme dark` tokens, reset earlier color literals when overridden by non-static values (`currentColor`, `linear-gradient(...)`), and honor StarfallCSS `@contrast-ignore;` and `@contrast-role non-text;` directives.
- **Surface dead CSS diagnostics in the VS Code Problems pane**:
  - Upgraded default severities for dead-CSS rules from `hint`/`off` (which VS Code hides from the Problems pane) to Problems-pane-visible severities while keeping `DiagnosticTag.Unnecessary` dimming (`empty-ruleset`, `ineffective-property`, `unused-symbol` -> `warning`; cross-stack `unused-selector` and `unused-custom-property` -> `info`, conservatively gated on a complete non-truncated workspace code index and skipping `--sf-*`, `--vscode-*`, and utility-escaped selectors).
  - Updated **OpenCSS: Audit Dead CSS Across Workspace** (`opencss.auditDeadCss`) to populate the Problems pane (`OpenCSS (Dead CSS)` collection without duplicating open-file entries) with generation-guarded auto-revalidation, folder-removal cleanup, and a **Clear Dead CSS Audit** (`opencss.clearDeadCssAudit`) command.
  - Unified check options across diagnostics and quick fixes (`buildCheckOptions`) so CSS Module and cross-stack dead-CSS quick fixes always match active diagnostics, and displayed per-rule default severities in the OpenCSS Settings webview.
- **Logical CSS Rule & Property Sorting (`Sort Properties and Rules`)**:
  - Added **Sort Properties and Rules** (`opencss.sortPropertiesAndRules`) to the CSS/SCSS/Less/PostCSS/Starfall right-click editor context menu, Command Palette, Launchpad, and MCP `opencss_format` (`sortRules: true`).
  - Sorts stylesheet statements logically across cascade-aware tiers (prelude `@charset`/`@namespace`/`@layer` order/`@use`/`@import`, tokens & resets, definitions, base elements, components grouped by BEM root including `:is()`/`:where()` selectors with LVHA interactive pseudo-class order, IDs, layered/conditional `@media` breakpoints with mobile-first ascending and desktop-first descending plus `@media print` last, `@starting-style`, and `@keyframes`, plus parent-before-child StarfallCSS `@template` and `@slot`/`@variant`/`@state` sectioning) while sorting declarations inside every rule and at-rule block with token/comment multiset verification, comment preservation, pinned `all` and shorthand-before-longhand cascade stabilization, single-line block preservation, `#region` folding barriers, duplicate-selector cascade order, keyframe stop preservation, and SCSS control-flow safety.

## 1.2.3

- **Cross-stack dead-CSS engine & exact 53-bit `WordIndex`**:
  - Added exact O(1) 53-bit inverted word-hash indexing (`WordIndex` with `fileHas()`, eliminating multi-file 256-bit Bloom collisions) across both stylesheets and background-indexed workspace HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP/JS/TS files, with comment masking (`maskSpans`) so commented-out usages no longer hide dead CSS and debounced open-file hashing (`staleCode`).
  - Added automatic dead CSS Module class detection (`*.module.{css,scss,less,pcss}`) with `camelCase` lookup (`styles.btnPrimary`), full `:global(...)` / `:global .x` / `:global { ... }` exemption, element-qualified and chained selector support, `DiagnosticTag.Unnecessary`, and 1-click removal quick fixes.
  - Added opt-in cross-stack `unused-selector` (unreferenced `.class`, `#id`, and Starfall `@template`/`@variant`/`@slot` respecting `@default` and `@use`), JS/HTML-aware `unused-custom-property` and `@keyframes` checks, plus **OpenCSS: Audit Dead CSS Across Workspace** (`opencss.auditDeadCss`) in the Command Palette and Launchpad.
  - Expanded stylesheet dead-code checks: empty wrapper at-rules (`@media`, `@supports`, `@container`, `@scope`, `@starting-style`), unused `sass:*` and aliased SCSS `@use` namespaces (without false positives on side-effect local partials), unused private SCSS `$_*` variables, unused `container-name` and `container:` shorthands, unused Starfall `@interface` contracts, dead duplicate property overrides across identical sibling rules (preserving `!important` and progressive fallbacks), and expanded `ineffective-property` no-ops (`display: contents`, `vertical-align` on block/flex/grid, `float` on absolute/fixed, `border-style: none|hidden` with `border-width`/`border-color`, `overflow: visible` with `resize` or 2-value `text-overflow: ellipsis`).
  - Upgraded MCP `opencss_dead_code` (with CSS Modules, `includeSelectors`, and JS/TS-aware `includeCustomProperties`) and `opencss_find_references` (exact `codeWordIndex.fileHas()` lookup and CSS Module `camelCase` TSX/JS matches).

## 1.2.2

- **Eliminated remaining stale VS Code diagnostic paths across Stylelint, StarfallCSS CLI, built-in diagnostics, and workspace indexing**:
  - Guarded async Stylelint and `starfall check` CLI completions with open-document version/dirty snapshots and run-generation counters so in-flight runs never overwrite live dirty buffers, and queued trailing re-runs for rapid saves instead of dropping them.
  - Normalized Windows drive-letter casing when matching/clearing CLI diagnostics and added lifecycle watchers (`FileSystemWatcher` for external disk edits/deletes, `onDidDeleteFiles`, `onDidRenameFiles`, `onDidChangeWorkspaceFolders`, and config toggles); editing a `.sf.css` / `.sf` file now clears dependent Starfall CLI diagnostics immediately, and `starfall.check = onSave` now covers Blade, JS, and TS files.
  - Refreshed open markup diagnostics on configuration changes (including `opencss.markupIntegration`) and applied `diagnostics.exclude` to markup checks; cleared diagnostics on language-mode switches to non-CSS/markup, on closing `untitled:` or markup documents in `'workspace'` scope, and on file deletes/renames/creates.
  - Fixed an async race where `sweepWorkspaceDiagnostics` could overwrite newly opened/edited tabs with on-disk text, honored per-folder `opencss.diagnostics.scope` in multi-root workspaces, reset `workspace.indexed` during re-scans, purged deleted/rejected/oversized files from the workspace index, and cleared stale TODO decorations and status-bar items on language switches and split-pane visibility changes.

## 1.2.1

- Omit `cwd` from `McpStdioServerDefinition` so VS Code no longer flags the built-in OpenCSS MCP server as "Partially supported" (`workingDirectoryNotPortable`); all workspace roots continue to be passed explicitly via `OPENCSS_WORKSPACE_ROOTS`.
- Add `"onStartupFinished"` activation (with zero idle status-bar clutter or empty-window disk scans) so the OpenCSS MCP server appears immediately in VS Code's `Chat: Open Customizations -> MCP Servers` list even before opening a stylesheet.
- Add `opencss.mcp.enable` to `capabilities.untrustedWorkspaces.restrictedConfigurations`, allow-list only declared prompt arguments in `prompts/get`, and keep workspace roots empty when `OPENCSS_WORKSPACE_ROOTS` is explicitly `"[]"`.

## 1.2.0

- **Built-in Model Context Protocol (MCP) Server**: Exposes a zero-dependency stdio MCP server (`2025-06-18` / `2025-03-26` / `2024-11-05`) natively to VS Code (`vscode.lm.registerMcpServerDefinitionProvider`, `opencss.mcp.enable`) with 8 read-only tools (`opencss_lint`, `opencss_dead_code`, `opencss_lookup_symbol`, `opencss_check_contrast`, `opencss_explain_specificity`, `opencss_explain_starfall`, `opencss_find_references`, `opencss_format`), 3 workspace resources (`summary`, `tokens`, `starfall-schema`), 3 workflow prompts, cross-stack stylesheet + markup (`HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP`) reference search, multi-root workspace support, strict canonical workspace-root confinement, and an **OpenCSS: Copy MCP Server Configuration** command for external AI agents.
- **Expanded dead-code detection & linting**:
  - Added conservative same-rule `ineffective-property` checks (`position: static` + `z-index`/offsets, `display: inline` + width/height/vertical margins, `display: block|inline` + flex/grid properties, `text-overflow: ellipsis` without `overflow`) with safe single-line/multi-line 1-click removal quick fixes.
  - Added Bloom-filter-backed workspace dead-code detection (`unused-symbol` with `DiagnosticTag.Unnecessary` and safe 1-click removal quick fixes for unreferenced `@keyframes`, SCSS `@mixin`/`@function`/`%placeholder`, and Starfall `@macro`; plus opt-in `unused-custom-property` with quick fix).
  - Added `broken-import` diagnostics for missing relative `@import` / `@use` / `@forward` / `composes` targets, plus Settings webview sync for all rules and options.
  - Added `invalid-hex-color`, `unknown-at-rule` (with quick fix), `unknown-pseudo` (with quick fix), and `unknown-custom-property` (no-fallback `var(--*)` when workspace is indexed).
  - Fixed `unknown-keyframe` to check `animation:` shorthand (not just `animation-name`), extended `low-contrast` to single-color `background:` shorthand and `$token` colors, upgraded `calc-spacing` + its quick fix and `Fix All` to support nested parentheses (`calc(var(--w)+10px)`) and unnecessary ineffective properties, fixed nested `empty-ruleset` quick fixes and `tokenAt()` cursor-boundary navigation, and added `opencss.starfall.strict` + 1-based column ranges to `starfall check --json`.
- **StarfallCSS DX polish**: Enabled `data-sf` utility completions after stacked modifier/`!` prefixes (`hover:li`, `@md:pa`, `!pad`) and `@` modifiers alongside `@slot`s, enriched `data-sf` workspace `@template` hovers with inherited variants/slots/`@vars`, added Hex/RGB/OKLCH color previews to `$var:#hex`, `[prop:#hex]`, and `@theme`-resolved color utilities (`bg:primary/15`, `border:accent`), added compiled `@layer`/`@scope` hover previews on `.sf.css` `@slot`/`@variant`, added Starfall Interfaces (`@interface`) and SCSS Placeholders (`%*`) to the Design Tokens Explorer (plus Find All References / Rename for `@interface`), and extended inline WCAG contrast warnings to Twig/PHP keyed `'data-sf'`, JSX `data-sf={'...'}`, and `sf('...')` calls.
- **Live unsaved-buffer diagnostic refresh**: Flush and broadcast workspace index changes on debounced in-memory stylesheet edits (so cross-file `low-contrast` and token diagnostics immediately reflect unapplied Copilot edits or rollbacks) and clear stale on-disk Stylelint / `starfall check` diagnostics as soon as a file buffer changes in memory.

## 1.1.4

- Ignore virtual diff/snapshot document URI schemes (such as Copilot Edits before-snapshots and `git:` diff panes) during diagnostics, workspace indexing, TODO highlighting, CodeLenses, inlay hints, code actions, and rename so only the working file ("after" state, or the reverted file on rollback) reports diagnostics without duplicates.
- Preserve open markup StarfallCSS WCAG contrast diagnostics during workspace diagnostic sweeps when `opencss.diagnostics.scope` is `'open'`, and guard on-save external CLI runners to `file` URIs.
- **StarfallCSS v1.8.5 - v1.8.6 parity**: Added markup adjacency (completion, hover, Go to Definition) for Twig hashes (`{ 'data-sf': '...' }`), PHP FormBuilder arrays (`['data-sf' => '...']`), JS keyed objects, and object-literal/PHP-array class properties (`className:`, `*ClassName:`, `*_class_name:`, `class:`), and excluded compiled framework asset directories (`**/public/assets/**`, `**/public/build/**`, `**/public/bundles/**`) from default indexing and diagnostics.

## 1.1.3

- **StarfallCSS v1.8.3 parity**: Added `@contrast-ignore` and `@contrast-role non-text` directives, generalized `@interface @require` hover docs, `$color.focus` default theme token, `--sf-btn-radius` on `ui-btn`, `data-sf-slot` attribute and generic `sf.template<...>()`, `sfTemplate()`, `sf.slot()` markup adjacency, plus regression coverage for nested `@slot` inside `@cq(...)` and `@md`.
- Upgraded dev/test toolchain to `@vscode/test-electron` 4.0.0 and ESM-only `fast-check` 5.0.1.

## 1.1.2

- **StarfallCSS v1.7.0 parity**: Added `@interface` contracts (`implements`, `@require`, hover, completion, Go to Definition), `@abstract template` blueprints, `@contrast-bg`, `@contains`, `@slot required`, `@for`/`@each` loops, `@rtl`/`@ltr`, `@forced-colors`, `@contrast-more`/`@contrast-less`, `@cq(...)`, `@lang(...)`, `@theme bridge`/`all`/`density:compact` (plus nested `@theme` groups without false warnings), semantic `$z.*` and `$sys.*` tokens, logical/anchor/scroll-timeline/`allow-discrete`/`interpolate-size` utilities, `@<name>/sm:` named container and `rtl:`/`ltr:`/`@forced-colors:`/`@lang(...):` modifiers, `sfSlot(...)` markup adjacency, and 1-based `column` parsing in `starfall check --json`.

## 1.1.1

- **StarfallCSS v1.2.1 parity**: Added `@raw(<tier>)` and `@starting` directives, `@layer sf.<tier>` / `@raw(` cascade-tier completions, `@state pressed` and `pressed:` modifier, `@slot @name` attribute-only slot indexing, updated `middle` flex centering, Rung 4 `[prop:val]` / `key:[val]` (`\_` and `$token`) hover expansion, and structured `starfall check --json` diagnostic + conflict parsing (covering v1.1.0-v1.2.1 diagnostics with automatic v1.0.x text fallback).

## 1.1.0

- **Full StarfallCSS integration (`.sf.css` / `.sf`)**: First-class dialect support with `//` comments, dotted `$color.primary` / `$radius.2xl` tokens, `@template` inheritance (`extends`), `@block` (with parent block completion on `extends`), `@parent`, `@slot`, compound and grouped `@variant`, `@default`, `@state` (all 23 states with compiled CSS selectors), bare and initialized `@vars`, `@macro`, `@theme`, `@apply`, all 28 `|` pipe filters, live `$color.*` swatches, token-verified formatting, and 3 StarfallCSS snippets.
- **Tight `data-sf` and `sf()` markup intelligence**: Completions (workspace + all 23 built-in `starfall:ui` templates, scoped/inherited variants, `@slot`s, reactive `$var:` properties, canonical utilities, and modifiers), 8-tier `@layer` hovers, Go to Definition into `.sf.css`, inline WCAG 2.1 AA warning + 1-click quick fix for `bg:primary` + `text:white` -> `bg:brand text:on-brand`, and a zero-dependency **StarfallCSS: Explain data-sf Attribute** command across HTML, JSX, TSX, Vue, Svelte, Astro, PHP, Twig, Blade, JS, and TS.
- **Explorer & CLI**: Added Starfall Templates and Macros groups to the Design Tokens & Symbols Explorer plus optional trusted-workspace `starfall check` CLI integration (`opencss.starfall.check`, `opencss.starfall.command`, `opencss.starfallCheck`).

## 1.0.3

- Automated OIDC Trusted Publishing in CI to both the Visual Studio Code Marketplace and Open VSX (publishing the exact scanned and SLSA-attested `.vsix` from each release).

## 1.0.2

- **Stability & crash hardening**: Prevent Extension Host `EPIPE` crashes in external tool runners (`prettier`/`biome`/`stylelint`), track and kill active child processes on deactivate, sanitize invalid `opencss.rootFontSize` values, and handle stale/deleted files gracefully in the Token Explorer.
- **Memory & cache hardening**: Replace the unbounded-byte disk doc cache with a 64-entry / 4 MB true LRU cache, enforce a 4 MB open-document parse guard on giant generated bundles, cap stored symbol previews/values, clear all workspace/provider/webview caches and listeners on dispose, and drop `retainContextWhenHidden` on the Settings webview.
- **Renderer & algorithmic protection**: Cap per-document colors, CodeLenses, diagnostics, TODO decorations, links, folding ranges, outline symbols, and completion lists; switch markup adjacency to a bounded window; add `CancellationToken` checks to async providers; debounce/batch file-watcher indexing; and eliminate `O(N^2)` / exponential / ReDoS edge cases in `lexer.ts`, `format.ts`, `specificity.ts`, `ranges.ts`, `checks.ts`, `glob.ts`, `color.ts`, and `words.ts`.

## 1.0.1

- Keep color hover tooltip width consistent with VS Code's built-in color picker by fixing lazy list continuation on `WCAG 2.1 Contrast` and formatting literal, custom-property, and fallback color hover lines compactly.
- Guard `color-mix(...)` in `provideColorPresentations` so dragging the color picker does not replace `color-mix()` expressions with a static color.

## 1.0.0

- Initial release of OpenCSS: zero-dependency CSS, SCSS, Less, CSS Modules, PostCSS, and Tailwind CSS language intelligence.
- Full CSS Color 4 picker & converter (Hex, RGB, HSL, HWB, Lab, LCH, OKLab, OKLCH, Display-P3, live `color-mix()` evaluation, resolved `var(--token)` swatches, and WCAG 2.1 contrast ratios).
- Selectors Level 4 `(A, B, C)` specificity calculator with nested `&` resolution, `:is()`/`:where()`/`:not()`/`:has()`/`:nth-child(... of S)`, pseudo-class/element docs, and optional Specificity CodeLens.
- Design Tokens & Symbols Explorer (`--*`, `@layer`, `@keyframes`, `@container`, SCSS `$vars`/`@mixin`/`@function`, Less `@vars`), Launchpad, Welcome Walkthrough, 25 modern CSS snippets, and native-themed OpenCSS Settings webview.
- Conservative diagnostics, Baseline compatibility checks, quick fixes & refactorings (Concentric/alphabetical property sorting, `px <-> rem`, color format conversions, extract/inline `--var`, combine/expand box longhands, Fix All), token-verified formatting, Paste with `@import`/`@use`, file move import updates, and HTML/JSX/TSX/Vue/Svelte/Astro/PHP cross-file class & custom property navigation.
- Verified on 50 real-world open-source CSS/SCSS/Less/PostCSS/Tailwind repositories (9,625 files, 41.26 MB, 489,063 symbols, 100.0% clean parse across all 9,613 valid stylesheets, 0 formatter refusals, 0 crashes).
