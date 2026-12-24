// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// `toString` for a parsed document: the source, with only what changed written
// anew.
//
// The source is composed again, which gives the tree as it was. Each node that
// is still where it was is compared with that. Text is rewritten only for the
// smallest part that differs, and the result is read back and compared with the
// tree before it is handed out.
//
// Neither composed tree is held whole. As they are built, an entry of the old
// one that is like the document's gives way to the document's own, and an entry
// of the text read back is compared and let go.

import { type Budget, type ResolvedLimits, resolveLimits } from "../../limits.ts";
import {
  type Composed,
  columnOf,
  compose,
  type Frame,
  lineTail,
  type Options,
  type Settler,
} from "./compose.ts";
import { createNode } from "./create.ts";
import type { Document } from "./document.ts";
import {
  isAlias,
  isCollection,
  isMap,
  isNode,
  isPair,
  isScalar,
  Pair,
  type Scalar,
} from "./nodes.ts";
import { run, type Task } from "./run.ts";
import type { Handles, Place, Report } from "./string.ts";
import type { ToStringOptions } from "./types.ts";
import { indentComment, lineComment, placeOf, scalarText, writeItem } from "./write.ts";

interface Edit {
  from: number;
  to: number;
  text: string;
}

export interface Origin {
  /** This document's part of the stream. */
  source: string;
  options: Options;
  made: object[];
}

/**
 * The limits under which text is composed again. What was read passed the
 * caller's, and new text is the caller's own, so none is tighter than the
 * default: a stricter preset must not turn an edit into a rewrite.
 */
function readBack(given: Options["limits"]): ResolvedLimits {
  const own = resolveLimits(given);
  const base = resolveLimits("default");
  const budget = (a: Budget, b: Budget): Budget => ({
    factor: Math.max(a.factor, b.factor),
    floor: Math.max(a.floor, b.floor),
  });
  return {
    maxDepth: Math.max(own.maxDepth, base.maxDepth),
    maxInputBytes: Math.max(own.maxInputBytes, base.maxInputBytes),
    maxScalarBytes: Math.max(own.maxScalarBytes, base.maxScalarBytes),
    maxDocuments: base.maxDocuments,
    maxNumberDigits: Math.max(own.maxNumberDigits, base.maxNumberDigits),
    maxKeyCollisions: base.maxKeyCollisions,
    aliasNodes: budget(own.aliasNodes, base.aliasNodes),
    aliasBytes: budget(own.aliasBytes, base.aliasBytes),
    aliasStream: false,
  };
}

/** A document's text composed again: the same tree that parsing it gave. */
function parsed(origin: Origin, source: string, settler: Settler): Composed {
  const { lineCounter: _, ...options } = origin.options;
  const { documents, empty } = compose(source, options, settler, readBack(options.limits));
  return documents[0] ?? empty;
}

function apply(source: string, from: number, to: number, edits: Edit[]): string {
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  let out = "";
  let at = from;
  for (const edit of edits) {
    out += source.slice(at, edit.from) + edit.text;
    at = edit.to;
  }
  return out + source.slice(at, to);
}

