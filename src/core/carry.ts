// What `copy` and `move` take with them: a value as it is written. Its scalars,
// flow collections and aliases are put on the items of the value, so that they
// are written as they were wherever the items are written one by one. A value
// that has a layout of its own, comments included, is also kept as lines, which
// are indented anew where they go. Nothing here recurses.

import { yamlError } from "../errors.ts";
import {
  blanksStart,
  commentLine,
  deeperComments,
  headerComment,
  isBreakAt,
  lineComment,
  lineEnd,
  lineStart,
  nextLine,
  onlyBlanksBefore,
  prevLine,
} from "./lines.ts";
import type { Item, Kept } from "./prepare.ts";
import { aliasTarget } from "./read.ts";
import * as S from "./syntax.ts";
import { after, beginOf, columnAt, field, isStart, nodeAt } from "./tree.ts";

/** A value where it is read from. */
export interface Source {
  readonly syn: S.Syntax;
  readonly rec: number;
  /** The column of the block collection that holds the value, or -1. */
  readonly holder: number;
  /** The comment lines above the first entry of a block collection. */
  readonly lead: readonly string[];
  /** The comments after its last entry, from the end of its last line on. */
  readonly tail: string;
}

/** Whether the alias at a record may stay an alias where it goes. */
export type KeepsAlias = (rec: number) => boolean;

const breaks = /\r\n|\r|\n/;

function kindAt(syn: S.Syntax, rec: number): number {
  return field(syn, rec, S.INFO) & 15;
}

function styleAt(syn: S.Syntax, rec: number): number {
  return (field(syn, rec, S.INFO) >> 4) & 15;
}

function isBlockAt(syn: S.Syntax, rec: number): boolean {
  return isStart(syn, rec) && styleAt(syn, rec) === S.BLOCK;
}

function isBlockScalarAt(syn: S.Syntax, rec: number): boolean {
  const style = styleAt(syn, rec);
  return kindAt(syn, rec) === S.SCALAR && (style === S.LITERAL || style === S.FOLDED);
}

/** Where the content of a node starts: after its own properties. */
function contentStart(syn: S.Syntax, rec: number): number {
  const start = field(syn, rec, S.START);
  if (!isBlockAt(syn, rec)) return start;
  // The first entry of a block collection may lead with its properties.
  return Math.min(start, beginOf(syn, rec + 1));
}

/** Where the tag that starts at `at` ends. */
function tagEnd(text: string, at: number): number {
  if (text[at + 1] === "<") return text.indexOf(">", at) + 1;
  let i = at + 1;
  while (i < text.length && !" \t\r\n,[]{}".includes(text[i] as string)) i++;
  return i;
}

export function tagWritten(syn: S.Syntax, rec: number): string {
  const at = field(syn, rec, S.TAG);
  return at < 0 ? "" : syn.text.slice(at, tagEnd(syn.text, at));
}

// ---- the comments around an entry -------------------------------------------

/**
 * The comment lines above the line on which a block collection starts at
 * `start`, back to the line of its key or dash, which is no comment line.
 */
export function leadOf(text: string, start: number): string[] {
  if (!onlyBlanksBefore(text, start)) return [];
  const stop = lineStart(text, start);
  let first = stop;
  let at = stop;
  while (at > 0) {
    const above = prevLine(text, at);
    if (commentLine(text, above) >= 0) first = above;
    else if (text.slice(above, lineEnd(text, above)).trim() !== "") break;
    at = above;
  }
  if (first === stop) return [];
  const lines = text.slice(first, stop).split(breaks);
  lines.pop();
  return lines;
}

/**
 * The comments after a block collection whose text ends at `end`: that of its
 * last line, and the lines indented deeper than `holder`.
 */
export function tailOf(text: string, end: number, holder: number): string {
  let stop = end + lineComment(text, end).length;
  const from = stop > 0 && isBreakAt(text, stop - 1) ? stop : nextLine(text, stop);
  const deeper = deeperComments(text, from, holder);
  if (deeper > from) {
    stop = deeper;
    while (stop > end && isBreakAt(text, stop - 1)) stop--;
  }
  const tail = text.slice(end, stop);
  // A block scalar ends after its break, and what follows is on its own lines.
  return tail !== "" && isBreakAt(text, end - 1) ? `\n${tail}` : tail;
}

