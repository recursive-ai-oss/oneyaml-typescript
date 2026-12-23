// Writing JavaScript values as YAML. The walk keeps its own stack, so nothing
// here recurses on the depth of a value.

import { yamlError } from "../errors.ts";
import type { WriteOptions } from "../options.ts";
import { Tagged } from "../tagged.ts";
import { utf8Length } from "./chars.ts";
import { base64, isBytes, isOmitted, prepare, tagOf } from "./prepare.ts";
import { blockString, inlineString, numberText, tagText } from "./scalar-writer.ts";

// How deep the first walk goes before it starts tracking objects, which it
// needs to tell a cycle from a deep value.
const UNTRACKED_DEPTH = 1000;

/** One collection being written. Frames are reused from one to the next. */
interface Frame {
  source: object;
  mapping: boolean;
  /** A mapping's keys: property names of `source`, or the keys of a `Map`. */
  keys: readonly unknown[] | undefined;
  /** A sequence's items, or the values that go with the keys of a `Map`. */
  values: readonly unknown[] | undefined;
  length: number;
  index: number;
  /** The next entry, prepared and known to be written. */
  key: unknown;
  value: unknown;
  more: boolean;
  /** Entries written so far. */
  count: number;
  column: number;
  /** The first entry continues the line, as after `- `. */
  compact: boolean;
  /** The key being written, for the path to a cycle. */
  at: unknown;
  /** The value that follows an explicit key still being written. */
  pending: unknown;
  hasPending: boolean;
  /** Where the output stood when a repeated collection began, or -1. */
  repeatStart: number;
  /** The written forms of a `Map`'s keys, to refuse two that are the same. */
  written: Set<string> | undefined;
}

/** Thrown to walk the value again, this time remembering every object. */
const restart = Symbol();

const objectPrototype: unknown = Object.prototype;

type Kind = "scalar" | "sequence" | "mapping" | "tagged";

function kindOf(value: unknown): Kind {
  if (typeof value !== "object" || value === null) return "scalar";
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === objectPrototype) return "mapping";
  if (Array.isArray(value)) return "sequence";
  if (proto === null) return "mapping";
  if (value instanceof Tagged) return "tagged";
  if (isBytes(value)) return "scalar";
  return tagOf(value) === "[object Set]" ? "sequence" : "mapping";
}

/** Mapping keys in order: numbers by value, then strings, then the rest. */
function compareKeys(a: unknown, b: unknown): number {
  const rank = (key: unknown): number =>
    typeof key === "number" || typeof key === "bigint" ? 0 : typeof key === "string" ? 1 : 2;
  const x = rank(a);
  const y = rank(b);
  if (x !== y) return x - y;
  if (x === 2) return 0;
  const [p, q] = [a as string | number, b as string | number];
  return p < q ? -1 : p > q ? 1 : 0;
}

// An implicit key may have 1024 characters. Some readers count UTF-16 units
// for that, so the length of the string is what is held to it.
const MAX_KEY = 1024;

// Mappings in a list repeat their keys, so what a key is written as is kept.
// Only so many, and only short ones, so that a value with endless different
// keys does not hold them all.
const CACHED_KEYS = 1000;
const CACHED_LENGTH = 64;

const spaces: string[] = [""];
function pad(column: number): string {
  for (let i = spaces.length; i <= column; i++) spaces.push(`${spaces[i - 1]} `);
  return spaces[column] as string;
}

class Writer {
  private out = "";
  private readonly stack: Frame[] = [];
  private depth = 0;
  private readonly options: WriteOptions;
  private readonly maxDepth: number;

  // Every object met, and whether it is open now. Kept only once a value is
  // large or deep enough for sharing or a cycle to matter: until then the
  // budgets cannot be exceeded.
  private readonly seen: Map<object, boolean> | undefined;
  private nodes = 0;
  /** Open collections that have been written before, and below. */
  private repeats = 0;
  private outerStart = 0;
  private repeatNodes = 0;
  private repeatBytes = 0;
  /** What UTF-8 takes beyond the length of the repeated strings. */
  private wideBytes = 0;
  /** String keys as they are written, in the style of this document. */
  private readonly keys = new Map<string, string>();

  constructor(options: WriteOptions, tracked: boolean) {
    this.options = options;
    this.seen = tracked ? new Map() : undefined;
    this.maxDepth = tracked
      ? options.limits.maxDepth
      : Math.min(options.limits.maxDepth, UNTRACKED_DEPTH);
  }

