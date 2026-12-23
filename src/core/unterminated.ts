// A block scalar on a last line that has no line break reads without a final
// break. An edit keeps every value, so such a scalar keeps its header when it
// is set to another value without one, the header changes when text comes to
// follow it, and the line of a scalar that comes to stand last with a value
// that ends in a break is ended.
import { isBreakAt } from "./lines.ts";
import * as S from "./syntax.ts";
import {
  isBlockScalar,
  isFlow,
  kidOf,
  MAPPING,
  type Node,
  peek,
  SCALAR,
  SEQUENCE,
  sizeOf,
  textOf,
} from "./tree.ts";

export function unterminated(text: string): boolean {
  return text.length > 0 && !isBreakAt(text, text.length - 1);
}

/** The block scalar that is the last node of the stream, reached with `child`. */
function lastBlockScalar(stream: Node, child: typeof peek): Node | undefined {
  const documents = sizeOf(stream);
  if (documents === 0) return undefined;
  let node = child(stream, documents - 1);
  while ((node.kind === MAPPING || node.kind === SEQUENCE) && !isFlow(node)) {
    let i = sizeOf(node) - 1;
    if (i < 0) return undefined;
    // An explicit key without a value: the key is what is written last.
    if (node.kind === MAPPING) {
      const value = peek(node, i);
      if (value.kind === SCALAR && value.start === value.end) i--;
    }
    node = child(node, i);
  }
  return isBlockScalar(node) ? node : undefined;
}

function decoded(node: Node): string {
  return S.scalarValue(node.syn, node.rec);
}

/** Whether `text` ends with the last line of the scalar that is not empty. */
function endsWithScalar(text: string, node: Node): boolean {
  const own = textOf(node);
  let end = own.length;
  while (end > 0 && isBreakAt(own, end - 1)) end--;
  return text.endsWith(own.slice(0, end));
}

/** Whether the last line of `text` holds spaces only, which ends like a break. */
function endsInSpaces(text: string): boolean {
  let i = text.length;
  while (i > 0 && text.charCodeAt(i - 1) === 0x20) i--;
  return i < text.length && (i === 0 || isBreakAt(text, i - 1));
}

/**
 * Whether a block scalar that reads `old` can be given `value` under the header
 * it has, its text running to `end` in `text`, which runs to the end of the
 * input. Without a line break after it, the header gives the value none.
 */
export function staysOpen(text: string, end: number, old: string, value: string): boolean {
  return (
    // Nothing but the rest of its last line follows the scalar, and no break.
    unterminated(text) &&
    !isBreakAt(text, end - 1) &&
    !/[\r\n]/.test(text.slice(end)) &&
    !endsInSpaces(text) &&
    // A value with a final break is given one in the file.
    !old.endsWith("\n") &&
    // These need another header: the empty string, a value with a final break,
    // and one whose last line of spaces would read as ending in a break.
    value !== "" &&
    !value.endsWith("\n") &&
    !endsInSpaces(value)
  );
}

/**
 * The scalar of a stream as parsed whose value has no final break for want of
 * one in the text, and would get one from any text that followed.
 */
export function openScalar(stream: Node): Node | undefined {
  const { text } = stream.syn;
  // Looked at first, so that nothing is kept in the tree for other streams.
  if (lastBlockScalar(stream, peek) === undefined) return undefined;
  const node = lastBlockScalar(stream, kidOf) as Node;
  const value = decoded(node);
  const open = value !== "" && !value.endsWith("\n") && endsWithScalar(text, node);
  return open && !/^[|>][1-9]?-/.test(headerOf(node)) ? node : undefined;
}

function headerOf(node: Node): string {
  const start = S.FIELDS * node.rec + S.START;
  const at = node.syn.records[start] as number;
  return node.syn.text.slice(at, at + 3);
}

/** A block scalar, from its `|` or `>`, with its header made to strip. */
export function strippedHeader(scalar: string): string {
  // `|`, its indentation indicator, and `+` if it has one.
  const mark = (/^[|>][1-9]?/.exec(scalar) as RegExpExecArray)[0].length;
  return `${scalar.slice(0, mark)}-${scalar.slice(scalar[mark] === "+" ? mark + 1 : mark)}`;
}

/** The text of the stream with the header of `node` made to strip. */
function stripped(stream: Node, node: Node): string {
  const { syn, rec, start, end } = node;
  const record = syn.records.slice(rec * S.FIELDS, (rec + 1) * S.FIELDS);
  const header = (record[S.START] as number) - start;
  const own = syn.text.slice(start, end);
  const source = own.slice(0, header) + strippedHeader(own.slice(header));
  record[S.START] = header;
  record[S.END] = (record[S.END] as number) - start + source.length - own.length;
  for (const field of [S.ANCHOR, S.TAG]) {
    const at = record[field] as number;
    if (at >= 0) record[field] = at - start;
  }
  // Only for the writing: the tree keeps the scalar as it was parsed.
  const fragment = { ...syn, text: source, records: record, count: 1 };
  Object.assign(node, { syn: fragment, rec: 0, start: 0, end: source.length });
  const text = textOf(stream);
  Object.assign(node, { syn, rec, start, end });
  return text;
}

/**
 * The `text` of an edited stream as it has to be written for every block
 * scalar to read as the tree holds it.
 */
export function atEndOfInput(
  stream: Node,
  open: Node | undefined,
  text: string,
  lineBreak: string,
): string {
  const last = lastBlockScalar(stream, peek);
  // Whether the scalar that was open still ends the text.
  const stays =
    open !== undefined && last === open && unterminated(text) && endsWithScalar(text, open);
  if (open !== undefined && !stays) text = stripped(stream, open);
  if (!unterminated(text) || last === undefined || endsInSpaces(text)) return text;
  const value = decoded(last);
  let breaks = 0;
  while (value[value.length - 1 - breaks] === "\n") breaks++;
  return breaks > 0 && endsWithScalar(text, last) ? text + lineBreak.repeat(breaks) : text;
}
