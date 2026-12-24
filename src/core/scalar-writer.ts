// Writing one scalar: choosing a style, quoting, and literal blocks. Nothing
// here walks values, so anything that writes YAML can use it.
//
// The output has to read back as the same string under the YAML 1.2 core
// schema, under YAML 1.1, and in common readers that accept more number forms
// than either.
import { yamlError } from "../errors.ts";

/** Fits unquoted. */
const PLAIN = 0;
/** Needs quotes, but no escape. */
const QUOTED = 1;
/** Has characters that only a double-quoted scalar can carry. */
const ESCAPED = 2;
/** Has line feeds, and nothing but tabs that would otherwise need an escape. */
const LINES = 3;

// Words that some schema reads as something other than a string.
const words = new Set([
  "~",
  "null",
  "Null",
  "NULL",
  "true",
  "True",
  "TRUE",
  "false",
  "False",
  "FALSE",
  "y",
  "Y",
  "yes",
  "Yes",
  "YES",
  "n",
  "N",
  "no",
  "No",
  "NO",
  "on",
  "On",
  "ON",
  "off",
  "Off",
  "OFF",
  "<<",
  "=",
]);

// Tried with every `_` removed, because several readers drop them first.
// Covers both schemas' integers and floats, sexagesimals, repeated signs and
// the lone point that YAML 1.1 also takes for a float.
const number =
  /^[-+]*(?:\.(?:inf|Inf|INF|nan|NaN|NAN)?|(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[0-9]+(?=:)(?![0-9:]*:(?![0-5]?[0-9](?![0-9])))[0-9:]*(?:\.[0-9]*)?)$/;
// A radix prefix in any case, with signs on either side of it.
const radix = /^[-+]*0[xXoObB][-+]*[0-9a-fA-F_]+$/;
const timestamp =
  /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::?[0-9]{2})?))?)?$/;

// An exponent with no digits before it, which one YAML 1.1 reader takes for a
// number.
const exponent = /^[-+]?\.?[eE][-+]?[0-9]+$/;

function unpaired(): never {
  throw yamlError("encoding", "a string with an unpaired surrogate cannot be written");
}

/** Whether a plain `text` that starts like a number would be read as one. */
function looksTyped(text: string): boolean {
  const plain = text.includes("_") ? text.replaceAll("_", "") : text;
  return (
    number.test(plain) ||
    radix.test(plain) ||
    radix.test(text) ||
    timestamp.test(text) ||
    exponent.test(text)
  );
}

// Above this length the two expressions below are tried first.
const LONG = 24;
// `#`, `:`, and everything but printable characters that stand for themselves.
const notPlain = /[^ -"$-9;-~\xa0-\u2027\u202a-\ud7ff\ue000-\ufefe]/;
// Everything a literal block cannot hold as it is. Surrogates are left to the
// loop, which checks that they are paired.
const notInBlock = /[^\t\n -~\xa0-\u2027\u202a-\ud7ff\ue000-\ufefe]/;

/** What the characters of a non-empty string allow. */
function classify(text: string, flow: boolean): number {
  const length = text.length;
  const first = text.charCodeAt(0);
  let style = PLAIN;

  // Indicators that cannot open a plain scalar.
  if (first < 0x41) {
    if (first === 0x2d || first === 0x3f) {
      // `-` and `?` may, when something other than a space follows.
      if (length === 1 || text.charCodeAt(1) === 0x20 || (flow && first === 0x3f)) style = QUOTED;
    } else if (
      first === 0x20 ||
      (first >= 0x21 && first <= 0x23) || // ! " #
      (first >= 0x25 && first <= 0x27) || // % & '
      first === 0x2a ||
      first === 0x2c ||
      first === 0x3a ||
      first === 0x3e ||
      first === 0x40
    ) {
      style = QUOTED;
    }
  } else if (
    first === 0x5b ||
    first === 0x5d ||
    first === 0x60 ||
    (first >= 0x7b && first <= 0x7d)
  ) {
    style = QUOTED;
  }

  // A long string usually holds nothing that needs a closer look, and a
  // regular expression finds that out much faster than the loop below.
  if (!flow && length > LONG) {
    if (!notPlain.test(text)) return finish(text, style);
    if (text.includes("\n") && !notInBlock.test(text)) return LINES;
  }

  let lines = false;
  let tab = false;
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code < 0x7f) {
      if (code === 0x3a) {
        if (flow || i + 1 === length || text.charCodeAt(i + 1) === 0x20) style = QUOTED;
      } else if (code === 0x23) {
        if (i > 0 && text.charCodeAt(i - 1) === 0x20) style = QUOTED;
      } else if (
        flow &&
        (code === 0x2c || code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d)
      ) {
        style = QUOTED;
      }
    } else if (code === 0x0a) {
      lines = true;
    } else if (code === 0x09) {
      tab = true;
    } else if (code < 0xa0 || code === 0x2028 || code === 0x2029) {
      return ESCAPED;
    } else if (code >= 0xd800) {
      if (code <= 0xdfff) {
        const low = text.charCodeAt(i + 1);
        if (code > 0xdbff || !(low >= 0xdc00 && low <= 0xdfff)) unpaired();
        i++;
      } else if (code === 0xfeff || code >= 0xfffe) {
        return ESCAPED;
      }
    }
  }
  if (lines) return LINES;
  if (tab) return ESCAPED;
  return finish(text, style);
}

