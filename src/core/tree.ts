// A lossless tree over the record table: each collection is its children and the
// text between them, so an edit replaces nodes and text and moves no offsets.
//
// The tree is made for one call that edits, and only along the paths the call
// takes: a collection nobody looked into is one slice of the text it was parsed
// from, and one looked into holds only the children and gaps that were touched.
// Where the children of a collection are in the record table is kept with the
// table, so that the next edit does not have to walk it again.
import { BOM, CR, isBlank, LF } from "./chars.ts";
import { Children, type Piece } from "./children.ts";
import * as S from "./syntax.ts";

export const SCALAR = 0;
export const ALIAS = 1;
export const SEQUENCE = 2;
export const MAPPING = 3;
/** The whole stream: its children are the roots of the documents. */
export const STREAM = 4;

export interface Node {
  readonly kind: number;
  /** The text this node was parsed from, and its record there. */
  readonly syn: S.Syntax;
  readonly rec: number;
  /** Where the node's own text is in `syn.text`. */
  readonly start: number;
  readonly end: number;
  /** What has been looked at or changed, once something looks inside. */
  children: Children | undefined;
  /** A block mapping's added keys by their text. */
  index: Map<string, Node> | undefined;
  /** Layout that new entries copy; `undefined` until first asked for. */
  step: number | null | undefined;
  seqStep: number | null | undefined;
}

export type Entries = Int32Array | readonly number[];

/** What has been learnt about the record table of a stream. */
export interface Cache {
  /** The first record of each child of a collection; -1 stands for the stream. */
  readonly entries: Map<number, Int32Array>;
  /**
   * The keys of a mapping by their text, each with the index of its value among
   * the children, or -1 for a text two keys have.
   */
  readonly keys: Map<number, Map<string, number>>;
  /** The record each alias stands for, by the record of the alias. */
  aliases?: Map<number, number> | undefined;
  /** The text of each scalar that an alias has given as a key, by its record. */
  aliasKeys?: Map<number, string>;
}

/**
 * Up to this many children, a collection is read again from the records each
 * time: keeping track of it would cost more than it saves.
 */
const FEW = 16;

const caches = new WeakMap<S.Syntax, Cache>();

export function cacheOf(syn: S.Syntax): Cache {
  let cache = caches.get(syn);
  if (cache === undefined) {
    cache = { entries: new Map(), keys: new Map() };
    caches.set(syn, cache);
  }
  return cache;
}

/** Gives what is known of `from`, if anything, to `to`, which takes its place. */
export function handOver(from: S.Syntax, to: S.Syntax): Cache | undefined {
  const cache = caches.get(from);
  if (cache !== undefined) {
    caches.delete(from);
    caches.set(to, cache);
  }
  return cache;
}

/**
 * The first record of each child of the collection at `holder`, keys and values
 * alike, or of each document's root for a `holder` of -1.
 */
export function entriesOf(syn: S.Syntax, holder: number): Entries {
  const known = caches.get(syn)?.entries.get(holder);
  if (known !== undefined) return known;
  const found: number[] = [];
  if (holder < 0) {
    for (let rec = 0; rec < syn.count; ) {
      if ((field(syn, rec, S.INFO) & 15) !== S.DOCUMENT_START) {
        rec++;
        continue;
      }
      found.push(rec + 1);
      rec = after(syn, rec + 1) + 1;
    }
  } else {
    const stop = field(syn, holder, S.LINK);
    for (let rec = holder + 1; rec < stop; rec = after(syn, rec)) found.push(rec);
  }
  if (found.length <= FEW) return found;
  const entries = new Int32Array(found);
  cacheOf(syn).entries.set(holder, entries);
  return entries;
}

function node(kind: number, syn: S.Syntax, rec: number, start: number, end: number): Node {
  return {
    kind,
    syn,
    rec,
    start,
    end,
    children: undefined,
    index: undefined,
    step: undefined,
    seqStep: undefined,
  };
}

export function field(syn: S.Syntax, rec: number, name: number): number {
  return syn.records[rec * S.FIELDS + name] as number;
}

export function isStart(syn: S.Syntax, rec: number): boolean {
  const kind = field(syn, rec, S.INFO) & 15;
  return kind === S.SEQUENCE_START || kind === S.MAPPING_START;
}