// ---- comments inside --------------------------------------------------------

/** The length of the comments in `from..to`, which holds no scalar content. */
function commentsIn(text: string, from: number, to: number): number {
  let length = 0;
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) !== 0x23) continue;
    if (i > 0 && !" \t\r\n".includes(text[i - 1] as string)) continue;
    const end = lineEnd(text, i);
    length += end - i;
    i = end;
  }
  return length;
}

/** The length of the comments inside the node at `rec`, aliases not followed. */
function commentsOf(syn: S.Syntax, rec: number): number {
  const { text } = syn;
  let length = 0;
  let at = contentStart(syn, rec);
  const token = (from: number, to: number): void => {
    if (from < 0 || from < at) return;
    length += commentsIn(text, at, from);
    at = to;
  };
  const stop = after(syn, rec);
  for (let r = rec; r < stop; r++) {
    const kind = kindAt(syn, r);
    if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) continue;
    const anchor = field(syn, r, S.ANCHOR);
    const tag = field(syn, r, S.TAG);
    const anchorFirst = anchor >= 0 && (tag < 0 || anchor < tag);
    if (anchorFirst) token(anchor, S.anchorEnd(text, anchor + 1));
    if (tag >= 0) token(tag, tagEnd(text, tag));
    if (!anchorFirst && anchor >= 0) token(anchor, S.anchorEnd(text, anchor + 1));
    if (kind === S.ALIAS) {
      const start = field(syn, r, S.START);
      token(start, S.anchorEnd(text, start + 1));
    } else if (kind === S.SCALAR) {
      const start = field(syn, r, S.START);
      if (isBlockScalarAt(syn, r)) length += headerComment(text, start).length;
      token(start, field(syn, r, S.END));
    }
  }
  return length + commentsIn(text, at, nodeAt(syn, rec).end);
}

// ---- the text of a value ----------------------------------------------------

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** A node as its aliases are written out. */
interface Rendered {
  readonly text: string;
  readonly block: boolean;
  readonly column: number;
  readonly holder: number;
}

/** What surrounds a node of a subtree. */
interface Place {
  readonly holder: number;
  /** In a flow collection. */
  readonly flow: boolean;
  readonly key: boolean;
  readonly item: boolean;
}

/** The place of every node from `rec` on, by its record. */
function places(syn: S.Syntax, from: number, to: number, holder: number): Map<number, Place> {
  const found = new Map<number, Place>();
  const open: { column: number; flow: boolean; map: boolean; count: number }[] = [];
  for (let r = from; r < to; r++) {
    const kind = kindAt(syn, r);
    if (kind === S.DOCUMENT_START || kind === S.DOCUMENT_END) continue;
    if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      open.pop();
      continue;
    }
    const top = open[open.length - 1];
    found.set(r, {
      holder: top === undefined ? holder : top.column,
      flow: top?.flow === true,
      key: top !== undefined && top.map && top.count++ % 2 === 0,
      item: top?.map === false,
    });
    if (isStart(syn, r)) {
      const flow = styleAt(syn, r) !== S.BLOCK;
      const column = flow ? (top?.column ?? holder) : columnAt(syn.text, contentStart(syn, r));
      open.push({
        column,
        flow: flow || (top?.flow ?? false),
        map: kind === S.MAPPING_START,
        count: 0,
      });
    }
  }
  return found;
}

/** `line`, which holds `from` columns of its place, at `to` columns instead. */
function moved(line: string, from: number, to: number): string {
  let spaces = 0;
  while (line.charCodeAt(spaces) === 0x20) spaces++;
  return " ".repeat(Math.max(0, spaces + to - from)) + line.slice(spaces);
}

/**
 * The text that takes the place of the alias at `rec`, or `null` if none can.
 * It may take the comment after the alias with it, when that comment ends
 * before `limit`.
 */