/** The last checks on a string of one line with nothing to escape. */
function finish(text: string, style: number): number {
  const first = text.charCodeAt(0);
  if (style !== PLAIN || text.charCodeAt(text.length - 1) === 0x20) return QUOTED;

  // What is left is valid plain syntax; it must also read as a string.
  if (first === 0x2e && text.startsWith("...")) return QUOTED;
  if (first === 0x2d && text.startsWith("---")) return QUOTED;
  return readsTyped(text) ? QUOTED : PLAIN;
}

/**
 * Whether some reader takes a plain `text`, which is not empty, for something
 * other than a string.
 */
export function readsTyped(text: string): boolean {
  const first = text.charCodeAt(0);
  if (first >= 0x30 ? first <= 0x39 || first === 0x5f : first === 0x2b || first === 0x2e) {
    return looksTyped(text);
  }
  if (first === 0x2d) return looksTyped(text);
  // One reader takes `:name` for a symbol.
  if (first === 0x3a) return true;
  if (text.length <= 5 && words.has(text)) return true;
  return (first | 0x20) === 0x65 && exponent.test(text);
}

// Quotes, backslashes and everything outside YAML's printable characters,
// with the line breaks of YAML 1.1 and the byte order mark. A surrogate only
// matches when it is unpaired.
const escapes =
  /["\\]|[^\x20-\x7e\xa0-\u2027\u202a-\ud7ff\ue000-\ufefe\uff00-\ufffd\u{10000}-\u{10ffff}]/gu;

const named: Record<number, string> = {
  0: "\\0",
  7: "\\a",
  8: "\\b",
  9: "\\t",
  10: "\\n",
  11: "\\v",
  12: "\\f",
  13: "\\r",
  27: "\\e",
  34: '\\"',
  92: "\\\\",
  133: "\\N",
  8232: "\\L",
  8233: "\\P",
};

function escapeOne(character: string): string {
  const code = character.charCodeAt(0);
  const name = named[code];
  if (name !== undefined) return name;
  if (code >= 0xd800 && code <= 0xdfff) unpaired();
  return code < 0x100
    ? `\\x${code.toString(16).padStart(2, "0").toUpperCase()}`
    : `\\u${code.toString(16).toUpperCase()}`;
}

function doubleQuoted(text: string): string {
  return `"${text.replace(escapes, escapeOne)}"`;
}

function singleQuoted(text: string): string {
  return text.includes("'") ? `'${text.replaceAll("'", "''")}'` : `'${text}'`;
}

/**
 * A string on one line: plain if it reads back that way, else single-quoted,
 * else double-quoted. `flow` says that it goes inside `[]` or `{}`.
 */
export function inlineString(text: string, flow: boolean): string {
  if (text.length === 0) return "''";
  const style = classify(text, flow);
  if (style === PLAIN) return text;
  return style === QUOTED ? singleQuoted(text) : doubleQuoted(text);
}

const indented = /^\n*[ \t]/;

/**
 * A literal block, from its `|` to the line break that ends it, or `undefined`
 * if the string cannot be written as one.
 *
 * `pad` is the indentation of the content, and `parent` the column of the
 * collection that holds the scalar, or -1 at the root of a document.
 */
function literalBlock(text: string, pad: string, parent: number): string | undefined {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x0a) end--;
  // A block of nothing but line breaks is read differently by different readers.
  if (end === 0) return undefined;

  let header = "|";
  if (indented.test(text)) {
    // The indentation must be stated, as one digit. Readers disagree on what
    // it counts from at the root.
    const step = pad.length - parent;
    if (parent < 0 || step > 9) return undefined;
    header += step;
  }
  const breaks = text.length - end;
  if (breaks === 0) header += "-";
  else if (breaks > 1) header += "+";

  let out = `${header}\n`;
  for (let start = 0; start < end; ) {
    let stop = text.indexOf("\n", start);
    if (stop < 0 || stop > end) stop = end;
    if (stop > start) {
      // So is a line of nothing but white space.
      let i = start;
      let code = text.charCodeAt(i);
      while (code === 0x20 || code === 0x09) code = text.charCodeAt(++i);
      if (i === stop && i > start) return undefined;
      out += pad + text.slice(start, stop + 1);
    } else {
      out += "\n";
    }
    start = stop + 1;
  }
  // The last line has its break only if the string ends with one.
  if (breaks === 0) out += "\n";
  else if (breaks > 1) out += "\n".repeat(breaks - 1);
  return out;
}

