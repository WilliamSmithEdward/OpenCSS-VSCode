# OpenCSS

[![Marketplace version](https://vsmarketplacebadges.dev/version-short/WilliamSmithE.opencss.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.opencss)
[![Installs](https://vsmarketplacebadges.dev/installs-short/WilliamSmithE.opencss.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.opencss)
[![Rating](https://vsmarketplacebadges.dev/rating-short/WilliamSmithE.opencss.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.opencss&ssr=false#review-details)
[![CI](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/ci.yml)
[![Security](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/security.yml)
[![Malware scan](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/malware-scan.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/actions/workflows/malware-scan.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/WilliamSmithEdward/OpenCSS-VSCode/badge)](https://scorecard.dev/viewer/?uri=github.com/WilliamSmithEdward/OpenCSS-VSCode)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/WilliamSmithEdward/OpenCSS-VSCode/blob/main/LICENSE)

Fast, MIT-licensed CSS, SCSS, Less, CSS Modules, PostCSS, Tailwind CSS, and
[StarfallCSS](https://williamsmithedward.github.io/StarfallCSS/) language
intelligence, Design Tokens Explorer, CSS Color 4 picker, specificity
calculator, Baseline compatibility and dead-code linting, token-verified
formatter, and built-in MCP server for VS Code, with zero third-party runtime
dependencies, no account, no telemetry, and no paid tier.

## Features

- **Modern CSS & Adjacencies**: Full support for CSS Nesting (`&`), `@layer`,
  `@container`, `@scope`, `@property`, `@starting-style`, `@keyframes`,
  `@font-face`, `@supports`, `@media` range syntax, CSS Custom Properties
  (`--*`), Tailwind CSS v3/v4 directives (`@theme`, `@utility`, `@apply`,
  escaped utility selectors), CSS Modules (`composes`), SCSS (`$variables`,
  `@mixin`, `@include`, `@function`, `@use`, `@forward`, `%placeholders`,
  nested properties, `#{...}` interpolation), Less (`@variables`, `@{...}`),
  and [StarfallCSS](https://williamsmithedward.github.io/StarfallCSS/) (`.sf.css`
  / `.sf` `@template` inheritance, `@block`, `@parent`, `@slot`, `@variant`,
  `@state`, `@vars`, `@macro`, `|` pipe filters, built-in `starfall:ui`
  primitives, `data-sf` / `sf()` markup IntelliSense, 8-tier `@layer` explainer,
  WCAG contrast checks, and optional trusted-workspace `starfall check` CLI).
- **Color 4 & WCAG Accessibility**: Native VS Code color picker and inline
  swatches for Hex, `rgb()`, `hsl()`, `hwb()`, `oklab()`, `oklch()`, named
  colors, and resolved `var(--color-token)` references, with live Hex / RGB /
  HSL / OKLCH conversions and automatic WCAG 2.1 contrast ratio checks
  (`AAA` / `AA` / `AA Large` / `Fail`) whenever `color` and `background-color`
  appear in the same rule.
- **Specificity & Unit Intelligence**: Hover any selector (including nested `&`
  chains, `:is()`, `:where()`, `:not()`, `:has()`, and `:nth-child(... of S)`)
  to see its exact Selectors Level 4 `(A, B, C)` specificity, or enable
  **Specificity CodeLens**. Hover `rem` / `px` values for instant conversions
  using `opencss.rootFontSize`, with one-click `px <-> rem` refactorings.
- **Design Tokens Explorer & Cross-File Navigation**: Dedicated Activity Bar
  view browsing every `--custom-property`, `@layer`, `@keyframes`, `@container`,
  and SCSS `$variable` / `@mixin` across the workspace; Bloom-filter accelerated
  Find All References, Go to Definition, Outline, fuzzy Workspace Symbols,
  Document Links, Folding, Smart Select, TODO highlights, and safe cross-file
  Rename.
- **HTML / JSX / TSX / Vue / Svelte / Astro / Twig / PHP Adjacency**: Instant
  CSS class, `var(--token)`, and StarfallCSS `data-sf` / `sf()` completion,
  hover preview, WCAG contrast checks, and Go to Definition directly from
  markup files.
- **Conservative Diagnostics, Dead-Code Auditing & Refactorings**: Syntax checks,
  `@property` and `calc()` structural validation, Baseline target gating
  (`widely-available`, `newly-available`, `latest`), conservative semantic and
  cross-stack dead-code checks surfaced directly in the Problems pane
  (`unknown-property`, `unknown-at-rule`, `unknown-pseudo`,
  `unknown-custom-property`, `invalid-hex-color`, `duplicate-property`,
  `empty-ruleset`, `ineffective-property`, `unused-symbol` including CSS Module
  classes, `unused-selector`, `unused-custom-property`, `broken-import`,
  `zero-unit`, `shorthand-override`, `deprecated-property`, `unknown-keyframe`,
  `low-contrast`, `important-usage` with `/* opencss-ignore-next-line */` and
  per-rule severity overrides), **Audit Dead CSS Across Workspace** command,
  **Sort Properties and Rules** (cascade-aware logical rule ordering with
  BEM/LVHA grouping and breakpoint sorting plus Concentric or alphabetical
  property sorting), color format conversion, extract to `--custom-property`,
  shorthand combining, and `@import` / `@use` organizing.
- **Token-Verified Formatting & External Tools**: Built-in CSS/SCSS/Less
  formatter that verifies exact token-stream equivalence before emitting edits,
  plus optional Stylelint, Prettier, and Biome integration (trusted workspaces
  only), relative import updates on file move/rename, Launchpad, Walkthrough,
  25 modern CSS snippets, and a native-themed **OpenCSS Settings** webview.

## Performance

Verified across **50 major open-source CSS, SCSS, Less, PostCSS, and Tailwind repositories** (**9,625 files (9,613 valid), 41.26 MB, 489,063 indexed symbols, 100.0% clean parse across all valid stylesheets, up to 32.0 MB/s cold indexing throughput, 0 formatter refusals, 0 crashes**; full 50-repo report in [docs/corpus-runs.md](docs/corpus-runs.md)):

| Repository | Files | Clean Parse | Size | Throughput | Hover p99 | Completion p99 | Parse p99 | Check p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bootstrap | 166 | 100.0% | 0.46 MB | 5.8 MB/s | 0.188 ms | 0.212 ms | 0.855 ms | 0.300 ms |
| bulma | 272 | 100.0% | 6.13 MB | 20.6 MB/s | 0.226 ms | 6.243 ms | 16.164 ms | 4.869 ms |
| carbon | 1,374 | 100.0% | 2.39 MB | 4.9 MB/s | 0.288 ms | 0.200 ms | 0.532 ms | 0.296 ms |
| daisyui | 112 | 100.0% | 0.35 MB | 6.0 MB/s | 0.068 ms | 0.536 ms | 1.364 ms | 0.487 ms |
| font-awesome | 61 | 100.0% | 1.25 MB | 15.5 MB/s | 0.507 ms | 1.684 ms | 10.820 ms | 4.132 ms |
| govuk-frontend | 327 | 100.0% | 0.29 MB | 2.3 MB/s | 0.232 ms | 0.190 ms | 0.740 ms | 0.493 ms |
| mantine | 373 | 100.0% | 0.53 MB | 3.5 MB/s | 0.080 ms | 0.875 ms | 1.022 ms | 0.453 ms |
| mdc-web | 736 | 100.0% | 3.01 MB | 11.0 MB/s | 0.099 ms | 0.190 ms | 0.688 ms | 0.354 ms |
| open-props | 84 | 100.0% | 0.15 MB | 3.9 MB/s | 0.086 ms | 0.681 ms | 4.346 ms | 1.482 ms |
| pico | 173 | 100.0% | 10.21 MB | 32.0 MB/s | 0.114 ms | 6.193 ms | 11.219 ms | 2.662 ms |
| postcss-plugins | 1,958 | 100.0%* | 4.05 MB | 5.8 MB/s | 0.100 ms | 2.171 ms | 0.702 ms | 0.285 ms |
| radix-themes | 153 | 100.0% | 0.35 MB | 5.2 MB/s | 0.127 ms | 1.275 ms | 1.682 ms | 0.678 ms |
| spectrum-css | 261 | 100.0% | 1.12 MB | 9.0 MB/s | 0.170 ms | 1.894 ms | 1.650 ms | 0.719 ms |
| tabler | 234 | 100.0% | 0.79 MB | 7.5 MB/s | 0.164 ms | 0.646 ms | 1.536 ms | 0.521 ms |
| uikit | 230 | 100.0% | 1.17 MB | 9.8 MB/s | 0.056 ms | 0.435 ms | 2.903 ms | 1.069 ms |
| uswds | 683 | 100.0% | 0.78 MB | 3.6 MB/s | 0.275 ms | 0.325 ms | 0.602 ms | 0.275 ms |

\*Excludes 12 intentionally invalid syntax-error test fixtures in `less.js` and `postcss-plugins`.

## Built-in MCP Server (AI Agents)

OpenCSS bundles a zero-dependency **Model Context Protocol (MCP)** server (`2025-06-18` / `2025-03-26` / `2024-11-05`) registered automatically with VS Code via `vscode.lm.registerMcpServerDefinitionProvider` (`opencss.mcpServer`, toggleable via `opencss.mcp.enable`). It launches using VS Code's built-in Node runtime over stdio with strict workspace-root path confinement and zero open ports.

- **8 Read-Only MCP Tools (`readOnlyHint: true`, structured output):**
  - `opencss_lint`: Lint CSS, SCSS, Less, PostCSS, `.sf.css`, or HTML/JSX/Twig/PHP StarfallCSS markup.
  - `opencss_dead_code`: Workspace-wide audit for unused `@keyframes`, SCSS `@mixin`/`@function`/`%placeholder`/`$_var`/`@use`, `container-name`, Starfall `@macro`/`@interface`, dead CSS Module classes, empty rulesets & wrapper at-rules, ineffective no-op properties, dead sibling overrides, broken imports, and optional cross-stack `includeSelectors` / `includeCustomProperties`.
  - `opencss_lookup_symbol`: Search design tokens (`--*` with resolved `var()` chains), classes, IDs, and StarfallCSS `@template`/`@interface`/`@macro`/`@slot`/`@variant` schemas.
  - `opencss_check_contrast`: Exact WCAG 2.1 contrast ratio, AA/AAA ratings, and CSS Color 4 conversions (supports `--token` and `$color.*` lookup).
  - `opencss_explain_specificity`: Selectors Level 4 `(a, b, c)` calculation and cascade ranking.
  - `opencss_explain_starfall`: Full 8-tier `@layer` breakdown, resolved `@theme` colors, and WCAG checks for `data-sf` / `sf()` attributes.
  - `opencss_find_references`: Cross-stack workspace reference search across stylesheets and HTML/JSX/TSX/Vue/Svelte/Astro/Twig/PHP markup.
  - `opencss_format`: Token-verified CSS/SCSS/Less/`.sf.css` formatter with optional concentric/alphabetical property sorting and logical rule sorting (`sortRules`).
- **3 MCP Resources:** `opencss://workspace/summary`, `opencss://workspace/tokens`, `opencss://workspace/starfall-schema`.
- **3 MCP Prompts:** `audit-css-dead-code`, `audit-wcag-contrast`, `inspect-starfall-design-system`.
- Run **OpenCSS: Copy MCP Server Configuration** (or click it in the Launchpad) to use the same bundled MCP server from external MCP clients.

## Developing

```bash
npm install
npm run check             # type check, build, l10n check, unit & property tests
npm run test:integration  # real VS Code host integration suite
npm run l10n              # regenerate l10n/bundle.l10n.json
node scripts/icon.js      # regenerate assets/opencss.png
```

## License

MIT. See [LICENSE](LICENSE).
