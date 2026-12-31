/**
 * Schema-driven, native-themed OpenCSS Settings webview page.
 * Protected by a strict nonce CSP and kept in live two-way sync with
 * `vscode.workspace.getConfiguration('opencss')`.
 */
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { DEFAULT_SEVERITY, DIAGNOSTIC_CODES } from './core/checks';
import { activeFolder } from './launchpad';

type ControlType = 'boolean' | 'string' | 'number' | 'enum' | 'stringArray' | 'severityMap';

interface SettingItem {
  key: string;
  label: string;
  description: string;
  type: ControlType;
  defaultValue: unknown;
  options?: { value: string; label: string }[];
  placeholder?: string;
  min?: number;
}

interface Section {
  id: string;
  title: string;
  subtitle: string;
  items: SettingItem[];
}

export const SECTIONS: Section[] = [
  {
    id: 'general',
    title: 'General & Baseline',
    subtitle: 'Baseline compatibility target, root font size for px/rem conversions, and markup adjacency.',
    items: [
      {
        key: 'target',
        label: 'Baseline Compatibility Target',
        description: 'Flag CSS features newer than the selected Baseline level.',
        type: 'enum',
        defaultValue: 'latest',
        options: [
          { value: 'latest', label: 'Latest (No Baseline warnings)' },
          { value: 'newly-available', label: 'Baseline Newly Available' },
          { value: 'widely-available', label: 'Baseline Widely Available' },
        ],
      },
      {
        key: 'rootFontSize',
        label: 'Root Font Size (px)',
        description: 'Base font size used for rem <-> px hover previews, inlay hints, and conversions.',
        type: 'number',
        defaultValue: 16,
        min: 1,
      },
      {
        key: 'markupIntegration',
        label: 'HTML / JSX / Vue / Svelte / Astro Integration',
        description: 'Provide CSS class and custom property completion, hover, and Go to Definition inside markup files.',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'indexing',
    title: 'Indexing & Excludes',
    subtitle: 'Control workspace stylesheet scanning, file size limits, and exclude patterns.',
    items: [
      { key: 'index.maxFileSize', label: 'Max Indexed File Size (bytes)', description: 'Skip stylesheets larger than this size during workspace indexing.', type: 'number', defaultValue: 1000000, min: 1000 },
      {
        key: 'index.exclude',
        label: 'Index Exclude Globs',
        description: 'Comma-separated glob patterns excluded from workspace indexing.',
        type: 'stringArray',
        defaultValue: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/public/assets/**', '**/public/build/**', '**/public/bundles/**', '**/.next/**', '**/.nuxt/**', '**/coverage/**', '**/*.min.css'],
        placeholder: '**/vendor/**',
      },
      {
        key: 'diagnostics.exclude',
        label: 'Diagnostics Exclude Globs',
        description: 'Comma-separated glob patterns excluded from diagnostics (still indexed for navigation).',
        type: 'stringArray',
        defaultValue: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/public/assets/**', '**/public/build/**', '**/public/bundles/**', '**/*.min.css'],
        placeholder: '**/*.generated.css',
      },
    ],
  },
  {
    id: 'diagnostics',
    title: 'Diagnostics',
    subtitle: 'Built-in conservative checks, scope, and per-rule severity overrides.',
    items: [
      { key: 'diagnostics.enable', label: 'Enable Diagnostics', description: 'Report syntax, structural, Baseline, and semantic problems.', type: 'boolean', defaultValue: true },
      {
        key: 'diagnostics.scope',
        label: 'Diagnostics Scope',
        description: 'Analyze open files only, or sweep every workspace stylesheet in the background.',
        type: 'enum',
        defaultValue: 'open',
        options: [{ value: 'open', label: 'Open Files' }, { value: 'workspace', label: 'Entire Workspace' }],
      },
      { key: 'diagnostics.problems', label: 'Enable Semantic Checks', description: 'Report unknown properties, duplicates, empty rulesets, shorthand overrides, and WCAG contrast.', type: 'boolean', defaultValue: true },
      { key: 'diagnostics.severity', label: 'Per-Rule Severity Overrides', description: 'Override severity per built-in rule code.', type: 'severityMap', defaultValue: {} },
    ],
  },
  {
    id: 'formatting',
    title: 'Formatting & Sorting',
    subtitle: 'Token-verified built-in formatter, property sort order, and import updates.',
    items: [
      {
        key: 'format.engine',
        label: 'Formatting Engine',
        description: 'Choose built-in token-verified OpenCSS formatter, Prettier, or Biome.',
        type: 'enum',
        defaultValue: 'opencss',
        options: [
          { value: 'opencss', label: 'OpenCSS (Built-in)' },
          { value: 'prettier', label: 'Prettier' },
          { value: 'biome', label: 'Biome' },
        ],
      },
      {
        key: 'format.sortOrder',
        label: 'Property Sort Order',
        description: 'Ordering used by Sort CSS Properties and the rule sorting refactoring.',
        type: 'enum',
        defaultValue: 'concentric',
        options: [
          { value: 'concentric', label: 'Concentric (Outside-In Box Model)' },
          { value: 'alphabetical', label: 'Alphabetical (A-Z)' },
        ],
      },
      { key: 'format.newlineBetweenRules', label: 'Blank Line Between Top-Level Rules', description: 'Insert an empty line between top-level CSS rules when formatting.', type: 'boolean', defaultValue: true },
      {
        key: 'files.updateImportsOnMove',
        label: 'Update Imports on File Move',
        description: 'Rewrite relative @import / @use / @forward paths when moving stylesheets.',
        type: 'enum',
        defaultValue: 'prompt',
        options: [
          { value: 'prompt', label: 'Ask First' },
          { value: 'always', label: 'Always' },
          { value: 'never', label: 'Never' },
        ],
      },
    ],
  },
  {
    id: 'hints',
    title: 'Inlay Hints & CodeLens',
    subtitle: 'Inline previews for custom properties, rem equivalents, reference counts, and specificity.',
    items: [
      { key: 'inlayHints.customPropertyValues', label: 'Custom Property Value Inlay Hints', description: 'Show resolved values next to var(--token) references.', type: 'boolean', defaultValue: true },
      { key: 'inlayHints.pxEquivalent', label: 'Pixel Equivalent Inlay Hints', description: 'Show computed pixel values next to rem lengths.', type: 'boolean', defaultValue: false },
      { key: 'codeLens.references', label: 'Reference Count CodeLens', description: 'Show reference counts on custom properties, @keyframes, and SCSS mixins/functions.', type: 'boolean', defaultValue: true },
      { key: 'codeLens.specificity', label: 'Selector Specificity CodeLens', description: 'Show Selectors Level 4 (A, B, C) specificity above CSS rules.', type: 'boolean', defaultValue: false },
    ],
  },
  {
    id: 'tools',
    title: 'External Tools & MCP Server',
    subtitle: 'Optional Stylelint, Prettier, Biome, Lightning CSS, and StarfallCSS CLI integration (trusted workspaces), plus the built-in MCP server.',
    items: [
      {
        key: 'stylelint.run',
        label: 'Stylelint Execution',
        description: 'Run Stylelint automatically on save or manually via Analyse Workspace.',
        type: 'enum',
        defaultValue: 'never',
        options: [{ value: 'never', label: 'Never (Manual Only)' }, { value: 'onSave', label: 'On Save' }],
      },
      { key: 'stylelint.command', label: 'Stylelint Command Override', description: 'Custom Stylelint CLI command (trusted workspaces only).', type: 'string', defaultValue: '', placeholder: 'stylelint' },
      { key: 'prettier.command', label: 'Prettier Command Override', description: 'Custom Prettier CLI command (trusted workspaces only).', type: 'string', defaultValue: '', placeholder: 'prettier' },
      { key: 'biome.command', label: 'Biome Command Override', description: 'Custom Biome CLI command (trusted workspaces only).', type: 'string', defaultValue: '', placeholder: 'biome' },
      { key: 'lightningcss.command', label: 'Lightning CSS Command Override', description: 'Custom Lightning CSS CLI command (trusted workspaces only).', type: 'string', defaultValue: '', placeholder: 'lightningcss' },
      {
        key: 'starfall.check',
        label: 'StarfallCSS CLI Check',
        description: 'Run `starfall check` automatically on save or manually via command (trusted workspaces only).',
        type: 'enum',
        defaultValue: 'never',
        options: [{ value: 'never', label: 'Never (Manual Only)' }, { value: 'onSave', label: 'On Save' }],
      },
      { key: 'starfall.command', label: 'StarfallCSS Command Override', description: 'Custom StarfallCSS CLI command (trusted workspaces only).', type: 'string', defaultValue: '', placeholder: 'starfall' },
      { key: 'starfall.strict', label: 'StarfallCSS Strict Check Mode', description: 'Pass --strict to starfall check (treat warnings as errors).', type: 'boolean', defaultValue: false },
      { key: 'mcp.enable', label: 'Built-in MCP Server (AI Agents)', description: 'Expose OpenCSS Model Context Protocol (MCP) tools, resources, and prompts to VS Code AI agents.', type: 'boolean', defaultValue: true },
    ],
  },
];

function snapshotValues(): Record<string, unknown> {
  const cfg = vscode.workspace.getConfiguration('opencss', activeFolder()?.uri);
  const out: Record<string, unknown> = {};
  for (const sec of SECTIONS) {
    for (const item of sec.items) {
      out[item.key] = cfg.get(item.key, item.defaultValue);
    }
  }
  return out;
}

function renderHtml(nonce: string, cspSource: string): string {
  const schemaJson = JSON.stringify(SECTIONS).replace(/</g, '\\u003c');
  const codesJson = JSON.stringify([...DIAGNOSTIC_CODES, 'broken-import']).replace(/</g, '\\u003c');
  const defaultsJson = JSON.stringify({ ...DEFAULT_SEVERITY, 'broken-import': 'warning' }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>OpenCSS Settings</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 24px 32px; max-width: 900px; }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 6px; }
  .lead { color: var(--vscode-descriptionForeground); margin: 0 0 24px; }
  section { margin-bottom: 28px; padding-bottom: 18px; border-bottom: 1px solid var(--vscode-panel-border); }
  h2 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
  .sub { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 0 0 14px; }
  .row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 10px 0; }
  .meta { flex: 1; }
  .label { font-weight: 500; margin-bottom: 2px; }
  .desc { color: var(--vscode-descriptionForeground); font-size: 12px; }
  input[type="text"], input[type="number"], select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 5px 8px; border-radius: 3px; min-width: 220px; }
  input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--vscode-focusBorder); }
  .sev-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; margin-top: 8px; }
  .sev-item { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }
  .sev-item select { min-width: 96px; padding: 3px 6px; }
