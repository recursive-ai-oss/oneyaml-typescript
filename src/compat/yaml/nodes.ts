// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// The node classes of the `yaml` package: what a document is made of, and what
// its callers read and change.
import { collectionFromPath } from "./create.ts";
import type { Document } from "./document.ts";
import { run } from "./run.ts";
import type { Schema } from "./schema.ts";
import { nodeToJS, type ToJSContext, toJSTask } from "./to-js.ts";
import type { ToJSOptions } from "./types.ts";

export const NODE_TYPE: unique symbol = Symbol("yaml node type");
export const DOC: unique symbol = Symbol("document");
export const PAIR: unique symbol = Symbol("pair");
export const SCALAR: unique symbol = Symbol("scalar");
export const MAP: unique symbol = Symbol("map");
export const SEQ: unique symbol = Symbol("seq");
export const ALIAS: unique symbol = Symbol("alias");

/** `[start, value-end, node-end]` offsets into the source. */
export type Range = [number, number, number];

export type ScalarType =
  "BLOCK_FOLDED" | "BLOCK_LITERAL" | "PLAIN" | "QUOTE_DOUBLE" | "QUOTE_SINGLE";

export declare namespace NodeBase {
  export type Type = ScalarType;
}

export abstract class NodeBase {
  /** A comment on or immediately after this node. */
  declare comment?: string | null;
  /** A comment before this node. */
  declare commentBefore?: string | null;
  /** Set for parsed nodes. */
  declare range?: Range | null;
  /** A blank line before this node and its comment. */
  declare spaceBefore?: boolean;
  /** A fully qualified tag, if required. */
  declare tag?: string;
  declare readonly [NODE_TYPE]: symbol;

  constructor(type: symbol) {
    Object.defineProperty(this, NODE_TYPE, { value: type });
  }

  clone(): this {
    const copy = Object.create(
      Object.getPrototypeOf(this),
      Object.getOwnPropertyDescriptors(this),
    ) as this;
    if (this.range) copy.range = this.range.slice() as Range;
    return copy;
  }

  /** The node as plain JavaScript; aliases need the document. */
  toJS(doc: Document<any, boolean>, options: ToJSOptions = {}): any {
    if (!isDocument(doc)) throw new TypeError("A document argument is required");
    return nodeToJS(this, doc, options);
  }
}

export class Scalar<T = unknown> extends NodeBase {
  static readonly BLOCK_FOLDED = "BLOCK_FOLDED";
  static readonly BLOCK_LITERAL = "BLOCK_LITERAL";
  static readonly PLAIN = "PLAIN";
  static readonly QUOTE_DOUBLE = "QUOTE_DOUBLE";
  static readonly QUOTE_SINGLE = "QUOTE_SINGLE";

  value: T;
  declare anchor?: string;
  declare format?: string;
  declare minFractionDigits?: number;
  declare source?: string;
  declare type?: ScalarType;

  constructor(value?: T) {
    super(SCALAR);
    this.value = value as T;
  }

  toJSON(arg?: unknown, context?: ToJSContext): any {
    if (context?.keep) return this.value;
    return run(toJSTask(this.value, arg, context));
  }

  override toString(): string {
    return String(this.value);
  }
}

export declare namespace Scalar {
  export interface Parsed extends Scalar {
    range: Range;
    source: string;
  }
  export type BLOCK_FOLDED = "BLOCK_FOLDED";
  export type BLOCK_LITERAL = "BLOCK_LITERAL";
  export type PLAIN = "PLAIN";
  export type QUOTE_DOUBLE = "QUOTE_DOUBLE";
  export type QUOTE_SINGLE = "QUOTE_SINGLE";
  export type Type = ScalarType;
}

export class Pair<K = unknown, V = unknown> {
  key: K;
  value: V | null;
  declare readonly [NODE_TYPE]: symbol;

  constructor(key: K, value: V | null = null) {
    Object.defineProperty(this, NODE_TYPE, { value: PAIR });
    this.key = key;
    this.value = value;
  }

  clone(schema?: Schema): Pair<K, V> {
    const copy = (node: any): any => (isNode(node) ? cloneNode(node, schema) : node);
    // Not by name, which the bundler would then have to change.
    const Own = this.constructor as new (key: any, value: any) => Pair<K, V>;
    return new Own(copy(this.key), copy(this.value));
  }

