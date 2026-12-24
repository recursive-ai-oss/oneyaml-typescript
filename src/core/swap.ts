// Setting one scalar over another, without writing the text each time.
//
// A program that changes values in a loop should not pay for the whole text,
// and a check of it, after every change. Where a new scalar can only read back
// as itself, the change is noted here instead, and all noted changes are
// written into the text and the record table at once, when either is needed.
//
// This takes a change only when it cannot fail: a number, boolean, null or
// plain string of words, or a quoted one without escapes, over a scalar on one
// line without tag or anchor. The new text then differs from the old in that
// one token, which holds no character that could end it early or join it to
// what is around it. And the document has to be plain: no core tags, every key
// a scalar that can be told apart where it stands, every alias resolved. None
// of that can change with such a token, so nothing is left to check. Whatever
// is not such a change is left to the editor, errors included.
import type { ResolvedLimits } from "../limits.ts";
import { scalarIdentity } from "./patch.ts";
import { type Item, scalarItem } from "./prepare.ts";
import { isIndexText, itemOfScalar, keysOf, rootsOf } from "./read.ts";
import { numberText } from "./scalar-writer.ts";
import * as S from "./syntax.ts";
import { type Entries, entriesOf, field, handOver } from "./tree.ts";
import { type Hint, inlineScalar, isMisread } from "./write.ts";

/** A mapping's keys and children, as `keysOf` and `entriesOf` give them. */
interface Mapping {
  readonly keys: Map<string, number>;
  readonly entries: Entries;
}

/** What a scalar is to be written as, and what it then equals. */
interface Change {
  readonly text: string;
  readonly style: number;
  readonly identity: string;
}

// What may stand on either side of a token that is replaced: nothing that could
// become part of the new one.
const leads = " \t\r\n[{,:";
const follows = " \t\r\n]},";

// Words of letters, digits and marks that mean nothing to YAML where they are;
// a `:` only with such a character after it, as in `name:tag`.
// Looked at in two passes, neither of which repeats a group.
const wordCharacters = /^[A-Za-z0-9_/][\w./@+=~: -]*$/;
const outOfPlace = /:(?![\w./@+=~-])| (?![\w./@+=~:-])/;
/** Every string taken here is made of these, however it is written. */
const printable = /^[ -~]*$/;
/** Far below the longest string an engine holds, so that writing cannot fail. */
const LONGEST = 2 ** 28;
const doubleQuoted = /^"[ !#-[\]-~]*"$/;
const singleQuoted = /^'[ -&(-~]*'$/;

/**
 * The item of a value that needs no walk and runs no code of the caller's, or
 * `undefined`: what `toItem` gives for it, where that cannot throw.
 */
function itemOfPrimitive(value: unknown, limits: ResolvedLimits): Item | undefined {
  let item: Item;
  if (typeof value === "string") {
    // Others are turned away before the document is looked into.
    return printable.test(value) ? scalarItem(value, false) : undefined;
  }
  if (typeof value === "number") {
    const integer = Number.isSafeInteger(value) && !Object.is(value, -0);
    item = scalarItem(integer ? String(value) : numberText(value), true);
  } else if (typeof value === "boolean" || typeof value === "bigint" || value === null) {
    item = scalarItem(String(value), true);
  } else {
    return undefined;
  }
  return item.text.length > limits.maxNumberDigits ? undefined : item;
}

/** Moves the records `from..to` by `delta` in the text. */
function move(records: Int32Array, from: number, to: number, delta: number): void {
  const stop = to * S.FIELDS;
  for (let at = from * S.FIELDS; at < stop; at += S.FIELDS) {
    records[at + S.START] = (records[at + S.START] as number) + delta;
    records[at + S.END] = (records[at + S.END] as number) + delta;
    const anchor = records[at + S.ANCHOR] as number;
    if (anchor >= 0) records[at + S.ANCHOR] = anchor + delta;
    const tag = records[at + S.TAG] as number;
    if (tag >= 0) records[at + S.TAG] = tag + delta;
  }
}

/** The changes noted for one record table. */
export class Swaps {
  private syn: S.Syntax;
  /** The mappings looked into, small ones too, which are asked again. */
  private readonly mappings = new Map<number, Mapping>();
  /** By the record of the scalar. */
  private readonly changes = new Map<number, Change>();
  /** The collections that hold a changed scalar: where their ends are moves. */
  private readonly holders = new Set<number>();
  /** The collections on the way to the scalar last looked for. */
  private readonly way: number[] = [];
  /** How much longer the noted changes make the text. */
  private delta = 0;

  /** `syn` has to be of a plain document. */
  constructor(syn: S.Syntax) {
    this.syn = syn;
  }

  /**
   * The record of the value at `path`, or -1. An alias is not followed: an
   * edit through one is refused, which is the editor's to say.
   */
  private find(document: number, path: readonly string[]): number {
    const { syn } = this;
    let rec = rootsOf(syn)[document] ?? -1;
    this.way.length = 0;
    for (const token of path) {
      if (rec < 0) return -1;
      this.way.push(rec);
      const kind = field(syn, rec, S.INFO) & 15;
      if (kind === S.MAPPING_START) {
        const { keys, entries } = this.mapping(rec);
        const value = keys.get(token);
        rec = value === undefined || value < 0 ? -1 : (entries[value] as number);
      } else if (kind === S.SEQUENCE_START && isIndexText(token)) {
        rec = entriesOf(syn, rec)[Number(token)] ?? -1;
      } else {
        return -1;
      }
    }
    return rec;
  }

