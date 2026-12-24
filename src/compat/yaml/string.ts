// Writing one string scalar in the style `yaml` would choose.
import { fold } from "./fold.ts";
import type { ScalarType } from "./nodes.ts";
import type { Schema } from "./schema.ts";
import type { ToStringOptions } from "./types.ts";

export type StringOptions = Required<
  Omit<ToStringOptions, "collectionStyle" | "defaultKeyType" | "singleQuote" | "directives">
> & {
  collectionStyle?: ToStringOptions["collectionStyle"];
  defaultKeyType: ScalarType | null;
  singleQuote: boolean | null;
  directives: boolean | null;
};

/** A radix tree of the prefixes that handles stand for. */
export interface Prefix {
  /** The text that leads here from the prefix above. */
  label: string;
  /** The first handle that stands for the text up to here, and its position. */
  handle?: string;
  order?: number;
  /** By the first code unit of the label. */
  readonly next: Map<number, Prefix>;
}

export interface Handles {
  /** Built at the first tag written. */
  tree?: Prefix;
}

/** Where in the output a node is being written. */
export interface Place {
  options: StringOptions;
  schema: Schema;
  indent: string;
  indentStep: string;
  /** `true` or `false` when `collectionStyle` or a flow parent decides. */
  inFlow: boolean | null;
  implicitKey: boolean;
  indentAtStart?: number | undefined;
  forceBlockIndent?: boolean | undefined;
  allNullValues?: boolean | undefined;
  /** Anchors written so far. */
  anchors: Set<string>;
  /** The `%TAG` handles of the document, shared by all places of one writing. */
  handles: Handles;
}

/** What writing a node tells the collection that holds it. */
export interface Report {
  /** The node wrote its own comment. */
  commented?: boolean;
  /** It ends with a block scalar that keeps its trailing lines. */
  kept?: boolean;
}

const marker = /^(%|---|\.\.\.)/m;

const foldOptions = (place: Place, block: boolean) => ({
  indentAtStart: block ? place.indent.length : place.indentAtStart,
  lineWidth: place.options.lineWidth,
  minContentWidth: place.options.minContentWidth,
});

// What `JSON.stringify` leaves as it is and YAML does not allow to stand bare.
const bare = /[\x7f-\x84\x86-\x9f\ufffe\uffff]/g;
const short: Record<string, string> = {
  "0000": "\\0",
  "0007": "\\a",
  "000b": "\\v",
  "001b": "\\e",
  "0085": "\\N",
  "00a0": "\\_",
  "2028": "\\L",
  "2029": "\\P",
};

function doubleQuoted(value: string, place: Place): string {
  const hex = (char: string): string => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
  const json = JSON.stringify(value).replace(bare, hex);
  const { options } = place;
  if (options.doubleQuotedAsJSON) return json;
  const { implicitKey } = place;
  const indent = place.indent || (marker.test(value) ? "  " : "");
  let out = "";
  let start = 0;
  for (let i = 0, char = json[i]; char; char = json[++i]) {
    if (char === " " && json[i + 1] === "\\" && json[i + 2] === "n") {
      // A space before a break has to be escaped, or folding drops it.
      out += `${json.slice(start, i)}\\ `;
      i += 1;
      start = i;
      char = "\\";
    }
    if (char !== "\\") continue;
    const next = json[i + 1];
    if (next === "u") {
      out += json.slice(start, i);
      const code = json.substr(i + 2, 4);
      out += short[code] ?? (code.startsWith("00") ? `\\x${code.slice(2)}` : json.substr(i, 6));
      i += 5;
      start = i + 1;
    } else if (next === "n") {
      if (
        implicitKey ||
        json[i + 2] === '"' ||
        json.length < options.doubleQuotedMinMultiLineLength
      ) {
        i += 1;
      } else {
        // Folding takes the first break.
        out += `${json.slice(start, i)}\n\n`;
        while (json[i + 2] === "\\" && json[i + 3] === "n" && json[i + 4] !== '"') {
          out += "\n";
          i += 2;
        }
        out += indent;
        if (json[i + 2] === " ") out += "\\";
        i += 1;
        start = i + 1;
      }
    } else {
      i += 1;
    }
  }
  out = start ? out + json.slice(start) : json;
  return implicitKey ? out : fold(out, indent, "quoted", foldOptions(place, false));
}