/** The record after the whole node at `rec`. */
export function after(syn: S.Syntax, rec: number): number {
  return isStart(syn, rec) ? field(syn, rec, S.LINK) + 1 : rec + 1;
}

/** Where the node at `rec` begins: its first property, or its content. */
export function beginOf(syn: S.Syntax, rec: number): number {
  let begin = field(syn, rec, S.START);
  const anchor = field(syn, rec, S.ANCHOR);
  if (anchor >= 0 && anchor < begin) begin = anchor;
  const tag = field(syn, rec, S.TAG);
  if (tag >= 0 && tag < begin) begin = tag;
  return begin;
}

/** Whether the block scalar whose header is at `at` keeps its final breaks. */
export function keeps(text: string, at: number): boolean {
  for (let i = at + 1; i < at + 3; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x2b) return true;
    if (code !== 0x2d && !(code >= 0x31 && code <= 0x39)) break;
  }
  return false;
}

function isBreakCode(code: number): boolean {
  return code === LF || code === CR;
}

/**
 * Where the node at `rec` ends. A block scalar that does not keep its final
 * breaks ends with its last line that is not empty: the breaks after that are
 * layout, which stays when the scalar is replaced.
 */
export function endOf(syn: S.Syntax, rec: number): number {
  const { text } = syn;
  const end = field(syn, rec, S.END);
  // The root of a document may be empty before its own tag.
  const tag = field(syn, rec, S.TAG);
  if (tag >= 0 && tag >= end) {
    let at = tag;
    while (at < text.length && !isBlank(text.charCodeAt(at))) at++;
    return at;
  }
  if (!isBreakCode(text.charCodeAt(end - 1))) return end;
  let leaf = rec;
  if (isStart(syn, rec)) {
    if (((field(syn, rec, S.INFO) >> 4) & 15) !== S.BLOCK) return end;
    leaf = field(syn, rec, S.LINK) - 1;
    for (;;) {
      const kind = field(syn, leaf, S.INFO) & 15;
      if (kind !== S.SEQUENCE_END && kind !== S.MAPPING_END) break;
      if (((field(syn, leaf, S.INFO) >> 4) & 15) !== S.BLOCK) return end;
      leaf--;
    }
  }
  const info = field(syn, leaf, S.INFO);
  const style = (info >> 4) & 15;
  if ((info & 15) !== S.SCALAR || (style !== S.LITERAL && style !== S.FOLDED)) return end;
  const header = field(syn, leaf, S.START);
  if (keeps(text, header)) return end;
  let stop = end;
  while (stop > header && isBreakCode(text.charCodeAt(stop - 1))) stop--;
  return stop;
}

/** The node whose first record is `rec`. */
export function nodeAt(syn: S.Syntax, rec: number): Node {
  const kind = field(syn, rec, S.INFO) & 15;
  return node(
    kind === S.SCALAR
      ? SCALAR
      : kind === S.ALIAS
        ? ALIAS
        : kind === S.SEQUENCE_START
          ? SEQUENCE
          : MAPPING,
    syn,
    rec,
    beginOf(syn, rec),
    endOf(syn, rec),
  );
}

/** The stream of `syn` as a node. */
export function streamNode(syn: S.Syntax): Node {
  return node(STREAM, syn, -1, 0, syn.text.length);
}

/** Whether a collection is written in `[]` or `{}`, or is a pair inside `[]`. */
// The style bits of a record mean one thing on a collection and another on a
// scalar, so these two ask what the node is first.
export function isFlow(n: Node): boolean {
  const collection = n.kind === SEQUENCE || n.kind === MAPPING;
  return collection && ((field(n.syn, n.rec, S.INFO) >> 4) & 15) !== S.BLOCK;
}

export function isPair(n: Node): boolean {
  return n.kind === MAPPING && ((field(n.syn, n.rec, S.INFO) >> 4) & 15) === S.PAIR;
}

export function scalarStyle(n: Node): number {
  return (field(n.syn, n.rec, S.INFO) >> 4) & 15;
}

export function isBlockScalar(n: Node): boolean {
  if (n.kind !== SCALAR) return false;
  const style = scalarStyle(n);
  return (style === S.LITERAL || style === S.FOLDED) && n.end > n.start;
}

export function tagOfNode(n: Node): string | null {
  const id = field(n.syn, n.rec, S.TAG_ID);
  return id < 0 ? null : (n.syn.tags[id] as string);
}