</style>
</head>
<body>
  <h1>OpenCSS Settings</h1>
  <p class="lead">Changes save immediately to your workspace or user configuration.</p>
  <div id="root"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const SECTIONS = ${schemaJson};
    const CODES = ${codesJson};
    const DEFAULTS = ${defaultsJson};
    let values = {};

    function render() {
      const root = document.getElementById('root');
      root.innerHTML = '';
      for (const sec of SECTIONS) {
        const el = document.createElement('section');
        el.innerHTML = '<h2></h2><p class="sub"></p>';
        el.querySelector('h2').textContent = sec.title;
        el.querySelector('.sub').textContent = sec.subtitle;
        for (const item of sec.items) {
          const row = document.createElement('div');
          row.className = 'row';
          const meta = document.createElement('div');
          meta.className = 'meta';
          const lbl = document.createElement('div');
          lbl.className = 'label';
          lbl.textContent = item.label;
          const desc = document.createElement('div');
          desc.className = 'desc';
          desc.textContent = item.description;
          meta.append(lbl, desc);

          const val = values[item.key] !== undefined ? values[item.key] : item.defaultValue;
          if (item.type === 'boolean') {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(val);
            cb.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: cb.checked }));
            row.append(meta, cb);
          } else if (item.type === 'enum') {
            const sel = document.createElement('select');
            for (const opt of item.options || []) {
              const o = document.createElement('option');
              o.value = opt.value;
              o.textContent = opt.label;
              o.selected = opt.value === val;
              sel.append(o);
            }
            sel.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: sel.value }));
            row.append(meta, sel);
          } else if (item.type === 'number') {
            const inp = document.createElement('input');
            inp.type = 'number';
            if (item.min !== undefined) inp.min = String(item.min);
            inp.value = String(val);
            inp.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: Number(inp.value) }));
            row.append(meta, inp);
          } else if (item.type === 'string') {
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.placeholder = item.placeholder || '';
            inp.value = String(val || '');
            inp.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: inp.value }));
            row.append(meta, inp);
          } else if (item.type === 'stringArray') {
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.placeholder = item.placeholder || '';
            inp.value = Array.isArray(val) ? val.join(', ') : '';
            inp.addEventListener('change', () => {
              const list = inp.value.split(',').map((s) => s.trim()).filter(Boolean);
              vscode.postMessage({ type: 'set', key: item.key, value: list });
            });
            row.append(meta, inp);
          } else if (item.type === 'severityMap') {
            const map = Object.assign({}, val || {});
            const grid = document.createElement('div');
            grid.className = 'sev-grid';
            for (const code of CODES) {
              const cell = document.createElement('div');
              cell.className = 'sev-item';
              const span = document.createElement('span');
              span.textContent = code;
              const sel = document.createElement('select');
              for (const lvl of ['', 'error', 'warning', 'info', 'hint', 'off']) {
                const o = document.createElement('option');
                o.value = lvl;
                o.textContent = lvl || ('default (' + (DEFAULTS[code] || 'warning') + ')');
                o.selected = (map[code] || '') === lvl;
                sel.append(o);
              }
              sel.addEventListener('change', () => {
                if (sel.value) map[code] = sel.value;
                else delete map[code];
                vscode.postMessage({ type: 'set', key: item.key, value: map });
              });
              cell.append(span, sel);
              grid.append(cell);
            }
            meta.append(grid);
            row.append(meta);
          }
          el.append(row);
        }
        root.append(el);
      }
    }

    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'sync') {
        values = e.data.values || {};
        render();
      }
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}

