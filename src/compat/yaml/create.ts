// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// JavaScript values as node trees.
import { tagCost, textCost } from "../../core/cost.ts";
import { overBudget, type ResolvedLimits, resolveLimits } from "../../limits.ts";
import {
  Alias,
  isAlias,
  isCollection,
  isDocument,
  isNode,
  isPair,
  isScalar,
  Pair,
  Scalar,
  YAMLMap,
  YAMLSeq,
} from "./nodes.ts";
import { run, type Task, unsupported } from "./run.ts";
import { CORE_TAG, type Schema } from "./schema.ts";
import type { CreateNodeOptions, Replacer } from "./types.ts";

interface Source {
  anchor: string | null;
  node: any;
}

interface Context {
  schema: Schema;
  replacer: Replacer | undefined;
  keepUndefined: boolean;
  /** Objects seen, so that a second use becomes an alias. */
  sources: Map<unknown, Source> | undefined;
  repeated: Source[];
  /** Without aliases, what writing an object again is held to. */
  again: Again | undefined;
}

/** Set on a node that writes a custom value again, to charge its text. */
export const REPEATED: unique symbol = Symbol("repeated");

/** The budgets for objects that are written in full more than once. */
class Again {
  readonly seen = new Set<unknown>();
  /** Set while the node being built is part of an object seen before. */
  inside = false;
  private nodes = 0;
  private bytes = 0;
  private readonly limits: ResolvedLimits;

  constructor(limits: ResolvedLimits) {
    this.limits = limits;
  }

  readonly charge = (bytes: number, nodes = 0): void => {
    const { aliasNodes, aliasBytes } = this.limits;
    this.nodes += nodes;
    this.bytes += bytes;
    if (this.nodes > aliasNodes.floor) this.refuse("nodes", "maxAliasNodes");
    if (this.bytes > aliasBytes.floor) this.refuse("bytes", "maxAliasBytes");
  };

  private refuse(unit: string, budget: "maxAliasNodes" | "maxAliasBytes"): never {
    // One value is written at a time, so no stream shares the budget.
    const what = overBudget(`repeated objects write more ${unit}`, budget, { aliasStream: false });
    throw new Error(`${what}, as does leaving \`aliasDuplicateObjects\` on, which writes aliases`);
  }
}

const defaults = resolveLimits("default");

export interface Settings extends CreateNodeOptions {
  /** Anchor names that are taken. */
  taken?: () => Set<string>;
}

export function createNode(
  value: unknown,
  schema: Schema,
  replacer: Replacer | undefined,
  settings: Settings,
): any {
  if (settings.onTagObj) unsupported("the `onTagObj` option");
  const context: Context = {
    schema,
    replacer,
    keepUndefined: settings.keepUndefined === true,
    sources: (settings.aliasDuplicateObjects ?? true) ? new Map() : undefined,
    repeated: [],
    again:
      (settings.aliasDuplicateObjects ?? true) ? undefined : new Again(schema.limits ?? defaults),
  };
  const node: any = run(build(value, settings.tag, context, new Set()));
  if (settings.flow && isCollection(node)) (node as YAMLMap).flow = true;
  if (context.repeated.length > 0) {
    const prefix = settings.anchorPrefix || "a";
    const taken = settings.taken?.() ?? new Set<string>();
    let next = 1;
    for (const source of context.repeated) {
      while (taken.has(`${prefix}${next}`)) next++;
      const name = `${prefix}${next++}`;
      const target = source.node;
      if (!target || isAlias(target)) throw new Error("Failed to resolve repeated object");
      target.anchor = name;
      for (const alias of (source as Source & { aliases: Alias[] }).aliases) alias.source = name;
    }
  }
  return node;
}

export function collectionFromPath(schema: Schema, path: unknown[], value: unknown): any {
  let built = value;
  for (let i = path.length - 1; i >= 0; i--) {
    const key = path[i];
    if (typeof key === "number" && Number.isInteger(key) && key >= 0) {
      const array: unknown[] = [];
      array[key] = built;
      built = array;
    } else {
      built = new Map([[key, built]]);
    }
  }
  return createNode(built, schema, undefined, { aliasDuplicateObjects: false });
}

/** Builds the node of `input`, charging it if an object is met again. */
function* build(
  input: any,
  tagName: string | undefined,
  context: Context,
  open: Set<unknown>,
): Task<unknown> {
  const { again } = context;
  if (!again) return yield make(input, tagName, context, open);
  const outer = again.inside;
  if (input && typeof input === "object") {
    again.inside = outer || again.seen.has(input);
    again.seen.add(input);
  }
  const node: any = yield make(input, tagName, context, open);
  if (again.inside) {
    const text = isScalar(node) && typeof node.value === "string" ? textCost(node.value) : 0;
    again.charge(text + (node?.tag ? tagCost(node.tag) : 0), 1);
    if (isScalar(node)) Object.defineProperty(node, REPEATED, { value: again.charge });
  }
  again.inside = outer;
  return node;
}

