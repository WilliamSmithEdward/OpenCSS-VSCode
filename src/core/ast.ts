/**
 * CSS / SCSS / Less AST node definitions and generic walkers (`eachChild`, `children`, `walk`, `pathAt`).
 * All spans are UTF-16 character offsets into the source string.
 */
import type { Dialect } from './lexer';

export interface Span {
  start: number;
  end: number;
}

export interface Stylesheet extends Span {
  kind: 'Stylesheet';
  dialect: Dialect;
  body: Statement[];
}

export type Statement = Rule | AtRule | Declaration;

export interface Rule extends Span {
  kind: 'Rule';
  selector: string;
  selectorSpan: Span;
  bodySpan: Span;
  body: Statement[];
}

export interface AtRule extends Span {
  kind: 'AtRule';
  name: string;         // lowercased name without '@' (e.g. 'media', 'layer', 'keyframes')
  rawName: string;      // exact name with '@'
  nameSpan: Span;
  prelude: string;
  preludeSpan: Span;
  bodySpan?: Span;
  body?: Statement[];
}

export interface Declaration extends Span {
  kind: 'Declaration';
  property: string;     // exact property name (e.g. 'color', '--accent', '$primary', '@primary')
  propertySpan: Span;
  value: string;
  valueSpan: Span;
  important: boolean;
  importantSpan?: Span;
  nestedBody?: Statement[]; // SCSS nested property e.g. `font: { size: 1rem; }`
}

export type Node = Stylesheet | Statement;

const MAX_WALK_DEPTH = 128;

export function eachChild(node: Node, visit: (child: Node) => void): void {
  switch (node.kind) {
    case 'Stylesheet':
    case 'Rule':
      for (const child of node.body) visit(child);
      break;
    case 'AtRule':
      if (node.body) {
        for (const child of node.body) visit(child);
      }
      break;
    case 'Declaration':
      if (node.nestedBody) {
        for (const child of node.nestedBody) visit(child);
      }
      break;
  }
}

export function children(node: Node): Node[] {
  const out: Node[] = [];
  eachChild(node, (c) => out.push(c));
  return out;
}

export function walk(node: Node, visit: (n: Node, parent: Node | undefined) => boolean | void, parent?: Node, depth = 0): void {
  if (depth > MAX_WALK_DEPTH) return;
  if (visit(node, parent) === false) return;
  eachChild(node, (child) => walk(child, visit, node, depth + 1));
}

/**
 * Finds the deepest chain of AST nodes containing `offset` using binary search on sorted children.
 * O(depth * log(siblings)), never quadratic.
 */
export function pathAt(root: Stylesheet, offset: number): Node[] {
  const path: Node[] = [root];
  let current: Node = root;
  let depth = 0;

  while (depth < MAX_WALK_DEPTH) {
    let list: Statement[] | undefined;
    if (current.kind === 'Stylesheet' || current.kind === 'Rule') list = current.body;
    else if (current.kind === 'AtRule') list = current.body;
    else if (current.kind === 'Declaration') list = current.nestedBody;

    if (!list || list.length === 0) break;

    // Binary search for the last child whose start <= offset
    let lo = 0;
    let hi = list.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].start <= offset) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (idx < 0) break;
    const candidate: Statement = list[idx];
    if (offset > candidate.end) break;
    path.push(candidate);
    current = candidate;
    depth++;
  }

  return path;
}