export function anchorOfNode(n: Node): string | null {
  const at = field(n.syn, n.rec, S.ANCHOR);
  return at < 0 ? null : S.anchorName(n.syn.text, at);
}

/** The text of a node's properties and what lies before its content. */
export function propsOf(n: Node): string {
  return n.syn.text.slice(n.start, field(n.syn, n.rec, S.START));
}

/** Readies a collection for access to its children. */
export function childrenOf(n: Node): Children {
  if (n.children === undefined) {
    const entries = entriesOf(n.syn, n.rec);
    n.children = new Children(entries, entries.length > FEW ? undefined : filled(n, entries));
  }
  return n.children;
}

/**
 * Every child of a small collection, found once: an edit looks at them many
 * times over.
 */
function filled(n: Node, entries: Entries): Piece[] {
  const { text } = n.syn;
  const pieces: Piece[] = [];
  let at = n.start;
  for (let i = 0; i < entries.length; i++) {
    const kid = nodeAt(n.syn, entries[i] as number);
    pieces.push({ orig: i, count: 1, kid, gap: text.slice(at, kid.start) });
    at = kid.end;
  }
  return pieces;
}

/** How many children a collection has. */
export function sizeOf(n: Node): number {
  return childrenOf(n).length;
}

/** The child of a piece that has none yet: the parsed one at `offset` in it. */
function parsed(n: Node, piece: Piece, offset: number): Node {
  return nodeAt(n.syn, childrenOf(n).entries[piece.orig + offset] as number);
}

/** A child to look at. A change to it is lost: use `kidOf` to change one. */
export function peek(n: Node, i: number): Node {
  const children = childrenOf(n);
  const piece = children.find(i);
  return piece.kid ?? parsed(n, piece, children.offset);
}

/** A child that stays part of the tree. */
export function kidOf(n: Node, i: number): Node {
  const piece = childrenOf(n).single(i);
  piece.kid ??= parsed(n, piece, 0);
  return piece.kid;
}

export function setKid(n: Node, i: number, kid: Node): void {
  const children = childrenOf(n);
  children.replace(children.single(i), kid);
}

/** Where the gap before parsed child `i` starts, or the one after the last. */
function gapStart(n: Node, entries: Entries, i: number): number {
  return i === 0 ? n.start : endOf(n.syn, entries[i - 1] as number);
}

function parsedGap(n: Node, entries: Entries, i: number): string {
  const end = i === entries.length ? n.end : beginOf(n.syn, entries[i] as number);
  return n.syn.text.slice(gapStart(n, entries, i), end);
}

/** The text before child `i`, or after the last one. */
export function gapAt(n: Node, i: number): string {
  const children = childrenOf(n);
  const { entries } = children;
  if (i === children.length) return children.tail ?? parsedGap(n, entries, entries.length);
  const piece = children.find(i);
  return piece.gap ?? parsedGap(n, entries, piece.orig + children.offset);
}

export function setGapAt(n: Node, i: number, text: string): void {
  const children = childrenOf(n);
  if (i === children.length) children.tail = text;
  else children.single(i).gap = text;
}

/**
 * Removes `count` children from `first` on. The gaps around and between them
 * become the one `gap`.
 */
export function removeKids(n: Node, first: number, count: number, gap: string): void {
  const children = childrenOf(n);
  for (let i = 0; i < count; i++) children.remove(first);
  setGapAt(n, first, gap);
}

/**
 * Adds children before child `index`. The gap that is there stays before the
 * first of them, and each is followed by its gap of `after`.
 */
export function insertKids(
  n: Node,
  index: number,
  kids: readonly Node[],
  after: readonly string[],
): void {
  const children = childrenOf(n);
  let gap = gapAt(n, index);
  for (let i = 0; i < kids.length; i++) {
    children.insert(index + i, kids[i] as Node, gap);
    gap = after[i] as string;
  }
  setGapAt(n, index + kids.length, gap);
}

/** The text of a run of parsed children, the gap before the first included. */
function runText(n: Node, entries: Entries, piece: Piece): string {
  const last = entries[piece.orig + piece.count - 1] as number;
  return n.syn.text.slice(gapStart(n, entries, piece.orig), endOf(n.syn, last));
}