function expansion(
  syn: S.Syntax,
  rec: number,
  place: Place,
  target: Rendered,
  limit: number,
): Edit | null {
  const { text } = syn;
  let from = field(syn, rec, S.START);
  let to = S.anchorEnd(text, from + 1);
  const lines = target.text.split(breaks);
  if (!target.block) {
    if (lines.length > 1 && (place.key || place.flow)) return null;
    const first = lines[0] as string;
    // Text that is plain in a block collection may end a flow scalar early.
    if (place.flow && !/^[!'"[{]/.test(first) && /[,[\]{}]|: |:$/.test(first)) return null;
    const pad = place.holder - target.holder;
    for (let i = 1; i < lines.length; i++) {
      const line = moved(lines[i] as string, target.holder, place.holder);
      lines[i] = pad < 0 && !line.startsWith(" ") ? ` ${line}` : line;
    }
    // A comment after the alias would become content of a block scalar, so it
    // goes to the header.
    const note = lineComment(text, to);
    if (/^(?:![^ ]* )?[|>]/.test(first) && to + note.length <= limit) {
      lines[0] = `${lines[0]}${note}`;
      to += note.length;
    }
    return { from, to, text: lines.join("\n") };
  }
  if (place.flow || place.key) return null;
  const column = columnAt(text, from);
  const tagged = lines[0]?.startsWith("!") === true;
  // The first entry starts at its column, as those after it do.
  const head = tagged ? 1 : 0;
  lines[head] = `${" ".repeat(target.column)}${lines[head]}`;
  if (
    onlyBlanksBefore(text, from) ||
    (place.item && /- +$/.test(text.slice(lineStart(text, from), from)))
  ) {
    // A comment after the alias keeps a line to itself or to its dash.
    if (!tagged && lineComment(text, to) === "") {
      for (let i = 0; i < lines.length; i++) {
        const line = moved(lines[i] as string, target.column, column);
        lines[i] = i === 0 ? line.slice(column) : line;
      }
      return { from, to, text: lines.join("\n") };
    }
  }
  const sequence = lines[head]?.trimStart().startsWith("-") === true;
  let step = Math.max(target.column - target.holder, 0);
  if (step === 0 && !sequence) step = 2;
  const indent = place.item ? column : place.holder + step;
  const found = lineComment(text, to);
  const note = to + found.length <= limit ? found : "";
  to += note.length;
  from = blanksStart(text, from);
  const tag = tagged ? ` ${lines.shift()}` : "";
  const body = lines.map((line) => moved(line, target.column, indent));
  return { from, to, text: `${tag}${note}\n${body.join("\n")}` };
}

/**
 * The text of the node at `rec`, without anchors, each alias that cannot stay
 * one written as what it stands for. `null` if that cannot be done in place.
 */
function render(
  syn: S.Syntax,
  rec: number,
  keeps: KeepsAlias,
  tail: string,
  maxLength: number,
): { body: string; taken: number; comments: number } | null {
  const { text } = syn;
  // The nodes that aliases stand for, those inside others among them.
  const needed = new Set<number>();
  const pending = [rec];
  let aliased = false;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const stop = after(syn, next);
    for (let r = next; r < stop; r++) {
      if (kindAt(syn, r) !== S.ALIAS || keeps(r)) continue;
      aliased = true;
      const target = aliasTarget(syn, r);
      // An alias into itself has no end written out.
      if (target <= r && after(syn, target) > r) return null;
      if (needed.has(target)) continue;
      needed.add(target);
      pending.push(target);
    }
  }
  // Only an alias to write out asks where nodes are.
  const all = aliased ? places(syn, 0, syn.count, -1) : new Map<number, Place>();
  const done = new Map<number, Rendered>();
  // `rest` is what follows the node and is written with it.
  let taken = 0;
  // The comments that each node brings with it when an alias writes it out.
  const brought = new Map<number, number>();
  let comments = 0;
  const one = (node: number, rest = ""): string | null => {
    const begin = contentStart(syn, node);
    const end = nodeAt(syn, node).end;
    const edits: Edit[] = [];
    let length = end - begin;
    comments = 0;
    const stop = after(syn, node);
    for (let r = node; r < stop; r++) {
      const kind = kindAt(syn, r);
      if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) continue;
      const anchor = field(syn, r, S.ANCHOR);
      if (anchor >= begin) {
        let a = anchor;
        let b = S.anchorEnd(text, anchor + 1);
        let next = b;
        while (text[next] === " " || text[next] === "\t") next++;
        if (next < end && !isBreakAt(text, next) && !"#,]}".includes(text[next] as string))
          b = next;
        else a = blanksStart(text, a);
        edits.push({ from: a, to: b, text: "" });
      }
      if (kind === S.ALIAS && !keeps(r)) {
        const to = aliasTarget(syn, r);
        const target = done.get(to) as Rendered;
        // Seen before the text is put together, so that it cannot grow unchecked.
        length += target.text.length;
        if (length > maxLength) {
          throw yamlError("limit", "the edited document would be larger than maxInputBytes");
        }
        comments += brought.get(to) ?? 0;
        const limit = end + lineEnd(rest, 0);
        const edit = expansion(syn, r, all.get(r) as Place, target, limit);
        if (edit === null) return null;
        edits.push(edit);
      }
    }
    edits.sort((a, b) => a.from - b.from);
    let out = "";
    let at = begin;
    for (const edit of edits) {
      out += text.slice(at, edit.from) + edit.text;
      at = edit.to;
    }
    taken = Math.max(at - end, 0);
    return out + text.slice(at, end);
  };
  // What a node needs ends before the node does.
  const order = [...needed].sort((a, b) => after(syn, a) - after(syn, b));
  for (const target of order) {
    const body = one(target);
    if (body === null) return null;
    const tag = tagWritten(syn, target);
    const block = isBlockAt(syn, target);
    const lead = tag === "" ? "" : block ? `${tag}\n` : `${tag} `;
    brought.set(target, comments + commentsOf(syn, target));
    done.set(target, {
      text: lead + withoutFinalBreak(body),
      block,
      column: columnAt(text, contentStart(syn, target)),
      holder: (all.get(target) as Place).holder,
    });
  }
  if (kindAt(syn, rec) === S.ALIAS) {
    const target = done.get(aliasTarget(syn, rec));
    if (target === undefined) return null;
    const all = brought.get(aliasTarget(syn, rec)) ?? 0;
    return { body: target.text, taken: 0, comments: all };
  }
  const body = one(rec, tail);
  return body === null ? null : { body, taken, comments };
}

