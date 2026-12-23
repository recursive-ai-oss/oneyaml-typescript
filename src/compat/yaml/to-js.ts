// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// Node trees as plain JavaScript values.
import { Chains, KeyGuard, numberHash } from "../../core/collisions.ts";
import { overBudget } from "../../limits.ts";
import type { Document } from "./document.ts";
import {
  type Alias,
  anchored,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  type Pair,
} from "./nodes.ts";
import { run, type Task } from "./run.ts";
import { CORE_TAG } from "./schema.ts";
import type { Handles } from "./string.ts";
import type { Reviver, ToJSOptions } from "./types.ts";
import { keyString } from "./write.ts";

interface AnchorData {
  res: unknown;
  /** Times this node has been used, itself included. */
  count: number;
  /** How many uses one use of it stands for. */
  aliasCount: number;
}

export interface ToJSContext {
  doc: Document<any, boolean> | undefined;
  /** Values stay as they are, not as `JSON.stringify` would want them. */
  keep: boolean;
  mapAsMap: boolean;
  maxAliasCount: number;
  anchors: Map<unknown, AnchorData>;
  targets?: Map<unknown, unknown>;
  warned?: boolean;
  handles?: Handles;
  /** What aliases have brought in so far, in bytes of text. */
  aliasBytes?: number;
  aliasNodes?: number;
  guard?: KeyGuard | undefined;
  /** The numeric keys of each `Map` and `Set` being built. */
  chains?: Map<object, Chains>;
}

/** What the aliases of one stream may bring in. */
export interface AliasBudget {
  readonly bytes: number;
  readonly nodes: number;
  /** What tags under `%TAG` handles have taken of the bytes. */
  readonly tags: number;
  /** Set where all documents of the stream share the budget. */
  readonly stream: Spent | undefined;
}

/**
 * What the documents of a stream have spent, each counted once, at the most any
 * one call has made of it, so that reading a document again costs nothing.
 */
export interface Spent {
  readonly documents: Map<number, { bytes: number; nodes: number }>;
  bytes: number;
  nodes: number;
}

/** What a parsed alias brings in, kept on the node, not enumerable. */
export const ALIAS_COST: unique symbol = Symbol("alias cost");

export interface AliasCost {
  readonly cost: number;
  readonly nodes: number;
  readonly document: number;
  readonly budget: AliasBudget;
}

function charge(alias: unknown, ctx: ToJSContext): void {
  const own = (alias as { [ALIAS_COST]?: AliasCost })[ALIAS_COST];
  if (!own) return;
  const { budget, document } = own;
  const { stream } = budget;
  ctx.aliasBytes = (ctx.aliasBytes ?? 0) + own.cost;
  ctx.aliasNodes = (ctx.aliasNodes ?? 0) + own.nodes;
  const held = stream?.documents.get(document) ?? { bytes: 0, nodes: 0 };
  stream?.documents.set(document, held);
  // What the other documents of the stream hold of the budget.
  const bytes = stream ? stream.bytes - held.bytes : 0;
  const nodes = stream ? stream.nodes - held.nodes : 0;
  const limits = { aliasStream: stream !== undefined };
  if (ctx.aliasNodes + nodes > budget.nodes) {
    throw new ReferenceError(overBudget("aliases expand to more nodes", "maxAliasNodes", limits));
  }
  if (budget.tags + ctx.aliasBytes + bytes > budget.bytes) {
    throw new ReferenceError(overBudget("aliases expand to more bytes", "maxAliasBytes", limits));
  }
  if (!stream) return;
  for (const [kind, spent] of [
    ["bytes", ctx.aliasBytes],
    ["nodes", ctx.aliasNodes],
  ] as const) {
    if (spent > held[kind]) {
      stream[kind] += spent - held[kind];
      held[kind] = spent;
    }
  }
}

