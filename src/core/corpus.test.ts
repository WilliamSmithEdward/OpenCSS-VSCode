/**
 * Real-world OSS CSS/SCSS/Less corpus benchmark & fuzzing harness (skipped unless `CORPUS` is set).
 *
 * Usage:
 *   CORPUS=/path/to/repo CORPUS_REPORT=/path/to/report.json npx vitest run src/core/corpus.test.ts
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { checkDoc } from './checks';
import { compileErrors } from './compile';
import { formatCss } from './format';
import { Index } from './index';
import { dialectForPath } from './lexer';
import { openDoc, Service, type Doc } from './service';

const CORPUS = process.env.CORPUS;
const CORPUS_REPORT = process.env.CORPUS_REPORT;
const MAX_SIZE = 1_000_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.nuxt']);
const STYLE_EXT = /\.(?:css|scss|less|pcss)$/i;

function walkStyles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkStyles(join(dir, entry.name), out);
    } else if (entry.isFile() && STYLE_EXT.test(entry.name) && !entry.name.endsWith('.min.css')) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(3));
}

function statsOf(values: number[]): { p50: number; p95: number; p99: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? Number(sorted[sorted.length - 1].toFixed(3)) : 0,
  };
}

describe.skipIf(!CORPUS)('OpenCSS Corpus Harness', () => {
  it('parses, indexes, checks, hovers, completes, and formats without crashes', () => {
    const root = CORPUS!;
    const index = new Index();
    const service = new Service(index);
    const files = walkStyles(root);

    const docs: Doc[] = [];
    const parseTimes: number[] = [];
    const checkTimes: number[] = [];
    const hoverTimes: number[] = [];
    const completeTimes: number[] = [];
    const syntaxSamples: { file: string; message: string; start: number }[] = [];
    const problemCounts: Record<string, number> = {};
    const unknownProps = new Map<string, number>();
    const crashes: { file: string; phase: string; error: string }[] = [];
    let totalBytes = 0;
    let formatRefusals = 0;

    const indexStart = performance.now();
    for (const full of files) {
      const buf = readFileSync(full);
      if (buf.byteLength > MAX_SIZE) continue;
      totalBytes += buf.byteLength;
      const rel = relative(root, full).replace(/\\/g, '/');
      const src = buf.toString('utf8');
      const dialect = dialectForPath(rel);
      const t0 = performance.now();
      try {
        const doc = openDoc(`file:///${rel}`, src, dialect);
        parseTimes.push(performance.now() - t0);
        index.set(doc.info);
        docs.push(doc);
        if (doc.errors.length > 0 && syntaxSamples.length < 30) {
          syntaxSamples.push({ file: rel, message: doc.errors[0].message, start: doc.errors[0].start });
        }
      } catch (e) {
        crashes.push({ file: rel, phase: 'parse', error: String(e) });
      }
    }
    const indexMs = Number((performance.now() - indexStart).toFixed(1));
    const throughputMbS = indexMs > 0 ? Number(((totalBytes / (1024 * 1024)) / (indexMs / 1000)).toFixed(1)) : 0;

    let filesWithSyntaxErrors = 0;
    for (const doc of docs) {
      if (doc.errors.length > 0) {
        filesWithSyntaxErrors++;
        continue;
      }
      const t0 = performance.now();
      try {
        compileErrors(doc.ast, doc.src);
        const probs = checkDoc(doc.ast, doc.src, doc.comments, index, { problems: true });
        checkTimes.push(performance.now() - t0);
        for (const p of probs) {
          problemCounts[p.code] = (problemCounts[p.code] ?? 0) + 1;
          if (p.code === 'unknown-property') {
            const propName = doc.src.slice(p.start, p.end).toLowerCase();
            unknownProps.set(propName, (unknownProps.get(propName) ?? 0) + 1);
          }
        }
      } catch (e) {
        crashes.push({ file: doc.uri, phase: 'check', error: String(e) });
      }
    }

    const step = Math.max(1, Math.floor(docs.length / 60));
    for (let i = 0; i < docs.length; i += step) {
      const doc = docs[i];
      if (doc.errors.length === 0) {
        const fmt = formatCss(doc.src, doc.dialect);
        if (fmt === undefined) formatRefusals++;
      }
      let sampled = 0;
      for (const tok of doc.tokens) {
        if (tok.kind !== 'ident' && tok.kind !== 'hash') continue;
        const h0 = performance.now();
        service.hover(doc, tok.start + 1);
        hoverTimes.push(performance.now() - h0);
        const c0 = performance.now();
        service.complete(doc, tok.end);
        completeTimes.push(performance.now() - c0);
        if (++sampled >= 5) break;
      }
    }

    const report = {
      corpus: root,
      files: docs.length,
      totalMb: Number((totalBytes / (1024 * 1024)).toFixed(2)),
      symbols: index.symbolCount,
      filesWithSyntaxErrors,
      cleanParsePct: docs.length > 0 ? Number((((docs.length - filesWithSyntaxErrors) / docs.length) * 100).toFixed(2)) : 100,
      indexMs,
      throughputMbS,
      formatRefusals,
      parse: statsOf(parseTimes),
      check: statsOf(checkTimes),
      hover: statsOf(hoverTimes),
      complete: statsOf(completeTimes),
      crashes,
      syntaxSamples,
      problemCounts,
      topUnknownProps: [...unknownProps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20),
    };

    if (CORPUS_REPORT) {
      writeFileSync(CORPUS_REPORT, `${JSON.stringify(report, null, 2)}\n`);
    }
    expect(crashes).toEqual([]);
  }, 300_000);
});