  private mapping(rec: number): Mapping {
    let mapping = this.mappings.get(rec);
    if (mapping === undefined) {
      mapping = { keys: keysOf(this.syn, rec), entries: entriesOf(this.syn, rec) };
      this.mappings.set(rec, mapping);
    }
    return mapping;
  }

  /**
   * Notes that the value at `path` becomes `value`, if that is a change of the
   * kind taken here. `false` leaves it all to the editor.
   */
  set(
    document: number,
    path: readonly string[],
    value: unknown,
    limits: ResolvedLimits,
    yaml11 = false,
  ): boolean {
    if (path.length === 0) return false;
    const item = itemOfPrimitive(value, limits);
    if (item === undefined) return false;
    const { syn } = this;
    const rec = this.find(document, path);
    if (rec < 0) return false;
    const info = field(syn, rec, S.INFO);
    const style = (info >> 4) & 15;
    if ((info & 15) !== S.SCALAR || info & S.PROCESSED || style > S.DOUBLE_QUOTED) return false;
    if (field(syn, rec, S.ANCHOR) >= 0 || field(syn, rec, S.TAG) >= 0) return false;
    const start = field(syn, rec, S.START);
    const end = field(syn, rec, S.END);
    const size = end - start;
    if (size === 0) return false;
    const { text: source } = syn;
    if (!leads.includes(source.charAt(start - 1))) return false;
    if (end < source.length && !follows.includes(source.charAt(end))) return false;

    const before = this.changes.get(rec);
    const old = before?.style ?? style;
    // Inside `[]` and `{}` fewer strings are written plain.
    const holder = this.way[this.way.length - 1] as number;
    const flow = ((field(syn, holder, S.INFO) >> 4) & 15) !== S.BLOCK;
    // What replaces a plain string that YAML 1.1 already misreads may be plain.
    // That is the string there now, noted or in the text.
    item.asWritten =
      yaml11 && old === S.PLAIN && isMisread(before?.text ?? source.slice(start, end));
    const written = inlineScalar(item, old === S.PLAIN ? null : (old as Hint), flow, false, yaml11);
    const { text } = written;
    const readsBack =
      item.plain ||
      (written.style === S.PLAIN
        ? wordCharacters.test(text) && !outOfPlace.test(text)
        : (written.style === S.SINGLE_QUOTED ? singleQuoted : doubleQuoted).test(text));
    if (!readsBack || text.length > limits.maxScalarBytes) return false;
    // A scalar that already holds the value keeps its spelling.
    const identity = scalarIdentity(item);
    if (identity === (before?.identity ?? scalarIdentity(itemOfScalar(syn, rec)))) return true;

    const delta = this.delta + text.length - (before?.text.length ?? size);
    // Near the limit the editor counts the bytes.
    const length = syn.text.length + delta;
    if (length * 3 > limits.maxInputBytes || length > LONGEST) return false;
    this.delta = delta;
    this.changes.set(rec, { text, style: written.style, identity });
    for (const holder of this.way) this.holders.add(holder);
    return true;
  }

  get pending(): boolean {
    return this.changes.size > 0;
  }

  /**
   * The stream with the noted changes written into it. It takes over the record
   * table of the old one, which must not be used afterwards.
   */
  write(): S.Syntax {
    const { syn } = this;
    const { text, records, count, tags } = syn;
    const changed = Int32Array.from(this.changes.keys()).sort();
    // Where each changed scalar ended, and how far what follows it has moved.
    const ends = new Int32Array(changed.length);
    const moved = new Int32Array(changed.length);
    const parts: string[] = [];
    let from = 0;
    let total = 0;
    for (let n = 0; n < changed.length; n++) {
      const rec = changed[n] as number;
      const change = this.changes.get(rec) as Change;
      const start = field(syn, rec, S.START);
      const end = field(syn, rec, S.END);
      parts.push(text.slice(from, start), change.text);
      from = end;
      total += change.text.length - (end - start);
      ends[n] = end;
      moved[n] = total;
    }
    parts.push(text.slice(from));

    /** How far the offset `at` of the old text has moved. */
    const shift = (at: number): number => {
      let low = 0;
      let high = ends.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((ends[middle] as number) <= at) low = middle + 1;
        else high = middle;
      }
      return low === 0 ? 0 : (moved[low - 1] as number);
    };

    // Only a collection that holds a change ends elsewhere than the records
    // around it move to. Their new ends are taken from the old ones first.
    const holders = Array.from(this.holders);
    const closes = holders.map((rec) => {
      const end = field(syn, rec, S.END);
      return end + shift(end);
    });

    // Each change, then the records up to the next one, which all move alike.
    // Where a value keeps its length, as a counter mostly does, none do.
    let delta = 0;
    for (let n = 0; n < changed.length; n++) {
      const rec = changed[n] as number;
      const change = this.changes.get(rec) as Change;
      const at = rec * S.FIELDS;
      const start = (records[at + S.START] as number) + delta;
      records[at + S.INFO] = ((records[at + S.INFO] as number) & ~0xf0) | (change.style << 4);
      records[at + S.START] = start;
      records[at + S.END] = start + change.text.length;
      delta = moved[n] as number;
      if (delta !== 0) move(records, rec + 1, changed[n + 1] ?? count, delta);
    }
    for (let n = 0; n < holders.length; n++) {
      records[(holders[n] as number) * S.FIELDS + S.END] = closes[n] as number;
    }

    const { expanded = 0 } = this.syn;
    const next: S.Syntax = { text: parts.join(""), records, count, tags, expanded };
    handOver(syn, next);
    this.syn = next;
    this.changes.clear();
    this.holders.clear();
    this.delta = 0;
    return next;
  }
}
