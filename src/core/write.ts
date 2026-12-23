// Writing items as YAML inside an existing document. Unlike `stringify`, which
// quotes whatever any reader might take for something else, an edit writes a
// string as its siblings write theirs, and plain only has to read back as the
// same string under the core schema. Nothing here recurses.
import { yamlError } from "../errors.ts";
import { resolvePlain } from "./core-schema.ts";
import { BINARY, type Item, MAPPING_ITEM, SCALAR_ITEM, SEQUENCE_ITEM } from "./prepare.ts";
import { inlineString, readsTyped, tagText } from "./scalar-writer.ts";
import * as S from "./syntax.ts";

/** A quoting style new strings copy, or none. */
export type Hint = typeof S.SINGLE_QUOTED | typeof S.DOUBLE_QUOTED | null;

/** How new block text is laid out. */
export interface Layout {
  /** How far a mapping's entries are indented under their key. */
  readonly step: number;
  /** The same for a sequence's dashes. */
  readonly seqStep: number;
  readonly lineBreak: string;
  readonly hint: Hint;
  readonly keyHint: Hint;
  /** Strings are plain only where YAML 1.1 reads them as strings too. */
  readonly yaml11: boolean;
  /** Stops the writing of text that could not be part of the document. */
  readonly maxLength: number;
}

export interface Written {
  readonly text: string;
  readonly style: number;
}

// What a plain scalar must not hold or start with: controls, breaks and tabs,
// what reads as a key or a comment, edge blanks, indicators and markers.
const notPlain =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it looks for.
  /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]|: |:$| #|^ | $|^[,[\]{}#&*!|>'"%@`]|^[-?:](?: |$)|^(?:---|\.\.\.)/;
const notPlainInFlow = /[,[\]{}:]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it looks for.
const notSingle = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it looks for.
const escaped = /[\\"\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it looks for.
const notInBlock = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/;

const named: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\t": "\\t",
  "\r": "\\r",
  "\0": "\\0",
  "\x07": "\\a",
  "\b": "\\b",
  "\v": "\\v",
  "\f": "\\f",
  "\x1b": "\\e",
  "\x85": "\\N",
  "\u2028": "\\L",
  "\u2029": "\\P",
};

function escapeOne(character: string): string {
  const name = named[character];
  if (name !== undefined) return name;
  const code = character.charCodeAt(0);
  return code < 0x100
    ? `\\x${code.toString(16).padStart(2, "0")}`
    : `\\u${code.toString(16).padStart(4, "0")}`;
}

function doubleQuoted(text: string): Written {
  return { text: `"${text.replace(escaped, escapeOne)}"`, style: S.DOUBLE_QUOTED };
}

function plainReadsBack(text: string, flow: boolean, key: boolean, yaml11: boolean): boolean {
  if (!canBePlain(text, flow, yaml11)) return false;
  return !key || text.length <= 1024;
}

/** Whether a string can be written plain and read back, here or as a long key. */
export function canBePlain(text: string, flow: boolean, yaml11: boolean): boolean {
  if (text === "" || notPlain.test(text)) return false;
  // What `stringify` quotes, some reader takes for something else.
  if (yaml11 && inlineString(text, flow) !== text) return false;
  if (flow && notPlainInFlow.test(text)) return false;
  return typeof resolvePlain(text, 0, text.length, Number.POSITIVE_INFINITY) === "string";
}

/**
 * Whether a plain scalar with this text is a string that readers of YAML 1.1
 * take for something else, by the test that quotes new strings. What replaces
 * one may be written plain.
 */
export function isMisread(text: string): boolean {
  if (text === "" || !readsTyped(text)) return false;
  return typeof resolvePlain(text, 0, text.length, Number.POSITIVE_INFINITY) === "string";
}

/** A scalar item written on one line, without its tag. */
export function inlineScalar(
  item: Item,
  hint: Hint,
  flow: boolean,
  key: boolean,
  yaml11: boolean,
): Written {
  const { text } = item;
  if (item.plain) return { text, style: S.PLAIN };
  if (item.tag === BINARY) return { text: text === "" ? "''" : text, style: S.PLAIN };
  if (hint === S.DOUBLE_QUOTED) return doubleQuoted(text);
  if (hint === null && plainReadsBack(text, flow, key, yaml11 && !item.asWritten)) {
    return { text, style: S.PLAIN };
  }
  if (notSingle.test(text)) return doubleQuoted(text);
  return { text: `'${text.replaceAll("'", "''")}'`, style: S.SINGLE_QUOTED };
}