  toJSON(_?: unknown, context?: ToJSContext): any {
    return nodeToJS(this, context?.doc, { mapAsMap: context?.mapAsMap === true }, context);
  }

  toString(): string {
    return JSON.stringify(this);
  }
}

export function cloneNode(node: any, schema?: Schema): any {
  return isCollection(node) ? (node as Collection).clone(schema) : node.clone();
}

export class Alias extends NodeBase {
  source: string;
  declare anchor?: undefined;

  constructor(source: string) {
    super(ALIAS);
    this.source = source;
    Object.defineProperty(this, "tag", {
      set() {
        throw new Error("Alias nodes cannot have tags");
      },
    });
  }

  /** The node with this alias's anchor that comes last before it. */
  resolve(doc: Document<any, boolean>): Scalar | YAMLMap | YAMLSeq | undefined {
    let found: any;
    for (const node of anchored(doc.contents)) {
      if (node === this) break;
      if ((node as Scalar).anchor === this.source) found = node;
    }
    return found;
  }

  toJSON(_?: unknown, context?: ToJSContext): any {
    if (!context) return { source: this.source };
    return run(toJSTask(this, "", context));
  }

  override toString(): string {
    return `*${this.source}`;
  }
}

export declare namespace Alias {
  export interface Parsed extends Alias {
    range: Range;
  }
}

/** Every alias and anchored node under `root`, in document order. */
export function anchored(root: unknown): NodeBase[] {
  const found: NodeBase[] = [];
  const stack: unknown[] = [root];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const node = stack.pop() as any;
    if (isPair(node)) {
      stack.push(node.value, node.key);
    } else if (isNode(node)) {
      if (isAlias(node) || (node as Scalar).anchor) found.push(node);
      if (isCollection(node) && !seen.has(node)) {
        seen.add(node);
        const items = (node as YAMLSeq).items;
        for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
      }
    }
  }
  return found;
}

export function isEmptyPath(path: unknown): boolean {
  if (path == null) return true;
  return typeof path === "object" && !!(path as Iterable<unknown>)[Symbol.iterator]().next().done;
}

export abstract class Collection extends NodeBase {
  declare items: any[];
  declare schema: Schema | undefined;
  declare anchor?: string;
  declare flow?: boolean;

