// What is written in place of a caller's value, by the rules of
// `JSON.stringify` for what has no value, and the value as a tree of items for
// whatever writes it into an existing document. The walk keeps its own stack,
// so a value may be nested to any depth.
import { yamlError } from "../errors.ts";
import type { ResolvedLimits } from "../limits.ts";
import { Tagged } from "../tagged.ts";
import { tagCost, textCost } from "./cost.ts";
import { numberText } from "./scalar-writer.ts";

const objectPrototype: unknown = Object.prototype;

export function tagOf(value: unknown): string {
  return Object.prototype.toString.call(value);
}

/** Not `instanceof`, which is false for bytes made in another realm. */
export function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && tagOf(value) === "[object Uint8Array]";
}

export function isOmitted(value: unknown): boolean {
  const type = typeof value;
  return type === "undefined" || type === "function" || type === "symbol";
}

/** What is written in place of `value`: `toJSON` and boxed primitives. */
export function prepare(value: unknown, key: unknown): unknown {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return value;
  const proto: unknown = Object.getPrototypeOf(value);
  const ordinary = proto === objectPrototype || Array.isArray(value);
  // Before `toJSON`, which a `Buffer` has and which would lose its bytes.
  if (!ordinary && (value instanceof Tagged || isBytes(value))) return value;
  let out: unknown = value;
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") {
    const name = typeof key === "string" || typeof key === "number" ? String(key) : "";
    out = toJSON.call(value, name);
  } else if (ordinary) {
    return value;
  }
  if (typeof out !== "object" || out === null) return out;
  switch (tagOf(out)) {
    case "[object Number]":
    case "[object String]":
    case "[object Boolean]":
    case "[object BigInt]":
      return (out as { valueOf(): unknown }).valueOf();
    default:
      return out;
  }
}

export function base64(bytes: Uint8Array): string {
  const builtIn = (Uint8Array.prototype as { toBase64?: (this: Uint8Array) => string }).toBase64;
  if (builtIn) return builtIn.call(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  }
  return btoa(binary);
}

export const BINARY = "tag:yaml.org,2002:binary";

export const SCALAR_ITEM = 0;
export const SEQUENCE_ITEM = 1;
export const MAPPING_ITEM = 2;

/** A value as YAML sees it. */
export interface Item {
  readonly kind: typeof SCALAR_ITEM | typeof SEQUENCE_ITEM | typeof MAPPING_ITEM;
  tag: string | null;
  /** A scalar's string, or the plain text of a null, boolean or number. */
  text: string;
  /** The scalar is not a string: `text` is written as it is. */
  plain: boolean;
  /** The caller gave a `bigint`: an integer, where a number may be either. */
  bigint: boolean;
  /**
   * A string that may be written plain though YAML 1.1 misreads it: it was
   * plain where it is copied or moved from.
   */
  asWritten: boolean;
  /** A sequence's items; a mapping's keys and values in turn. */
  items: Item[];
  /** The text to write in place of this item, on one line, without its tag. */
  raw: string | undefined;
  /** The tag as the value that is copied or moved had it written. */
  rawTag: string | undefined;
  /** The lines of a value that is carried with a layout of its own. */
  kept: Kept | undefined;
  /** Comments of the value have no other form to go in. */
  lost: boolean;
}

/**
 * A value as it was written, as lines that hold the indentation they had. The
 * first line of a flow collection or a scalar starts at its content.
 */
export interface Kept {
  readonly lines: readonly string[];
  /** A block collection, whose lines take the place of its entries. */
  readonly block: boolean;
  /** The column of its entries, or of the collection around any other value. */
  readonly column: number;
  /** The tag of a block collection as written, or nothing. */
  readonly tag: string;
  /** How many of the lines are comments before the first entry, and after the last. */
  readonly lead: number;
  readonly tail: number;
  readonly commented: boolean;
  /** The block scalar that is the last node of the value, if one is. */
  readonly scalar:
    | {
        /** The indentation of its content past `column`. */
        readonly indent: number;
        /** The line breaks its value ends with. */
        readonly breaks: number;
        /** The line that holds its header. */
        readonly header: number;
      }
    | undefined;
}