/** Ends in a `?` that stands for an empty key, which needs a space after it. */
const bare = /(?:^|[\s,[{])\?$/;

const BLOCK_STYLES = new Set(["BLOCK_LITERAL", "BLOCK_FOLDED"]);

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "symbol" && typeof b === "symbol") return a.description === b.description;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (a instanceof Date) return b instanceof Date && Object.is(a.getTime(), b.getTime());
  if (a instanceof Uint8Array) {
    return b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether an entry of the document is, in every property, the one just composed
 * from the source, and holds the very nodes that were parsed there. `twins`
 * gives the parsed node of each composed one that has not been replaced yet.
 */
function unchanged(node: any, was: any, twins: Map<unknown, unknown>): boolean {
  if (Object.getPrototypeOf(node) !== Object.getPrototypeOf(was)) return false;
  const same = (a: unknown, b: unknown): boolean => a === (twins.get(b) ?? b);
  let count = 0;
  for (const name in was) {
    count++;
    if (!Object.hasOwn(node, name)) return false;
    const a = node[name];
    const b = was[name];
    if (a === b || name === "schema") continue;
    if (name === "items") {
      if (a.length !== b.length || !b.every((item: unknown, i: number) => same(a[i], item))) {
        return false;
      }
    } else if (name === "range") {
      if (!a || a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) return false;
    } else if (isPair(was) || twins.has(b)) {
      if (!same(a, b)) return false;
    } else if (!sameValue(a, b)) return false;
  }
  for (const _ in node) count--;
  return count === 0;
}

/** Puts the document's own entries into the tree of the source. */
function reuse(made: object[]): Settler {
  // `ends[from]` is where the nodes end of an entry already replaced.
  const ends: number[] = [];
  return {
    records: true,
    expect: () => undefined,
    settle(doc, frame, index, from, to) {
      const twins = new Map<unknown, unknown>();
      for (let id = from; id < to; id++) {
        const end = ends[id];
        if (end !== undefined) id = end - 1;
        else twins.set(doc.made[id], made[id]);
      }
      for (const [was, node] of twins) {
        if (!node || !unchanged(node, was, twins)) return false;
      }
      const items = frame.node.items as unknown[];
      items[index] = twins.get(items[index]) ?? items[index];
      for (let id = from; id < to; id++) doc.made[id] = made[id] as object;
      ends[from] = to;
      return true;
    },
  };
}

/** Stands for an entry read back and found to say what the document does. */
const READ = Symbol("read");

/** Compares the text read back with the document, an entry at a time. */
function verify(doc: Document<any, boolean>): { settler: Settler; failed: boolean } {
  const check = {
    failed: false,
    settler: {
      records: false,
      expect(parent: Frame | undefined): any {
        let node: any = doc.contents;
        if (parent) {
          node = parent.expect?.items[parent.node.items.length - 1];
          // A mapping's entry has its value once the pair is complete.
          if (parent.map) node = parent.pair ? node?.key : node?.value;
        }
        return isCollection(node) ? node : undefined;
      },
      settle(_: Composed, frame: Frame, index: number): boolean {
        const { expect } = frame;
        // Left to the comparison of what holds it.
        if (!expect) return true;
        const items = frame.node.items as unknown[];
        if (index >= expect.items.length || !reads(doc, expect.items[index], items[index])) {
          check.failed = true;
          return false;
        }
        items[index] = READ;
        return true;
      },
    },
  };
  return check;
}

/** The node that holds an item's comments: a pair's key, or the item. */
const head = (item: unknown): any => (isPair(item) ? item.key : item);

const sameLead = (a: any, b: any): boolean =>
  (a?.commentBefore ?? null) === (b?.commentBefore ?? null) &&
  !!a?.spaceBefore === !!b?.spaceBefore;

class Splicer {
  private readonly source: string;
  private readonly doc: Document<any, boolean>;
  private readonly was: Composed;
  private readonly ids = new Map<object, number>();
  private readonly options: ToStringOptions;
  private readonly handles: Handles = {};
  private step = 2;
  private indentSeq = true;
  private lineStarts: number[] | undefined;

  constructor(
    origin: Origin,
    doc: Document<any, boolean>,
    was: Composed,
    options: ToStringOptions,
  ) {
    this.source = origin.source;
    this.doc = doc;
    this.was = was;
    for (let id = 0; id < origin.made.length; id++) {
      this.ids.set(origin.made[id] as object, id);
    }
    this.detectLayout();
    this.options = {
      indent: this.step,
      indentSeq: this.indentSeq,
      ...options,
      verifyAliasOrder: false,
    };
  }

  /**
   * The column of `offset`, as `columnOf` gives it. Found by the starts of the
   * lines, so that a long line is not looked back over for each of its entries.
   */
  private columnAt(offset: number): number {
    let starts = this.lineStarts;
    if (starts === undefined) {
      const text = this.source;
      starts = this.lineStarts = [0];
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
    }
    let low = 1;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((starts[middle] as number) <= offset) low = middle + 1;
      else high = middle;
    }
    const start = starts[low - 1] as number;
    return offset - start - (start === 0 && this.source.charCodeAt(0) === 0xfeff ? 1 : 0);
  }

  /** The indentation the source uses, so that new lines match it. */
  private detectLayout(): void {
    let step = 0;
    let seq: boolean | undefined;
    for (const node of this.was.made) {
      if (!isPair(node)) continue;
      const value = node.value as any;
      const key = node.key as any;
      if (!isCollection(value) || (value as any).flow || !key?.range) continue;
      const keyColumn = this.columnAt(key.range[0]);
      const column = this.columnAt((value as any).range[0]);
      if (column > keyColumn) step ||= column - keyColumn;
      if (!isMap(value)) seq ??= column > keyColumn;
      if (step && seq !== undefined) break;
    }
    this.step = step || 2;
    this.indentSeq = seq ?? true;
  }

  /** The original of a node that has not left the document. */
  private original(node: unknown): any {
    const id = this.ids.get(node as object);
    return id === undefined ? undefined : this.was.made[id];
  }

  /** Where each item was among `old`, or -1. */
  private indexes(items: unknown[], old: unknown[]): number[] {
    const places = new Map(old.map((item, i) => [item, i]));
    return items.map((item) => places.get(this.original(item)) ?? -1);
  }

  private asNode(value: unknown): any {
    return isNode(value) ? value : createNode(value, this.doc.schema, undefined, {});
  }

  private place(column: number, flow: boolean, key: boolean): Place {
    const place = placeOf(this.doc, this.options);
    place.handles = this.handles;
    place.indent = " ".repeat(column);
    if (flow) place.inFlow = true;
    place.implicitKey = key;
    return place;
  }

  /**
   * The edits that turn the source of `was` into `node`, or `null` if the whole
   * slot that holds it has to be written again.
   *
   * `column` is that of the line's content, and `headed` says that the comments
   * before the node are dealt with by the caller.
   */
  *patch(
    value: unknown,
    was: any,
    column: number,
    flow: boolean,
    key: boolean,
    headed: boolean,
  ): Task<Edit[] | null> {
    const node: any = this.asNode(value);
    if (node === was) return [];
    if (
      (node.tag ?? null) !== (was.tag ?? null) ||
      (node.anchor ?? null) !== (was.anchor ?? null) ||
      (node.comment ?? null) !== (was.comment ?? null) ||
      (!headed && !sameLead(node, was))
    ) {
      return null;
    }
    if (isScalar(was)) {
      if (!isScalar(node)) return null;
      return this.patchScalar(node as Scalar, was as Scalar, column, flow, key);
    }
    if (isAlias(was)) {
      return isAlias(node) && (node as any).source === (was as any).source ? [] : null;
    }
    if (!isCollection(node) || isMap(node) !== isMap(was)) return null;
    if (!!(node as any).flow !== !!was.flow) return null;
    return (yield was.flow ? this.patchFlow(node, was, column) : this.patchBlock(node, was)) as
      | Edit[]
      | null;
  }

  private patchScalar(
    node: Scalar,
    was: Scalar,
    column: number,
    flow: boolean,
    key: boolean,
  ): Edit[] | null {
    if (
      sameValue(node.value, was.value) &&
      node.type === was.type &&
      node.format === was.format &&
      node.minFractionDigits === was.minFractionDigits
    ) {
      return [];
    }
    const [from, to] = was.range as [number, number, number];
    // Nothing is written yet, so the indicator before it needs its space too.
    if (from === to) return null;
    const block = BLOCK_STYLES.has(was.type as string);
    const place = this.place(column + this.step, flow, key);
    place.indentAtStart = this.columnAt(from);
    const report: Report = {};
    let text = scalarText(node, place, report);
    // A block scalar takes its last break with it.
    if (block) text = `${text}\n`;
    else if (text[0] === "|" || text[0] === ">") return null;
    return [{ from, to, text }];
  }

  /** The offset of the first content at or after `from`. */
  private skip(from: number, commas: boolean): number {
    const text = this.source;
    let i = from;
    for (;;) {
      const char = text[i];
      if (char === " " || char === "\n" || char === "\r" || char === "\t" || char === "\ufeff") i++;
      else if (commas && char === ",") i++;
      else if (char === "#") {
        const end = text.indexOf("\n", i);
        i = end < 0 ? text.length : end;
      } else return i;
    }
  }

  /** Where an item of a block collection at `column` ends, its lines complete. */
  private itemStop(item: any, column: number): number {
    const text = this.source;
    const last = isPair(item) ? ((item.value ?? item.key) as any) : item;
    let stop = last.range[2] as number;
    if (stop > 0 && text[stop - 1] !== "\n") stop = lineTail(text, stop);
    // Deeper comments that follow belong to the item.
    for (;;) {
      const line = /^([ \t]*)#[^\n]*\n?/.exec(text.slice(stop, stop + 4096));
      if (!line || (line[1] as string).length <= column) return stop;
      stop += line[0].length;
    }
  }

  private *patchBlock(node: any, was: any): Task<Edit[] | null> {
    const text = this.source;
    const items = node.items as any[];
    const old = was.items as any[];
    if (items.length === 0 || old.length === 0) {
      return items.length === old.length ? [] : null;
    }
    const map = isMap(was);
    const starts: number[] = [];
    let column = 0;
    for (let i = 0, at = was.range[0] as number; i < old.length; i++) {
      const start = this.skip(at, false);
      if (i === 0) column = this.columnAt(start);
      starts.push(start);
      at = this.itemStop(old[i], column);
    }
    const stops = old.map((item) => this.itemStop(item, column));

    const indexes = this.indexes(items, old);
    if (items.length === old.length && indexes.every((index, i) => index === i)) {
      const edits: Edit[] = [];
      for (let i = 0; i < items.length; i++) {
        const change = (yield this.patchItem(items[i], old[i], column, map)) as Edit[] | null;
        const relead = !sameLead(head(items[i]), head(old[i]));
        if (relead)
          return (yield this.rebuild(node, was, indexes, starts, stops, column)) as Edit[];
        // One at a time: a call takes only so many arguments.
        if (change) for (const edit of change) edits.push(edit);
        else {
          const rendered = (yield this.render(items[i], column, map)) as string;
          edits.push({ from: starts[i] as number, to: stops[i] as number, text: rendered });
        }
      }
      return edits;
    }
    return (yield this.rebuild(node, was, indexes, starts, stops, column)) as Edit[];
  }

  /** Writes a block collection whose items were added, removed or moved. */
  private *rebuild(
    node: any,
    was: any,
    indexes: number[],
    starts: number[],
    stops: number[],
    column: number,
  ): Task<Edit[]> {
    const text = this.source;
    const items = node.items as any[];
    const old = was.items as any[];
    const map = isMap(was);
    const first = starts[0] as number;
    const lineStart = first - this.columnAt(first);
    // `- a: 1`: the first entry continues the line of the dash.
    const compact = !/^[ \ufeff]*$/.test(text.slice(lineStart, first));
    let from = compact ? first : lineStart;
    if (!compact && head(old[0])?.commentBefore) {
      // The first entry's comment goes where the entry goes.
      for (;;) {
        const above = text.lastIndexOf("\n", from - 2) + 1;
        if (from === 0 || !/^\s*(#[^\n]*)?\n$/.test(text.slice(above, from))) break;
        if (!text.slice(above, from).trim()) break;
        from = above;
      }
    }
    const to = stops[stops.length - 1] as number;
    const pad = " ".repeat(column);
    const used = new Set<number>();
    let out = "";
    // Kept apart from `out`: asking a string for its end after each addition
    // copies the whole of it, every time.
    let atLineStart = true;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let index = indexes[i] as number;
      if (used.has(index)) index = -1;
      used.add(index);
      let lead: string;
      if (index >= 0 && sameLead(head(item), head(old[index]))) {
        const start = starts[index] as number;
        lead =
          index === 0
            ? text.slice(from, compact ? from : lineStart)
            : text.slice(stops[index - 1] as number, start - this.columnAt(start));
      } else {
        lead = this.lead(head(item), column);
      }
      let body: string;
      const change =
        index >= 0
          ? ((yield this.patchItem(item, old[index], column, map)) as Edit[] | null)
          : null;
      if (change) body = apply(text, starts[index] as number, stops[index] as number, change);
      else body = (yield this.render(item, column, map)) as string;
      if (!atLineStart) out += "\n";
      // A comment on the first of compact entries starts after the dash.
      let entry = lead + pad + body;
      if (compact && i === 0) entry = lead ? `${lead.trimStart()}${pad}${body}` : body;
      out += entry;
      if (entry) atLineStart = entry.endsWith("\n");
    }
    if (to > 0 && text[to - 1] !== "\n") out = out.replace(/\n$/, "");
    else if (!out.endsWith("\n")) out += "\n";
    return [{ from, to, text: out }];
  }

  /** The blank line and comment lines before an item. */
  private lead(node: any, column: number): string {
    let out = node?.spaceBefore ? "\n" : "";
    const comment: string | null | undefined = node?.commentBefore;
    if (comment) {
      const place = this.place(column, false, false);
      out += `${indentComment(place.options.commentString(comment), place.indent)}\n`;
    }
    return out;
  }

  /** The edits for one entry that stays, or `null` to write it again. */
  private *patchItem(item: any, was: any, column: number, map: boolean): Task<Edit[] | null> {
    if (item === was) return [];
    if (!map || !isPair(was)) {
      return (yield this.patch(item, was, column + 2, false, false, true)) as Edit[] | null;
    }
    const key = (yield this.patch(item.key, was.key, column, false, true, true)) as Edit[] | null;
    if (!key) return null;
    const old = was.value as any;
    if (old == null || item.value == null) {
      return old == null && item.value == null ? key : null;
    }
    const value = (yield this.patch(item.value, old, column, false, false, false)) as Edit[] | null;
    return value && [...key, ...value];
  }

  /** An entry written anew, from its own column to the end of its last line. */
  private *render(item: any, column: number, map: boolean): Task<string> {
    const place = this.place(column, false, false);
    const report: Report = {};
    let text: string;
    if (map) {
      const pair = isPair(item) ? item : new Pair(item, null);
      text = (yield writeItem(this.doc, pair, place, report)) as string;
    } else {
      place.indent += "  ";
      const written = (yield writeItem(this.doc, item, place, report)) as string;
      text = `- ${written}`;
      const comment = isNode(item) ? (item as any).comment : null;
      if (comment && !report.commented) {
        text += lineComment(text, place.indent, place.options.commentString(comment));
      }
    }
    // A break at the end of `text` is a line that a block scalar keeps.
    return `${text}\n`;
  }

  private *patchFlow(node: any, was: any, column: number): Task<Edit[] | null> {
    const text = this.source;
    const items = node.items as any[];
    const old = was.items as any[];
    const [open, close] = was.range as [number, number, number];
    const map = isMap(was);
    const end = (item: any): number =>
      (isPair(item) ? ((item.value ?? item.key) as any) : item).range[1];
    const indexes = this.indexes(items, old);
    const still = items.length === old.length && indexes.every((index, i) => index === i);

    const starts: number[] = [];
    const leads: string[] = [];
    for (let i = 0; i < old.length; i++) {
      const after = i === 0 ? open + 1 : end(old[i - 1]);
      const start = this.skip(after, i > 0);
      starts.push(start);
      const between = text.slice(after, start);
      leads.push(i === 0 ? between : between.slice(between.indexOf(",") + 1));
    }

    function* body(self: Splicer, item: any, index: number): Task<string> {
      const was = old[index];
      let change: Edit[] | null = null;
      if (index >= 0) {
        if (isPair(was)) {
          const pair = item as Pair<any, any>;
          const key = (yield self.patch(pair.key, was.key, column, true, true, false)) as
            | Edit[]
            | null;
          const value: Edit[] | null =
            was.value == null || pair.value == null
              ? was.value == null && pair.value == null
                ? []
                : null
              : ((yield self.patch(pair.value, was.value, column, true, false, false)) as
                  | Edit[]
                  | null);
          change = key && value && [...key, ...value];
        } else {
          change = (yield self.patch(item, was, column, true, false, false)) as Edit[] | null;
        }
        if (change) return apply(text, starts[index] as number, end(was), change);
      }
      const place = self.place(column + self.step, true, false);
      const entry = map && !isPair(item) ? new Pair(item, null) : item;
      return (yield writeItem(self.doc, entry, place, {})) as string;
    }

    if (still) {
      const edits: Edit[] = [];
      for (let i = 0; i < items.length; i++) {
        const rendered = (yield body(this, items[i], i)) as string;
        const from = starts[i] as number;
        const to = end(old[i]);
        if (rendered === text.slice(from, to)) continue;
        const tight = bare.test(rendered) && ",]}".includes(text[to] as string);
        edits.push({ from, to, text: tight ? `${rendered} ` : rendered });
      }
      return edits;
    }
    // Comments between entries cannot be told apart reliably once entries move,
    // and a collection written as `[a: 1]` has no brackets of its own.
    const inside = text.slice(open, close);
    if (inside.includes("#") || (text[open] !== "[" && text[open] !== "{")) return null;
    const parts: string[] = [];
    const used = new Set<number>();
    for (let i = 0; i < items.length; i++) {
      let index = indexes[i] as number;
      if (used.has(index)) index = -1;
      used.add(index);
      const lead =
        i === 0
          ? (leads[0] ?? "")
          : index > 0
            ? (leads[index] as string)
            : (leads[1] ?? (leads[0] || " "));
      parts.push(lead + ((yield body(this, items[i], index)) as string));
    }
    let tail = text.slice(old.length > 0 ? end(old[old.length - 1]) : open + 1, close - 1);
    if (parts.length === 0) tail = "";
    // What follows the last entry: the tail, or else the closing bracket.
    const spaced = parts.map((part, i) =>
      bare.test(part) && (i < parts.length - 1 || /^(?:[,\]}]|$)/.test(tail)) ? `${part} ` : part,
    );
    return [{ from: open + 1, to: close - 1, text: spaced.join(",") + tail }];
  }
}