function singleQuoted(value: string, place: Place): string {
  if (
    place.options.singleQuote === false ||
    (place.implicitKey && value.includes("\n")) ||
    /[ \t]\n|\n[ \t]/.test(value) ||
    // These need escapes, which only double quotes have.
    needsEscape.test(value)
  ) {
    return doubleQuoted(value, place);
  }
  const indent = place.indent || (marker.test(value) ? "  " : "");
  const out = `'${value.replace(/'/g, "''").replace(/\n+/g, `$&\n${indent}`)}'`;
  return place.implicitKey ? out : fold(out, indent, "flow", foldOptions(place, false));
}

function quoted(value: string, place: Place): string {
  const { singleQuote } = place.options;
  if (singleQuote === false) return doubleQuoted(value, place);
  const double = value.includes('"');
  const single = value.includes("'");
  if (double && !single) return singleQuoted(value, place);
  if (single && !double) return doubleQuoted(value, place);
  return singleQuote ? singleQuoted(value, place) : doubleQuoted(value, place);
}

export function commentString(place: Place, comment: string): string {
  return place.options.commentString(comment);
}

interface Text {
  value: string;
  type?: ScalarType | null | undefined;
  comment?: string | null | undefined;
}

// Breaks not at the end of a run.
const inner = /(^|(?<!\n))\n+(?!\n|$)/g;

/**
 * Folded text with each more indented line, and the empty lines after it, joined
 * to what comes before as written: those breaks are not folded.
 */
function keepIndented(text: string): string {
  const line = /(?:^|\n)[\t ].*/g;
  const blank = /[\n\t ]*/y;
  let out = "";
  let done = 0;
  // Where the white space last looked through ends: not looked through again.
  let stop = 0;
  for (let match = line.exec(text); match; match = line.exec(text)) {
    const from = match[0].startsWith("\n") ? match.index + 1 : match.index;
    let end = line.lastIndex;
    if (end >= stop) {
      blank.lastIndex = end;
      blank.test(text);
      stop = blank.lastIndex;
    }
    let kept = end;
    // The empty lines go with it if something other than white space follows.
    if (stop > end && text[stop - 1] === "\n") {
      kept = stop - 1;
      end = stop;
    }
    out += text.slice(done, match.index) + text.slice(from, kept);
    done = line.lastIndex = end;
  }
  return out + text.slice(done);
}

function block(item: Text, place: Place, report: Report): string {
  const { type, comment } = item;
  let { value } = item;
  const { blockQuote, lineWidth } = place.options;
  // A block scalar cannot end in a line of white space alone.
  if (!blockQuote || /\n[\t ]+$/.test(value)) return quoted(value, place);
  const indent = place.indent || (place.forceBlockIndent || marker.test(value) ? "  " : "");
  const literal =
    blockQuote === "literal"
      ? true
      : blockQuote === "folded" || type === "BLOCK_FOLDED"
        ? false
        : type === "BLOCK_LITERAL"
          ? true
          : !tooLong(value, lineWidth, indent.length);
  if (!value) return literal ? "|\n" : ">\n";

  // The chomping indicator follows from the white space at the end.
  let endStart = value.length;
  while (endStart > 0 && "\n\t ".includes(value[endStart - 1] as string)) endStart--;
  let end = value.substring(endStart);
  const breakAt = end.indexOf("\n");
  let chomp = "";
  if (breakAt === -1) chomp = "-";
  else if (value === end || breakAt !== end.length - 1) {
    chomp = "+";
    report.kept = true;
  }
  if (end) {
    value = value.slice(0, -end.length);
    if (end.endsWith("\n")) end = end.slice(0, -1);
    end = end.replace(inner, `$&${indent}`);
  }
  // And the indentation indicator from the white space at the start.
  let spaced = false;
  let startEnd = 0;
  let startBreak = -1;
  for (; startEnd < value.length; startEnd++) {
    const char = value[startEnd];
    if (char === " ") spaced = true;
    else if (char === "\n") startBreak = startEnd;
    else break;
  }
  let start = value.substring(0, startBreak < startEnd ? startBreak + 1 : startEnd);
  if (start) {
    value = value.substring(start.length);
    start = start.replace(/\n+/g, `$&${indent}`);
  }
  let header = (spaced ? (indent ? "2" : "1") : "") + chomp;
  if (comment) {
    header += ` ${commentString(place, comment.replace(/ ?[\r\n]+/g, " "))}`;
    report.commented = true;
  }
  if (!literal) {
    const folded = value.replace(/\n+/g, "\n$&");
    const laidOut = keepIndented(folded).replace(/\n+/g, `$&${indent}`);
    let fallBack = false;
    const overflow =
      blockQuote !== "folded" && type !== "BLOCK_FOLDED"
        ? () => {
            fallBack = true;
          }
        : undefined;
    const body = fold(`${start}${laidOut}${end}`, indent, "block", {
      ...foldOptions(place, true),
      onOverflow: overflow,
    });
    if (!fallBack) return `>${header}\n${indent}${body}`;
  }
  value = value.replace(/\n+/g, `$&${indent}`);
  return `|${header}\n${indent}${start}${value}${end}`;
}