const none: Item[] = [];

export function scalarItem(text: string, plain: boolean, tag: string | null = null): Item {
  return {
    kind: SCALAR_ITEM,
    tag,
    text,
    plain,
    bigint: false,
    asWritten: false,
    items: none,
    raw: undefined,
    rawTag: undefined,
    kept: undefined,
    lost: false,
  };
}

export function collectionItem(mapping: boolean, tag: string | null = null): Item {
  return {
    kind: mapping ? MAPPING_ITEM : SEQUENCE_ITEM,
    tag,
    text: "",
    plain: false,
    bigint: false,
    asWritten: false,
    items: [],
    raw: undefined,
    rawTag: undefined,
    kept: undefined,
    lost: false,
  };
}

export function checkText(text: string): string {
  if (!(text as unknown as { isWellFormed(): boolean }).isWellFormed()) {
    throw yamlError("encoding", "the string holds a lone surrogate, which is not a character");
  }
  return text;
}

/** A collection being walked. */
interface Open {
  readonly source: object;
  readonly item: Item;
  /** A mapping's keys, or `undefined` for a sequence. */
  readonly keys: readonly unknown[] | undefined;
  /** A sequence's items, or the values that go with the keys of a `Map`. */
  readonly values: readonly unknown[] | undefined;
  index: number;
  /** The value that follows the key just walked. */
  value: unknown;
  hasValue: boolean;
  /** The collection is inside an object walked before. */
  readonly repeated: boolean;
  /** The scalar keys so far, to refuse one that is written twice. */
  seen: Set<string> | undefined;
}

class Walk {
  private readonly open: Open[] = [];
  /** The collections being walked, to tell a cycle from a repeat. */
  private readonly within = new Set<object>();
  private readonly seen = new Set<object>();
  private repeatedNodes = 0;
  private repeatedBytes = 0;
  private repeated = false;
  private readonly limits: ResolvedLimits;
  private readonly maxDepth: number;

  constructor(limits: ResolvedLimits, maxDepth: number) {
    this.limits = limits;
    this.maxDepth = maxDepth;
  }

  private string(text: string): string {
    checkText(text);
    if (this.repeated) this.charge(0, textCost(text));
    return text;
  }

  /** Holds what repeated objects write to the alias budgets. */
  private charge(nodes: number, bytes: number): void {
    this.repeatedNodes += nodes;
    this.repeatedBytes += bytes;
    const { aliasNodes, aliasBytes } = this.limits;
    if (this.repeatedNodes > aliasNodes.floor) {
      const message = "repeated objects write more nodes than maxAliasNodes";
      throw yamlError("limit", `${message}; a higher value raises it`);
    }
    if (this.repeatedBytes > aliasBytes.floor) {
      const message = "repeated objects write more bytes than maxAliasBytes";
      throw yamlError("limit", `${message}; a higher value raises it`);
    }
  }

  private integer(text: string): Item {
    const digits = text.startsWith("-") ? text.length - 1 : text.length;
    if (digits > this.limits.maxNumberDigits) {
      throw yamlError("limit", "the integer has more digits than maxNumberDigits");
    }
    return scalarItem(this.string(text), true);
  }

  /**
   * The item of a prepared value, leaving a collection open for its entries. A
   * tagged value or bytes met again are charged as a repeated collection is.
   */
  private node(value: unknown): Item {
    if (!(value instanceof Tagged || isBytes(value))) return this.build(value);
    const outer = this.repeated;
    this.repeated = outer || this.seen.has(value);
    this.seen.add(value);
    const item = this.build(value);
    this.repeated = outer;
    return item;
  }