  write(root: unknown): string {
    const value = prepare(root, "");
    if (isOmitted(value)) throw new TypeError(`${typeof value} cannot be written as YAML`);
    if (this.options.flow) {
      this.flowNode(value);
      this.flowLoop();
      this.out += "\n";
    } else {
      this.blockNode(value, false, 0, this.options.indent, -1);
      this.blockLoop();
    }
    // What the last collection wrote has not been counted yet.
    this.charge(0);
    return this.out;
  }

  // Entering and leaving collections.

  private enter(source: object, mapping: boolean, column: number, compact: boolean): Frame {
    if (this.depth >= this.maxDepth) {
      if (this.seen === undefined) throw restart;
      throw yamlError("limit", "the value is nested deeper than maxDepth");
    }
    const seen = this.seen;
    let repeatStart = -1;
    if (seen !== undefined) {
      const open = seen.get(source);
      if (open === true) throw new TypeError(`the value contains a cycle at ${this.path()}`);
      if (open === false) {
        repeatStart = this.out.length;
        if (this.repeats++ === 0) {
          this.outerStart = repeatStart;
          this.repeatNodes++;
        }
      }
      seen.set(source, true);
    }

    let frame = this.stack[this.depth];
    if (frame === undefined) {
      frame = {
        source,
        mapping,
        keys: undefined,
        values: undefined,
        length: 0,
        index: 0,
        key: undefined,
        value: undefined,
        more: false,
        count: 0,
        column,
        compact,
        at: undefined,
        pending: undefined,
        hasPending: false,
        repeatStart,
        written: undefined,
      };
      this.stack.push(frame);
    }
    this.depth++;
    frame.source = source;
    frame.mapping = mapping;
    frame.column = column;
    frame.compact = compact;
    frame.index = 0;
    frame.count = 0;
    frame.hasPending = false;
    frame.repeatStart = repeatStart;
    frame.written = undefined;

    if (Array.isArray(source)) {
      frame.keys = undefined;
      frame.values = source;
    } else if (!mapping) {
      frame.keys = undefined;
      frame.values = Array.from(source as Set<unknown>);
    } else if (tagOf(source) === "[object Map]") {
      const entries = Array.from(source as Map<unknown, unknown>);
      if (this.options.sortKeys) entries.sort((a, b) => compareKeys(a[0], b[0]));
      frame.keys = entries.map((entry) => entry[0]);
      frame.values = entries.map((entry) => entry[1]);
      if (frame.keys.some((key) => typeof key !== "string")) frame.written = new Set();
    } else {
      const keys = Object.keys(source);
      if (this.options.sortKeys) keys.sort();
      frame.keys = keys;
      frame.values = undefined;
    }
    frame.length = (frame.keys ?? (frame.values as readonly unknown[])).length;
    this.charge(frame.length);
    this.advance(frame);
    return frame;
  }

  /** Finds and prepares the next entry that is written. */
  private advance(frame: Frame): void {
    const { keys, values } = frame;
    while (frame.index < frame.length) {
      const index = frame.index++;
      if (keys === undefined) {
        const value = prepare((values as readonly unknown[])[index], index);
        frame.value = isOmitted(value) ? null : value;
      } else {
        let key = keys[index];
        let value: unknown;
        if (values === undefined) {
          value = prepare((frame.source as Record<string, unknown>)[key as string], key);
        } else {
          value = prepare(values[index], key);
          key = prepare(key, "");
          if (isOmitted(key)) continue;
        }
        if (isOmitted(value)) continue;
        frame.key = key;
        frame.value = value;
      }
      frame.more = true;
      return;
    }
    frame.more = false;
    frame.value = undefined;
    frame.key = undefined;
  }

  private leave(frame: Frame): void {
    this.depth--;
    const seen = this.seen;
    if (seen === undefined) return;
    seen.set(frame.source, false);
    if (frame.repeatStart >= 0 && --this.repeats === 0) {
      this.repeatBytes += this.out.length - this.outerStart;
    }
  }

  /** Counts nodes, and holds what repeated objects write to the alias budgets. */
  private charge(nodes: number): void {
    this.nodes += nodes;
    const { aliasNodes, aliasBytes } = this.options.limits;
    if (this.seen === undefined) {
      // One UTF-16 unit is at most three bytes of UTF-8.
      if (this.nodes > aliasNodes.floor || this.out.length * 3 > aliasBytes.floor) throw restart;
      return;
    }
    let bytes = this.repeatBytes + this.wideBytes;
    if (this.repeats > 0) {
      this.repeatNodes += nodes;
      bytes += this.out.length - this.outerStart;
    }
    const own = Math.max(0, this.out.length + this.wideBytes - bytes);
    if (this.repeatNodes > Math.max(aliasNodes.floor, aliasNodes.factor * own)) {
      const message = "shared objects repeat more nodes than maxAliasNodes";
      throw yamlError("limit", `${message}; a higher value raises it`);
    }
    if (bytes > Math.max(aliasBytes.floor, aliasBytes.factor * own)) {
      const message = "shared objects repeat more bytes than maxAliasBytes";
      throw yamlError("limit", `${message}; a higher value raises it`);
    }
  }

