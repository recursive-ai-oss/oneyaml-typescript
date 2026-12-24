// `dump` as js-yaml 4 has it, with the same text for the same value. It differs
// only where that text would not read back as the value: each such place is
// marked below. Open collections are frames on an explicit stack, so no call
// depth follows the value.

import { tagCost, textCost } from "../../core/cost.ts";
import { type ResolvedLimits, resolveLimits } from "../../limits.ts";
import type { LimitPreset, Limits } from "../../types.ts";
import { YAMLException } from "./exception.ts";
import {
  Builtin,
  builtinOf,
  builtinTypes,
  DEFAULT_SCHEMA,
  isBuiltin,
  type Schema,
  type Type,
  types,
} from "./schema.ts";

export interface DumpOptions {
  /** Spaces per level. Default: 2. */
  indent?: number | undefined;
  /** Adds no indentation level for the items of a sequence. */
  noArrayIndent?: boolean | undefined;
  /** Leaves out values that have no YAML form, instead of throwing. */
  skipInvalid?: boolean | undefined;
  /** The level from which collections are written in flow style; -1 for never. */
  flowLevel?: number | undefined;
  /** A style name for each tag. */
  // biome-ignore lint/suspicious/noExplicitAny: style names may be numbers.
  styles?: { [x: string]: any } | undefined;
  /** Default: `DEFAULT_SCHEMA`. */
  schema?: Schema | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: the type js-yaml's declarations use.
  sortKeys?: boolean | ((a: any, b: any) => number) | undefined;
  /** The line width to fold long strings at, or -1. Default: 80. */
  lineWidth?: number | undefined;
  /** Writes an object again each time, instead of an anchor and aliases. */
  noRefs?: boolean | undefined;
  /** Does not quote what YAML 1.1 reads as a boolean or a number, such as `yes`. */
  noCompatMode?: boolean | undefined;
  /** Writes flow collections without spaces, and quotes their keys. */
  condenseFlow?: boolean | undefined;
  quotingType?: "'" | '"' | undefined;
  /** Quotes every string that is not a key. */
  forceQuotes?: boolean | undefined;
  /** As the replacer of `JSON.stringify`. */
  // biome-ignore lint/suspicious/noExplicitAny: the type js-yaml's declarations use.
  replacer?: ((key: string, value: any) => any) | undefined;
  /** Not in js-yaml: raises or tightens this library's limits. */
  limits?: LimitPreset | Limits | undefined;
}

const CORE = "tag:yaml.org,2002:";

/** Strings that YAML 1.1 reads as booleans. */
const OLD_BOOLEANS = new Set("y Y yes Yes YES on On ON n N no No NO off Off OFF".split(" "));
const OLD_BASE60 = /^[-+]?[0-9_]+(?=:)(?![0-9_:]*:(?![0-9_]))[0-9_:]*(?:\.[0-9_]*)?$/;

/** A character that only a double-quoted scalar can hold, as an escape. */
const UNPRINTABLE =
  /[^\n\x20-\x7e\xa1-\u2027\u202a-\ud7ff\ue000-\ufefe\uff00-\ufffd\u{10000}-\u{10ffff}]/u;
