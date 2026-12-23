// Reading a parsed stream in place: following aliases, finding the node at a
// path, and building the value or the item of a node.
import { yamlError } from "../errors.ts";
import { overBudget, type ResolvedLimits } from "../limits.ts";
import { isIntegerText, resolvePlain } from "./core-schema.ts";
import { nodeCost } from "./cost.ts";
import { errorAt, quoted } from "./errors.ts";
import { BINARY, collectionItem, type Item, scalarItem } from "./prepare.ts";
import { numberText } from "./scalar-writer.ts";
import * as S from "./syntax.ts";
import { after, cacheOf, type Entries, entriesOf, field } from "./tree.ts";

const CORE = "tag:yaml.org,2002:";

/** A budget that one call has to itself, not a stream. */
const ONE_CALL = { aliasStream: false };

export function isIndexText(token: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/.test(token);
}

/** The root record of each document. */
export function rootsOf(syn: S.Syntax): Entries {
  return entriesOf(syn, -1);
}

/** The record of the node that the alias at `rec` stands for. */
export function aliasTarget(syn: S.Syntax, rec: number): number {
  const cache = cacheOf(syn);
  if (cache.aliases === undefined) {
    cache.aliases = new Map();
    const names = new Map<string, number>();
    for (let at = 0; at < syn.count; at++) {
      const kind = field(syn, at, S.INFO) & 15;
      if (kind === S.DOCUMENT_START) {
        names.clear();
      } else if (kind === S.ALIAS) {
        const target = names.get(S.anchorName(syn.text, field(syn, at, S.START)));
        if (target !== undefined) cache.aliases.set(at, target);
      } else {
        const anchor = field(syn, at, S.ANCHOR);
        if (anchor >= 0) names.set(S.anchorName(syn.text, anchor), at);
      }
    }
  }
  return cache.aliases.get(rec) as number;
}

/** `rec`, or what it stands for if it is an alias. */
function followed(syn: S.Syntax, rec: number): number {
  return (field(syn, rec, S.INFO) & 15) === S.ALIAS ? aliasTarget(syn, rec) : rec;
}

/** The text a path step matches a key by, or `null` for a collection. */
export function keyText(syn: S.Syntax, rec: number): string | null {
  const at = followed(syn, rec);
  if ((field(syn, at, S.INFO) & 15) !== S.SCALAR) return null;
  if (at === rec) return S.scalarValue(syn, at);
  // Decoded once, however many aliases name it and however often it is read.
  const cache = cacheOf(syn);
  cache.aliasKeys ??= new Map();
  const keys = cache.aliasKeys;
  let key = keys.get(at);
  if (key === undefined) {
    key = S.scalarValue(syn, at);
    keys.set(at, key);
  }
  return key;
}

/** The keys of the mapping at `rec`, as `Cache.keys` holds them. */
export function keysOf(syn: S.Syntax, rec: number): Map<string, number> {
  const entries = entriesOf(syn, rec);
  // Kept only along with the entries, which are kept for large mappings.
  const cache = Array.isArray(entries) ? undefined : cacheOf(syn);
  let keys = cache?.keys.get(rec);
  if (keys === undefined) {
    keys = new Map();
    for (let i = 0; i < entries.length; i += 2) {
      const text = keyText(syn, entries[i] as number);
      if (text !== null) keys.set(text, keys.has(text) ? -1 : i + 1);
    }
    cache?.keys.set(rec, keys);
  }
  return keys;
}

/**
 * The record of the node at `path` in a document, aliases followed, or -1 if
 * there is nothing there.
 */
export function find(syn: S.Syntax, document: number, path: readonly string[]): number {
  let rec = rootsOf(syn)[document] ?? -1;
  for (const token of path) {
    if (rec < 0) return -1;
    rec = followed(syn, rec);
    const kind = field(syn, rec, S.INFO) & 15;
    if (kind === S.MAPPING_START) {
      const value = keysOf(syn, rec).get(token);
      if (value === -1) {
        throw yamlError("refused-ambiguous", `more than one key reads ${quoted(token)}`);
      }
      rec = value === undefined ? -1 : (entriesOf(syn, rec)[value] as number);
    } else if (kind === S.SEQUENCE_START && isIndexText(token)) {
      rec = entriesOf(syn, rec)[Number(token)] ?? -1;
    } else {
      return -1;
    }
  }
  return rec < 0 ? -1 : followed(syn, rec);
}

