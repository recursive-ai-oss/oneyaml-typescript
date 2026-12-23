// The parsed form of a stream: the decoded text and a flat table of records in
// document order, `FIELDS` integers each. Producing it allocates one typed
// array (and a string per distinct tag); anchor names and scalar values are
// read out of the text only when asked for.
//
// There is one record for the start and one for the end of each document and
// collection, and one for each scalar and alias, so the records of a node are
// contiguous. A record at index `i` starts at `records[i * FIELDS]`:
//
//   INFO    kind | style << 4 | flags
//   START   offset of the node's content: the first character of a scalar or
//           alias (its quote, `|` or `*`), the bracket of a flow collection,
//           the first entry of a block collection. For a document, its `---`.
//   END     offset just after that content; on a collection's start record it
//           is the end of the whole collection. A block scalar ends after its
//           last line, break and trailing empty lines included. An empty node
//           has START == END, after whatever introduced it.
//   ANCHOR  offset of the node's `&`, or -1
//   TAG     offset of the node's `!`, or -1
//   TAG_ID  index of the resolved tag in `tags`, or -1
//   LINK    for a start record the index of its end record, and the reverse;
//           for a block scalar the indentation of its content
//
// A node with properties begins at the first of ANCHOR, TAG and START. What
// lies between one node's range and the next is indicators (`-`, `?`, `:`,
// `,`, markers, directives), white space, comments and line breaks, so layout
// and comments can be read back from the text without parsing it again.
// Offsets index `text`, in UTF-16 units; `text` keeps a leading byte order mark.
import type { YAMLError } from "../errors.ts";
import { classOf, FLOW, isBlank } from "./chars.ts";
import { blockValue, flowValue } from "./scalars.ts";

export const FIELDS = 7;
export const INFO = 0;
export const START = 1;
export const END = 2;
export const ANCHOR = 3;
export const TAG = 4;
export const TAG_ID = 5;
export const LINK = 6;

export const DOCUMENT_START = 1;
export const DOCUMENT_END = 2;
export const SEQUENCE_START = 3;
export const SEQUENCE_END = 4;
export const MAPPING_START = 5;
export const MAPPING_END = 6;
export const SCALAR = 7;
export const ALIAS = 8;

/** Scalar styles. */
export const PLAIN = 0;
export const SINGLE_QUOTED = 1;
export const DOUBLE_QUOTED = 2;
export const LITERAL = 3;
export const FOLDED = 4;

/** Collection styles; `PAIR` is the mapping written inside `[…]` without braces. */
export const BLOCK = 0;
export const FLOW_STYLE = 1;
export const PAIR = 2;

/** The scalar's value is not simply its text: it has folding or escapes. */
export const PROCESSED = 0x100;
/** The document starts with `---`, or ends with `...`. */
export const MARKED = 0x200;

export function kindOf(info: number): number {
  return info & 15;
}

export function styleOf(info: number): number {
  return (info >> 4) & 15;
}

export interface Syntax {
  readonly text: string;
  readonly records: Int32Array;
  /** How many records there are. */
  readonly count: number;
  /** Resolved tags, indexed by `TAG_ID`. */
  readonly tags: readonly string[];
  /** What tags under `%TAG` handles have cost the budget, in bytes. */
  readonly expanded?: number;
  /** A block scalar ends in a break at the end of input too, as `blockValue` says. */
  readonly endBreak?: boolean;
  /**
   * Why parsing stopped, if it did. The records are then those accepted before
   * the error, and collections may be unfinished.
   */
  readonly error?: YAMLError;
}

/** The value of the scalar at record `index`, as text. */
export function scalarValue(syntax: Syntax, index: number): string {
  const { text, records } = syntax;
  const at = index * FIELDS;
  const info = records[at + INFO] as number;
  const start = records[at + START] as number;
  const end = records[at + END] as number;
  const style = styleOf(info);
  if (style === LITERAL || style === FOLDED) {
    const indent = records[at + LINK] as number;
    return start === end ? "" : blockValue(text, start, end, indent, syntax.endBreak);
  }
  if (style === PLAIN) {
    return info & PROCESSED ? flowValue(text, start, end, 0) : text.slice(start, end);
  }
  return info & PROCESSED
    ? flowValue(text, start + 1, end - 1, style === SINGLE_QUOTED ? 0x27 : 0x22)
    : text.slice(start + 1, end - 1);
}

/** The offset after the anchor or alias name that starts at `from`. */
export function anchorEnd(text: string, from: number): number {
  let i = from;
  for (;;) {
    const code = text.charCodeAt(i);
    if (isBlank(code) || classOf(code) & FLOW || code === 0xfeff) return i;
    i++;
  }
}

/** The name of the anchor or alias whose `&` or `*` is at `offset`. */
export function anchorName(text: string, offset: number): string {
  return text.slice(offset + 1, anchorEnd(text, offset + 1));
}