const ESCAPED =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what is escaped.
  /[\x00-\x1f"\\\x7f-\xa0\u2028\u2029\ud800-\udfff\ufeff\ufffe\uffff]/gu;
/** What may not start a plain scalar, and what may not end one. */
const NOT_FIRST = /^[- ?:,[\]{}#&*!|=>'"%@`]/;
const NOT_LAST = /[ :]$/;
const NOT_INSIDE = /: | #/;
const FLOW_INDICATOR = /[,[\]{}]/;
/** At the start of a line this ends the document. */
const END_MARKER = /^\.\.\.(?: |$)/;
const END_MARKER_KEY = /^\.\.\. /;

const ESCAPES: Record<number, string> = {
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
  160: "\\_",
  8232: "\\L",
  8233: "\\P",
};

function escapeCharacter(character: string): string {
  const code = character.charCodeAt(0);
  const named = ESCAPES[code];
  if (named) return named;
  const hex = code.toString(16).toUpperCase();
  return code <= 0xff ? `\\x${hex.padStart(2, "0")}` : `\\u${hex.padStart(4, "0")}`;
}

function doubleQuoted(text: string): string {
  return `"${text.replace(ESCAPED, escapeCharacter)}"`;
}

/** Whether a line that does not start with a space is longer than `width`. */
function hasLongLine(text: string, width: number): boolean {
  let start = 0;
  for (;;) {
    const found = text.indexOf("\n", start);
    const end = found < 0 ? text.length : found;
    if (end - start > width && text.charCodeAt(start) !== 0x20) return true;
    if (found < 0) return false;
    start = found + 1;
  }
}

/**
 * Breaks a line at single spaces so that the pieces fit in `width` where they
 * can. A line that starts with a space is more indented and cannot be folded.
 */
function foldLine(line: string, width: number): string {
  if (line.length <= width || line.charCodeAt(0) === 0x20) return line;
  let result = "";
  let start = 0;
  let current = 0;
  for (let next = line.indexOf(" "); next >= 0; next = line.indexOf(" ", next + 2)) {
    // A space before another cannot become a break.
    while (line.charCodeAt(next + 1) === 0x20) next++;
    if (next + 1 >= line.length) break;
    if (next - start > width) {
      const end = current > start ? current : next;
      result += `\n${line.slice(start, end)}`;
      start = end + 1;
    }
    current = next;
  }
  result += "\n";
  if (line.length - start > width && current > start) {
    result += `${line.slice(start, current)}\n${line.slice(current + 1)}`;
  } else {
    result += line.slice(start);
  }
  return result.slice(1);
}

/** The text of a folded scalar: a break between two lines takes an empty one. */
function fold(text: string, width: number): string {
  const lines = text.split("\n");
  const first = lines[0] as string;
  let result = foldLine(first, width);
  let wasIndented = first === "" || first.charCodeAt(0) === 0x20;
  let breaks = "";
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] as string;
    breaks += "\n";
    if (line === "" && i < lines.length - 1) continue;
    const indented = line.charCodeAt(0) === 0x20;
    const extra = !wasIndented && !indented && line !== "" ? "\n" : "";
    result += breaks + extra + foldLine(line, width);
    wasIndented = indented;
    breaks = "";
  }
  return result;
}

/** The indentation indicator and chomping of a block scalar. */
function blockHeader(text: string, indent: number): string {
  const indicator = /^\n* /.test(text) ? String(indent) : "";
  const length = text.length;
  if (text[length - 1] !== "\n") return `${indicator}-\n`;
  return `${indicator}${length === 1 || text[length - 2] === "\n" ? "+" : ""}\n`;
}

/** The lines of a block scalar, indented; the last break is left to the caller. */
function blockLines(text: string, pad: string): string {
  const lines = text.replace(/^(?=.)/gm, pad);
  return lines.endsWith("\n") ? lines.slice(0, -1) : lines;
}

/** A tag as it is written, with what may not be in it percent-encoded. */
function tagText(tag: string): string {
  const local = tag.charCodeAt(0) === 0x21;
  const encoded = encodeURI(local ? tag.slice(1) : tag).replace(/!/g, "%21");
  // A comma would end a shorthand tag inside a flow collection.
  if (local) return `!${encoded.replace(/,/g, "%2C")}`;
  if (encoded.startsWith(CORE)) return `!!${encoded.slice(CORE.length).replace(/,/g, "%2C")}`;
  return `!<${encoded}>`;
}

function compileStyles(schema: Schema, styles: DumpOptions["styles"]): Map<string, string> {
  const result = new Map<string, string>();
  for (const [name, value] of Object.entries(styles || {})) {
    const tag = name.startsWith("!!") ? CORE + name.slice(2) : name;
    const style = String(value);
    result.set(tag, schema.compiledTypeMap.fallback[tag]?.styleAliases[style] ?? style);
  }
  return result;
}