/** Throws where an alias comes before every anchor it could name. */
function checkAliases(contents: unknown): void {
  const names = new Set<string>();
  const stack: unknown[] = [contents];
  while (stack.length > 0) {
    const node = stack.pop() as any;
    if (isPair(node)) stack.push(node.value, node.key);
    else if (isAlias(node)) {
      if (!names.has((node as any).source)) {
        throw new Error(
          `Unresolved alias (the anchor must be set before the alias): ${(node as any).source}`,
        );
      }
    } else if (isNode(node)) {
      if ((node as any).anchor) names.add((node as any).anchor);
      if (isCollection(node)) {
        for (let i = node.items.length - 1; i >= 0; i--) stack.push(node.items[i]);
      }
    }
  }
}

/** Whether what was read back is what the tree says. */
function reads(doc: Document<any, boolean>, value: unknown, read: unknown): boolean {
  const stack: [unknown, unknown][] = [[value, read]];
  while (stack.length > 0) {
    let [node, other] = stack.pop() as [any, any];
    if (other === READ) continue;
    if (isPair(node) || isPair(other)) {
      const a = isPair(node) ? node : new Pair(node, null);
      const b = isPair(other) ? other : new Pair(other, null);
      stack.push([a.key, b.key], [a.value, b.value]);
      continue;
    }
    if (node == null && (other == null || (isScalar(other) && other.value === null))) continue;
    if (!isNode(node)) node = createNode(node, doc.schema, undefined, {});
    if (!isNode(other)) return false;
    const a = node as any;
    const b = other as any;
    if ((a.anchor ?? null) !== (b.anchor ?? null)) return false;
    if (isAlias(a)) {
      if (!isAlias(b) || (a as any).source !== (b as any).source) return false;
      continue;
    }
    // A tag a schema writes on its own is read back as one.
    if (a.tag && a.tag !== b.tag) return false;
    if (isScalar(a)) {
      if (!isScalar(b) || !sameValue(a.value, b.value)) return false;
      continue;
    }
    if (!isCollection(b) || isMap(a) !== isMap(b) || a.items.length !== b.items.length) {
      return false;
    }
    for (let i = 0; i < a.items.length; i++) stack.push([a.items[i], b.items[i]]);
  }
  return true;
}