/**
 * The node at `rec` as a stream of its own, with a copy of its target in place
 * of each alias: what the loader builds a value from, so that two aliases never
 * share an object.
 */
export function detach(syn: S.Syntax, rec: number, limits: ResolvedLimits): S.Syntax {
  const { aliasNodes, aliasBytes } = limits;
  // What aliases add is held to the same budgets as when a stream is loaded.
  const maxNodes = Math.max(aliasNodes.floor, aliasNodes.factor * syn.count);
  const maxBytes = Math.max(aliasBytes.floor, aliasBytes.factor * syn.text.length);
  let addedNodes = 0;
  // Tags and aliases share the one budget.
  let addedBytes = syn.expanded ?? 0;
  /** The range on the stack that the outermost alias pushed. */
  let inAlias = 0;
  const tooMuch = (what: string, at: number): never => {
    throw errorAt("limit", what, syn.text, field(syn, at, S.START));
  };
  let records = new Int32Array(S.FIELDS * 16);
  let count = 0;
  const open: number[] = [];
  const put = (from: number): number => {
    const at = count * S.FIELDS;
    if (at + S.FIELDS > records.length) {
      const larger = new Int32Array(records.length * 2);
      larger.set(records);
      records = larger;
    }
    for (let i = 0; i < S.FIELDS; i++) records[at + i] = field(syn, from, i);
    records[at + S.ANCHOR] = -1;
    return count++;
  };
  const marker = (kind: number): void => {
    const at = put(rec) * S.FIELDS;
    records.fill(0, at, at + S.FIELDS);
    records[at + S.INFO] = kind;
    records[at + S.TAG_ID] = -1;
  };
  marker(S.DOCUMENT_START);
  // Ranges of records still to copy, the next one on top.
  const ranges: [number, number][] = [[rec, after(syn, rec)]];
  for (;;) {
    const range = ranges[ranges.length - 1];
    if (range === undefined) break;
    const at = range[0];
    if (at >= range[1]) {
      ranges.pop();
      if (ranges.length < inAlias) inAlias = 0;
      continue;
    }
    range[0]++;
    const kind = field(syn, at, S.INFO) & 15;
    if (kind === S.ALIAS) {
      const target = aliasTarget(syn, at);
      ranges.push([target, after(syn, target)]);
      if (inAlias === 0) inAlias = ranges.length;
      continue;
    }
    if (inAlias > 0 && kind !== S.MAPPING_END && kind !== S.SEQUENCE_END) {
      if (++addedNodes > maxNodes) {
        tooMuch(overBudget("aliases expand to more nodes", "maxAliasNodes", ONE_CALL), at);
      }
      addedBytes += nodeCost(syn, at);
      if (addedBytes > maxBytes) {
        tooMuch(overBudget("aliases expand to more bytes", "maxAliasBytes", ONE_CALL), at);
      }
    }
    const copy = put(at);
    if (kind === S.MAPPING_START || kind === S.SEQUENCE_START) {
      open.push(copy);
      if (open.length > limits.maxDepth) tooMuch("collections are nested deeper than maxDepth", at);
    } else if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      const start = open.pop() as number;
      records[copy * S.FIELDS + S.LINK] = start;
      records[start * S.FIELDS + S.LINK] = copy;
    }
  }
  marker(S.DOCUMENT_END);
  return { text: syn.text, records, count, tags: syn.tags };
}

/** A null, boolean or number in the one way it is written when copied. */
function canonical(source: string, value: unknown): string {
  if (isIntegerText(source) || typeof value !== "number") return String(value);
  // A float keeps reading as one, also when it is whole.
  return Number.isSafeInteger(value) && !Object.is(value, -0) ? `${value}.0` : numberText(value);
}

function isPlain(syn: S.Syntax, rec: number): boolean {
  return ((field(syn, rec, S.INFO) >> 4) & 15) === S.PLAIN;
}

/** A string as read, which a copy may write as it was. */
function ofString(value: string, plain: boolean, tag: string | null): Item {
  const item = scalarItem(value, false, tag);
  item.asWritten = plain;
  return item;
}