interface Frame {
  readonly mapping: boolean;
  readonly flow: boolean;
  /** The object in the caller's value, and what a type made of it. */
  readonly node: unknown;
  // biome-ignore lint/suspicious/noExplicitAny: an array or an object, by `mapping`.
  readonly value: any;
  readonly level: number;
  readonly compact: boolean;
  readonly tag: string | null;
  /** The number of its anchor, or -1. */
  readonly ref: number;
  /** It is being written for a second time, under `noRefs`. */
  readonly repeated: boolean;
  readonly keys: string[] | null;
  index: number;
  result: string;
  /** In a mapping: 0 before a key, 1 waiting for it, 2 waiting for its value. */
  stage: number;
  pair: string;
  child: unknown;
}

/** The objects that appear more than once, numbered in the order found again. */
function duplicates(input: unknown): Map<unknown, number> {
  const result = new Map<unknown, number>();
  const seen = new Set<object>();
  const pending: object[] = [];
  const push = (value: unknown): void => {
    if (value !== null && typeof value === "object") pending.push(value);
  };
  push(input);
  while (pending.length > 0) {
    const object = pending.pop() as object;
    if (seen.has(object)) {
      if (!result.has(object)) result.set(object, result.size);
      continue;
    }
    seen.add(object);
    // The items of a byte array are numbers.
    if (ArrayBuffer.isView(object)) continue;
    // Pushed last to first, so that they are visited first to last.
    if (Array.isArray(object)) {
      for (let i = object.length - 1; i >= 0; i--) push(object[i]);
    } else {
      const keys = Object.keys(object);
      for (let i = keys.length - 1; i >= 0; i--) {
        push((object as Record<string, unknown>)[keys[i] as string]);
      }
    }
  }
  return result;
}

const toText = (value: unknown): string => Object.prototype.toString.call(value);

class Dumper {
  private readonly schema: Schema;
  private readonly indent: number;
  private readonly noArrayIndent: boolean;
  private readonly skipInvalid: boolean;
  private readonly flowLevel: number;
  private readonly styles: Map<string, string>;
  private readonly sortKeys: DumpOptions["sortKeys"];
  private readonly lineWidth: number;
  private readonly noCompatMode: boolean;
  private readonly condenseFlow: boolean;
  private readonly doubleQuotes: boolean;
  private readonly forceQuotes: boolean;
  private readonly replacer: DumpOptions["replacer"] | null;
  private readonly limits: ResolvedLimits;
  private readonly builtin: Builtin;
  /** No type of the schema can claim a string, a plain object or an array. */
  private readonly plainTypes: boolean;
  private refs = new Map<unknown, number>();
  private readonly written = new Set<number>();
  /** Under `noRefs`: the objects written so far, and those still open. */
  private readonly seen: Set<unknown> | null;
  /** The objects written as scalars so far: no reference stands for one. */
  private readonly scalars = new Set<unknown>();
  private readonly open: Set<unknown> = new Set();
  private nodes = 0;
  private bytes = 0;
  private repeatedNodes = 0;
  private repeatedBytes = 0;
  private readonly stack: Frame[] = [];
  private pads: string[] = [];

  // The node just finished: whether it has a form, its text and its tag.
  private ok = true;
  private text = "";
  private tag: string | null = null;