function tagPrefix(item: Item): string {
  return item.tag === null ? "" : `${tagText(item.tag)} `;
}

function tooLong(): never {
  throw yamlError("limit", "the edited document would be larger than maxInputBytes");
}

export interface BlockScalar {
  /** The header and content lines, without the break that ends the last one. */
  readonly text: string;
  /** How many line breaks the value ends with. */
  readonly trailing: number;
}

/**
 * A literal or folded scalar, or `null` if the style cannot hold the string.
 * `indent` is the indentation of the content, `parent` that of the collection
 * around it, `chomp` the old header's indicator (a `+` stays while the value
 * allows it), and `indicator` whether that header had an indentation indicator.
 */
export function blockScalar(
  value: string,
  style: number,
  indent: number,
  lineBreak: string,
  chomp: string,
  parent: number,
  indicator: boolean,
  maxLength: number,
): BlockScalar | null {
  if (notInBlock.test(value)) return null;
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x0a) end--;
  const trailing = value.length - end;
  const mark = style === S.LITERAL ? "|" : ">";
  if (end === 0) return value === "" ? { text: `${mark}-`, trailing: 0 } : null;
  const lines = value.slice(0, end).split("\n");
  if (value.length + lines.length * indent > maxLength) tooLong();
  const first = lines.find((line) => line !== "") as string;
  let header = mark;
  if (indicator || first.charCodeAt(0) === 0x20 || first.charCodeAt(0) === 0x09) {
    const digit = indent - parent;
    if (digit < 1 || digit > 9) return null;
    header += String(digit);
  }
  header += trailing === 0 ? "-" : trailing === 1 ? (chomp === "+" ? "+" : "") : "+";
  const pad = " ".repeat(Math.max(indent, 0));
  const out = [header];
  if (style === S.LITERAL) {
    for (const line of lines) out.push(line === "" ? lineBreak : `${lineBreak}${pad}${line}`);
  } else {
    // Folding keeps a break as written only between lines that start with text.
    if (lines[0] === "" || lines.some((line) => /^[ \t]/.test(line))) return null;
    const parts = value.slice(0, end).split(/(\n+)/);
    out.push(`${lineBreak}${pad}${parts[0]}`);
    for (let i = 1; i < parts.length; i += 2) {
      const breaks = (parts[i] as string).length + 1;
      out.push(`${lineBreak.repeat(breaks)}${pad}${parts[i + 1]}`);
    }
  }
  return { text: out.join(""), trailing };
}

/** An item in flow style, on one line. */
export function flowText(item: Item, hint: Hint, maxLength: number, yaml11: boolean): string {
  let out = "";
  // Text to write as it is, and items still to write, the next one on top.
  const pending: (string | Item)[] = [item];
  for (;;) {
    const next = pending.pop();
    if (next === undefined) return out;
    if (typeof next === "string") {
      out += next;
    } else if (next.kind === SCALAR_ITEM) {
      out +=
        tagPrefix(next) + inlineScalar(next, next === item ? hint : null, true, false, yaml11).text;
    } else {
      const mapping = next.kind === MAPPING_ITEM;
      const { items } = next;
      out += tagPrefix(next) + (mapping ? "{" : "[");
      pending.push(mapping ? "}" : "]");
      for (let i = items.length - 1; i >= 0; i--) {
        const child = items[i] as Item;
        if (mapping && i % 2 === 0) {
          // A key: written when it is its turn, before its value.
          if (child.kind === SCALAR_ITEM) {
            pending.push(
              `${tagPrefix(child)}${inlineScalar(child, null, true, true, yaml11).text}: `,
            );
          } else {
            pending.push(": ", child, "? ");
          }
        } else {
          pending.push(child);
        }
        if (i > 0 && (!mapping || i % 2 === 0)) pending.push(", ");
      }
    }
    if (out.length > maxLength) tooLong();
  }
}

interface Open {
  readonly item: Item;
  index: number;
  readonly indent: number;
  /** Nothing of the whole text follows this collection. */
  readonly last: boolean;
}

