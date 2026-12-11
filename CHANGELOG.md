# Changelog

All notable changes to OpenCSS will be documented in this file.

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