  constructor(options: DumpOptions) {
    const schema = options.schema || DEFAULT_SCHEMA;
    this.schema = schema;
    this.indent = Math.max(1, options.indent || 2);
    this.noArrayIndent = Boolean(options.noArrayIndent);
    this.skipInvalid = Boolean(options.skipInvalid);
    this.flowLevel = options.flowLevel ?? -1;
    this.styles = compileStyles(schema, options.styles);
    this.sortKeys = options.sortKeys || false;
    this.lineWidth = options.lineWidth || 80;
    this.seen = options.noRefs ? new Set() : null;
    this.noCompatMode = Boolean(options.noCompatMode);
    this.condenseFlow = Boolean(options.condenseFlow);
    this.doubleQuotes = options.quotingType === '"';
    this.forceQuotes = Boolean(options.forceQuotes);
    this.replacer = typeof options.replacer === "function" ? options.replacer : null;
    this.limits = resolveLimits(options.limits);
    this.builtin = builtinOf(schema);
    this.plainTypes = [...schema.compiledImplicit, ...schema.compiledExplicit].every((type) =>
      builtinTypes.has(type),
    );
  }

  run(input: unknown): string {
    if (!this.seen) this.refs = duplicates(input);
    const value = this.replacer ? this.replacer.call({ "": input }, "", input) : input;
    this.enter(value, 0, true, true, false, false, true);
    const stack = this.stack;
    while (stack.length > 0) this.step(stack[stack.length - 1] as Frame);
    if (!this.ok) return "";
    // Nothing at all would read back as `undefined`, not as `null`.
    return `${this.text || "null"}\n`;
  }

  private newLine(level: number): string {
    let pad = this.pads[level];
    if (pad === undefined) {
      pad = `\n${" ".repeat(Math.ceil(this.indent * level))}`;
      this.pads[level] = pad;
    }
    return pad;
  }

  /** Looks for the type that writes `value`; sets `tag` and returns its form. */
  private detect(value: unknown, list: readonly Type[], explicit: boolean): unknown {
    for (const type of list) {
      const { instanceOf, predicate } = type;
      if (
        (instanceOf || predicate) &&
        (!instanceOf || (typeof value === "object" && value instanceof (instanceOf as never))) &&
        (!predicate || type.predicate?.(value as object))
      ) {
        if (!explicit) this.tag = "?";
        else if (type.multi && type.representName) this.tag = type.representName(value as object);
        else this.tag = type.tag;
        return this.represent(type, value);
      }
    }
    return value;
  }

  private represent(type: Type, value: unknown): unknown {
    const represent = type.represent;
    if (!represent) return value;
    const style = (this.styles.get(type.tag) || type.defaultStyle) as string;
    type Writer = (object: unknown, style: string) => unknown;
    if (typeof represent === "function") {
      return (represent as Writer).call(type, value, style);
    }
    if (Object.hasOwn(represent, style)) {
      return (represent as unknown as Record<string, Writer>)[style]?.(value, style);
    }
    throw new YAMLException(`!<${type.tag}> tag resolver accepts not "${style}" style`);
  }