export function registerSettingsPage(): { disposables: vscode.Disposable[]; isOpen: () => boolean } {
  let panel: vscode.WebviewPanel | undefined;
  let panelListeners: vscode.Disposable[] = [];

  const disposePanelListeners = (): void => {
    for (const d of panelListeners) d.dispose();
    panelListeners = [];
  };

  const sync = (): void => {
    if (panel) void panel.webview.postMessage({ type: 'sync', values: snapshotValues() });
  };

  const openCmd = vscode.commands.registerCommand('opencss.openSettings', () => {
    if (panel) {
      panel.reveal(vscode.ViewColumn.Active);
      sync();
      return;
    }
    const nextPanel = vscode.window.createWebviewPanel(
      'opencss.settings',
      vscode.l10n.t('OpenCSS Settings'),
      vscode.ViewColumn.Active,
      { enableScripts: true },
    );
    panel = nextPanel;
    const nonce = randomBytes(16).toString('base64');
    nextPanel.webview.html = renderHtml(nonce, nextPanel.webview.cspSource);
    panelListeners = [
      nextPanel.webview.onDidReceiveMessage(async (msg: { type?: string; key?: string; value?: unknown }) => {
        if (panel !== nextPanel) return;
        if (msg.type === 'ready') {
          sync();
        } else if (msg.type === 'set' && typeof msg.key === 'string') {
          const cfg = vscode.workspace.getConfiguration('opencss', activeFolder()?.uri);
          const target = vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
          await cfg.update(msg.key, msg.value, target);
        }
      }),
      nextPanel.onDidDispose(() => {
        if (panel === nextPanel) panel = undefined;
        disposePanelListeners();
      }),
    ];
  });

  const cfgWatch = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('opencss')) sync();
  });

  return {
    disposables: [
      openCmd,
      cfgWatch,
      new vscode.Disposable(() => {
        disposePanelListeners();
        panel?.dispose();
        panel = undefined;
      }),
    ],
    isOpen: () => panel !== undefined,
  };
}
