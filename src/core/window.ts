// The window an edit works on, the text of the line before a place, the gap
// before it, the node and the gap after, and writing it back into the gaps of
// the tree.

import type { Chain, Step } from "./edit.ts";
import { isBreakAt } from "./lines.ts";
import * as S from "./syntax.ts";
import {
  ALIAS,
  field,
  gapAt,
  isBlockScalar,
  isFlow,
  lastBreak,
  lastLine,
  type Node,
  peek,
  propsOf,
  SCALAR,
  setGapAt,
  sizeOf,
  textOf,
} from "./tree.ts";

export type Ref = [Node, number];

/** The gaps that hold the text between the previous node and the target. */
export function refsBefore(chain: Chain): { refs: Ref[]; level: number } {
  let level = chain.length - 1;
  let { holder: node, i } = chain[level] as Step;
  const refs: Ref[] = [[node, i]];
  while (i === 0 && level > 0) {
    ({ holder: node, i } = chain[--level] as Step);
    refs.push([node, i]);
  }
  return { refs: refs.reverse(), level };
}

/** The gaps that hold the text between the target and the next node. */
export function refsAfter(chain: Chain): Ref[] {
  let level = chain.length - 1;
  let { holder: node, i } = chain[level] as Step;
  const refs: Ref[] = [[node, i + 1]];
  while (i + 1 === sizeOf(node) && level > 0) {
    ({ holder: node, i } = chain[--level] as Step);
    refs.push([node, i + 1]);
  }
  return refs;
}

export function gapOf([node, i]: Ref): string {
  return gapAt(node, i);
}

export function setGap([node, i]: Ref, text: string): void {
  setGapAt(node, i, text);
}

// A block collection starts with its first entry and ends with its last: the
// gap before a first item holds its `- `, and the gap after a last entry is
// empty. Both have to stay so when text that spans several gaps changes.

/**
 * Puts `text` in place of what the gaps before a node held. All but the first
 * of `refs` are the heads of collections.
 */
export function spreadBefore(refs: Ref[], text: string): void {
  const last = refs.length - 1;
  const outer = refs.slice(0, last).map(gapOf).join("");
  if (text.startsWith(outer)) {
    setGap(refs[last] as Ref, text.slice(outer.length));
    return;
  }
  const heads = refs.slice(1).map(gapOf).join("");
  const kept = text.endsWith(heads);
  if (kept) {
    setGap(refs[0] as Ref, text.slice(0, text.length - heads.length));
    return;
  }
  // Each gap keeps its text as far as that still is there; the first that does
  // not takes the rest. A collection's head must not move out of it.
  let rest = text;
  let k = 0;
  for (; k < last; k++) {
    const old = gapOf(refs[k] as Ref);
    if (!rest.startsWith(old)) break;
    rest = rest.slice(old.length);
  }
  setGap(refs[k] as Ref, rest);
  for (k++; k <= last; k++) setGap(refs[k] as Ref, "");
}

/**
 * The same for the gaps after a node. All but the last of `refs` are the tails
 * of collections.
 */
export function spreadAfter(refs: Ref[], text: string): void {
  let rest = text;
  let k = 0;
  for (; k < refs.length - 1; k++) {
    const ref = refs[k] as Ref;
    if (!isFlow(ref[0])) {
      setGap(ref, "");
      continue;
    }
    const old = gapOf(ref);
    if (!rest.startsWith(old)) break;
    rest = rest.slice(old.length);
  }
  setGap(refs[k] as Ref, rest);
  for (k++; k < refs.length; k++) setGap(refs[k] as Ref, "");
}

/** The text on the line before the gap at step `level` of `chain`. */
export function lineBefore(chain: Chain, level: number): string {
  let at = level;
  let { holder: node, i } = chain[at] as Step;
  let line = "";
  for (;;) {
    let gap: string;
    if (i > 0) {
      const last = lastLine(peek(node, i - 1));
      line = last.line + line;
      if (last.broke) return line;
      gap = gapAt(node, --i);
    } else {
      if (at === 0) return line;
      ({ holder: node, i } = chain[--at] as Step);
      gap = gapAt(node, i);
    }
    const broke = lastBreak(gap);
    if (broke >= 0) return gap.slice(broke) + line;
    line = gap + line;
  }
}

export interface Window {
  /** The line before, the gap before, the node's text, the gap after. */
  text: string;
  /** Where the gap before starts. */
  readonly head: number;
  /** Where the node begins, where its content does, and where that ends. */
  readonly ps: number;
  readonly st: number;
  readonly en: number;
  /** Past the final breaks the node keeps. */
  readonly ext: number;
  readonly before: Ref[];
  readonly behind: Ref[];
}

/** The text of a node as a window shows it. */
export function standIn(node: Node): { text: string; st: number; en: number } {
  if (node.kind === SCALAR || node.kind === ALIAS) {
    const text = textOf(node);
    let en = text.length;
    if (isBlockScalar(node)) while (en > 0 && isBreakAt(text, en - 1)) en--;
    return { text, st: field(node.syn, node.rec, S.START) - node.start, en };
  }
  const props = propsOf(node);
  const keepsBreak = !isFlow(node) && lastLine(node).line === "";
  return {
    text: `${props}\x01${keepsBreak ? "\n" : ""}`,
    st: props.length,
    en: props.length + 1,
  };
}
