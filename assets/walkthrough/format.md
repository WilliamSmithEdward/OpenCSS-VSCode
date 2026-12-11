### Token-Verified Formatting & Refactorings

OpenCSS ships a zero-dependency formatter that verifies token-stream equivalence before modifying your code, plus quick refactorings:

- **Sort Properties** alphabetically or in Concentric / Box-Model order.
- **Convert `px` <-> `rem`** using `opencss.rootFontSize` (default `16px`).
- **Convert Colors** between Hex, `rgb()`, `hsl()`, and `oklch()`.
- Optionally connect your project's **Stylelint**, **Prettier**, **Biome**, or **Lightning CSS** in trusted workspaces.