/** A child piece as text, or as the node that has text of its own. */
function bodyOf(n: Node, entries: Entries, piece: Piece): string | Node {
  if (piece.kid !== undefined) return piece.kid;
  const rec = entries[piece.orig] as number;
  return n.syn.text.slice(beginOf(n.syn, rec), endOf(n.syn, rec));
}

function isRun(piece: Piece): boolean {
  return piece.kid === undefined && piece.gap === undefined;
}

/**
 * A node's text in order from the end, as strings and nodes that have text of
 * their own.
 */
function* backwards(n: Node): Generator<string | Node, void> {
  const children = n.children as Children;
  const { entries, blocks } = children;
  yield children.tail ?? parsedGap(n, entries, entries.length);
  for (let b = blocks.length - 1; b >= 0; b--) {
    const { pieces } = blocks[b] as (typeof blocks)[number];
    for (let k = pieces.length - 1; k >= 0; k--) {
      const piece = pieces[k] as Piece;
      if (isRun(piece)) yield runText(n, entries, piece);
      else {
        yield bodyOf(n, entries, piece);
        yield piece.gap ?? parsedGap(n, entries, piece.orig);
      }
    }
  }
}

/** The same from the start, all at once. */
function piecesOf(n: Node): (string | Node)[] {
  const children = n.children as Children;
  const { entries } = children;
  const out: (string | Node)[] = [];
  for (const { pieces } of children.blocks) {
    for (const piece of pieces) {
      if (isRun(piece)) out.push(runText(n, entries, piece));
      else out.push(piece.gap ?? parsedGap(n, entries, piece.orig), bodyOf(n, entries, piece));
    }
  }
  out.push(children.tail ?? parsedGap(n, entries, entries.length));
  return out;
}

/** Whether nothing has looked into the node: its text is as it was parsed. */
function isWhole(n: Node): boolean {
  return n.children === undefined;
}

/** The text of a node. */
export function textOf(n: Node): string {
  if (isWhole(n)) return n.syn.text.slice(n.start, n.end);
  let out = "";
  const open: (string | Node)[][] = [piecesOf(n)];
  const next: number[] = [0];
  while (open.length > 0) {
    const top = open[open.length - 1] as (string | Node)[];
    const i = next[next.length - 1] as number;
    if (i === top.length) {
      open.pop();
      next.pop();
      continue;
    }
    next[next.length - 1] = i + 1;
    const piece = top[i] as string | Node;
    if (typeof piece === "string") out += piece;
    else if (isWhole(piece)) out += piece.syn.text.slice(piece.start, piece.end);
    else {
      open.push(piecesOf(piece));
      next.push(0);
    }
  }
  return out;
}

/** The offset in `text` after its last line break, or -1 without one. */
export function lastBreak(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) {
    if (isBreakCode(text.charCodeAt(i))) return i + 1;
  }
  return -1;
}

/**
 * The last line of a node's text. `broke` is set when a break was found, so that
 * nothing before the node is on that line. Only what is on that line is visited.
 */
export function lastLine(n: Node): { line: string; broke: boolean } {
  let line = "";
  // Collections being read from their end.
  const open: Iterator<string | Node, void>[] = [];
  let piece: string | Node | undefined = n;
  for (;;) {
    if (piece === undefined) {
      const top = open[open.length - 1];
      if (top === undefined) return { line, broke: false };
      piece = top.next().value ?? undefined;
      // Its end: an empty string is a piece like any other.
      if (piece === undefined) {
        open.pop();
        continue;
      }
    }
    if (typeof piece === "string") {
      const broke = lastBreak(piece);
      if (broke >= 0) return { line: piece.slice(broke) + line, broke: true };
      line = piece + line;
    } else if (isWhole(piece)) {
      const { text } = piece.syn;
      let i = piece.end;
      while (i > piece.start && !isBreakCode(text.charCodeAt(i - 1))) i--;
      line = text.slice(i, piece.end) + line;
      if (i > piece.start) return { line, broke: true };
    } else {
      open.push(backwards(piece));
    }
    piece = undefined;
  }
}

/** The column of `offset`, a byte order mark that starts its line not counted. */
export function columnAt(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && !isBreakCode(text.charCodeAt(i - 1))) i--;
  while (i < offset && text.charCodeAt(i) === BOM) i++;
  return offset - i;
}