/** Counts `key`, before `into` holds it, against `maxKeyCollisions`. */
function guardKey(ctx: ToJSContext, into: object, key: unknown): void {
  const guard = ctx.guard;
  if (guard === undefined) return;
  let within = true;
  if (typeof key === "string") within = guard.string(key);
  else if (into instanceof Map || into instanceof Set) {
    const hash = numberHash(key);
    if (hash >= 0 && !into.has(key)) {
      ctx.chains ??= new Map();
      let chains = ctx.chains.get(into);
      if (!chains) {
        chains = new Chains();
        ctx.chains.set(into, chains);
      }
      within = guard.numeric(chains, hash, into.size + 1);
    }
  }
  if (!within) {
    throw new ReferenceError(
      "keys collide more often than maxKeyCollisions allows; a higher value raises it",
    );
  }
}

export function context(
  doc: Document<any, boolean> | undefined,
  options: ToJSOptions & { json?: boolean },
): ToJSContext {
  return {
    doc,
    keep: !options.json,
    mapAsMap: options.mapAsMap === true,
    maxAliasCount: typeof options.maxAliasCount === "number" ? options.maxAliasCount : 100,
    anchors: new Map(),
    guard: KeyGuard.of(doc?.schema.limits?.maxKeyCollisions ?? Number.POSITIVE_INFINITY),
  };
}

export function nodeToJS(
  node: unknown,
  doc: Document<any, boolean> | undefined,
  options: ToJSOptions & { json?: boolean; jsonArg?: unknown },
  outer?: ToJSContext,
): any {
  // A document that keeps a tag it cannot resolve does not hand out the bare
  // value in its place, unless warnings were turned off.
  const unresolved = doc?.warnings.find((w) => w.message.startsWith("Unresolved tag"));
  if (unresolved && doc?.options.logLevel !== "silent" && doc?.options.logLevel !== "error") {
    throw unresolved;
  }
  const ctx = outer ?? context(doc, options);
  const result = run(toJSTask(node, options.jsonArg ?? "", ctx));
  if (typeof options.onAnchor === "function") {
    for (const { count, res } of ctx.anchors.values()) options.onAnchor(res, count);
  }
  return typeof options.reviver === "function"
    ? run(revive(options.reviver, { "": result }, "", result))
    : result;
}

function plain(value: any, arg: unknown, ctx: ToJSContext | undefined): unknown {
  if (value && typeof value.toJSON === "function") return value.toJSON(arg, ctx);
  if (typeof value === "bigint" && ctx && !ctx.keep && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  return value;
}

/** `value`, which may be a node, a pair or a value set on a node, as JavaScript. */
export function* toJSTask(value: any, arg: unknown, ctx: ToJSContext | undefined): Task<unknown> {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) out.push(yield toJSTask(value[i], String(i), ctx));
    return out;
  }
  if (isAlias(value)) {
    if (!ctx) return { source: (value as Alias).source };
    return yield resolveAlias(value as Alias, ctx);
  }
  if (isPair(value)) {
    const into = ctx?.mapAsMap ? new Map() : {};
    yield addPair(value as Pair<any, any>, into, ctx);
    return into;
  }
  if (isScalar(value)) {
    const own = value as { value: unknown; anchor?: string };
    const result = ctx?.keep ? own.value : plain(own.value, arg, ctx);
    if (ctx && own.anchor) ctx.anchors.set(value, { res: result, count: 1, aliasCount: 0 });
    return result;
  }
  if (!isCollection(value)) return plain(value, arg, ctx);

  const node = value as any;
  const tag: string | undefined = node.tag?.startsWith(CORE_TAG)
    ? node.tag.slice(CORE_TAG.length)
    : undefined;
  const out: any = isMap(node)
    ? tag === "set"
      ? new Set()
      : ctx?.mapAsMap
        ? new Map()
        : {}
    : tag === "omap"
      ? new Map()
      : [];
  // Set before the content, so that an alias back to this node finds it.
  if (ctx && node.anchor) {
    ctx.anchors.set(node, { res: out, count: 1, aliasCount: 0 });
  }
  if (isMap(node)) {
    for (const pair of node.items as unknown[]) {
      if (!isPair(pair)) throw new Error("Map items must all be pairs");
      yield addPair(pair as Pair<any, any>, out, ctx);
    }
  } else if (tag === "omap") {
    for (const item of node.items as unknown[]) {
      const entry = new Map();
      if (isMap(item)) for (const pair of item.items) yield addPair(pair, entry, ctx);
      else if (isPair(item)) yield addPair(item as Pair<any, any>, entry, ctx);
      else throw new Error("Ordered maps must hold pairs");
      for (const [key, val] of entry) {
        if (ctx) guardKey(ctx, out, key);
        if (out.has(key)) throw new Error("Ordered maps must not include duplicate keys");
        out.set(key, val);
      }
    }
  } else {
    for (let i = 0; i < node.items.length; i++) {
      out.push(yield toJSTask(node.items[i], String(i), ctx));
    }
  }
  return out;
}