  private path(): string {
    let path = "the root";
    for (let i = 0; i < this.depth; i++) {
      const frame = this.stack[i] as Frame;
      const at = frame.at;
      const step =
        typeof at === "string" && /^[A-Za-z_$][\w$]*$/.test(at)
          ? `.${at}`
          : `[${typeof at === "string" ? JSON.stringify(at) : typeof at === "object" ? "key" : String(at)}]`;
      path = i === 0 ? step.replace(/^\./, "") : path + step;
    }
    return path;
  }

  // Scalars.

  /** A value that is not a collection, on one line. */
  private scalar(value: unknown, flow: boolean): string {
    let text: string;
    switch (typeof value) {
      case "string":
        text = inlineString(value, flow);
        if (this.repeats > 0) this.wideBytes += utf8Length(text) - text.length;
        return text;
      case "number":
        return numberText(value);
      case "boolean":
        return value ? "true" : "false";
      case "bigint":
        return String(value);
      default:
        if (value === null) return "null";
        return this.binary(value as Uint8Array);
    }
  }

  private binary(bytes: Uint8Array): string {
    const text = bytes.length === 0 ? "!!binary ''" : `!!binary ${base64(bytes)}`;
    // Bytes are the one leaf that is an object, so sharing them is charged too.
    const seen = this.seen;
    if (seen !== undefined && this.repeats === 0) {
      if (seen.has(bytes)) this.repeatBytes += text.length;
      else seen.set(bytes, false);
    }
    this.charge(0);
    return text;
  }

  /**
   * A tagged value met again repeats what was written from `from` on: its tag,
   * and its text if it is a scalar. A collection is counted by itself.
   */
  private again(tagged: object, written: string | number): void {
    const seen = this.seen;
    if (seen !== undefined && !seen.has(tagged)) {
      seen.set(tagged, false);
      return;
    }
    // Inside a repeated collection it is part of what that collection wrote.
    if (seen !== undefined && this.repeats === 0) {
      this.repeatBytes += typeof written === "string" ? written.length : this.out.length - written;
    }
    // Without a table of what was seen, this gives up on a large output early.
    this.charge(0);
  }

  /** The content of a tagged value. */
  private content(tagged: Tagged): unknown {
    const value = prepare(tagged.value, "");
    if (value instanceof Tagged || (typeof value === "object" && value && isBytes(value))) {
      throw new TypeError("a node cannot have two tags");
    }
    return isOmitted(value) ? null : value;
  }

  /** The text of a key that fits on one line, or `undefined` for a collection. */
  private keyText(frame: Frame, key: unknown, flow: boolean): string | undefined {
    let text: string;
    if (typeof key === "string") {
      let cached = this.keys.get(key);
      if (cached === undefined) {
        cached = inlineString(key, flow);
        if (key.length <= CACHED_LENGTH && this.keys.size < CACHED_KEYS) {
          this.keys.set(key, cached);
        }
      }
      text = cached;
      if (this.repeats > 0) this.wideBytes += utf8Length(text) - text.length;
    } else {
      const kind = kindOf(key);
      if (kind === "scalar") {
        text = this.scalar(key, flow);
      } else if (kind === "tagged") {
        const tagged = key as Tagged;
        const content = this.content(tagged);
        if (kindOf(content) !== "scalar") return undefined;
        text = `${tagText(tagged.tag)} ${this.scalar(content, flow)}`;
        this.again(tagged, text);
      } else {
        return undefined;
      }
    }
    const written = frame.written;
    if (written !== undefined) {
      if (written.has(text)) {
        throw new TypeError(`two keys of the mapping at ${this.path()} are written the same`);
      }
      written.add(text);
    }
    return text;
  }

  // Block style.