  /** The form a value takes, which is itself unless a type claims it. */
  private typed(value: unknown): unknown {
    this.tag = null;
    if (this.plainTypes) {
      // Spares the usual values a walk through every type.
      if (typeof value === "string") return value;
      if (this.builtin === Builtin.Json || this.builtin === Builtin.Default) {
        let type: Type | undefined;
        if (typeof value === "number") {
          type = value % 1 === 0 && !Object.is(value, -0) ? types.int : types.float;
        } else if (typeof value === "boolean") {
          type = types.bool;
        } else if (value === null) {
          type = types.null;
        }
        if (type) {
          this.tag = "?";
          return this.represent(type, value);
        }
      }
      if (
        typeof value === "object" &&
        value !== null &&
        (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
      ) {
        return value;
      }
    }
    const implicit = this.detect(value, this.schema.compiledImplicit, false);
    if (this.tag !== null) return implicit;
    return this.detect(value, this.schema.compiledExplicit, true);
  }

  /**
   * Writes `node`. A scalar or an alias is finished at once; a collection is
   * pushed as a frame and finished by `step`.
   */
  private enter(
    node: unknown,
    level: number,
    blockAllowed: boolean,
    compactAllowed: boolean,
    isKey: boolean,
    inSequence: boolean,
    atColumnZero: boolean,
  ): void {
    const value = this.typed(node);
    const tag = this.tag;
    this.ok = true;
    const object = typeof node === "object" && node !== null;
    if (this.seen || (object && typeof value === "string")) this.count(node, value);
    if (
      typeof value === "string" ||
      (typeof value === "object" && toText(value) === "[object String]")
    ) {
      const string = String(value);
      if (object) (this.seen ?? this.scalars).add(node);
      this.text =
        tag === "?" ? string : this.scalar(string, level, isKey, blockAllowed, atColumnZero);
      if (tag !== null && tag !== "?") this.text = `${tagText(tag)} ${this.text}`;
      return;
    }
    const kind = toText(value);
    const mapping = kind === "[object Object]";
    if (!mapping && kind !== "[object Array]") {
      if (kind === "[object Undefined]" || this.skipInvalid) {
        this.ok = false;
        return;
      }
      throw new YAMLException(`unacceptable kind of an object to dump ${kind}`);
    }
    const ref = this.refs.get(node) ?? -1;
    if (ref >= 0) {
      if (this.written.has(ref)) {
        // An alias takes no tag: js-yaml writes one, which no reader accepts.
        this.tag = null;
        this.text = `*ref_${ref}`;
        return;
      }
      this.written.add(ref);
    }
    let repeated = false;
    if (this.seen) {
      if (this.open.has(node)) {
        throw new YAMLException("cannot write a cycle without references (noRefs)");
      }
      repeated = this.stack[this.stack.length - 1]?.repeated || this.seen.has(node);
      this.seen.add(node);
      this.open.add(node);
    }
    if (this.stack.length >= this.limits.maxDepth) {
      throw new YAMLException(`nesting exceeded maxDepth (${this.limits.maxDepth})`);
    }
    const block = blockAllowed && (this.flowLevel < 0 || this.flowLevel > level);
    let compact = compactAllowed;
    if ((tag !== null && tag !== "?") || ref >= 0 || (this.indent !== 2 && level > 0)) {
      compact = false;
    }
    const items = value as Record<string, unknown>;
    const keys = mapping ? Object.keys(items) : null;
    const flow = !block || (keys ?? (value as unknown[])).length === 0;
    if (keys && !flow && this.sortKeys) {
      if (this.sortKeys === true) keys.sort();
      else if (typeof this.sortKeys === "function") keys.sort(this.sortKeys);
      else throw new YAMLException("sortKeys must be a boolean or a function");
    }
    // Compact only as the value of a `?` key, whose items after the first
    // would fall out of line if lifted, as js-yaml lifts them.
    const lifted = !mapping && !flow && !compact && this.noArrayIndent && !inSequence && level > 0;
    this.stack.push({
      mapping,
      flow,
      node,
      value,
      level: lifted ? level - 1 : level,
      compact,
      tag,
      ref,
      repeated,
      keys,
      index: 0,
      result: "",
      stage: 0,
      pair: "",
      child: undefined,
    });
  }

  /**
   * Charges what is written again against the alias budgets: all of it under
   * `noRefs`, and otherwise an object that is written as a scalar.
   */
  private count(node: unknown, value: unknown): void {
    const again =
      this.stack[this.stack.length - 1]?.repeated ||
      (typeof node === "object" && node !== null && (this.seen ?? this.scalars).has(node));
    let size = typeof value === "string" ? textCost(value) : 0;
    if (this.tag !== null && this.tag !== "?") size += tagCost(this.tag);
    if (!again) {
      this.nodes++;
      this.bytes += size;
      return;
    }
    const { aliasNodes, aliasBytes } = this.limits;
    this.repeatedNodes++;
    this.repeatedBytes += size;
    if (
      this.repeatedNodes > aliasNodes.floor &&
      this.repeatedNodes > aliasNodes.factor * this.nodes
    ) {
      const message = "repeated objects expand to more nodes than maxAliasNodes";
      throw new YAMLException(`${message}; a higher value raises it`);
    }
    if (
      this.repeatedBytes > aliasBytes.floor &&
      this.repeatedBytes > aliasBytes.factor * this.bytes
    ) {
      const message = "repeated objects expand to more bytes than maxAliasBytes";
      throw new YAMLException(`${message}; a higher value raises it`);
    }
  }

  private step(frame: Frame): void {
    if (frame.mapping) this.stepMapping(frame);
    else this.stepSequence(frame);
  }

  private stepSequence(frame: Frame): void {
    const items = frame.value as unknown[];
    const { flow, level } = frame;
    if (frame.stage !== 0) {
      // An item without a form is written as `null`, unless it was skipped.
      if (!this.ok && frame.child === undefined && frame.stage === 1) {
        frame.stage = 2;
        this.item(frame, null);
        return;
      }
      frame.stage = 0;
      if (this.ok) {
        const text = this.text;
        if (flow) {
          if (frame.result !== "") frame.result += this.condenseFlow ? "," : ", ";
          // In a flow sequence an empty item is a syntax error.
          frame.result += text || "null";
        } else {
          if (!frame.compact || frame.result !== "") frame.result += this.newLine(level);
          frame.result += text.charCodeAt(0) === 0x0a ? `-${text}` : `- ${text}`;
        }
      }
    }
    if (frame.index < items.length) {
      const index = frame.index++;
      let item = items[index];
      if (this.replacer) item = this.replacer.call(items, String(index), item);
      frame.child = item;
      frame.stage = 1;
      this.item(frame, item);
      return;
    }
    if (flow) this.finish(frame, `[${frame.result}]`);
    else this.finish(frame, frame.result || "[]");
  }

  private item(frame: Frame, item: unknown): void {
    if (frame.flow) this.enter(item, frame.level, false, false, false, false, false);
    else this.enter(item, frame.level + 1, true, true, false, true, false);
  }

  private stepMapping(frame: Frame): void {
    const object = frame.value as Record<string, unknown>;
    const keys = frame.keys as string[];
    const { flow, level } = frame;
    if (frame.stage === 1) {
      if (this.ok) {
        const key = keys[frame.index - 1] as string;
        const explicit = flow ? this.flowKey(frame, key) : this.blockKey(frame);
        frame.stage = 2;
        if (flow) this.enter(frame.child, level, false, false, false, false, false);
        else this.enter(frame.child, level + 1, true, explicit, false, false, false);
        return;
      }
      frame.stage = 0;
    } else if (frame.stage === 2) {
      frame.stage = 0;
      if (this.ok) {
        const text = this.text;
        if (flow) frame.result += frame.pair + text;
        else frame.result += frame.pair + (text.charCodeAt(0) === 0x0a ? ":" : ": ") + text;
      }
    }
    if (frame.index < keys.length) {
      const key = keys[frame.index++] as string;
      let value = object[key];
      if (this.replacer) value = this.replacer.call(object, key, value);
      frame.child = value;
      frame.stage = 1;
      if (flow) this.enter(key, level, false, false, false, false, false);
      else this.enter(key, level + 1, true, true, true, false, level === 0);
      return;
    }
    if (flow) this.finish(frame, `{${frame.result}}`);
    else this.finish(frame, frame.result || "{}");
  }

  /** Starts a pair of a block mapping, and returns whether it needs `?`. */
  private blockKey(frame: Frame): boolean {
    const text = this.text;
    const explicit = (this.tag !== null && this.tag !== "?") || text.length > 1024;
    let pair = !frame.compact || frame.result !== "" ? this.newLine(frame.level) : "";
    if (explicit) pair += text.charCodeAt(0) === 0x0a ? "?" : "? ";
    pair += text;
    if (explicit) pair += this.newLine(frame.level);
    frame.pair = pair;
    return explicit;
  }

  private flowKey(frame: Frame, key: string): boolean {
    let text = this.text;
    const mark = text.length > 1024 ? "? " : "";
    let colon = ": ";
    if (this.condenseFlow) {
      colon = ":";
      // js-yaml puts `"` around whatever was written, which changes a key that
      // is already quoted, or that holds a quote or a backslash.
      if (text === key) text = /["\\]/.test(key) ? doubleQuoted(key) : `"${key}"`;
      else if (text.charCodeAt(0) !== 0x22 && text.charCodeAt(0) !== 0x27) colon = ": ";
    }
    frame.pair = `${frame.result === "" ? "" : ", "}${mark}${text}${colon}`;
    return false;
  }

  private finish(frame: Frame, written: string): void {
    this.stack.pop();
    if (this.seen) this.open.delete(frame.node);
    let text = written;
    const { tag, ref } = frame;
    if (ref >= 0) {
      const first = text.charCodeAt(0);
      // Also before the `{}` of a block mapping that skipped every pair.
      const space = frame.flow || first === 0x7b || first === 0x5b ? " " : "";
      text = `&ref_${ref}${space}${text}`;
    }
    if (tag !== null && tag !== "?") text = `${tagText(tag)} ${text}`;
    this.text = text;
    this.tag = tag;
    this.ok = true;
  }

  /** A string in the style js-yaml picks for it. */
  private scalar(
    text: string,
    level: number,
    isKey: boolean,
    inBlock: boolean,
    atColumnZero: boolean,
  ): string {
    const double = this.doubleQuotes;
    if (text === "") return double ? '""' : "''";
    if (!this.noCompatMode && (OLD_BOOLEANS.has(text) || OLD_BASE60.test(text))) {
      return double ? `"${text}"` : `'${text}'`;
    }
    if (UNPRINTABLE.test(text)) return doubleQuoted(text);
    const indent = this.indent * Math.max(1, level);
    const lineWidth =
      this.lineWidth === -1 ? -1 : Math.max(Math.min(this.lineWidth, 40), this.lineWidth - indent);
    const singleLine = isKey || (this.flowLevel > -1 && level >= this.flowLevel);
    const forced = this.forceQuotes && !isKey;
    const hasBreak = text.includes("\n");
    const block = !singleLine && !forced;
    if (hasBreak && !block) return doubleQuoted(text);
    const long = block && lineWidth !== -1 && hasLongLine(text, lineWidth);
    if (!hasBreak && !long) {
      if (
        !forced &&
        !NOT_FIRST.test(text) &&
        !NOT_LAST.test(text) &&
        !NOT_INSIDE.test(text) &&
        (inBlock || !FLOW_INDICATOR.test(text)) &&
        // A key is followed by its colon, so only a space makes it a marker.
        !(atColumnZero && (isKey ? END_MARKER_KEY : END_MARKER).test(text)) &&
        !this.implicit(text)
      ) {
        return text;
      }
      return double ? doubleQuoted(text) : `'${text.replace(/'/g, "''")}'`;
    }
    // The indentation indicator counts from the parent, which for the root is
    // column -1. js-yaml writes the lines as if it were column 0, and then reads
    // a space of the indentation as content.
    if ((this.indent > 9 || this.stack.length === 0) && /^\n* /.test(text)) {
      return doubleQuoted(text);
    }
    const pad = " ".repeat(Math.ceil(indent));
    const header = blockHeader(text, this.indent);
    return long
      ? `>${header}${blockLines(fold(text, lineWidth), pad)}`
      : `|${header}${blockLines(text, pad)}`;
  }

  /** Whether a plain scalar with this text would be read as something else. */
  private implicit(text: string): boolean {
    const builtin = this.builtin;
    if (builtin === Builtin.Default) return isBuiltin(text, true);
    if (builtin === Builtin.Json) return isBuiltin(text, false);
    return this.schema.compiledImplicit.some((type) => type.resolve(text));
  }
}

export function dump(obj: unknown, opts?: DumpOptions): string {
  return new Dumper(opts || {}).run(obj);
}