/** Without its last break: what stands after an alias brings one. */
function withoutFinalBreak(text: string): string {
  let end = text.length;
  if (end > 0 && isBreakAt(text, end - 1)) end -= text.endsWith("\r\n") ? 2 : 1;
  return text.slice(0, end);
}

/** The lines of a value that has a layout or comments of its own. */
function keptOf(
  source: Source,
  keeps: KeepsAlias,
  commented: boolean,
  maxLength: number,
): { kept: Kept; comments: number } | undefined {
  const { syn, rec, holder, lead, tail } = source;
  const block = isBlockAt(syn, rec);
  const rendered = render(syn, rec, keeps, tail, maxLength);
  if (rendered === null) return undefined;
  const { body } = rendered;
  const tag = tagWritten(syn, rec);
  if (!block) {
    const lines = body.split(breaks);
    const kept = {
      lines,
      block,
      column: holder,
      tag,
      lead: 0,
      tail: 0,
      commented,
      scalar: undefined,
    };
    return { kept, comments: rendered.comments };
  }
  const column = columnAt(syn.text, contentStart(syn, rec));
  const lines = (" ".repeat(column) + body).split(breaks);
  // The last node, if it is a block scalar: what follows it decides how it reads.
  // An alias that is written out ends in what its node ends in.
  let last = after(syn, rec) - 1;
  let expanded = false;
  for (;;) {
    while (kindAt(syn, last) === S.MAPPING_END || kindAt(syn, last) === S.SEQUENCE_END) last--;
    if (kindAt(syn, last) !== S.ALIAS || keeps(last)) break;
    expanded = true;
    last = after(syn, aliasTarget(syn, last)) - 1;
  }
  let scalar: Kept["scalar"];
  if (isBlockScalarAt(syn, last)) {
    const indent = field(syn, last, S.LINK);
    const value = S.scalarValue(syn, last);
    let final = 0;
    while (value[value.length - 1 - final] === "\n") final++;
    // The lines after its content that are blank are written anew.
    const own = syn.text.slice(field(syn, last, S.START), nodeAt(syn, last).end).split(breaks);
    let blank = 0;
    for (let line = own[own.length - 1]; line !== undefined; line = own[own.length - 1]) {
      if (line.length > indent || /[^ ]/.test(line)) break;
      own.pop();
      blank++;
    }
    if (expanded) {
      // Where it was written out, it has lines of its own depth.
      blank = 0;
      while (/^ *$/.test(lines[lines.length - 1 - blank] ?? "x")) blank++;
    }
    lines.length -= blank;
    const header = lines.length - own.length;
    const content = expanded ? (lines[header + 1]?.search(/[^ ]/) ?? column) : indent;
    scalar = { indent: content - column, breaks: final, header };
  }
  const trailing = tail.slice(rendered.taken).split(breaks);
  lines[lines.length - 1] += trailing.shift() as string;
  const all = [...lead, ...lines, ...trailing];
  if (scalar !== undefined) scalar = { ...scalar, header: scalar.header + lead.length };
  const kept = {
    lines: all,
    block,
    column,
    tag,
    lead: lead.length,
    tail: trailing.length,
    commented,
    scalar,
  };
  return { kept, comments: rendered.comments };
}