/**
 * A string in block context, ending with a line break: a literal block if it
 * has several lines and can be one, otherwise on one line. See `literalBlock`
 * for `pad` and `parent`.
 */
export function blockString(text: string, pad: string, parent: number): string {
  if (text.length === 0) return "''\n";
  const style = classify(text, false);
  if (style === PLAIN) return `${text}\n`;
  if (style === QUOTED) return `${singleQuoted(text)}\n`;
  if (style === LINES) {
    const block = literalBlock(text, pad, parent);
    if (block !== undefined) return block;
  }
  return `${doubleQuoted(text)}\n`;
}

/** The shortest form of a number that reads back as the same number. */
export function numberText(value: number): string {
  if (Number.isSafeInteger(value)) {
    return value === 0 && 1 / value < 0 ? "-0.0" : `${value}`;
  }
  if (!Number.isFinite(value)) return Number.isNaN(value) ? ".nan" : value > 0 ? ".inf" : "-.inf";
  // Anything else is a float, and needs a point to read as one everywhere:
  // `1e+21` is a string in YAML 1.1, and `100000000000000000000` an integer.
  const text = `${value}`;
  const exponent = text.indexOf("e");
  const mantissa = exponent < 0 ? text : text.slice(0, exponent);
  if (mantissa.includes(".")) return text;
  return exponent < 0 ? `${text}.0` : `${mantissa}.0${text.slice(exponent)}`;
}

const core = "tag:yaml.org,2002:";
// What a tag may hold without being percent-encoded: a shorthand suffix, and
// the inside of `!<...>`.
// A `%25`, or the escape of a byte outside ASCII, is read as it is written, so
// its `%` is not encoded again.
const outsideSuffix = /[^0-9A-Za-z\-#;/?:@&=+$_.~*'()%]+|%(?!25|[89A-Fa-f][0-9A-Fa-f])/g;
const outsideUri = /[^0-9A-Za-z\-#;/?:@&=+$,_.!~*'()[\]%]+|%(?!25|[89A-Fa-f][0-9A-Fa-f])/g;

function percentEncode(run: string): string {
  try {
    // Of the characters this leaves alone, only `!` can be in a run and is
    // not allowed where it stood.
    return encodeURIComponent(run).replaceAll("!", "%21");
  } catch {
    return unpaired();
  }
}

/** A resolved tag as it is written before a node. */
export function tagText(tag: string): string {
  if (tag === "" || tag === "!") throw new TypeError(`"${tag}" is not a tag that can be written`);
  if (tag.startsWith(core) && tag.length > core.length) {
    return `!!${tag.slice(core.length).replace(outsideSuffix, percentEncode)}`;
  }
  if (tag.charCodeAt(0) === 0x21) return `!${tag.slice(1).replace(outsideSuffix, percentEncode)}`;
  return `!<${tag.replace(outsideUri, percentEncode)}>`;
}
