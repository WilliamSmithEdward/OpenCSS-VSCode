/**
 * Adjacency extractor for HTML, JSX, TSX, Vue, Svelte, Astro, and PHP files.
 * Detects whether the cursor is inside a `class="..."`, `className="..."`, or `var(--...)`
 * attribute so OpenCSS can provide instant CSS class & custom-property completion,
 * hover previews, and Go to Definition directly from markup!
 */

export interface MarkupContext {
  kind: 'class' | 'custom-property' | 'starfall';
  token: string;
  start: number;
  end: number;
  /** Full `data-sf` / `sf(...)` attribute string when `kind === 'starfall'`. */
  attrValue?: string;
  attrStart?: number;
}

const CLASS_ATTR_RE = /\b(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*\})/g;
const CLASS_KEYED_RE = /(?:['"](?:class|className|[a-zA-Z0-9_]+ClassName|[a-zA-Z0-9_]+_class_name)['"]|\b(?:class|className|[a-zA-Z0-9_]+ClassName|[a-zA-Z0-9_]+_class_name))\s*(?::|=>)\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;
const DATA_SF_ATTR_RE = /\bdata-sf(?:-slot)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*\})/g;
const SF_KEYED_RE = /['"]data-sf(?:-slot)?['"]\s*(?::|=>)\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;
const SF_CALL_RE = /\bsf(?:Template|Slot|\.(?:create|template|slot))?(?:<[^<>()]{1,120}>)?\(\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;
const VAR_REF_RE = /var\(\s*(--[a-zA-Z0-9_-]*)/g;

export function markupContextAt(src: string, offset: number): MarkupContext | undefined {
  // Check if cursor is inside a var(--...) reference anywhere in markup/inline style
  const lineStart = Math.max(0, src.lastIndexOf('\n', offset - 1) + 1);
  const lineEndIdx = src.indexOf('\n', offset);
  const lineEnd = lineEndIdx < 0 ? src.length : lineEndIdx;
  const line = src.slice(lineStart, lineEnd);

  VAR_REF_RE.lastIndex = 0;
  let vm: RegExpExecArray | null;
  while ((vm = VAR_REF_RE.exec(line)) !== null) {
    const varStart = lineStart + vm.index + vm[0].indexOf('--');
    const varEnd = varStart + vm[1].length;
    if (offset >= varStart && offset <= varEnd) {
      return { kind: 'custom-property', token: vm[1], start: varStart, end: varEnd };
    }
  }

  // Scan a bounded window around offset for O(1) latency on huge files
  const winStart = Math.max(0, offset - 512);
  const winEnd = Math.min(src.length, offset + 512);
  const win = src.slice(winStart, winEnd);

  // 1. StarfallCSS `data-sf="..."` / `data-sf-slot="..."`, Twig/PHP/JS keyed `'data-sf': '...'` / `'data-sf' => '...'`, or `sf('...')` calls
  for (const re of [DATA_SF_ATTR_RE, SF_KEYED_RE, SF_CALL_RE]) {
    re.lastIndex = 0;
    let sm: RegExpExecArray | null;
    while ((sm = re.exec(win)) !== null) {
      const content = sm[1] ?? sm[2] ?? sm[3] ?? sm[4] ?? sm[5] ?? '';
      let contentRelStart: number;
      if (re === SF_KEYED_RE) {
        const sep = /['"]\s*(?::|=>)\s*["'`]/.exec(sm[0]);
        contentRelStart = sep ? sep.index + sep[0].length : sm[0].indexOf(content);
      } else {
        const searchFrom = re === SF_CALL_RE ? sm[0].indexOf('(') : sm[0].indexOf('=');
        const from = searchFrom >= 0 ? searchFrom : 0;
        const quoteIdx = Math.max(sm[0].indexOf('"', from), sm[0].indexOf("'", from), sm[0].indexOf('`', from));
        contentRelStart = quoteIdx >= 0 ? quoteIdx + 1 : sm[0].indexOf(content);
      }
      const absContentStart = winStart + sm.index + contentRelStart;
      const absContentEnd = absContentStart + content.length;
      if (offset < absContentStart || offset > absContentEnd) continue;

      const rel = offset - absContentStart;
      let tokStart = rel;
      while (tokStart > 0 && !/[\s|()]/.test(content[tokStart - 1])) tokStart--;
      let tokEnd = rel;
      while (tokEnd < content.length && !/[\s|()]/.test(content[tokEnd])) tokEnd++;
      const token = content.slice(tokStart, tokEnd);
      return {
        kind: 'starfall',
        token,
        start: absContentStart + tokStart,
        end: absContentStart + tokEnd,
        attrValue: content,
        attrStart: absContentStart,
      };
    }
  }

  // 2. Check if cursor is inside a class="..." / className="..." attribute or JS/TS/Twig/PHP keyed class property
  for (const re of [CLASS_ATTR_RE, CLASS_KEYED_RE]) {
    re.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = re.exec(win)) !== null) {
      const content = cm[1] ?? cm[2] ?? cm[3] ?? cm[4] ?? cm[5] ?? '';
      let contentRelStart: number;
      if (re === CLASS_KEYED_RE) {
        const sep = /(?::|=>)\s*["'`]/.exec(cm[0]);
        contentRelStart = sep ? sep.index + sep[0].length : cm[0].indexOf(content);
      } else {
        contentRelStart = cm[0].indexOf(content);
      }
      const absContentStart = winStart + cm.index + contentRelStart;
      const absContentEnd = absContentStart + content.length;
      if (offset < absContentStart || offset > absContentEnd) continue;

      // Find the class token at offset within the space-separated class list
      const rel = offset - absContentStart;
      let tokStart = rel;
      while (tokStart > 0 && !/\s/.test(content[tokStart - 1])) tokStart--;
      let tokEnd = rel;
      while (tokEnd < content.length && !/\s/.test(content[tokEnd])) tokEnd++;
      const token = content.slice(tokStart, tokEnd);
      return {
        kind: 'class',
        token,
        start: absContentStart + tokStart,
        end: absContentStart + tokEnd,
      };
    }
  }

  return undefined;
}