function* make(
  input: any,
  tagName: string | undefined,
  context: Context,
  open: Set<unknown>,
): Task<unknown> {
  let value = input;
  if (isDocument(value)) value = (value as any).contents;
  if (isNode(value)) return value;
  const { schema } = context;
  if (isPair(value)) {
    const map = new YAMLMap(schema);
    map.items.push(value as Pair);
    return map;
  }
  if (
    value instanceof String ||
    value instanceof Number ||
    value instanceof Boolean ||
    value instanceof BigInt
  ) {
    value = value.valueOf();
  }

  let source: (Source & { aliases: Alias[] }) | undefined;
  if (context.sources && value && typeof value === "object") {
    source = context.sources.get(value) as typeof source;
    if (source) {
      if (source.anchor === null) {
        source.anchor = "";
        context.repeated.push(source);
      }
      const alias = new Alias("");
      source.aliases.push(alias);
      return alias;
    }
    source = { anchor: null, node: null, aliases: [] };
    context.sources.set(value, source);
  }

  let tag = tagName?.startsWith("!!") ? CORE_TAG + tagName.slice(2) : tagName;
  const custom = schema.custom.find((t) =>
    tag ? t.tag === tag : !t.collection && !t.format && t.identify?.(value),
  );
  const primitive = value === null || (typeof value !== "object" && typeof value !== "function");
  if (tag && !custom && !tag.startsWith(CORE_TAG)) throw new Error(`Tag ${tag} not found`);
  // Built-in types win over the caller's tags, unless the tag was asked for.
  if (custom && !custom.collection && (tag || !primitive)) {
    const scalar: any = new Scalar(value);
    if (tag || !custom.default) scalar.tag = custom.tag;
    if (custom.format) scalar.format = custom.format;
    if (source) source.node = scalar;
    return scalar;
  }

  let kind: "scalar" | "map" | "seq" | "set" | "omap" = "scalar";
  if (schema.binary && value instanceof Uint8Array) tag ??= `${CORE_TAG}binary`;
  else if (schema.timestamps && value instanceof Date) kind = "scalar";
  else {
    if (schema.name === "yaml-1.1" && value instanceof Set) kind = "set";
    else if (schema.name === "yaml-1.1" && value instanceof Map) kind = "omap";
    else {
      if (value && typeof value.toJSON === "function") value = value.toJSON();
      if (value && typeof value === "object") {
        kind = value instanceof Map ? "map" : Symbol.iterator in value ? "seq" : "map";
      } else if (value === undefined) value = null;
    }
  }

  let node: any;
  if (kind === "scalar") {
    node = new Scalar(value);
    if (tag) node.tag = tag;
    if (source) source.node = node;
    return node;
  }

  if (open.has(input) && !context.sources) {
    throw new Error("Circular structures need `aliasDuplicateObjects`");
  }
  open.add(input);
  // Only for limits the caller gave: without them a value may be of any depth.
  if (schema.limits && open.size > schema.limits.maxDepth) {
    throw new Error("the value is nested deeper than maxDepth; a higher value raises it");
  }
  const { replacer } = context;
  if (kind === "seq" || kind === "omap") {
    node = new YAMLSeq(schema);
  } else {
    node = new YAMLMap(schema);
  }
  if (kind === "set") node.tag = `${CORE_TAG}set`;
  if (kind === "omap") node.tag = `${CORE_TAG}omap`;
  if (tag) node.tag = tag;
  if (source) source.node = node;

  if (kind === "seq") {
    let i = 0;
    for (let item of value as Iterable<unknown>) {
      if (typeof replacer === "function") {
        const key = value instanceof Set ? item : String(i++);
        item = replacer.call(value, key as string, item);
      }
      node.items.push(yield build(item, undefined, context, open));
    }
  } else if (kind === "set") {
    for (const item of value as Set<unknown>) {
      node.items.push(new Pair(yield build(item, undefined, context, open), null));
    }
  } else {
    const entries: Iterable<[any, any]> =
      value instanceof Map
        ? value
        : Object.keys(value).map((key): [string, unknown] => [key, value[key]]);
    for (const [key, entry] of entries) {
      let item = entry;
      if (typeof replacer === "function") item = replacer.call(value, key, item);
      else if (Array.isArray(replacer) && !replacer.includes(key)) continue;
      if (item === undefined && !context.keepUndefined) continue;
      const pair = new Pair(
        yield build(key, undefined, context, open),
        yield build(item, undefined, context, open),
      );
      if (kind === "omap") {
        const one = new YAMLMap(schema);
        one.items.push(pair);
        node.items.push(one);
      } else node.items.push(pair);
    }
    if (kind === "map" && schema.sortMapEntries) node.items.sort(schema.sortMapEntries);
  }
  open.delete(input);
  return node;
}