/** A literal block for `value`, or `null` if one cannot stand here. */
function memberBlock(
  value: string,
  indent: number,
  parent: number,
  last: boolean,
  layout: Layout,
  following: number,
  comment: number,
): string | null {
  const { lineBreak, maxLength } = layout;
  const written = blockScalar(value, S.LITERAL, indent, lineBreak, "", parent, false, maxLength);
  if (written === null || (last && comment >= indent)) return null;
  const { trailing } = written;
  if (trailing <= 1) return written.text;
  // A scalar that ends the text shares the breaks that follow it.
  const extra = last ? trailing - following : trailing - 1;
  return extra < 0 ? null : written.text + lineBreak.repeat(extra);
}

/**
 * A collection with entries in block style; the last line has no break. With
 * `compact` the first line has no indentation, as after `- `.
 *
 * `following` is how many line breaks the text after this one starts with: a
 * scalar that keeps its final breaks and ends the text writes the rest.
 * `comment` is the indentation of a comment line that follows, which a block
 * scalar that ends the text must not swallow, or -1.
 */
export function blockText(
  item: Item,
  indent: number,
  layout: Layout,
  compact: boolean,
  following: number,
  comment: number,
): string {
  const { lineBreak, step, seqStep, maxLength, yaml11 } = layout;
  const lines: string[] = [];
  let length = 0;
  const write = (line: string): void => {
    length += line.length + lineBreak.length;
    if (length > maxLength + lineBreak.length) tooLong();
    lines.push(line);
  };
  const open: Open[] = [{ item, index: 0, indent, last: true }];
  // Text the next entry's line starts with, instead of its indentation.
  let lead: string | undefined = compact ? "" : undefined;
  for (;;) {
    const frame = open[open.length - 1];
    if (frame === undefined) return lines.join(lineBreak);
    const { items } = frame.item;
    if (frame.index >= items.length) {
      open.pop();
      continue;
    }
    // Quoting is copied from the siblings of what is added, so only the outer
    // collection follows it; what is nested in a new member is written plain.
    const outer = open.length === 1;
    const mapping = frame.item.kind === MAPPING_ITEM;
    const column = frame.indent;
    let line = lead ?? " ".repeat(column);
    lead = undefined;
    let child: Item;
    if (mapping) {
      const key = items[frame.index++] as Item;
      child = items[frame.index++] as Item;
      let text: string;
      let explicit = key.kind !== SCALAR_ITEM;
      if (explicit) {
        text = flowText(key, null, maxLength, yaml11);
      } else {
        explicit = !key.plain && key.text.length > 1024;
        const hint = outer ? layout.keyHint : null;
        text = tagPrefix(key) + inlineScalar(key, hint, false, !explicit, yaml11).text;
      }
      if (explicit) {
        write(`${line}? ${text}`);
        line = `${" ".repeat(column)}:`;
      } else {
        line += `${text}:`;
      }
    } else {
      child = items[frame.index++] as Item;
      line += "-";
    }
    const last = frame.last && frame.index >= items.length;
    if (child.kind !== SCALAR_ITEM && child.items.length > 0) {
      if (mapping || child.tag !== null) {
        write(child.tag === null ? line : `${line} ${tagText(child.tag)}`);
      } else {
        // The line is written with the first entry of the child.
        lead = `${line} `;
      }
      const inner = mapping ? column + (child.kind === SEQUENCE_ITEM ? seqStep : step) : column + 2;
      open.push({ item: child, index: 0, indent: inner, last });
      continue;
    }
    if (child.kind !== SCALAR_ITEM) {
      write(`${line} ${tagPrefix(child)}${child.kind === MAPPING_ITEM ? "{}" : "[]"}`);
      continue;
    }
    if (!child.plain && child.tag === null && child.text.includes("\n")) {
      const inner = column + (mapping ? step : 2);
      const block = memberBlock(child.text, inner, column, last, layout, following, comment);
      if (block !== null) {
        write(`${line} ${block}`);
        continue;
      }
    }
    const written = inlineScalar(child, outer ? layout.hint : null, false, false, yaml11);
    write(`${line} ${tagPrefix(child)}${written.text}`);
  }
}
