import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callMcpTool, getMcpPrompt, MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS, readMcpResource } from './mcp-tools';
import { createMcpMessageHandler, StdioWorkspaceIndex } from '../mcp-server';

describe('OpenCSS MCP Server (tools, resources, prompts, protocol, confinement)', () => {
  let rootDir: string;
  let workspace: StdioWorkspaceIndex;

  beforeAll(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'opencss-mcp-test-'));
    writeFileSync(
      join(rootDir, 'tokens.css'),
      `:root {\n  --brand: #3f34c2;\n  --ink: #eef2ff;\n  --surface: #0d1426;\n}\n@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }\n@keyframes dead-pulse { to { opacity: 0.5; } }\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'components.css'),
      `@import "./tokens.css";\n@import "./missing.css";\n.card {\n  color: var(--ink);\n  background-color: var(--surface);\n  animation: fade-in 200ms ease;\n  width: calc(100%-16px);\n}\n.static-noop {\n  position: static;\n  z-index: 5;\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'design.sf.css'),
      `@theme {\n  $color.primary: #10b981;\n}\n@interface focus-panel {\n  @slot header;\n}\n@template panel implements focus-panel {\n  @vars { $tint: $color.primary; }\n  @slot header { @apply hstack between; }\n  @variant compact { padding: 8px; }\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'index.html'),
      `<button data-sf="ui-btn | bg:primary text:white">Bad</button>\n`,
      'utf8',
    );

    workspace = new StdioWorkspaceIndex([rootDir]);
    workspace.refresh(true);
  });

  afterAll(() => {
    rmSync(rootDir, { recursive: true, force: true });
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
    const lintData = lintRes.result as { diagnostics: { code: string }[] };
    expect(lintData.diagnostics.some((d) => d.code === 'calc-spacing')).toBe(true);
    expect(lintData.diagnostics.some((d) => d.code === 'ineffective-property')).toBe(true);
    expect(lintData.diagnostics.some((d) => d.code === 'broken-import')).toBe(true);

    // Markup StarfallCSS WCAG lint
    const markupLint = callMcpTool('opencss_lint', { filePath: 'index.html' }, workspace);
    expect((markupLint.result as { warningCount: number }).warningCount).toBe(1);

    // Workspace dead code catches unused @keyframes dead-pulse, ineffective z-index, and broken import
    const deadRes = callMcpTool('opencss_dead_code', {}, workspace);
    const deadData = deadRes.result as { findings: { code: string; message: string }[] };
    expect(deadData.findings.some((f) => f.code === 'unused-symbol' && f.message.includes('dead-pulse'))).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'ineffective-property')).toBe(true);
    expect(deadData.findings.some((f) => f.code === 'broken-import')).toBe(true);

    // Symbol lookup enriches Starfall @template with variants, slots, and @vars
    const tplLookup = callMcpTool('opencss_lookup_symbol', { query: 'panel', kind: 'sf-template' }, workspace);
    const tpl = (tplLookup.result as { symbols: Record<string, unknown>[] }).symbols[0];
    expect(tpl.name).toBe('panel');
    expect(tpl.variants).toEqual(['compact']);
    expect(tpl.slots).toEqual(['@header']);
    expect(tpl.vars).toEqual(['$tint']);

    // Reference lookup finds --ink in both tokens.css and components.css
    const refRes = callMcpTool('opencss_find_references', { symbol: '--ink' }, workspace);
    expect((refRes.result as { totalReferences: number }).totalReferences).toBe(2);
  });

  it('computes contrast, specificity, Starfall explanation, and token-verified formatting', () => {
    const contrast = callMcpTool('opencss_check_contrast', { foreground: '--ink', background: '--surface' }, workspace);
    const cData = contrast.result as { ratio: number; passes: { aaNormal: boolean; aaaNormal: boolean } };
    expect(cData.ratio).toBeGreaterThan(12);
    expect(cData.passes.aaNormal).toBe(true);
    expect(cData.passes.aaaNormal).toBe(true);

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
  });

  it('blocks path traversal outside workspace roots and speaks MCP 2025-06-18 JSON-RPC 2.0', () => {
    const escape = callMcpTool('opencss_lint', { filePath: '../../../etc/passwd' }, workspace);
    expect(escape.isError).toBe(true);

    // Resources & Prompts
    const summary = readMcpResource('opencss://workspace/summary', workspace);
    expect(JSON.parse(summary!.text).stylesheetCount).toBe(3);
    const schema = readMcpResource('opencss://workspace/starfall-schema', workspace);
    expect(JSON.parse(schema!.text).interfaces[0].name).toBe('focus-panel');
    expect(getMcpPrompt('audit-css-dead-code', {})?.messages[0].content.text).toContain('opencss_dead_code');

    // Full JSON-RPC 2.0 handshake + structuredContent output
    const handle = createMcpMessageHandler(workspace, '1.2.0');
    const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.serverInfo.name).toBe('opencss');

    const call = handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'opencss_check_contrast', arguments: { foreground: '#ffffff', background: '#000000' } },
    }) as { result: { structuredContent: { ratio: number }; content: { text: string }[] } };
    expect(call.result.structuredContent.ratio).toBe(21);
    expect(call.result.content[0].text).toContain('"ratio": 21');
  });
});
