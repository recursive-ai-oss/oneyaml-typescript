// The last check of an edit: a fresh parse of the new text has to hold the same
// nodes as the edited tree. What fails here is refused, so a layout the edits
// did not foresee cannot change the document in silence.
import { yamlError } from "../errors.ts";
import type { Children } from "./children.ts";
import * as S from "./syntax.ts";
import { after, field, type Node, STREAM } from "./tree.ts";

function refuse(): never {
  throw yamlError("patch-invalid", "the edit would not read back as written");
}

/** Whether two records stand for the same node, their children aside. */
function sameRecord(a: S.Syntax, i: number, b: S.Syntax, j: number): void {
  if (j < 0 || j >= b.count) refuse();
  const info = field(a, i, S.INFO);
  const other = field(b, j, S.INFO);
  // Kind and style.
  if ((info & 0xff) !== (other & 0xff)) refuse();
  const kind = info & 15;
  // The ends of documents and collections have nothing more to say.
  if (kind <= S.DOCUMENT_END || kind === S.MAPPING_END || kind === S.SEQUENCE_END) return;
  const tag = field(a, i, S.TAG_ID);
  const otherTag = field(b, j, S.TAG_ID);
  if (tag < 0 !== otherTag < 0 || (tag >= 0 && a.tags[tag] !== b.tags[otherTag])) refuse();
  const anchor = field(a, i, S.ANCHOR);
  const otherAnchor = field(b, j, S.ANCHOR);
  if (anchor < 0 !== otherAnchor < 0) refuse();
  if (anchor >= 0 && S.anchorName(a.text, anchor) !== S.anchorName(b.text, otherAnchor)) refuse();
  if (kind === S.ALIAS) {
    const name = S.anchorName(a.text, field(a, i, S.START));
    if (name !== S.anchorName(b.text, field(b, j, S.START))) refuse();
  } else if (kind === S.SCALAR) {
    const style = (info >> 4) & 15;
    const start = field(a, i, S.START);
    const length = field(a, i, S.END) - start;
    const otherStart = field(b, j, S.START);
    // The same source reads the same, except for a block scalar, whose value
    // also depends on what follows it.
    const same =
      style !== S.LITERAL &&
      style !== S.FOLDED &&
      length === field(b, j, S.END) - otherStart &&
      b.text.startsWith(a.text.slice(start, start + length), otherStart);
    if (!same && S.scalarValue(a, i) !== S.scalarValue(b, j)) refuse();
  }
}

/**
 * The new stream as `base` with the records `start..stop` replaced by those of
 * `read`, which leaves those after them `shift` places further on. The text of
 * a record outside is the same in both, so `base` stands for it.
 */
export interface Carried {
  readonly base: S.Syntax;
  readonly start: number;
  readonly stop: number;
  readonly shift: number;
  readonly read: S.Syntax;
}

/** The records `from..to` of a parsed stream, which no edit has looked into. */
interface Run {
  readonly syn: S.Syntax;
  readonly from: number;
  readonly to: number;
}

export function verify(stream: Node, syn: S.Syntax | Carried): void {
  const carried = "base" in syn ? syn : undefined;
  const count = "base" in syn ? syn.base.count + syn.shift : syn.count;
  let rec = 0;
  // Where record `j` of the new stream is to be found: a stream and its index.
  let b = "base" in syn ? syn.base : syn;
  const locate = (j: number): number => {
    if (carried === undefined) return j;
    const { base, start, stop, shift, read } = carried;
    b = base;
    if (j < start) return j;
    if (j >= stop + shift) return j - shift;
    b = read;
    return j - start;
  };
  const kindAt = (j: number): number => {
    const i = locate(j);
    return field(b, i, S.INFO) & 15;
  };
  /** Compares record `i` of `a` with the next one of the new stream. */
  const next = (a: S.Syntax, i: number): void => {
    if (rec >= count) refuse();
    const j = locate(rec);
    sameRecord(a, i, b, j);
    rec++;
  };
  const run = ({ syn: a, from, to }: Run): void => {
    let i = from;
    if (carried !== undefined && a === carried.base) {
      const { start, stop, shift } = carried;
      // What was carried over to where it belongs needs no look.
      if (rec === i && i < start) {
        const skip = Math.min(to, start) - i;
        i += skip;
        rec += skip;
      }
      while (i < to && i < stop) next(a, i++);
      if (rec === i + shift) {
        rec += Math.max(to - i, 0);
        return;
      }
    }
    while (i < to) next(a, i++);
  };
  // What is still to be compared, the next one on top; `null` ends a
  // collection, whose end record follows those of its children.
  const pending: (Node | Run | null)[] = [stream];
  while (pending.length > 0) {
    const node = pending.pop() as Node | Run | null;
    if (node === null) {
      if (rec >= count) refuse();
      const kind = kindAt(rec);
      if (kind !== S.MAPPING_END && kind !== S.SEQUENCE_END) refuse();
      rec++;
    } else if ("from" in node) {
      run(node);
    } else if (node.children === undefined && node.kind !== STREAM) {
      run({ syn: node.syn, from: node.rec, to: after(node.syn, node.rec) });
    } else {
      // A collection looked into: the children that were not touched run on as
      // they were parsed.
      const parts: (Node | Run)[] = [];
      const { syn: a, children } = node;
      if (node.kind === STREAM && children?.entries.length === 0 && children.length === 1) {
        // A document that was made: its root, between the records that start
        // and end a document where it was parsed.
        const root = children.find(0).kid as Node;
        const { syn, rec } = root;
        const end = after(syn, rec);
        parts.push({ syn, from: rec - 1, to: rec }, root, { syn, from: end, to: end + 1 });
      } else if (node.kind === STREAM) {
        // No other document is added or removed, and there are records between
        // their roots, so the runs are those between the touched ones.
        let from = 0;
        const entries = children?.entries ?? [];
        for (const { pieces } of children?.blocks ?? []) {
          for (const { orig, kid } of pieces) {
            if (kid === undefined) continue;
            const at = entries[orig] as number;
            parts.push({ syn: a, from, to: at }, kid);
            from = after(a, at);
          }
        }
        parts.push({ syn: a, from, to: a.count });
      } else {
        next(a, node.rec);
        pending.push(null);
        const { entries, blocks } = children as Children;
        for (const { pieces } of blocks) {
          for (const { orig, count, kid } of pieces) {
            if (kid !== undefined) parts.push(kid);
            else {
              const from = entries[orig] as number;
              parts.push({ syn: a, from, to: after(a, entries[orig + count - 1] as number) });
            }
          }
        }
      }
      for (let i = parts.length - 1; i >= 0; i--) pending.push(parts[i] as Node | Run);
    }
  }
  if (rec !== count) refuse();
}