const sameDirectives = (a: any, b: any): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The text of a parsed document after its changes, or `null` where it has to be
 * written out whole.
 */
export function splice(
  origin: Origin,
  doc: Document<any, boolean>,
  options: ToStringOptions,
): string | null {
  const { source } = origin;
  if (options.collectionStyle && options.collectionStyle !== "any") return null;
  const was = parsed(origin, source, reuse(origin.made));
  const contents: any = doc.contents;
  if (
    (doc.comment ?? null) !== was.comment ||
    (doc.commentBefore ?? null) !== was.commentBefore ||
    !sameDirectives(doc.directives, was.directives)
  ) {
    return null;
  }
  if (contents == null || was.contents == null) {
    return contents == null && was.contents == null ? source : null;
  }

  const splicer = new Splicer(origin, doc, was, options);
  const old: any = was.contents;
  const moved = origin.made[was.made.indexOf(old)] !== contents;
  if (moved) return null;
  const column = old.flow || isScalar(old) ? 0 : columnOf(source, old.range[0]);
  const edits = run(splicer.patch(contents, old, column, false, false, false));
  if (!edits) return null;
  if (edits.length === 0) return source;
  checkAliases(contents);

  let out = apply(source, 0, source.length, edits);
  if (source.includes("\r\n")) out = out.replace(/\r?\n/g, "\r\n");
  const check = verify(doc);
  const read = parsed(origin, out, check.settler);
  if (
    check.failed ||
    read.errors.length > was.errors.length ||
    !reads(doc, contents, read.contents)
  ) {
    return null;
  }
  return out;
}