  private build(value: unknown): Item {
    if (this.repeated) this.charge(1, 0);
    switch (typeof value) {
      case "string":
        return scalarItem(this.string(value), false);
      case "number":
        if (Number.isSafeInteger(value) && !Object.is(value, -0))
          return this.integer(String(value));
        return scalarItem(numberText(value), true);
      case "boolean":
        return scalarItem(value ? "true" : "false", true);
      case "bigint": {
        const item = this.integer(String(value));
        item.bigint = true;
        return item;
      }
    }
    if (value === null) return scalarItem("null", true);
    if (value instanceof Tagged) {
      const { tag } = value;
      if (typeof tag !== "string" || tag === "" || tag === "!") {
        throw new TypeError(`"${String(tag)}" is not a tag that can be written`);
      }
      checkText(tag);
      if (this.repeated) this.charge(0, tagCost(tag));
      const content = prepare(value.value, "");
      if (content instanceof Tagged || isBytes(content)) {
        throw new TypeError("a node cannot have two tags");
      }
      const item = this.node(isOmitted(content) ? null : content);
      item.tag = tag;
      return item;
    }
    if (isBytes(value)) return scalarItem(this.string(base64(value)), false, BINARY);
    return this.collection(value as object);
  }

  private collection(source: object): Item {
    if (this.within.has(source)) throw new TypeError("the value contains a cycle");
    if (this.open.length >= this.maxDepth) {
      throw yamlError("limit", "collections are nested deeper than maxDepth");
    }
    const repeated = this.repeated || this.seen.has(source);
    this.seen.add(source);
    this.within.add(source);
    let keys: readonly unknown[] | undefined;
    let values: readonly unknown[] | undefined;
    if (Array.isArray(source)) {
      values = source;
    } else if (tagOf(source) === "[object Set]") {
      values = Array.from(source as Set<unknown>);
    } else if (tagOf(source) === "[object Map]") {
      const entries = Array.from(source as Map<unknown, unknown>);
      keys = entries.map((entry) => entry[0]);
      values = entries.map((entry) => entry[1]);
    } else {
      keys = Object.keys(source);
    }
    const item = collectionItem(keys !== undefined);
    this.open.push({
      source,
      item,
      keys,
      values,
      index: 0,
      value: undefined,
      hasValue: false,
      repeated,
      seen: undefined,
    });
    return item;
  }

  /** Walks the next node of an open collection, or closes it. */
  private step(frame: Open): void {
    const { keys, values, item } = frame;
    this.repeated = frame.repeated;
    if (frame.hasValue) {
      frame.hasValue = false;
      item.items.push(this.node(frame.value));
      return;
    }
    if (keys === undefined) {
      const list = values as readonly unknown[];
      if (frame.index < list.length) {
        const index = frame.index++;
        const next = prepare(list[index], index);
        item.items.push(this.node(isOmitted(next) ? null : next));
        return;
      }
    } else {
      while (frame.index < keys.length) {
        const index = frame.index++;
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
        frame.value = value;
        frame.hasValue = true;
        const written = this.node(key);
        // Only the keys of a `Map` can be two and be written as one.
        if (values !== undefined && written.kind === SCALAR_ITEM) {
          const identity = `${written.plain ? "p" : "s"}${written.tag ?? ""}\0${written.text}`;
          frame.seen ??= new Set();
          if (frame.seen.has(identity)) {
            throw yamlError("patch-invalid", "two keys of a mapping are the same YAML value");
          }
          frame.seen.add(identity);
        }
        item.items.push(written);
        return;
      }
    }
    this.within.delete(frame.source);
    this.open.pop();
  }

  walk(value: unknown): Item {
    const item = this.node(value);
    for (;;) {
      const frame = this.open.at(-1);
      if (frame === undefined) return item;
      this.step(frame);
    }
  }
}

/** `value` as an item. `maxDepth` bounds how deeply it may nest. */
export function toItem(value: unknown, limits: ResolvedLimits, maxDepth: number): Item {
  const prepared = prepare(value, "");
  if (isOmitted(prepared)) throw new TypeError(`${typeof prepared} cannot be written as YAML`);
  return new Walk(limits, maxDepth).walk(prepared);
}