function isMergeKey(key: unknown, ctx: ToJSContext | undefined): boolean {
  if (!ctx?.doc?.schema.merge) return false;
  const value: unknown = isScalar(key)
    ? !key.type || key.type === "PLAIN"
      ? key.value
      : null
    : key;
  return value === "<<" || (typeof value === "symbol" && value.description === "<<");
}

function* addPair(pair: Pair<any, any>, into: any, ctx: ToJSContext | undefined): Task<void> {
  const { key, value } = pair;
  if (isMergeKey(key, ctx)) {
    yield merge(value, into, ctx as ToJSContext);
    return;
  }
  const jsKey = yield toJSTask(key, "", ctx);
  if (into instanceof Map) {
    if (ctx) guardKey(ctx, into, jsKey);
    into.set(jsKey, yield toJSTask(value, jsKey, ctx));
  } else if (into instanceof Set) {
    if (ctx) guardKey(ctx, into, jsKey);
    into.add(jsKey);
  } else {
    const name = propertyName(key, jsKey, ctx);
    if (ctx) guardKey(ctx, into, name);
    const converted = yield toJSTask(value, name, ctx);
    define(into, name, converted);
  }
}

function define(into: object, name: string, value: unknown): void {
  // Defined, not assigned, so that no key can reach a prototype.
  if (name in into) {
    Object.defineProperty(into, name, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else (into as Record<string, unknown>)[name] = value;
}

/** The property a key becomes; a collection key is written as YAML. */
function propertyName(key: unknown, jsKey: unknown, ctx: ToJSContext | undefined): string {
  if (jsKey === null) return "";
  if (typeof jsKey !== "object") return String(jsKey);
  if (!isNode(key) || !ctx?.doc) return JSON.stringify(jsKey);
  const names = new Set<string>();
  for (const node of ctx.anchors.keys()) names.add((node as { anchor: string }).anchor);
  ctx.handles ??= {};
  const text = keyString(key, ctx.doc, names, ctx.handles);
  if (!ctx.warned) {
    ctx.warned = true;
    const level = ctx.doc.options.logLevel;
    if (level !== "silent" && level !== "error") {
      let shown = JSON.stringify(text);
      if (shown.length > 40) shown = `${shown.substring(0, 36)}..."`;
      warn(
        `Keys with collection values will be stringified due to JS Object restrictions: ${shown}. Set mapAsMap: true to use object keys.`,
      );
    }
  }
  return text;
}

export function warn(warning: string | Error): void {
  const process = (globalThis as any).process;
  if (process?.emitWarning) process.emitWarning(warning);
  else console.warn(warning);
}

function* merge(value: unknown, into: any, ctx: ToJSContext): Task<void> {
  // The context's table, as looking an alias up anew would walk the document.
  const resolve = (node: unknown): unknown => (isAlias(node) ? targetOf(node as Alias, ctx) : node);
  if (isAlias(value)) charge(value, ctx);
  const source = resolve(value);
  const sources: unknown[] = isSeq(source)
    ? source.items
    : Array.isArray(source)
      ? source
      : [source];
  for (const item of sources) {
    const map = resolve(item);
    if (!isMap(map)) throw new Error("Merge sources must be maps or map aliases");
    // Charges the alias, if it is one, against `maxAliasCount`.
    if (isAlias(item)) yield resolveAlias(item as Alias, ctx);
    const entries = new Map();
    for (const pair of map.items) yield addPair(pair, entries, ctx);
    for (const [key, val] of entries) {
      // A key of a plain object was counted as it was read.
      if (into instanceof Map || into instanceof Set) guardKey(ctx, into, key);
      if (into instanceof Map) {
        if (!into.has(key)) into.set(key, val);
      } else if (into instanceof Set) into.add(key);
      else if (!Object.hasOwn(into, key as PropertyKey)) define(into, key as string, val);
    }
  }
}

function targetOf(alias: Alias, ctx: ToJSContext): unknown {
  if (!ctx.targets) {
    ctx.targets = new Map();
    const named = new Map<string, unknown>();
    for (const node of anchored(ctx.doc?.contents)) {
      if (isAlias(node)) ctx.targets.set(node, named.get((node as Alias).source));
      else named.set((node as unknown as { anchor: string }).anchor, node);
    }
  }
  return ctx.targets.get(alias);
}

function* resolveAlias(alias: Alias, ctx: ToJSContext): Task<unknown> {
  const found = targetOf(alias, ctx);
  if (!found) {
    throw new ReferenceError(
      `Unresolved alias (the anchor must be set before the alias): ${alias.source}`,
    );
  }
  let data = ctx.anchors.get(found);
  if (!data) {
    yield toJSTask(found, null, ctx);
    data = ctx.anchors.get(found) as AnchorData;
  }
  if (ctx.maxAliasCount >= 0) {
    data.count += 1;
    if (data.aliasCount === 0) data.aliasCount = (yield aliasCount(found, ctx)) as number;
    if (data.count * data.aliasCount > ctx.maxAliasCount) {
      throw new ReferenceError("Excessive alias count indicates a resource exhaustion attack");
    }
  }
  // After `maxAliasCount`, so that its error stays the one `yaml` gives.
  charge(alias, ctx);
  return data.res;
}

function* aliasCount(node: unknown, ctx: ToJSContext): Task<number> {
  if (isAlias(node)) {
    const data = ctx.anchors.get(targetOf(node as Alias, ctx));
    return data ? data.count * data.aliasCount : 0;
  }
  let count = 0;
  if (isCollection(node)) {
    for (const item of node.items) {
      count = Math.max(count, (yield aliasCount(item, ctx)) as number);
    }
    return count;
  }
  if (isPair(node)) {
    const key = (yield aliasCount(node.key, ctx)) as number;
    return Math.max(key, (yield aliasCount(node.value, ctx)) as number);
  }
  return 1;
}

/** The reviver walk of `JSON.parse`, over `Map` and `Set` too. */
export function* revive(
  reviver: Reviver,
  holder: unknown,
  key: unknown,
  value: any,
): Task<unknown> {
  if (value && typeof value === "object") {
    if (Array.isArray(value)) {
      for (let i = 0, length = value.length; i < length; i++) {
        const old = value[i];
        const next = yield revive(reviver, value, String(i), old);
        if (next === undefined) delete value[i];
        else if (next !== old) value[i] = next;
      }
    } else if (value instanceof Map) {
      for (const name of Array.from(value.keys())) {
        const old = value.get(name);
        const next = yield revive(reviver, value, name, old);
        if (next === undefined) value.delete(name);
        else if (next !== old) value.set(name, next);
      }
    } else if (value instanceof Set) {
      for (const old of Array.from(value)) {
        const next = yield revive(reviver, value, old, old);
        if (next !== old) {
          value.delete(old);
          if (next !== undefined) value.add(next);
        }
      }
    } else {
      for (const [name, old] of Object.entries(value)) {
        const next = yield revive(reviver, value, name, old);
        if (next === undefined) delete value[name];
        else if (next !== old) define(value, name, next);
      }
    }
  }
  return reviver.call(holder, key, value);
}
