// Parsing edited text again by reading only the entries around the change.
//
// A line that starts an entry of a block collection ends everything that is
// nested deeper than that collection. So when the line before a change and the
// line after it are unchanged entry lines, the parser reaches both of them in
// the same state as before, and what lies between can be read on its own: it is
// parsed with a one-entry stand-in for the line that follows, and its records
// take the place of the old ones.
//
// The result is exactly what `parseSyntax` gives for the whole new text. This
// only ever says yes: at any doubt it gives up, and the caller parses it all.
//
// Nothing changes until the caller has checked what was read and applies it,
// which writes into the old record table: a copy of the table, and learning its
// shape again, would cost far more than the change itself.
import type { ResolvedLimits } from "../limits.ts";
import { BOM, CR, LF } from "./chars.ts";
import { identity, isSimpleKey } from "./check.ts";
import { parseSyntax } from "./parser.ts";
import { keyText } from "./read.ts";
import * as S from "./syntax.ts";
import { beginOf, type Entries, entriesOf, field, handOver } from "./tree.ts";

export interface Reparsed {
  /** The records `start..stop` of the old stream are the ones replaced. */
  readonly start: number;
  readonly stop: number;
  /** How far the records after them move. */
  readonly shift: number;
  /** The region, read as a stream of its own. */
  readonly read: S.Syntax;
  /**
   * The records that take the place of those replaced, their offsets and links
   * as in the new stream. Its tags are those of the new stream.
   */
  readonly patch: S.Syntax;
  /** The record of the collection whose entries were read. */
  readonly holder: number;
  /** Whether an anchor or an alias was or is among the replaced records. */
  readonly anchored: boolean;
  /**
   * Whether the collection still surely has distinct keys; the mappings inside
   * the region are not looked at.
   */
  distinct(maxDigits: number): boolean;
  /**
   * The new stream, to be asked for once. With `inPlace` it takes over the
   * record table of the old one, which must not be used afterwards.
   */
  apply(inPlace: boolean): S.Syntax;
}

interface Region {
  /** The start records of the collections around the change, outermost first. */
  readonly path: number[];
  /** Whether it starts with the first entry of the innermost one. */
  readonly first: boolean;
  readonly column: number;
  /** The old text `from..to`, at whole lines, and its records `start..stop`. */
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly stop: number;
  /** Whether it runs to the end of the stream, ending every collection. */
  readonly open: boolean;
}

interface Change {
  /** The old text `from..to` became the new text `from..to + delta`. */
  readonly from: number;
  readonly to: number;
  readonly delta: number;
}

// Comparing slices is far faster than comparing units, and the longer the
// faster: blocks from the largest down leave little to the last step.
const LARGEST_BLOCK = 32768;
const SMALLEST_BLOCK = 32;

function changeOf(before: string, after_: string): Change {
  const max = Math.min(before.length, after_.length);
  let from = 0;
  for (let size = LARGEST_BLOCK; size >= SMALLEST_BLOCK; size >>= 5) {
    while (
      from + size <= max &&
      before.slice(from, from + size) === after_.slice(from, from + size)
    ) {
      from += size;
    }
  }
  while (from < max && before.charCodeAt(from) === after_.charCodeAt(from)) from++;
  const delta = after_.length - before.length;
  let to = before.length;
  const least = Math.max(from, from - delta);
  for (let size = LARGEST_BLOCK; size >= SMALLEST_BLOCK; size >>= 5) {
    while (
      to - size >= least &&
      before.slice(to - size, to) === after_.slice(to - size + delta, to + delta)
    ) {
      to -= size;
    }
  }
  while (to > least && before.charCodeAt(to - 1) === after_.charCodeAt(to - 1 + delta)) to--;
  return { from, to, delta };
}

function isBreak(code: number): boolean {
  return code === LF || code === CR;
}

function lineStart(text: string, pos: number): number {
  let i = pos;
  while (i > 0 && !isBreak(text.charCodeAt(i - 1))) i--;
  return i;
}

function nextLine(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && !isBreak(text.charCodeAt(i))) i++;
  if (text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF) i++;
  return i + 1;
}

