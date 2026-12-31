import * as assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { OpenCssApi } from '../extension';

suite('OpenCSS VS Code integration', () => {
  let api: OpenCssApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<OpenCssApi>('WilliamSmithE.opencss');
    assert.ok(ext, 'OpenCSS extension should be loaded');
    api = await ext.activate();
    await api.ready();
  });

  test('indexes CSS, SCSS, and Less workspace stylesheets and symbols', () => {
    const stats = api.stats();
    assert.ok(stats.files >= 4, `Expected at least 4 indexed stylesheets, got ${stats.files}`);
    assert.ok(stats.symbols >= 10, `Expected at least 10 indexed symbols, got ${stats.symbols}`);
  });

  test('provides hover, definition, completion, signature help, colors, outline, rename, and TODOs on components.css', async () => {
    const files = await vscode.workspace.findFiles('**/components.css');
    assert.strictEqual(files.length, 1);
    const doc = await vscode.workspace.openTextDocument(files[0]);
    await vscode.window.showTextDocument(doc);
    const text = doc.getText();

    // Hover & Go to Definition on var(--brand-primary)
    const varIdx = text.indexOf('--brand-primary');
    assert.ok(varIdx > 0);
    const varPos = doc.positionAt(varIdx + 3);

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, varPos);
    assert.ok(hovers && hovers.length > 0, 'Hover should resolve --brand-primary');
    const hoverMd = hovers[0].contents.map((c) => (typeof c === 'string' ? c : c.value)).join('\n');
    assert.ok(hoverMd.includes('oklch(0.55 0.22 262)'), `Expected OKLCH value in hover, got: ${hoverMd}`);

    const defs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', doc.uri, varPos);
    assert.ok(defs && defs.length > 0, 'Definition should navigate to tokens.css');
    assert.ok(defs[0].uri.fsPath.endsWith('tokens.css'));

    // Color provider picks up resolved var(--brand-primary)
    const colors = await vscode.commands.executeCommand<vscode.ColorInformation[]>('vscode.executeDocumentColorProvider', doc.uri);
    assert.ok(colors && colors.length > 0, 'Color provider should return resolved color swatches');

    // Signature help inside clamp()
    const clampPos = doc.positionAt(text.indexOf('2vw') + 1);
    const sig = await vscode.commands.executeCommand<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', doc.uri, clampPos);
    assert.ok(sig && sig.signatures.length > 0, 'Signature help should activate inside clamp()');

    // Outline, Workspace Symbols, Folding, Semantic Tokens, TODOs, Rename
    const outline = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', doc.uri);
    assert.ok(outline && outline.length > 0, 'Outline should list rules and at-rules');

    const wsSyms = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', 'brand');
    assert.ok(wsSyms && wsSyms.some((s) => s.name === '--brand-primary'), 'Workspace symbols should find --brand-primary');

    const folds = await vscode.commands.executeCommand<vscode.FoldingRange[]>('vscode.executeFoldingRangeProvider', doc.uri);
    assert.ok(folds && folds.length > 0, 'Folding ranges should be provided');

    const tokens = await vscode.commands.executeCommand<vscode.SemanticTokens>('vscode.provideDocumentSemanticTokens', doc.uri);
    assert.ok(tokens && tokens.data.length > 0, 'Semantic tokens should be provided');

    const todos = api.todos(doc.uri);
    assert.ok(todos.length >= 1, 'TODO comment should be highlighted');

    const edits = await vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', doc.uri, varPos, '--accent-primary');
    assert.ok(edits && edits.size > 0, 'Rename should produce cross-file workspace edits');
  });

  test('provides HTML markup adjacency hover and definition to stylesheets', async () => {
    const files = await vscode.workspace.findFiles('**/index.html');
    assert.strictEqual(files.length, 1);
    const doc = await vscode.workspace.openTextDocument(files[0]);
    const text = doc.getText();
    const clsPos = doc.positionAt(text.indexOf('card-title') + 2);
    const defs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', doc.uri, clsPos);
    assert.ok(defs && defs.some((d) => d.uri.fsPath.endsWith('components.css')), 'HTML class should jump to components.css');
  });

  test('opens native-themed OpenCSS Settings webview', async () => {
    await vscode.commands.executeCommand('opencss.openSettings');
    assert.strictEqual(api.settingsOpen(), true);
  });

  test('ignores virtual diff/snapshot URI schemes for diagnostics and workspace indexing', async () => {
    const scheme = 'chat-editing-snapshot-text-model';
    const reg = vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: () => '.before-only { bogus-prop: 1px; }',
    });
    try {
      const filesBefore = api.stats().files;
      const virtualUri = vscode.Uri.parse(`${scheme}:///before/components.css`);
      const doc = await vscode.workspace.openTextDocument(virtualUri);
      await vscode.languages.setTextDocumentLanguage(doc, 'css');
      await new Promise((r) => setTimeout(r, 250));
      const openCssDiags = vscode.languages.getDiagnostics(virtualUri).filter((d) => d.source === 'OpenCSS');
      assert.strictEqual(openCssDiags.length, 0, 'Virtual snapshot document should not produce OpenCSS diagnostics');
      assert.strictEqual(api.stats().files, filesBefore, 'Virtual snapshot document should not be indexed');
    } finally {
      reg.dispose();
    }
  });

  test('clears OpenCSS and StarfallCSS diagnostics when switching language mode away from CSS/markup', async () => {
    const cssDoc = await vscode.workspace.openTextDocument({ language: 'css', content: '.stale-test { bogus-prop: 1px; }' });
    await new Promise((r) => setTimeout(r, 250));
    const beforeCss = vscode.languages.getDiagnostics(cssDoc.uri).filter((d) => d.source === 'OpenCSS');
    assert.ok(beforeCss.length > 0, 'Expected OpenCSS diagnostic on untitled CSS document');

    await vscode.languages.setTextDocumentLanguage(cssDoc, 'plaintext');
    await new Promise((r) => setTimeout(r, 250));
    const afterCss = vscode.languages.getDiagnostics(cssDoc.uri).filter((d) => d.source === 'OpenCSS');
    assert.strictEqual(afterCss.length, 0, 'Diagnostics should clear after switching language to plaintext');

    const htmlDoc = await vscode.workspace.openTextDocument({ language: 'html', content: '<button data-sf="bg:primary text:white">X</button>' });
    await new Promise((r) => setTimeout(r, 250));
    const beforeHtml = vscode.languages.getDiagnostics(htmlDoc.uri).filter((d) => d.source === 'StarfallCSS');
    assert.strictEqual(beforeHtml.length, 1, 'Expected StarfallCSS WCAG diagnostic on HTML document');

    await vscode.languages.setTextDocumentLanguage(htmlDoc, 'plaintext');
    await new Promise((r) => setTimeout(r, 250));
    const afterHtml = vscode.languages.getDiagnostics(htmlDoc.uri).filter((d) => d.source === 'StarfallCSS');
    assert.strictEqual(afterHtml.length, 0, 'Markup diagnostics should clear after switching language to plaintext');
  });

  test('copies valid MCP server configuration JSON via opencss.copyMcpConfig', async () => {
    await vscode.commands.executeCommand('opencss.copyMcpConfig');
    const clip = await vscode.env.clipboard.readText();
    const parsed = JSON.parse(clip) as { mcpServers: { opencss: { command: string; args: string[] } } };
    assert.strictEqual(parsed.mcpServers.opencss.command, 'node');
    assert.ok(parsed.mcpServers.opencss.args[0].endsWith('mcp-server.js'));
    assert.ok(parsed.mcpServers.opencss.args.includes('--root'));
  });

  test('surfaces dead CSS in the Problems pane with non-Hint severities and clears contrast lints immediately on uncommitted edits', async () => {
    await api.codeReady();

    const deadDoc = await vscode.workspace.openTextDocument({
      language: 'css',
      content: [
        ':root { --never-used-token: 12px; }',
        '.never-referenced-class { color: red; }',
        '.empty-dead-rule {}',
        '@keyframes never-used-kf { to { opacity: 0; } }',
        '.noop-box { position: static; top: 10px; }',
      ].join('\n'),
    });
    await new Promise((r) => setTimeout(r, 300));
    const deadDiags = vscode.languages.getDiagnostics(deadDoc.uri).filter((d) => d.source === 'OpenCSS');
    for (const code of ['empty-ruleset', 'ineffective-property', 'unused-symbol', 'unused-selector', 'unused-custom-property']) {
      const hit = deadDiags.find((d) => d.code === code);
      assert.ok(hit, `Expected dead-CSS diagnostic '${code}' in Problems pane, got: ${deadDiags.map((d) => String(d.code)).join(', ')}`);
      assert.ok(
        hit.severity <= vscode.DiagnosticSeverity.Information,
        `Expected '${code}' severity <= Information (visible in Problems pane), got ${hit.severity}`,
      );
      assert.ok(
        hit.tags?.includes(vscode.DiagnosticTag.Unnecessary),
        `Expected '${code}' to carry DiagnosticTag.Unnecessary`,
      );
    }

    // Live contrast lints clear immediately on unsaved ("uncommitted") edits in CSS and markup
    const contrastCss = await vscode.workspace.openTextDocument({
      language: 'css',
      content: '.card { color: #777777; background-color: #888888; }',
    });
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(
      vscode.languages.getDiagnostics(contrastCss.uri).some((d) => d.code === 'low-contrast'),
      'Expected initial low-contrast diagnostic',
    );
    const fixCss = new vscode.WorkspaceEdit();
    fixCss.replace(contrastCss.uri, contrastCss.lineAt(0).range, '.card { color: #ffffff; background-color: #000000; }');
    await vscode.workspace.applyEdit(fixCss);
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(
      vscode.languages.getDiagnostics(contrastCss.uri).some((d) => d.code === 'low-contrast'),
      false,
      'low-contrast diagnostic should clear immediately on uncommitted edit',
    );

    const contrastHtml = await vscode.workspace.openTextDocument({
      language: 'html',
      content: '<button data-sf="bg:primary text:white">Save</button>',
    });
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(
      vscode.languages.getDiagnostics(contrastHtml.uri).some((d) => d.code === 'starfall-wcag-contrast'),
      'Expected initial starfall-wcag-contrast diagnostic',
    );
    const fixHtml = new vscode.WorkspaceEdit();
    fixHtml.replace(contrastHtml.uri, contrastHtml.lineAt(0).range, '<button data-sf="bg:brand text:on-brand">Save</button>');
    await vscode.workspace.applyEdit(fixHtml);
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(
      vscode.languages.getDiagnostics(contrastHtml.uri).some((d) => d.code === 'starfall-wcag-contrast'),
      false,
      'starfall-wcag-contrast diagnostic should clear immediately on uncommitted edit',
    );
  });

  test('sorts CSS properties and rules logically via opencss.sortPropertiesAndRules', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'css',
      content: [
        '.z-card { z-index: 5; position: relative; }',
        '.a-btn:hover { opacity: 0.9; }',
        '.a-btn { padding: 8px; display: flex; }',
        ':root { --ink: #fff; }',
      ].join('\n'),
    });
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand('opencss.sortPropertiesAndRules');
    const out = doc.getText();
    assert.ok(out.indexOf(':root') < out.indexOf('.a-btn {'), 'Expected :root before .a-btn');
    assert.ok(out.indexOf('.a-btn {') < out.indexOf('.a-btn:hover'), 'Expected .a-btn before .a-btn:hover');
    assert.ok(out.indexOf('.a-btn:hover') < out.indexOf('.z-card'), 'Expected .a-btn group before .z-card');
    assert.ok(out.indexOf('display: flex;') < out.indexOf('padding: 8px;'), 'Expected Concentric property order inside .a-btn');
    assert.ok(out.indexOf('position: relative;') < out.indexOf('z-index: 5;'), 'Expected Concentric property order inside .z-card');

    // Clear Dead CSS Audit command executes cleanly
    await vscode.commands.executeCommand('opencss.clearDeadCssAudit');
  });

  test('has no unresolved %key% placeholders in package.json', () => {
    const root = join(__dirname, '../..');
    const pkg = readFileSync(join(root, 'package.json'), 'utf8');
    const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8')) as Record<string, string>;
    for (const m of pkg.matchAll(/"%([^%]+)%"/g)) {
      assert.ok(m[1] in nls, `Missing package.nls.json entry for %${m[1]}%`);
    }
  });
});