  constructor(type: symbol, schema?: Schema) {
    super(type);
    Object.defineProperty(this, "schema", {
      value: schema,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  }

  /** A deep copy, of this collection and every node in it. */
  override clone(schema?: Schema): this {
    const shallow = (node: any): any => {
      const copy = Object.create(
        Object.getPrototypeOf(node),
        Object.getOwnPropertyDescriptors(node),
      );
      if (schema) copy.schema = schema;
      copy.items = node.items.slice();
      if (node.range) copy.range = node.range.slice();
      return copy;
    };
    const root = shallow(this);
    const stack = [root];
    const child = (node: any): any => {
      if (isPair(node)) return new Pair(child(node.key), child(node.value));
      if (isCollection(node)) {
        const copy = shallow(node);
        stack.push(copy);
        return copy;
      }
      return isNode(node) ? node.clone() : node;
    };
    while (stack.length > 0) {
      const next = stack.pop();
      next.items = next.items.map(child);
    }
    return root;
  }

  abstract add(value: unknown): void;
  abstract delete(key: unknown): boolean;
  abstract get(key: unknown, keepScalar?: boolean): unknown;
  abstract has(key: unknown): boolean;
  abstract set(key: unknown, value: unknown): void;

  /** Follows all of `path` but its last step, or says where that stopped. */
  private walk(
    path: unknown[],
    missing: (node: Collection, at: number) => void,
  ): Collection | null {
    let node: Collection = this;
    for (let i = 0; i < path.length - 1; i++) {
      const next = node.get(path[i], true);
      if (!isCollection(next)) {
        missing(node, i);
        return null;
      }
      node = next as Collection;
    }
    return node;
  }

  addIn(path: Iterable<unknown>, value: unknown): void {
    if (isEmptyPath(path)) {
      this.add(value);
      return;
    }
    const steps = Array.from(path);
    let node: Collection = this;
    for (let i = 0; i < steps.length; i++) {
      const key = steps[i];
      const next = node.get(key, true);
      if (isCollection(next)) {
        node = next as Collection;
        continue;
      }
      const rest = steps.slice(i + 1);
      if (next === undefined && node.schema) {
        node.set(key, collectionFromPath(node.schema, rest, value));
        return;
      }
      throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
    node.add(value);
  }

  deleteIn(path: Iterable<unknown>): boolean {
    const steps = Array.from(path);
    const node = this.walk(steps, (_, i) => {
      throw new Error(
        `Expected YAML collection at ${steps[i]}. Remaining path: ${steps.slice(i + 1)}`,
      );
    });
    return (node as Collection).delete(steps[steps.length - 1]);
  }

  getIn(path: Iterable<unknown>, keepScalar?: boolean): unknown {
    const steps = Array.from(path);
    const node = this.walk(steps, () => {});
    if (!node) return undefined;
    const found = node.get(steps[steps.length - 1], true);
    return !keepScalar && isScalar(found) ? found.value : found;
  }

  hasIn(path: Iterable<unknown>): boolean {
    const steps = Array.from(path);
    const node = this.walk(steps, () => {});
    return node ? node.has(steps[steps.length - 1]) : false;
  }

  setIn(path: Iterable<unknown>, value: unknown): void {
    const steps = Array.from(path);
    let node: Collection = this;
    for (let i = 0; i < steps.length - 1; i++) {
      const key = steps[i];
      const next = node.get(key, true);
      if (isCollection(next)) {
        node = next as Collection;
        continue;
      }
      const rest = steps.slice(i + 1);
      if (next === undefined && node.schema) {
        node.set(key, collectionFromPath(node.schema, rest, value));
        return;
      }
      throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
    node.set(steps[steps.length - 1], value);
  }

  toJSON(_?: unknown, context?: ToJSContext): any {
    return run(toJSTask(this, "", context));
  }

  override toString(): string {
    return JSON.stringify(this);
  }
}

export function findPair<K, V>(items: Pair<K, V>[], key: unknown): Pair<K, V> | undefined {
  const plain: unknown = isScalar(key) ? key.value : key;
  for (const item of items) {
    if (!isPair(item)) continue;
    const own: unknown = item.key;
    if (own === key || own === plain) return item as Pair<K, V>;
    if (isScalar(own) && own.value === plain) return item as Pair<K, V>;
  }
  return undefined;
}

const isScalarValue = (value: unknown): boolean =>
  !value || (typeof value !== "function" && typeof value !== "object");

export class YAMLMap<K = unknown, V = unknown> extends Collection {
  static get tagName(): "tag:yaml.org,2002:map" {
    return "tag:yaml.org,2002:map";
  }

  declare items: Pair<K, V>[];

  constructor(schema?: Schema) {
    super(MAP, schema);
    this.items = [];
  }

  add(pair: Pair<K, V> | { key: K; value: V }, overwrite?: boolean): void {
    let next: Pair<K, V>;
    const value = pair as any;
    if (isPair(value)) next = value as Pair<K, V>;
    else if (!value || typeof value !== "object" || !("key" in value)) {
      next = new Pair(value as K, value?.value);
    } else next = new Pair(value.key, value.value);

    const previous = findPair(this.items, next.key);
    const sort = this.schema?.sortMapEntries;
    if (previous) {
      if (!overwrite) throw new Error(`Key ${next.key} already set`);
      // The old node stays, with its comments, anchor and style.
      const old = previous.value as unknown;
      if (isScalar(old) && isScalarValue(next.value)) old.value = next.value;
      else previous.value = next.value;
    } else if (sort) {
      const at = this.items.findIndex((item) => sort(next, item) < 0);
      if (at === -1) this.items.push(next);
      else this.items.splice(at, 0, next);
    } else {
      this.items.push(next);
    }
  }

  delete(key: unknown): boolean {
    const pair = findPair(this.items, key);
    if (!pair) return false;
    this.items.splice(this.items.indexOf(pair), 1);
    return true;
  }

  get(key: unknown, keepScalar: true): Scalar<V> | undefined;
  get(key: unknown, keepScalar?: false): V | undefined;
  get(key: unknown, keepScalar?: boolean): V | Scalar<V> | undefined;
  get(key: unknown, keepScalar?: boolean): any {
    const node = findPair(this.items, key)?.value as unknown;
    return (!keepScalar && isScalar(node) ? node.value : node) ?? undefined;
  }

  has(key: unknown): boolean {
    return !!findPair(this.items, key);
  }

  set(key: K, value: V): void {
    this.add(new Pair(key, value), true);
  }
}

export declare namespace YAMLMap {
  export interface Parsed<K = unknown, V = unknown> extends YAMLMap<K, V> {
    range: Range;
  }
}

/** A key as a sequence index, or `null` if it cannot be one. */
function itemIndex(key: unknown): number | null {
  let index: unknown = isScalar(key) ? key.value : key;
  if (index && typeof index === "string") index = Number(index);
  return typeof index === "number" && Number.isInteger(index) && index >= 0 ? index : null;
}

export class YAMLSeq<T = unknown> extends Collection {
  static get tagName(): "tag:yaml.org,2002:seq" {
    return "tag:yaml.org,2002:seq";
  }

  declare items: T[];

  constructor(schema?: Schema) {
    super(SEQ, schema);
    this.items = [];
  }

  add(value: T): void {
    this.items.push(value);
  }

  delete(key: unknown): boolean {
    const index = itemIndex(key);
    if (index === null) return false;
    return this.items.splice(index, 1).length > 0;
  }

  get(key: unknown, keepScalar: true): Scalar<T> | undefined;
  get(key: unknown, keepScalar?: false): T | undefined;
  get(key: unknown, keepScalar?: boolean): T | Scalar<T> | undefined;
  get(key: unknown, keepScalar?: boolean): any {
    const index = itemIndex(key);
    if (index === null) return undefined;
    const item = this.items[index] as unknown;
    return !keepScalar && isScalar(item) ? item.value : item;
  }

  has(key: unknown): boolean {
    const index = itemIndex(key);
    return index !== null && index < this.items.length;
  }

  set(key: unknown, value: T): void {
    const index = itemIndex(key);
    if (index === null) throw new Error(`Expected a valid index, not ${key}.`);
    const previous = this.items[index] as unknown;
    if (isScalar(previous) && isScalarValue(value)) previous.value = value;
    else this.items[index] = value;
  }
}

export declare namespace YAMLSeq {
  export interface Parsed<T = unknown> extends YAMLSeq<T> {
    range: Range;
  }
}

const typeOf = (node: unknown): symbol | undefined =>
  typeof node === "object" && node !== null ? (node as any)[NODE_TYPE] : undefined;

export type Node<T = unknown> = Alias | Scalar<T> | YAMLMap<unknown, T> | YAMLSeq<T>;

export declare namespace Node {
  export type Parsed = ParsedNode;
}

export type ParsedNode = Alias.Parsed | Scalar.Parsed | YAMLMap.Parsed | YAMLSeq.Parsed;

export const isAlias = (node: any): node is Alias => typeOf(node) === ALIAS;
export const isDocument = <T extends Node = Node>(node: any): node is Document<T> =>
  typeOf(node) === DOC;
export const isMap = <K = unknown, V = unknown>(node: any): node is YAMLMap<K, V> =>
  typeOf(node) === MAP;
export const isPair = <K = unknown, V = unknown>(node: any): node is Pair<K, V> =>
  typeOf(node) === PAIR;
export const isScalar = <T = unknown>(node: any): node is Scalar<T> => typeOf(node) === SCALAR;
export const isSeq = <T = unknown>(node: any): node is YAMLSeq<T> => typeOf(node) === SEQ;

export function isCollection<K = unknown, V = unknown>(
  node: any,
): node is YAMLMap<K, V> | YAMLSeq<V> {
  const type = typeOf(node);
  return type === MAP || type === SEQ;
}

export function isNode<T = unknown>(node: any): node is Node<T> {
  const type = typeOf(node);
  return type === ALIAS || type === MAP || type === SCALAR || type === SEQ;
}