  /**
   * Writes a node, or opens it if it is a collection with entries. The output
   * ends in `key:` when `afterKey`, and otherwise where the node can start:
   * the start of the document, or after `- `, `? ` or `: `.
   *
   * `column` is where the entries of a nested collection go, `content` the
   * indentation of a block scalar, and `parent` the column of the collection
   * that holds the node.
   */
  private blockNode(
    value: unknown,
    afterKey: boolean,
    column: number,
    content: number,
    parent: number,
  ): void {
    if (typeof value === "string") {
      const text = blockString(value, pad(content), parent);
      if (this.repeats > 0) this.wideBytes += utf8Length(text) - text.length;
      this.out += afterKey ? ` ${text}` : text;
      return;
    }
    const kind = kindOf(value);
    if (kind === "scalar") {
      const text = this.scalar(value, false);
      this.out += afterKey ? ` ${text}\n` : `${text}\n`;
    } else if (kind === "tagged") {
      const tag = tagText((value as Tagged).tag);
      const inner = this.content(value as Tagged);
      const from = this.out.length;
      this.out += afterKey ? ` ${tag}` : tag;
      const innerKind = kindOf(inner);
      if (innerKind === "scalar") {
        this.blockNode(inner, true, column, content, parent);
        this.again(value as Tagged, from);
      } else {
        this.again(value as Tagged, from);
        this.blockCollection(inner as object, innerKind === "mapping", true, column, false);
      }
    } else {
      this.blockCollection(value as object, kind === "mapping", afterKey, column, !afterKey);
    }
  }

  /** `spaced` says that the output needs a space before `[]` or `{}`. */
  private blockCollection(
    source: object,
    mapping: boolean,
    spaced: boolean,
    column: number,
    compact: boolean,
  ): void {
    const frame = this.enter(source, mapping, column, compact);
    if (!frame.more) {
      const empty = mapping ? "{}\n" : "[]\n";
      this.out += spaced ? ` ${empty}` : empty;
      this.leave(frame);
    } else if (!compact) {
      this.out += "\n";
    }
  }

  private blockLoop(): void {
    const step = this.options.indent;
    while (this.depth > 0) {
      const frame = this.stack[this.depth - 1] as Frame;
      const column = frame.column;
      if (frame.hasPending) {
        frame.hasPending = false;
        this.out += `${pad(column)}: `;
        this.blockNode(frame.pending, false, column + 2, column + step, column);
        continue;
      }
      if (!frame.more) {
        this.leave(frame);
        continue;
      }
      const value = frame.value;
      const key = frame.key;
      const first = frame.count++ === 0;
      frame.at = frame.keys === undefined ? frame.index - 1 : key;
      this.advance(frame);
      if (!(first && frame.compact)) this.out += pad(column);

      if (!frame.mapping) {
        this.out += "- ";
        this.blockNode(value, false, column + 2, column + step, column);
        continue;
      }
      const text = this.keyText(frame, key, false);
      if (text !== undefined && text.length <= MAX_KEY) {
        this.out += `${text}:`;
        this.blockNode(value, true, column + step, column + step, column);
        continue;
      }
      // The explicit form: `? key` and `: value` on lines of their own.
      this.out += "? ";
      frame.pending = value;
      frame.hasPending = true;
      if (text !== undefined) this.out += `${text}\n`;
      else this.blockNode(key, false, column + 2, column + step, column);
    }
  }

  // Flow style: everything on one line.

  private flowNode(value: unknown): void {
    let kind = kindOf(value);
    let node = value;
    const from = this.out.length;
    let tagged: object | undefined;
    if (kind === "tagged") {
      tagged = value as object;
      this.out += `${tagText((value as Tagged).tag)} `;
      node = this.content(value as Tagged);
      kind = kindOf(node);
    }
    if (kind === "scalar") {
      this.out += this.scalar(node, this.depth > 0);
      if (tagged !== undefined) this.again(tagged, from);
      return;
    }
    if (tagged !== undefined) this.again(tagged, from);
    const mapping = kind === "mapping";
    this.out += mapping ? "{" : "[";
    this.enter(node as object, mapping, 0, false);
  }

  private flowLoop(): void {
    while (this.depth > 0) {
      const frame = this.stack[this.depth - 1] as Frame;
      if (frame.hasPending) {
        frame.hasPending = false;
        this.out += ": ";
        this.flowNode(frame.pending);
        continue;
      }
      if (!frame.more) {
        this.out += frame.mapping ? "}" : "]";
        this.leave(frame);
        continue;
      }
      const value = frame.value;
      const key = frame.key;
      if (frame.count++ > 0) this.out += ", ";
      frame.at = frame.keys === undefined ? frame.index - 1 : key;
      this.advance(frame);

      if (!frame.mapping) {
        this.flowNode(value);
        continue;
      }
      const text = this.keyText(frame, key, true);
      if (text !== undefined && text.length <= MAX_KEY) {
        this.out += `${text}: `;
        this.flowNode(value);
        continue;
      }
      this.out += "? ";
      frame.pending = value;
      frame.hasPending = true;
      if (text !== undefined) this.out += text;
      else this.flowNode(key);
    }
  }
}

/** `value` as one YAML document, ending with a line break. */
export function dump(value: unknown, options: WriteOptions): string {
  try {
    return new Writer(options, false).write(value);
  } catch (error) {
    if (error !== restart) throw error;
    return new Writer(options, true).write(value);
  }
}
