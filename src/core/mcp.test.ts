import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callMcpTool, getMcpPrompt, MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, readMcpResource } from './mcp-tools';
import { createMcpMessageHandler, resolveWorkspaceRoots, StdioWorkspaceIndex } from '../mcp-server';

describe('OpenCSS MCP Server (tools, resources, prompts, protocol, confinement)', () => {
  let rootDir: string;
  let rootDir2: string;
  let workspace: StdioWorkspaceIndex;

  beforeAll(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'opencss-mcp-test-'));
    rootDir2 = mkdtempSync(join(tmpdir(), 'opencss-mcp-root2-'));
    writeFileSync(
      join(rootDir, 'tokens.css'),
      `:root {\n  --brand: #3f34c2;\n  --ink: #eef2ff;\n  --surface: #0d1426;\n  --js-only-var: #22c55e;\n  --truly-dead-var: #ef4444;\n}\n@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }\n@keyframes dead-pulse { to { opacity: 0.5; } }\n@keyframes commented-kf { to { opacity: 0.2; } }\n/* animation: commented-kf 1s; */\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'components.css'),
      `@import "./tokens.css";\n@import "./missing.css";\n.card {\n  color: var(--ink);\n  background-color: var(--surface);\n  animation: fade-in 200ms ease;\n  width: calc(100%-16px);\n}\n.orphan-banner {\n  color: red;\n}\n.static-noop {\n  position: static;\n  z-index: 5;\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'Button.module.css'),
      `.btn-primary { color: white; }\n.dead-mod-class { opacity: 0.4; }\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'Button.tsx'),
      `import styles from './Button.module.css';\nexport const Btn = () => <button className={styles.btnPrimary} style={{ color: 'var(--js-only-var)' }}>OK</button>;\n`,
      'utf8',
    );
    mkdirSync(join(rootDir, 'sub dir'));
    writeFileSync(
      join(rootDir, 'sub dir', 'spaced.css'),
      `@keyframes spaced-orphan { to { opacity: 0; } }\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'design.sf.css'),
      `@theme {\n  $color.primary: #10b981;\n}\n@interface focus-panel {\n  @slot header;\n}\n@template panel implements focus-panel {\n  @vars { $tint: $color.primary; }\n  @slot header { @apply hstack between; }\n  @variant compact { padding: 8px; }\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'index.html'),
      `<div class="card" data-sf="panel compact"><span data-sf="@header">Hi</span><button data-sf="ui-btn | bg:primary text:white">Bad</button></div>\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir2, 'tokens.css'),
      `:root { --root2-accent: #f97316; }\n`,
      'utf8',
    );

    workspace = new StdioWorkspaceIndex([rootDir]);
    workspace.refresh(true);
  });

  afterAll(() => {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(rootDir2, { recursive: true, force: true });
  });

  it('exposes 8 read-only tools, 3 resources, and 3 prompts with valid schemas', () => {
    expect(MCP_TOOLS).toHaveLength(8);
    for (const t of MCP_TOOLS) {
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.annotations.destructiveHint).toBe(false);
      expect(t.annotations.idempotentHint).toBe(true);
    }
    expect(MCP_RESOURCES).toHaveLength(3);
    expect(MCP_PROMPTS).toHaveLength(3);
  });

  it('runs opencss_lint, opencss_dead_code, opencss_lookup_symbol, and opencss_find_references accurately', () => {
    const lintRes = callMcpTool('opencss_lint', { filePath: 'components.css' }, workspace);
    expect(lintRes.isError).toBeUndefined();
    const lintData = lintRes.result as { diagnostics: { code: string }[]; truncated: boolean };
    expect(lintData.truncated).toBe(false);
    expect(lintData.diagnostics.some((d) => d.code === 'calc-spacing')).toBe(true);
    expect(lintData.diagnostics.some((d) => d.code === 'ineffective-property')).toBe(true);
    expect(lintData.diagnostics.some((d) => d.code === 'broken-import')).toBe(true);

    // Path with spaces properly excludes self-URI when checking dead symbols
    const spacedLint = callMcpTool('opencss_lint', { filePath: 'sub dir/spaced.css' }, workspace);
    expect((spacedLint.result as { diagnostics: { code: string }[] }).diagnostics.some((d) => d.code === 'unused-symbol')).toBe(true);

    // Markup StarfallCSS WCAG lint (both file and inline dialect: 'markup' with sf())
    const markupLint = callMcpTool('opencss_lint', { filePath: 'index.html' }, workspace);
    expect((markupLint.result as { warningCount: number }).warningCount).toBe(1);
    const inlineMarkup = callMcpTool('opencss_lint', { code: `const x = sf('bg:primary text:white');`, dialect: 'markup' }, workspace);
    expect((inlineMarkup.result as { warningCount: number }).warningCount).toBe(1);

    // Workspace dead code catches unused @keyframes (even when commented-out!), CSS Module dead class, ineffective z-index, and broken import
    const deadRes = callMcpTool('opencss_dead_code', {}, workspace);
    const deadData = deadRes.result as { findings: { code: string; message: string }[] };
    expect(deadData.findings.some((f) => f.code === 'unused-symbol' && f.message.includes('dead-pulse'))).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'unused-symbol' && f.message.includes('commented-kf'))).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'unused-symbol' && f.message.includes('spaced-orphan'))).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'unused-symbol' && f.message.includes('.dead-mod-class'))).toBe(true);
    expect(deadData.findings.some((f) => f.message.includes('.btn-primary'))).toBe(false);
    expect(deadData.findings.some((f) => f.code === 'ineffective-property')).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'broken-import')).toBe(true);

    // Cross-stack dead selectors & custom properties check HTML + TSX
    const deepDead = callMcpTool('opencss_dead_code', { includeSelectors: true, includeCustomProperties: true }, workspace);
    const deepList = (deepDead.result as { findings: { code: string; message: string }[] }).findings;
    expect(deepList.some((f) => f.code === 'unused-selector' && f.message.includes('.orphan-banner'))).toBe(true);
    expect(deepList.some((f) => f.code === 'unused-selector' && f.message.includes('.card'))).toBe(false);
    expect(deepList.some((f) => f.code === 'unused-custom-property' && f.message.includes('--truly-dead-var'))).toBe(true);
    expect(deepList.some((f) => f.code === 'unused-custom-property' && f.message.includes('--js-only-var'))).toBe(false);

    // Symbol lookup enriches Starfall @template with variants, slots, and @vars
    const tplLookup = callMcpTool('opencss_lookup_symbol', { query: 'panel', kind: 'sf-template' }, workspace);
    const tpl = (tplLookup.result as { symbols: Record<string, unknown>[] }).symbols[0];
    expect(tpl.name).toBe('panel');
    expect(tpl.variants).toEqual(['compact']);
    expect(tpl.slots).toEqual(['@header']);
    expect(tpl.vars).toEqual(['$tint']);

    // Reference lookup finds --ink across stylesheets, `@interface focus-panel`, and cross-stack markup usages
    const refRes = callMcpTool('opencss_find_references', { symbol: '--ink' }, workspace);
    expect((refRes.result as { totalReferences: number }).totalReferences).toBe(2);

    const ifaceRefs = callMcpTool('opencss_find_references', { symbol: 'focus-panel' }, workspace);
    expect((ifaceRefs.result as { totalReferences: number }).totalReferences).toBeGreaterThanOrEqual(2);

    const cardRefs = callMcpTool('opencss_find_references', { symbol: '.card' }, workspace);
    const cardList = (cardRefs.result as { references: { file: string; inMarkup?: boolean }[] }).references;
    expect(cardList.some((r) => r.file === 'components.css' && !r.inMarkup)).toBe(true);
    expect(cardList.some((r) => r.file === 'index.html' && r.inMarkup === true)).toBe(true);

    const cardStyleOnly = callMcpTool('opencss_find_references', { symbol: '.card', includeMarkup: false }, workspace);
    expect((cardStyleOnly.result as { references: { inMarkup?: boolean }[] }).references.every((r) => !r.inMarkup)).toBe(true);

    const slotRefs = callMcpTool('opencss_find_references', { symbol: '@header' }, workspace);
    expect((slotRefs.result as { references: { inMarkup?: boolean }[] }).references.some((r) => r.inMarkup === true)).toBe(true);

    // CSS Module camelCase reference lookup finds `styles.btnPrimary` in Button.tsx
    const modRefs = callMcpTool('opencss_find_references', { symbol: '.btn-primary' }, workspace);
    expect((modRefs.result as { references: { file: string; inMarkup?: boolean }[] }).references.some((r) => r.file === 'Button.tsx' && r.inMarkup === true)).toBe(true);

    const oversized = callMcpTool('opencss_find_references', { symbol: 'a'.repeat(300) }, workspace);
    expect(oversized.isError).toBe(true);
  });

  it('computes contrast (including chained $var and translucent background note), specificity, Starfall explanation, and token-verified formatting', () => {
    const contrast = callMcpTool('opencss_check_contrast', { foreground: '--ink', background: '--surface' }, workspace);
    const cData = contrast.result as { ratio: number; passes: { aaNormal: boolean; aaaNormal: boolean } };
    expect(cData.ratio).toBeGreaterThan(12);
    expect(cData.passes.aaNormal).toBe(true);
    expect(cData.passes.aaaNormal).toBe(true);

    // Chained Starfall `$tint -> $color.primary -> #10b981` + translucent background flag
    const chained = callMcpTool('opencss_check_contrast', { foreground: '$tint', background: 'rgba(13, 20, 38, 0.5)' }, workspace);
    const chData = chained.result as { backgroundHasAlpha?: boolean; foreground: { hex: string; resolved: string } };
    expect(chData.foreground.hex).toBe('#10b981');
    expect(chData.foreground.resolved).toContain('$color.primary');
    expect(chData.backgroundHasAlpha).toBe(true);

    const spec = callMcpTool('opencss_explain_specificity', { selectors: ['.btn:where(.primary)', '#nav .btn:hover', 'a'] }, workspace);
    expect((spec.result as { winner: string }).winner).toBe('#nav .btn:hover');

    const sf = callMcpTool('opencss_explain_starfall', { attribute: 'panel compact | bg:primary/15 | !pad:0' }, workspace);
    const sfData = sf.result as { tokens: { layer: string; detail: string }[] };
    expect(sfData.tokens[0].layer).toBe('sf.templates');
    expect(sfData.tokens[1].layer).toBe('sf.variants');
    expect(sfData.tokens[2].detail).toContain('#10b981');
    expect(sfData.tokens[3].layer).toBe('sf.overrides');

    const fmt = callMcpTool('opencss_format', { code: '.a{color:red;display:flex;}', sortOrder: 'alphabetical' }, workspace);
    expect((fmt.result as { formatted: string }).formatted).toContain('  color: red;\n  display: flex;');

    const fmtRules = callMcpTool('opencss_format', { code: '.z{padding:4px;display:flex;} :root{--a:1;}', sortOrder: 'concentric', sortRules: true }, workspace);
    const fmtRulesOut = (fmtRules.result as { formatted: string }).formatted;
    expect(fmtRulesOut.indexOf(':root')).toBeLessThan(fmtRulesOut.indexOf('.z'));
    expect(fmtRulesOut.indexOf('display: flex')).toBeLessThan(fmtRulesOut.indexOf('padding: 4px'));
  });

  it('blocks path traversal, disambiguates multi-root workspaces, and speaks hardened MCP 2025-06-18 JSON-RPC 2.0', () => {
    const escape = callMcpTool('opencss_lint', { filePath: '../../../etc/passwd' }, workspace);
    expect(escape.isError).toBe(true);

    // Explicit empty OPENCSS_WORKSPACE_ROOTS stays empty instead of falling back to process.cwd()
    expect(resolveWorkspaceRoots([], { OPENCSS_WORKSPACE_ROOTS: '[]' })).toEqual([]);
    expect(resolveWorkspaceRoots([], { OPENCSS_WORKSPACE_ROOTS: JSON.stringify([rootDir]) })).toHaveLength(1);

    // Multi-root disambiguation: two roots with identically named `tokens.css`
    const multi = new StdioWorkspaceIndex([rootDir, rootDir2]);
    multi.refresh(true);
    const multiSummary = JSON.parse(readMcpResource('opencss://workspace/summary', multi)!.text) as { files: string[] };
    const tokenPaths = multiSummary.files.filter((f) => f.endsWith('/tokens.css'));
    expect(tokenPaths).toHaveLength(2);
    expect(new Set(tokenPaths).size).toBe(2);
    expect(callMcpTool('opencss_lint', { filePath: tokenPaths[1] }, multi).isError).toBeUndefined();

    // Resources & Prompts
    const summary = readMcpResource('opencss://workspace/summary', workspace);
    expect(JSON.parse(summary!.text).stylesheetCount).toBe(5);
    const schema = readMcpResource('opencss://workspace/starfall-schema', workspace);
    expect(JSON.parse(schema!.text).interfaces[0].name).toBe('focus-panel');
    expect(getMcpPrompt('audit-css-dead-code', {})?.messages[0].content.text).toContain('opencss_dead_code');

    // Full JSON-RPC 2.0 handshake, resources/templates/list, structuredContent, and malformed payload rejection
    const handle = createMcpMessageHandler(workspace, '1.2.0');
    const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.serverInfo.name).toBe('opencss');

    const templates = handle({ jsonrpc: '2.0', id: 2, method: 'resources/templates/list' }) as {
      result: { resourceTemplates: unknown[] };
    };
    expect(templates.result.resourceTemplates).toEqual([]);

    const badBatch = handle([]) as { error: { code: number } };
    expect(badBatch.error.code).toBe(-32600);

    const protoPrompt = handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'prompts/get',
      params: { name: 'audit-css-dead-code', arguments: { __proto__: 'polluted', undeclaredKey: 'ignored', filePath: 'components.css' } },
    }) as { result: { messages: { content: { text: string } }[] } };
    expect(protoPrompt.result.messages[0].content.text).toContain('components.css');
    expect(protoPrompt.result.messages[0].content.text).not.toContain('ignored');

    const call = handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'opencss_check_contrast', arguments: { foreground: '#ffffff', background: '#000000' } },
    }) as { result: { structuredContent: { ratio: number }; content: { text: string }[] } };
    expect(call.result.structuredContent.ratio).toBe(21);
    expect(call.result.content[0].text).toContain('"ratio": 21');
  });
});