/** Whether some line is longer than the width leaves room for. */
function tooLong(value: string, lineWidth: number, indent: number): boolean {
  if (!lineWidth || lineWidth < 0) return false;
  const limit = lineWidth - indent;
  if (value.length <= limit) return false;
  for (let i = 0, start = 0; i < value.length; i++) {
    if (value[i] === "\n") {
      if (i - start > limit) return true;
      start = i + 1;
      if (value.length - start <= limit) return false;
    }
  }
  return true;
}

/** Whether an unquoted `text` would be read as something other than itself. */
function resolves(text: string, schema: Schema): boolean {
  if (schema.match(text)) return true;
  return schema.custom.some((tag) => tag.default && !tag.collection && tag.test?.test(text));
}

function plain(item: Text, place: Place, report: Report, actual: boolean): string {
  const { type, value } = item;
  const { implicitKey, indent, indentStep, inFlow } = place;
  if ((implicitKey && value.includes("\n")) || (inFlow && /[[\]{},]/.test(value))) {
    return quoted(value, place);
  }
  if (
    /^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/.test(value)
  ) {
    return implicitKey || inFlow || !value.includes("\n")
      ? quoted(value, place)
      : block(item, place, report);
  }
  if (!implicitKey && !inFlow && type !== "PLAIN" && value.includes("\n")) {
    return block(item, place, report);
  }
  if (marker.test(value)) {
    if (indent === "") {
      place.forceBlockIndent = true;
      return block(item, place, report);
    }
    if (implicitKey && indent === indentStep) return quoted(value, place);
  }
  const out = value.replace(/\n+/g, `$&\n${indent}`);
  // A string that reads as another type has to be quoted.
  if (actual && resolves(out, place.schema)) return quoted(value, place);
  return implicitKey ? out : fold(out, indent, "flow", foldOptions(place, false));
}

// Control characters and surrogates that have no pair.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it looks for.
const needsEscape = /[\x00-\x08\x0b-\x1f\x7f-\x9f\ufffe\uffff\p{Cs}]/u;

/** A string as scalar text. `actual` says that it has to read back as one. */
export function stringText(item: Text, place: Place, report: Report, actual: boolean): string {
  const { implicitKey, inFlow, options } = place;
  let { type } = item;
  if (type !== "QUOTE_DOUBLE" && needsEscape.test(item.value)) {
    if (/\p{Cs}/u.test(item.value)) {
      throw new TypeError("a string with an unpaired surrogate cannot be written");
    }
    type = "QUOTE_DOUBLE";
  }
  const write = (style: ScalarType | null | undefined): string | null => {
    switch (style) {
      case "BLOCK_FOLDED":
      case "BLOCK_LITERAL":
        // Flow collections and keys have no block scalars.
        return implicitKey || inFlow ? quoted(item.value, place) : block(item, place, report);
      case "QUOTE_DOUBLE":
        return doubleQuoted(item.value, place);
      case "QUOTE_SINGLE":
        return singleQuoted(item.value, place);
      case "PLAIN":
        return plain(item, place, report, actual);
      default:
        return null;
    }
  };
  let out = write(type);
  if (out === null) {
    const chosen = (implicitKey && options.defaultKeyType) || options.defaultStringType;
    out = write(chosen);
    if (out === null) throw new Error(`Unsupported default string type ${chosen}`);
  }
  return out;
}
