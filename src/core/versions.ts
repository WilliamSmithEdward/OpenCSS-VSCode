/**
 * Baseline / target compatibility diagnostics (`widely-available`, `newly-available`, `latest`).
 * Flags properties, at-rules, and functions whose Baseline status is newer than the configured target.
 */
import { walk, type Stylesheet } from './ast';
import { AT_RULES, BASELINE_LABELS, CSS_FUNCTIONS, PROPERTIES, type BaselineStatus } from './data';

export type BaselineTarget = 'latest' | 'newly-available' | 'widely-available';

export interface VersionError {
  code: 'baseline-compat';
  message: string;
  start: number;
  end: number;
}

function exceedsTarget(status: BaselineStatus | undefined, target: BaselineTarget): boolean {
  if (!status || target === 'latest') return false;
  if (target === 'newly-available') return status === 'limited';
  if (target === 'widely-available') return status === 'newly' || status === 'limited';
  return false;
}

const FN_CALL_RE = /\b([a-z][a-z0-9-]*)\(/gi;

export function versionErrors(ast: Stylesheet, target: BaselineTarget): VersionError[] {
  if (target === 'latest') return [];
  const out: VersionError[] = [];

  walk(ast, (node) => {
    if (node.kind === 'AtRule') {
      const info = AT_RULES.get(node.name);
      if (info && info.dialect === 'css' && exceedsTarget(info.baseline, target)) {
        out.push({
          code: 'baseline-compat',
          message: `@${node.name} is ${BASELINE_LABELS[info.baseline!]} (newer than target '${target}')`,
          start: node.nameSpan.start,
          end: node.nameSpan.end,
        });
      }
    } else if (node.kind === 'Declaration') {
      const prop = node.property.toLowerCase();
      const pInfo = PROPERTIES.get(prop);
      if (pInfo && exceedsTarget(pInfo.baseline, target)) {
        out.push({
          code: 'baseline-compat',
          message: `Property '${prop}' is ${BASELINE_LABELS[pInfo.baseline!]} (newer than target '${target}')`,
          start: node.propertySpan.start,
          end: node.propertySpan.end,
        });
      }
      if (node.value && node.value.length <= 16_384) {
        FN_CALL_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = FN_CALL_RE.exec(node.value)) !== null) {
          const fnName = m[1].toLowerCase();
          const fInfo = CSS_FUNCTIONS.get(fnName);
          if (fInfo && exceedsTarget(fInfo.baseline, target)) {
            const start = node.valueSpan.start + m.index;
            out.push({
              code: 'baseline-compat',
              message: `Function '${fnName}()' is ${BASELINE_LABELS[fInfo.baseline!]} (newer than target '${target}')`,
              start,
              end: start + m[1].length,
            });
          }
        }
      }
    }
  });

  return out;
}