/**
 * Puts the written forms of the value at `source` on `item`, which is that
 * value with its aliases followed. Returns the length of the comments that go
 * with it.
 */
export function carry(source: Source, item: Item, keeps: KeepsAlias, maxLength: number): number {
  const { syn, rec } = source;
  const { text } = syn;
  const clean = cleanFlows(syn, rec, keeps);
  const pending: [number, Item][] = [[rec, item]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    let [at, into] = next;
    if (kindAt(syn, at) === S.ALIAS) {
      if (keeps(at)) {
        into.raw = `*${S.anchorName(text, field(syn, at, S.START))}`;
        continue;
      }
      at = aliasTarget(syn, at);
    }
    const tag = tagWritten(syn, at);
    if (tag !== "") into.rawTag = tag;
    const style = styleAt(syn, at);
    const start = field(syn, at, S.START);
    if (kindAt(syn, at) === S.SCALAR) {
      if (style === S.LITERAL || style === S.FOLDED) continue;
      const written = text.slice(start, field(syn, at, S.END));
      if (written !== "" && !breaks.test(written)) into.raw = written;
      continue;
    }
    // What an alias leads to is not looked at beforehand, and is written anew.
    if (clean.has(at)) {
      into.raw = text.slice(start, nodeAt(syn, at).end);
      continue;
    }
    let i = 0;
    const stop = field(syn, at, S.LINK);
    for (let child = at + 1; child < stop; child = after(syn, child)) {
      pending.push([child, into.items[i++] as Item]);
    }
  }
  if (kindAt(syn, rec) === S.ALIAS || isBlockScalarAt(syn, rec)) return 0;
  if (item.raw !== undefined || styleAt(syn, rec) === S.PAIR) {
    // Comments in a pair have no other place to go.
    if (item.raw === undefined && commentsOf(syn, rec) > 0) item.lost = true;
    return 0;
  }
  const comments =
    commentsOf(syn, rec) +
    source.tail.replace(/^[ \t\r\n]+/, "").length +
    source.lead.join("").trimStart().length;
  const found = keptOf(source, keeps, comments > 0, maxLength);
  // Written from its items, the value would lose them.
  if (found === undefined) {
    item.lost = comments > 0;
    return comments;
  }
  const { kept } = found;
  if (kindAt(syn, rec) !== S.SCALAR || kept.lines.length > 1) item.kept = kept;
  return comments + found.comments;
}

/**
 * The flow collections in the node at `rec` that may stay as they are: on one
 * line, with no anchor and no alias to write out. All are found in one walk.
 */
function cleanFlows(syn: S.Syntax, rec: number, keeps: KeepsAlias): Set<number> {
  const { text } = syn;
  const clean = new Set<number>();
  const open: number[] = [];
  // The first line break from the last collection on.
  let lineBreak = -1;
  const spoil = (): void => {
    for (let i = open.length - 1; i >= 0 && clean.delete(open[i] as number); i--) {}
  };
  const stop = after(syn, rec);
  for (let r = rec; r < stop; r++) {
    const kind = kindAt(syn, r);
    if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      open.pop();
      continue;
    }
    // An anchor on the node itself is left behind with its entry.
    if (r > rec && field(syn, r, S.ANCHOR) >= 0) spoil();
    if (kind === S.ALIAS && !keeps(r)) spoil();
    if (!isStart(syn, r)) continue;
    open.push(r);
    if (styleAt(syn, r) !== S.FLOW_STYLE) continue;
    const start = field(syn, r, S.START);
    if (lineBreak < start) lineBreak = lineEnd(text, start);
    if (lineBreak >= nodeAt(syn, r).end) clean.add(r);
  }
  return clean;
}