/** Whether the last line with content before `line` ends in a `?`. */
function explicitKey(text: string, line: number): boolean {
  let end = line;
  while (end > 0) {
    const start = lineStart(text, end - 1);
    let at = start;
    while (at < end && " \t\r\n".includes(text[at] as string)) at++;
    if (at < end && text.charCodeAt(at) !== 0x23) {
      return /(?:^|[ \t])\?[ \t]*(?:[ \t]#[^\r\n]*)?[\r\n]*$/.test(text.slice(start, end));
    }
    end = start;
  }
  return false;
}

/**
 * The column of the entry whose first node is at `rec`, when the entry starts
 * its line: the key of a mapping, or the `-` of a sequence. Else -1.
 */
function entryColumn(syn: S.Syntax, rec: number, sequence: boolean): number {
  const { text } = syn;
  const begin = beginOf(syn, rec);
  const line = lineStart(text, begin);
  let at = line;
  while (text.charCodeAt(at) === 0x20) at++;
  if (!sequence) {
    // A key that is empty, or that the `?` of a line above leads, is no start.
    if (at !== begin || text.charCodeAt(begin) === 0x3a || explicitKey(text, line)) return -1;
    const empty = field(syn, rec, S.START) === field(syn, rec, S.END);
    return empty && (field(syn, rec, S.INFO) & 15) === S.SCALAR ? -1 : at - line;
  }
  if (at >= begin || text.charCodeAt(at) !== 0x2d) return -1;
  let rest = at + 1;
  while (text.charCodeAt(rest) === 0x20 || text.charCodeAt(rest) === 0x09) rest++;
  if (rest !== begin || (rest === at + 1 && !isBreak(text.charCodeAt(rest)))) return -1;
  return at - line;
}

function isBlockCollection(syn: S.Syntax, rec: number): boolean {
  const info = field(syn, rec, S.INFO);
  const kind = info & 15;
  return (kind === S.SEQUENCE_START || kind === S.MAPPING_START) && ((info >> 4) & 15) === S.BLOCK;
}

/** A collection around the change, and what was learnt on the way down to it. */
interface Level {
  readonly holder: number;
  /** The first record of each child, and how many children make an entry. */
  readonly entries: Entries;
  readonly stride: number;
  /** How many of the entries begin before the change. */
  readonly before: number;
  /** The collection is the last thing of the only document. */
  readonly final: boolean;
}

/** How many of the entries begin before `offset`. */
function entriesBefore(syn: S.Syntax, entries: Entries, stride: number, offset: number): number {
  let low = 0;
  let high = entries.length / stride;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (beginOf(syn, entries[middle * stride] as number) < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The collections that the change begins in, the root first. */
function levelsAround(syn: S.Syntax, change: Change, root: number, alone: boolean): Level[] {
  const levels: Level[] = [];
  let holder = root;
  let final = alone;
  for (;;) {
    const entries = entriesOf(syn, holder);
    const stride = (field(syn, holder, S.INFO) & 15) === S.MAPPING_START ? 2 : 1;
    const low = entriesBefore(syn, entries, stride, change.from);
    levels.push({ holder, entries, stride, before: low, final });
    if (low === 0) return levels;
    // The value of the last entry that begins before the change.
    const value = entries[low * stride - 1] as number;
    if (!isBlockCollection(syn, value) || beginOf(syn, value) > change.from) return levels;
    final &&= low * stride === entries.length;
    holder = value;
  }
}

/**
 * The least indentation of the lines of the new text that hold some of the
 * change: a collection indented more than that cannot hold all of it.
 */
function indentOfChange(text: string, change: Change): number {
  let least = Number.POSITIVE_INFINITY;
  const end = change.to + change.delta;
  for (let line = lineStart(text, change.from); line <= end && line < text.length; ) {
    let at = line;
    while (text.charCodeAt(at) === 0x20) at++;
    const code = text.charCodeAt(at);
    if (at < text.length && !isBreak(code) && code !== 0x23) least = Math.min(least, at - line);
    line = nextLine(text, at);
  }
  return least;
}

/** The region around the change in the collection of the last of `levels`. */
function regionAt(
  syn: S.Syntax,
  text: string,
  change: Change,
  levels: readonly Level[],
  indent: number,
): Region | undefined {
  const { holder, entries, stride, before, final } = levels[levels.length - 1] as Level;
  const count = entries.length / stride;
  const old = syn.text;
  const sequence = (field(syn, holder, S.INFO) & 15) === S.SEQUENCE_START;
  // The region starts at the last entry line that the change leaves alone.
  let i = Math.min(before, count - 1);
  let column = -1;
  let from = 0;
  for (; i >= 0; i--) {
    column = entryColumn(syn, entries[i * stride] as number, sequence);
    if (column < 0) continue;
    if (column > indent) return undefined;
    from = lineStart(old, beginOf(syn, entries[i * stride] as number));
    if (nextLine(old, from) <= change.from) break;
    // The line that starts a collection may have changed: what is above it can
    // only open the collection, never take that line in.
    if (i === 0 && from <= change.from) break;
  }
  if (i < 0) return undefined;

  const path = () => levels.map((level) => level.holder);
  const start = entries[i * stride] as number;
  for (let j = Math.max(before, i + 1); j < count; j++) {
    const rec = entries[j * stride] as number;
    if (entryColumn(syn, rec, sequence) !== column) continue;
    const to = lineStart(old, beginOf(syn, rec));
    if (to < change.to || !isBreak(text.charCodeAt(to + change.delta - 1))) continue;
    return { path: path(), first: i === 0, column, from, to, start, stop: rec, open: false };
  }
  // No entry follows: what ends the only document may run to its end.
  if (!final) return undefined;
  const first = i === 0;
  return { path: path(), first, column, from, to: old.length, start, stop: syn.count, open: true };
}

/** The smallest region around the change that could be read on its own. */
function findRegion(syn: S.Syntax, text: string, change: Change): Region | undefined {
  // The document the change is in is the last one whose root starts before it.
  const roots = entriesOf(syn, -1);
  const root = roots[Math.max(0, entriesBefore(syn, roots, 1, change.from) - 1)];
  if (root === undefined || !isBlockCollection(syn, root)) return undefined;
  const indent = indentOfChange(text, change);
  const levels = levelsAround(syn, change, root, roots.length === 1);
  for (; levels.length > 0; levels.pop()) {
    const region = regionAt(syn, text, change, levels, indent);
    if (region !== undefined) return region;
  }
  return undefined;
}

const PROPERTIES = [S.ANCHOR, S.TAG] as const;

/** The stream of `text` read on its own, if it is what a region has to be. */
function readRegion(
  syn: S.Syntax,
  region: Region,
  source: string,
  limits: ResolvedLimits,
): { read: S.Syntax; stop: number } | undefined {
  const read = parseSyntax(source, {
    ...limits,
    maxDepth: limits.maxDepth - (region.path.length - 1),
    maxInputBytes: Number.POSITIVE_INFINITY,
  });
  if (read.error || read.count < 4) return undefined;
  const kind = field(syn, region.path[region.path.length - 1] as number, S.INFO) & 15;
  if (!isBlockCollection(read, 1) || (field(read, 1, S.INFO) & 15) !== kind) return undefined;
  if (PROPERTIES.some((property) => field(read, 1, property) >= 0)) return undefined;
  // One document, with the collection as all of it.
  const last = field(read, 1, S.LINK);
  if (field(read, 0, S.INFO) !== S.DOCUMENT_START || last !== read.count - 2) return undefined;
  if ((field(read, last + 1, S.INFO) & 15) !== S.DOCUMENT_END) return undefined;
  // A `...` above the first entry is read as nothing here, and is something
  // between a `---` and the content.
  if (/(?:^|[\r\n])\.\.\./.test(source.slice(0, beginOf(read, 2)))) return undefined;
  const sequence = kind === S.SEQUENCE_START;
  if (entryColumn(read, 2, sequence) !== region.column) return undefined;
  if (region.open) return { read, stop: read.count };
  // The stand-in has to have stayed an entry of its own.
  const entries = entriesOf(read, 1);
  const sentinel = entries[entries.length - (sequence ? 1 : 2)] as number;
  if (entryColumn(read, sentinel, sequence) !== region.column) return undefined;
  const begin = beginOf(read, sentinel);
  if (begin !== source.length - (sequence ? 1 : 4)) return undefined;
  return { read, stop: sentinel };
}

/**
 * Moves the records `from..count`, which follow a region that ended at the old
 * record `stop`: `delta` further on in the text, `shift` in the table. Loops of
 * their own, without calls, since they cover most of a large table.
 */
function move(
  records: Int32Array,
  from: number,
  count: number,
  delta: number,
  stop: number,
  shift: number,
): void {
  const end = count * S.FIELDS;
  if (delta !== 0) {
    for (let at = from * S.FIELDS; at < end; at += S.FIELDS) {
      records[at + S.START] = (records[at + S.START] as number) + delta;
      records[at + S.END] = (records[at + S.END] as number) + delta;
      const anchor = records[at + S.ANCHOR] as number;
      if (anchor >= 0) records[at + S.ANCHOR] = anchor + delta;
      const tag = records[at + S.TAG] as number;
      if (tag >= 0) records[at + S.TAG] = tag + delta;
    }
  }
  if (shift === 0) return;
  for (let at = from * S.FIELDS; at < end; at += S.FIELDS) {
    // Every kind but a scalar and an alias links to its other end, which has
    // moved too unless it lies before the region.
    if (((records[at] as number) & 15) < S.SCALAR) {
      const link = records[at + S.LINK] as number;
      if (link >= stop) records[at + S.LINK] = link + shift;
    }
  }
}

/**
 * The entries of the collection that were read: those of the region, without
 * the stand-in that follows it. Their records are as in `read`.
 */
function readEntries(read: S.Syntax, open: boolean): Entries {
  const entries = entriesOf(read, 1);
  if (open) return entries;
  const mapping = (field(read, 1, S.INFO) & 15) === S.MAPPING_START;
  return entries.slice(0, entries.length - (mapping ? 2 : 1));
}

/** The index of the first of `entries` at or after record `rec`. */
function firstFrom(entries: Entries, rec: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((entries[middle] as number) < rec) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The keys a mapping had and has in the replaced region. */
interface Keys {
  readonly old: Entries;
  readonly read: S.Syntax;
  readonly added: Entries;
}

/** Whether every key reads by the same text as before, in the same place. */
function sameKeys(syn: S.Syntax, { old, read, added }: Keys): boolean {
  if (old.length !== added.length) return false;
  for (let i = 0; i < old.length; i += 2) {
    if (keyText(syn, old[i] as number) !== keyText(read, added[i] as number)) return false;
  }
  return true;
}

function distinct(
  syn: S.Syntax,
  holder: number,
  { old, read, added }: Keys,
  maxDigits: number,
): boolean {
  // What the region held before. Keys that were all there cannot have become
  // equal to another; only a new one needs the rest of the mapping.
  const had = new Set<string | undefined>();
  for (let i = 0; i < old.length; i += 2) had.add(identity(syn, old[i] as number, maxDigits));
  const now = new Set<string>();
  let fresh = false;
  for (let i = 0; i < added.length; i += 2) {
    const key = added[i] as number;
    const text = isSimpleKey(read, key) ? identity(read, key, maxDigits) : undefined;
    if (text === undefined || now.has(text)) return false;
    now.add(text);
    fresh ||= !had.has(text);
  }
  if (!fresh) return true;
  const entries = entriesOf(syn, holder);
  const from = firstFrom(entries, old[0] ?? 0);
  for (let i = 0; i < entries.length; i += 2) {
    if (i >= from && i < from + old.length) continue;
    const text = identity(syn, entries[i] as number, maxDigits);
    if (text === undefined || now.has(text)) return false;
  }
  return true;
}

/** Whether an anchor or an alias is among the records `from..to`. */
function hasAnchors(syn: S.Syntax, from: number, to: number): boolean {
  for (let rec = from; rec < to; rec++) {
    if ((field(syn, rec, S.INFO) & 15) === S.ALIAS || field(syn, rec, S.ANCHOR) >= 0) return true;
  }
  return false;
}

/** Whether the records replaced are collections and scalars in the same places. */
function sameShape(syn: S.Syntax, patch: S.Syntax, start: number): boolean {
  for (let i = 0; i < patch.count; i++) {
    const kind = field(patch, i, S.INFO) & 15;
    if (kind !== (field(syn, start + i, S.INFO) & 15)) return false;
    if (kind < S.SCALAR && field(patch, i, S.LINK) !== field(syn, start + i, S.LINK)) return false;
  }
  return true;
}

/**
 * Brings what is known of the old record table up to date for the new one. Runs
 * before the table changes.
 */
function carry(from: S.Syntax, to: S.Syntax, found: Reparsed, keys: Keys): void {
  const { start, stop, shift, patch, holder } = found;
  const cache = handOver(from, to);
  if (cache === undefined) return;
  const unchanged = shift === 0 && sameShape(from, patch, start);
  const keep = sameKeys(from, keys);
  const held = cache.entries.get(holder);
  cache.aliases = undefined;
  if (!keep) cache.keys.delete(holder);
  if (unchanged) {
    for (let rec = start; rec < stop; rec++) cache.keys.delete(rec);
    return;
  }
  const moved = (rec: number) => (rec >= stop ? rec + shift : rec);
  const entries = [...cache.entries];
  const maps = [...cache.keys];
  cache.entries.clear();
  cache.keys.clear();
  for (const [rec, map] of maps) {
    if (rec < start || rec >= stop) cache.keys.set(moved(rec), map);
  }
  for (const [rec, list] of entries) {
    if (rec === holder || (rec >= start && rec < stop)) continue;
    if (shift !== 0) {
      for (let i = firstFrom(list, stop); i < list.length; i++) {
        list[i] = (list[i] as number) + shift;
      }
    }
    cache.entries.set(moved(rec), list);
  }
  // The entries of the holder: those before the region, those read, the rest.
  if (held === undefined) return;
  const low = firstFrom(held, start);
  const high = firstFrom(held, stop);
  const { added } = keys;
  const next = new Int32Array(low + added.length + held.length - high);
  next.set(held.subarray(0, low));
  for (let i = 0; i < added.length; i++) next[low + i] = (added[i] as number) - 2 + start;
  for (let i = high; i < held.length; i++) {
    next[low + added.length + i - high] = (held[i] as number) + shift;
  }
  cache.entries.set(holder, next);
}

/**
 * The records of `text`, the text of `syn` after an edit, or `undefined` when
 * the whole of it has to be parsed.
 */
export function reparse(syn: S.Syntax, text: string, limits: ResolvedLimits): Reparsed | undefined {
  // Directives change what a tag stands for, and are not read with a region.
  if (syn.error || text.includes("%TAG")) return undefined;
  const change = changeOf(syn.text, text);
  const region = findRegion(syn, text, change);
  if (region === undefined) return undefined;
  const { column, from, to, start, stop, open } = region;
  const sequence =
    (field(syn, region.path[region.path.length - 1] as number, S.INFO) & 15) === S.SEQUENCE_START;
  let source = text.slice(from, open ? text.length : to + change.delta);
  if (source.includes(String.fromCharCode(BOM))) return undefined;
  if (!open) source += `${" ".repeat(column)}${sequence ? "- 0" : "z: 0"}`;
  const found = readRegion(syn, region, source, limits);
  if (found === undefined) return undefined;
  const { read } = found;

  // To the end of the stream, what was read brings the end of the innermost
  // collection with it; those of the collections around it and of the document
  // follow.
  const levels = region.path.length;
  const added = found.stop - 2 - (open ? 1 : 0);
  const ends = open ? levels : 0;
  const shift = added + ends - (stop - start);
  const count = syn.count + shift;
  const records = new Int32Array((stop + shift - start) * S.FIELDS);
  records.set(read.records.subarray(2 * S.FIELDS, (2 + added) * S.FIELDS));

  let tags = syn.tags;
  const ids = read.tags.map((tag) => {
    const known = tags.indexOf(tag);
    if (known >= 0) return known;
    tags = [...tags, tag];
    return tags.length - 1;
  });
  // What was read: offsets count from the region, links from its first record.
  for (let at = 0; at < added * S.FIELDS; at += S.FIELDS) {
    records[at + S.START] = (records[at + S.START] as number) + from;
    records[at + S.END] = (records[at + S.END] as number) + from;
    if ((records[at + S.ANCHOR] as number) >= 0) {
      records[at + S.ANCHOR] = (records[at + S.ANCHOR] as number) + from;
    }
    if ((records[at + S.TAG] as number) >= 0) {
      records[at + S.TAG] = (records[at + S.TAG] as number) + from;
      records[at + S.TAG_ID] = ids[records[at + S.TAG_ID] as number] as number;
    }
    const kind = (records[at] as number) & 15;
    if (kind >= S.SEQUENCE_START && kind <= S.MAPPING_END) {
      records[at + S.LINK] = (records[at + S.LINK] as number) + start - 2;
    }
  }

  const holder = region.path[levels - 1] as number;
  const end = field(read, 1, S.END) + from;
  const document = (region.path[0] as number) - 1;
  if (open) {
    // The collections end where the region does, one after the other, and then
    // the document.
    for (let level = levels - 1; level >= 0; level--) {
      const rec = region.path[level] as number;
      const at = (count - level - 2 - start) * S.FIELDS;
      const source = field(syn, rec, S.LINK) * S.FIELDS;
      records.set(syn.records.subarray(source, source + S.FIELDS), at);
      records[at + S.START] = end;
      records[at + S.END] = end;
      records[at + S.LINK] = rec;
    }
    const at = (count - 1 - start) * S.FIELDS;
    records.set(read.records.subarray((read.count - 1) * S.FIELDS, read.count * S.FIELDS), at);
    records[at + S.START] = field(read, read.count - 1, S.START) + from;
    records[at + S.END] = field(read, read.count - 1, S.END) + from;
    records[at + S.LINK] = document;
  }

  const entries = entriesOf(syn, holder);
  const mapping = !sequence;
  const keys: Keys = {
    old: entries.slice(firstFrom(entries, start), firstFrom(entries, stop)),
    read,
    added: readEntries(read, open),
  };
  const patch = { text, records, count: stop + shift - start, tags };

  const apply = (inPlace: boolean): S.Syntax => {
    let table = syn.records;
    if (table.length < count * S.FIELDS) {
      table = new Int32Array((count + (count >> 4) + 16) * S.FIELDS);
      table.set(syn.records.subarray(0, syn.count * S.FIELDS));
    } else if (!inPlace) {
      table = table.slice();
    }
    const next: S.Syntax = { text, records: table, count, tags };
    if (inPlace) carry(syn, next, result, keys);

    table.copyWithin((stop + shift) * S.FIELDS, stop * S.FIELDS, syn.count * S.FIELDS);
    table.set(records, start * S.FIELDS);
    move(table, stop + shift, count, change.delta, stop, shift);

    // The collections around the region.
    const begins = table[holder * S.FIELDS + S.START] as number;
    for (let level = levels - 1; level >= 0; level--) {
      const rec = region.path[level] as number;
      const at = rec * S.FIELDS;
      if (open) {
        table[at + S.END] = end;
        table[at + S.LINK] = count - level - 2;
      } else {
        table[at + S.LINK] = (table[at + S.LINK] as number) + shift;
        table[at + S.END] = (table[at + S.END] as number) + change.delta;
      }
      // A collection starts with its first entry, and so may those around it.
      if (region.first && table[at + S.START] === begins) {
        table[at + S.START] = field(read, 1, S.START) + from;
      }
    }
    // The start of the document points at its end, which has moved.
    const at = document * S.FIELDS;
    table[at + S.LINK] = open ? count - 1 : (table[at + S.LINK] as number) + shift;
    // A document without `---` starts at its first token, which the region may hold.
    const marked = (table[at] as number) & S.MARKED;
    if (region.first && !marked && (table[at + S.START] as number) >= from) {
      table[at + S.START] = field(read, 0, S.START) + from;
      table[at + S.END] = field(read, 0, S.END) + from;
    }
    return next;
  };

  const result: Reparsed = {
    start,
    stop,
    shift,
    read,
    patch,
    holder,
    anchored: hasAnchors(syn, start, stop) || hasAnchors(patch, 0, patch.count),
    distinct: (maxDigits) => !mapping || distinct(syn, holder, keys, maxDigits),
    apply,
  };
  return result;
}