export function itemOfScalar(syn: S.Syntax, rec: number): Item {
  const id = field(syn, rec, S.TAG_ID);
  const tag = id < 0 ? null : (syn.tags[id] as string);
  const value = S.scalarValue(syn, rec);
  if (tag === null) {
    const style = (field(syn, rec, S.INFO) >> 4) & 15;
    if (style !== S.PLAIN) return scalarItem(value, false);
    const resolved = resolvePlain(value, 0, value.length, Number.POSITIVE_INFINITY);
    if (typeof resolved === "string") return ofString(value, true, null);
    return scalarItem(canonical(value, resolved), true);
  }
  if (tag === BINARY) return scalarItem(value.replace(/[ \t\r\n]+/g, ""), false, BINARY);
  if (tag === "!" || tag === `${CORE}str`) {
    return ofString(value, isPlain(syn, rec), null);
  }
  switch (tag) {
    case `${CORE}null`:
    case `${CORE}bool`:
    case `${CORE}int`: {
      const resolved = resolvePlain(value, 0, value.length, Number.POSITIVE_INFINITY);
      return scalarItem(canonical(value, resolved), true);
    }
    case `${CORE}float`: {
      // Without its tag, the text has to read as a float by itself.
      const source = isIntegerText(value) ? `${value}.0` : value;
      const resolved = resolvePlain(source, 0, source.length, Number.POSITIVE_INFINITY);
      return scalarItem(canonical(source, resolved), true);
    }
    default:
      return ofString(value, isPlain(syn, rec), tag);
  }
}

function collectionTag(syn: S.Syntax, rec: number): string | null {
  const id = field(syn, rec, S.TAG_ID);
  const tag = id < 0 ? null : (syn.tags[id] as string);
  return tag === "!" || tag === `${CORE}map` || tag === `${CORE}seq` ? null : tag;
}

/** Told the cost of each node as it is copied, so that the copy can be stopped. */
export type Charge = (cost: number) => void;

/**
 * The node at `rec` as an item, its aliases written out. `charge` is told of
 * each node before it is copied, or with `aliased` only of those that an alias
 * brings in.
 */
export function itemAt(syn: S.Syntax, rec: number, charge: Charge, aliased = false): Item {
  const root = collectionItem(false);
  const open: Item[] = [root];
  const ranges: [number, number][] = [[rec, after(syn, rec)]];
  for (;;) {
    const range = ranges[ranges.length - 1];
    if (range === undefined) return root.items[0] as Item;
    const at = range[0];
    if (at >= range[1]) {
      ranges.pop();
      continue;
    }
    range[0]++;
    const kind = field(syn, at, S.INFO) & 15;
    if (kind === S.ALIAS) {
      const target = aliasTarget(syn, at);
      ranges.push([target, after(syn, target)]);
    } else if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      open.pop();
    } else {
      // The range of `rec` itself is below those of the aliases.
      if (!aliased || ranges.length > 1) charge(nodeCost(syn, at));
      const item =
        kind === S.SCALAR
          ? itemOfScalar(syn, at)
          : collectionItem(kind === S.MAPPING_START, collectionTag(syn, at));
      (open[open.length - 1] as Item).items.push(item);
      if (kind !== S.SCALAR) open.push(item);
    }
  }
}

/** The budgets that hold what a patch copies out of the document. */
export function copyBudget(syn: S.Syntax, limits: ResolvedLimits): Charge {
  const { aliasNodes, aliasBytes } = limits;
  const nodes = Math.max(aliasNodes.floor, aliasNodes.factor * syn.count);
  const length = Math.max(aliasBytes.floor, aliasBytes.factor * syn.text.length);
  let usedNodes = 0;
  // Tags and copies share the one budget.
  let usedLength = syn.expanded ?? 0;
  return (cost) => {
    // One for what a node takes besides its own text.
    usedNodes++;
    usedLength += cost + 1;
    if (usedNodes > nodes || usedLength > length) {
      const message =
        usedNodes > nodes
          ? overBudget("the patch copies more nodes", "maxAliasNodes", ONE_CALL)
          : overBudget("the patch copies more bytes", "maxAliasBytes", ONE_CALL);
      throw yamlError("limit", message);
    }
  };
}
