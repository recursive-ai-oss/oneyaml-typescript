// The operations on a document: `set`, `delete`, RFC 6902 patches and RFC 7396
// merge patches, over the edits of `edit.ts`.
import { reasonOf, YAMLError, yamlError } from "../errors.ts";
import { carry, type KeepsAlias, leadOf, type Source, tagWritten, tailOf } from "./carry.ts";
import { isIntegerText, resolvePlain } from "./core-schema.ts";
import { nodeCost } from "./cost.ts";
import { type BlockSource, type Chain, down, Editor, refuse, type Step, targetOf } from "./edit.ts";
import { quoted, shortened } from "./errors.ts";
import { parseSyntax } from "./parser.ts";
import {
  BINARY,
  collectionItem,
  type Item,
  MAPPING_ITEM,
  SCALAR_ITEM,
  SEQUENCE_ITEM,
  scalarItem,
} from "./prepare.ts";
import {
  aliasTarget,
  type Charge,
  copyBudget,
  find,
  isIndexText,
  itemAt,
  keysOf,
  keyText,
} from "./read.ts";
import * as S from "./syntax.ts";
import {
  ALIAS,
  after,
  beginOf,
  childrenOf,
  columnAt,
  entriesOf,
  field,
  isBlockScalar,
  MAPPING,
  type Node,
  nodeAt,
  peek,
  SCALAR,
  SEQUENCE,
  sizeOf,
  tagOfNode,
} from "./tree.ts";

/** The chain to the root of a document, which has to be there. */
function rootChain(editor: Editor, document: number): Step[] {
  if (document >= sizeOf(editor.stream)) {
    refuse("patch-path", `the stream has no document ${document}`);
  }
  return [{ holder: editor.stream, i: document }];
}

function ambiguous(token: string): never {
  refuse("refused-ambiguous", `more than one key reads ${quoted(token)}`);
}

/** The index of the value of the key that reads `token`, or -1 without one. */
function member(map: Node, token: string): number {
  const children = childrenOf(map);
  // The keys that were parsed are those of the records, whatever was removed.
  const parsed = keysOf(map.syn, map.rec).get(token);
  if (parsed === -1) ambiguous(token);
  if (parsed !== undefined) {
    const i = children.indexOfParsed(parsed);
    if (i >= 0) return i;
  }
  const added = map.index?.get(token);
  return added === undefined ? -1 : children.indexOfAdded(added) + 1;
}

/** One step down from the node `chain` leads to, on the way to an edit. */
function step(chain: Step[], token: string): void {
  const node = targetOf(chain);
  if (node.kind === ALIAS) refuse("refused-alias", "the path goes through an alias");
  if (node.kind === MAPPING) {
    const i = member(node, token);
    if (i < 0) refuse("patch-path", `no key ${quoted(token)}`);
    chain.push({ holder: node, i });
  } else if (node.kind === SEQUENCE) {
    if (!isIndexText(token)) {
      refuse("patch-path", `${quoted(token)} is not an index of a sequence`);
    }
    const i = Number(token);
    if (i >= sizeOf(node)) refuse("patch-path", `index ${shortened(token)} is out of range`);
    chain.push({ holder: node, i });
  } else {
    refuse("patch-path", `cannot go into a scalar at ${quoted(token)}`);
  }
}

function locate(editor: Editor, document: number, path: readonly string[]): Step[] {
  const chain = rootChain(editor, document);
  for (const token of path) step(chain, token);
  return chain;
}

/** Whether the alias that `chain` leads to stands for a mapping. */
function standsForMapping(editor: Editor, document: number, chain: Chain): boolean {
  const path = chain.slice(1).map(({ holder: node, i }) => {
    if (node.kind !== MAPPING) return String(i);
    const key = peek(node, i - 1);
    return keyText(key.syn, key.rec) as string;
  });
  // Only its kind is wanted, so nothing is copied out.
  const syn = parseSyntax(editor.text(), editor.limits);
  if (syn.error) throw syn.error;
  const rec = find(syn, document, path);
  if (rec < 0) refuse("patch-path", `nothing at /${path.map(shortened).join("/")}`);
  return (field(syn, rec, S.INFO) & 15) === S.MAPPING_START;
}

/** For a copy that is only compared, and holds no alias. */
const uncharged = (): void => {};

/** Replaces a node, unless it already holds the value: its text then stays. */
function overwrite(editor: Editor, chain: Chain, item: Item): void {
  try {
    if (identity(itemOfNode(targetOf(chain), uncharged)) === identity(item)) return;
  } catch (error) {
    // An alias is replaced whatever it stands for.
    if (!(error instanceof Alias)) throw error;
  }
  editor.replace(chain, item);
}

function replace(editor: Editor, document: number, path: readonly string[], item: Item): void {
  overwrite(editor, locate(editor, document, path), item);
}

export function removeAt(editor: Editor, document: number, path: readonly string[]): void {
  editor.remove(locate(editor, document, path));
}

/** `item` under a mapping for each of the keys from `from` on. */
function nested(keys: readonly string[], from: number, item: Item): Item {
  let value = item;
  for (let i = keys.length - 1; i >= from; i--) {
    const map = collectionItem(true);
    map.items.push(scalarItem(keys[i] as string, false), value);
    value = map;
  }
  return value;
}

/** Whether the edit is the first document of a stream that has none. */
function isFirst(editor: Editor, document: number): boolean {
  return document === 0 && sizeOf(editor.stream) === 0;
}

/** Adds `item` as `last` to the collection `chain` leads to, or replaces it. */
function putLast(editor: Editor, chain: Step[], last: string, item: Item, exact: boolean): void {
  const node = targetOf(chain);
  if (node.kind === ALIAS) refuse("refused-alias", "the path goes through an alias");
  if (node.kind === MAPPING) {
    const i = member(node, last);
    if (i >= 0) overwrite(editor, down(chain, node, i), item);
    else editor.insertMember(chain, scalarItem(last, false), item);
  } else {
    // A sequence: the callers have refused a scalar.
    const length = sizeOf(node);
    if (last === "-" && !exact) {
      editor.insertItem(chain, length, item);
      return;
    }
    if (!isIndexText(last)) {
      refuse("patch-path", `${quoted(last)} is not an index of a sequence`);
    }
    const i = Number(last);
    if (exact && i < length) overwrite(editor, down(chain, node, i), item);
    else editor.insertItem(chain, i, item);
  }
}

/** Puts `item` at `path` as the `add` of a JSON Patch does. */
function add(editor: Editor, document: number, path: readonly string[], item: Item): void {
  const last = path[path.length - 1];
  if (last === undefined) {
    replace(editor, document, path, item);
    return;
  }
  if (isEmpty(editor, document)) {
    refuse(
      "patch-path",
      'the document is empty; add a mapping at "" first, or use mergePatch, or set([], value)',
    );
  }
  const chain = locate(editor, document, path.slice(0, -1));
  if (targetOf(chain).kind === SCALAR) {
    const pointer = path
      .slice(0, -1)
      .map((token) => `/${shortened(token.replaceAll("~", "~0").replaceAll("/", "~1"))}`)
      .join("");
    refuse("patch-path", `cannot add below the scalar at "${pointer}"`);
  }
  putLast(editor, chain, last, item, false);
}

/** Whether the document is there and holds nothing: no value, no null written. */
function isEmpty(editor: Editor, document: number): boolean {
  if (document >= sizeOf(editor.stream)) return false;
  const root = peek(editor.stream, document);
  if (root.kind !== SCALAR) return false;
  return field(root.syn, root.rec, S.START) === field(root.syn, root.rec, S.END);
}

/** What a scalar is, in the words of an error. */
function described(node: Node): string {
  const { tag, text, plain } = itemOfNode(node, uncharged);
  const core = tag?.match(/^tag:yaml\.org,2002:(null|bool|int|float|str)$/)?.[1];
  if (tag !== null && core === undefined) return "a tagged scalar";
  if (core === "str" || (core === undefined && !plain)) return "a string";
  const value = resolvePlain(text, 0, text.length, Number.POSITIVE_INFINITY);
  if (value === null) return "null";
  if (typeof value === "string") return "a string";
  return typeof value === "boolean" ? "a boolean" : "a number";
}

/** Refuses a `set` whose path goes on below the scalar that `chain` leads to. */
function refuseBelowScalar(chain: Step[], path: readonly string[], names: number): never {
  const depth = chain.length - 1;
  // As the caller would write it: an index of a sequence is a number.
  const steps = path.slice(0, depth).map((token, i) => {
    return chain[i + 1]?.holder.kind === SEQUENCE ? shortened(token) : quoted(token);
  });
  const at = `[${steps.join(",")}]`;
  // A step that was given as a number could have meant a list.
  const wanted = depth >= names ? "mapping" : "mapping or a sequence";
  const one = depth >= names ? "a mapping" : "one";
  refuse(
    "patch-path",
    `${at} is ${described(targetOf(chain))}, not a ${wanted}; set ${at} to ${one} first`,
  );
}

/**
 * Puts `item` at `path` as `set` does: it replaces what is there, and creates
 * what is missing. The caller gave the steps from `names` on as strings, and a
 * missing mapping is created only there: a number could mean a list.
 */
export function set(
  editor: Editor,
  document: number,
  path: readonly string[],
  names: number,
  item: Item,
): void {
  const namesFrom = (from: number): boolean => {
    if (from < names) return false;
    if (path.length > editor.limits.maxDepth) {
      refuse("limit", "collections are nested deeper than maxDepth");
    }
    return true;
  };
  if (isFirst(editor, document) && namesFrom(0)) {
    editor.createDocument(nested(path, 0, item));
    return;
  }
  if (path.length === 0) {
    replace(editor, document, path, item);
    return;
  }
  const chain = rootChain(editor, document);
  for (let k = 0; k < path.length - 1; k++) {
    const token = path[k] as string;
    const node = targetOf(chain);
    if (node.kind === SCALAR) refuseBelowScalar(chain, path, names);
    if (node.kind !== MAPPING) {
      step(chain, token);
      continue;
    }
    const i = member(node, token);
    if (i >= 0) {
      chain.push({ holder: node, i });
      continue;
    }
    if (!namesFrom(k)) refuse("patch-path", `no key ${quoted(token)}`);
    editor.insertMember(chain, scalarItem(token, false), nested(path, k + 1, item));
    return;
  }
  if (targetOf(chain).kind === SCALAR) refuseBelowScalar(chain, path, names);
  putLast(editor, chain, path[path.length - 1] as string, item, true);
}

/** Whether the tree below `node` is all there is to know about it. */
class Alias {}

/**
 * The value at `path` as an item. Aliases are read from a fresh parse of the
 * text as it is now, since an edit may have changed what they stand for.
 * `charge` is told of each node copied, or with `aliased` only of those that
 * an alias leads to or brings in.
 */
function read(
  editor: Editor,
  document: number,
  path: readonly string[],
  charge: Charge,
  aliased = false,
): Item {
  let through = false;
  try {
    const chain = rootChain(editor, document);
    for (const token of path) {
      if (targetOf(chain).kind === ALIAS) {
        through = true;
        throw new Alias();
      }
      step(chain, token);
    }
    return itemOfNode(targetOf(chain), aliased ? uncharged : charge);
  } catch (error) {
    if (!(error instanceof Alias)) throw error;
    const syn = parseSyntax(editor.text(), editor.limits);
    if (syn.error) throw syn.error;
    const rec = find(syn, document, path);
    if (rec < 0) refuse("patch-path", `nothing at /${path.map(shortened).join("/")}`);
    return itemAt(syn, rec, charge, aliased && !through);
  }
}

function hasAlias(node: Node): boolean {
  if (node.kind === ALIAS) return true;
  if (node.kind === SCALAR) return false;
  const { syn } = node;
  const stop = after(syn, node.rec);
  for (let rec = node.rec + 1; rec < stop; rec++) {
    if ((field(syn, rec, S.INFO) & 15) === S.ALIAS) return true;
  }
  return false;
}

function itemOfNode(node: Node, charge: Charge): Item {
  const root = collectionItem(false);
  const pending: [Node, Item][] = [[node, root]];
  // Nodes of the tree are copied one by one; what nobody has looked into is
  // copied from its records.
  for (;;) {
    const next = pending.pop();
    if (next === undefined) return root.items[0] as Item;
    const [at, into] = next;
    if (at.children === undefined) {
      if (hasAlias(at)) throw new Alias();
      into.items.push(itemAt(at.syn, at.rec, charge));
      continue;
    }
    const item = collectionItem(at.kind === MAPPING);
    const tag = tagOfNode(at);
    if (tag !== null && !/^(?:!|tag:yaml\.org,2002:(?:map|seq))$/.test(tag)) item.tag = tag;
    charge(nodeCost(at.syn, at.rec));
    into.items.push(item);
    for (let i = sizeOf(at) - 1; i >= 0; i--) pending.push([peek(at, i), item]);
  }
}

// ---- equality -----------------------------------------------------------------

/** A scalar by its type and value under the core schema. */
export function scalarIdentity(item: Item): string {
  const { tag, text, plain } = item;
  if (tag === BINARY) return `b${text}`;
  if (tag !== null) return `t${JSON.stringify(tag)}${JSON.stringify(text)}`;
  if (!plain) return `s${JSON.stringify(text)}`;
  const value = resolvePlain(text, 0, text.length, Number.POSITIVE_INFINITY);
  if (value === null || typeof value === "boolean") return String(value);
  return isIntegerText(text) ? `i${BigInt(value as number | bigint)}` : `f${String(value)}`;
}

/** A text that two items have when they are the same YAML value. */
function identity(item: Item, scalar = scalarIdentity): string {
  const open: { item: Item; parts: string[] }[] = [];
  let next: Item = item;
  for (;;) {
    let done: string | undefined;
    if (next.kind === SCALAR_ITEM) done = scalar(next);
    else open.push({ item: next, parts: [] });
    for (;;) {
      const frame = open[open.length - 1];
      if (done !== undefined) {
        if (frame === undefined) return done;
        frame.parts.push(done);
        done = undefined;
      }
      const top = frame as { item: Item; parts: string[] };
      const { items, kind, tag } = top.item;
      if (top.parts.length < items.length) {
        next = items[top.parts.length] as Item;
        break;
      }
      open.pop();
      let parts = top.parts;
      if (kind === MAPPING_ITEM) {
        // Equal mappings may hold their entries in any order.
        const entries: string[] = [];
        for (let i = 0; i < parts.length; i += 2) entries.push(`${parts[i]}:${parts[i + 1]}`);
        parts = entries.sort();
      }
      const bracket = kind === MAPPING_ITEM ? "{" : "[";
      done = `${tag === null ? "" : JSON.stringify(tag)}${bracket}${parts.join(",")}]`;
    }
  }
}

// ---- the `test` operation --------------------------------------------------------

/**
 * A number by its value alone, however it is written: a patch comes from
 * JavaScript, where `1`, `1.0` and `1e0` are one number. Anything else keeps its
 * type.
 */
function looseIdentity(item: Item): string {
  const exact = scalarIdentity(item);
  if (item.tag !== null || !item.plain) return exact;
  if (exact.startsWith("i")) return `n${exact.slice(1)}`;
  if (!exact.startsWith("f")) return exact;
  const value = Number(exact.slice(1));
  // A whole float has the digits of the integer it equals.
  return Number.isInteger(value) ? `n${BigInt(value)}` : `n${value}`;
}

/** Whether the value in the document is the one a `test` expects. */
function matches(found: Item, expected: Item): boolean {
  const pending: [Item, Item][] = [[found, expected]];
  for (;;) {
    const next = pending.pop();
    if (next === undefined) return true;
    const [actual, wanted] = next;
    if (actual.kind !== wanted.kind || actual.tag !== wanted.tag) return false;
    if (actual.kind === SCALAR_ITEM) {
      const identity = looseIdentity(actual);
      if (identity !== looseIdentity(wanted)) return false;
      // A `bigint` is an integer, and no float.
      if (wanted.bigint && !scalarIdentity(actual).startsWith("i")) return false;
      continue;
    }
    if (actual.items.length !== wanted.items.length) return false;
    if (actual.kind === MAPPING_ITEM) {
      // Equal mappings may hold their entries in any order.
      const theirs = byKey(actual);
      const ours = byKey(wanted);
      for (let i = 0; i < ours.length; i++) {
        const [name, key, value] = theirs[i] as Entry;
        const [wantedName, wantedKey, wantedValue] = ours[i] as Entry;
        if (name !== wantedName) return false;
        pending.push([key, wantedKey], [value, wantedValue]);
      }
    } else {
      for (let i = 0; i < actual.items.length; i++) {
        pending.push([actual.items[i] as Item, wanted.items[i] as Item]);
      }
    }
  }
}

type Entry = [identity: string, key: Item, value: Item];

function byKey(mapping: Item): Entry[] {
  const entries: Entry[] = [];
  const { items } = mapping;
  for (let i = 0; i < items.length; i += 2) {
    const key = items[i] as Item;
    entries.push([identity(key, looseIdentity), key, items[i + 1] as Item]);
  }
  return entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

// ---- JSON Patch -----------------------------------------------------------------

/** A pointer as a message shows it, each step cut short by itself. */
function shownPointer(text: string): string {
  return `"${text.split("/").map(shortened).join("/")}"`;
}

function pointer(item: Item): string[] {
  if (item.kind !== SCALAR_ITEM || item.plain) refuse("patch-invalid", "a path must be a string");
  const text = item.text;
  if (text === "") return [];
  if (!text.startsWith("/")) {
    refuse("patch-invalid", `the pointer ${shownPointer(text)} does not start with "/"`);
  }
  if (/~(?![01])/.test(text)) {
    refuse("patch-invalid", `bad escape in the pointer ${shownPointer(text)}`);
  }
  return text
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

const operations = new Set(["add", "remove", "replace", "move", "copy", "test"]);

function isPrefix(prefix: readonly string[], path: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((token, i) => token === path[i]);
}

function fieldsOf(operation: Item): Map<string, Item> {
  if (operation.kind !== MAPPING_ITEM) refuse("patch-invalid", "an operation must be an object");
  const fields = new Map<string, Item>();
  const { items } = operation;
  for (let i = 0; i < items.length; i += 2) {
    const key = items[i] as Item;
    if (key.kind === SCALAR_ITEM && !key.plain) fields.set(key.text, items[i + 1] as Item);
  }
  return fields;
}

interface Operation {
  readonly name: string;
  readonly path: string[];
  readonly from: string[];
  readonly value: Item;
}

function parse(operation: Item): Operation {
  const fields = fieldsOf(operation);
  const op = fields.get("op");
  if (op === undefined || op.kind !== SCALAR_ITEM || op.plain || !operations.has(op.text)) {
    refuse("patch-invalid", "unknown operation");
  }
  const name = op.text;
  const need = (field: string): Item => {
    const found = fields.get(field);
    if (found === undefined) refuse("patch-invalid", `${name} needs a ${field}`);
    return found;
  };
  const path = pointer(need("path"));
  const takesValue = name === "add" || name === "replace" || name === "test";
  const value = takesValue ? need("value") : scalarItem("null", true);
  const from = name === "move" || name === "copy" ? pointer(need("from")) : [];
  return { name, path, from, value };
}

function apply(
  editor: Editor,
  document: number,
  { name, path, from, value }: Operation,
  charge: Charge,
): void {
  if (name === "add") {
    add(editor, document, path, value);
  } else if (name === "replace") {
    replace(editor, document, path, value);
  } else if (name === "remove") {
    removeAt(editor, document, path);
  } else if (name === "test") {
    if (!matches(read(editor, document, path, charge, true), value)) {
      refuse("patch-test", "the value is not the one expected");
    }
  } else {
    if (name === "copy") {
      const source = locate(editor, document, nearest(editor, document, from));
      const copied = carried(editor, document, from, path, false, charge);
      addCarried(editor, document, path, copied, source);
      return;
    }
    if (from.length === path.length && isPrefix(from, path)) {
      // Nothing moves, but it has to be there and be writable.
      locate(editor, document, from);
      return;
    }
    const source = locate(editor, document, from);
    if (isPrefix(from, path)) refuse("patch-invalid", "a value cannot be moved into itself");
    const moving = carried(editor, document, from, path, true, charge);
    // Between two mappings the new member is written first, so that a mapping
    // never goes through being empty.
    const bothMappings =
      source.length > 1 &&
      (source[source.length - 1] as Step).holder.kind === MAPPING &&
      path.length > 0 &&
      !isPrefix(path, from) &&
      targetOf(locate(editor, document, path.slice(0, -1))).kind === MAPPING;
    if (bothMappings) {
      addCarried(editor, document, path, moving, source);
      removeAt(editor, document, from);
    } else {
      removeAt(editor, document, from);
      addCarried(editor, document, path, moving, source);
    }
  }
}

/** What a `copy` or `move` takes to its new place. */
interface Value {
  readonly item: Item;
  /** The lines of a block scalar, which keep its header. */
  readonly block: BlockSource | undefined;
}

/** The steps of `path` up to the first alias on the way, if there is one. */
function nearest(editor: Editor, document: number, path: readonly string[]): string[] {
  const chain = rootChain(editor, document);
  let steps = 0;
  for (const token of path) {
    if (targetOf(chain).kind === ALIAS) break;
    step(chain, token);
    steps++;
  }
  return path.slice(0, steps);
}

/** A fresh parse of the text as it is now. */
function parsedNow(editor: Editor): S.Syntax {
  const syn = parseSyntax(editor.text(), editor.limits);
  if (syn.error) throw syn.error;
  return syn;
}

/** The record of each node on the way to `path`, aliases followed but the last. */
function trail(syn: S.Syntax, document: number, path: readonly string[]): number[] {
  const recs: number[] = [];
  for (let i = 0; i <= path.length; i++) {
    const to = path.slice(0, i);
    const parent = recs[i - 1];
    if (parent === undefined) recs.push(entriesOf(syn, -1)[document] ?? -1);
    else {
      const holder = (field(syn, parent, S.INFO) & 15) === S.ALIAS;
      const at = holder ? aliasTarget(syn, parent) : parent;
      const kind = field(syn, at, S.INFO) & 15;
      const token = to[i - 1] as string;
      let child = -1;
      if (kind === S.MAPPING_START) child = keysOf(syn, at).get(token) ?? -1;
      else if (kind === S.SEQUENCE_START && isIndexText(token)) child = Number(token);
      const rec = child < 0 ? undefined : entriesOf(syn, at)[child];
      if (rec === undefined) return recs;
      recs.push(rec);
    }
  }
  return recs;
}

/** The column of the block collection that holds the last node of `recs`. */
function holderOf(syn: S.Syntax, recs: readonly number[]): number {
  for (let i = recs.length - 2; i >= 0; i--) {
    const rec = recs[i] as number;
    if (((field(syn, rec, S.INFO) >> 4) & 15) !== S.BLOCK) continue;
    return columnAt(syn.text, Math.min(field(syn, rec, S.START), beginOf(syn, rec + 1)));
  }
  return -1;
}

/**
 * Which aliases of the value may stay aliases at `path`: those whose anchor is
 * the only one of its name in the document, stands before the new place and not
 * around it, and does not move with the value.
 */
function aliasKeeper(
  syn: S.Syntax,
  document: number,
  from: readonly string[],
  path: readonly string[],
  moving: boolean,
): KeepsAlias {
  const source = trail(syn, document, from);
  const moved = moving ? (source[from.length] as number) : -1;
  // The new place in the text as it is, where a moved item is still in it.
  const to = [...path];
  const depth = from.length - 1;
  const index = to[depth];
  if (moving && index !== undefined && from.slice(0, depth).every((token, i) => token === to[i])) {
    const parent = source[depth] as number;
    if (
      (field(syn, parent, S.INFO) & 15) === S.SEQUENCE_START &&
      isIndexText(index) &&
      Number(index) >= Number(from[depth])
    ) {
      to[depth] = String(Number(index) + 1);
    }
  }
  const way = trail(syn, document, to);
  const around = new Set(way.slice(0, path.length));
  const at =
    way.length > path.length
      ? beginOf(syn, way[path.length] as number)
      : nodeAt(syn, way[way.length - 1] as number).end;
  // The record of the anchor of each name, or -1 where there is more than one.
  const anchors = new Map<string, number>();
  const root = entriesOf(syn, -1)[document] as number;
  const stop = after(syn, root);
  for (let rec = root; rec < stop; rec++) {
    const anchor = field(syn, rec, S.ANCHOR);
    if (anchor < 0) continue;
    const name = S.anchorName(syn.text, anchor);
    anchors.set(name, anchors.has(name) ? -1 : rec);
  }
  return (alias) => {
    const rec = anchors.get(S.anchorName(syn.text, field(syn, alias, S.START))) ?? -1;
    if (rec < 0 || around.has(rec)) return false;
    if (moved >= 0 && rec >= moved && rec < after(syn, moved)) return false;
    return nodeAt(syn, rec).end <= at && beginOf(syn, rec) < at;
  };
}

/** Whether a block scalar has no final break for want of one in the input. */
function isOpen({ lines, value }: BlockSource): boolean {
  return value !== "" && !value.endsWith("\n") && !/^[|>][1-9]?-/.test(lines[0] as string);
}

/** Reads the value at `from`, with how it is written, for its place at `path`. */
function carried(
  editor: Editor,
  document: number,
  from: readonly string[],
  path: readonly string[],
  moving: boolean,
  charge: Charge,
): Value {
  const known = nearest(editor, document, from);
  const chain = locate(editor, document, known);
  const node = targetOf(chain);
  const through = known.length < from.length;
  let source: Source;
  let keeps: KeepsAlias = () => false;
  let item: Item;
  // A block scalar keeps its own lines, and an empty node has no text.
  if (!through && node.kind === SCALAR && (isBlockScalar(node) || node.start === node.end)) {
    item = itemOfNode(node, charge);
    let block = editor.blockSource(chain);
    // One that stays where the end of input leaves it open is copied anew: only
    // one of the two can stand last.
    if (!moving && block !== undefined && isOpen(block)) block = undefined;
    if (field(node.syn, node.rec, S.TAG) >= 0) item.rawTag = tagWritten(node.syn, node.rec);
    return { item, block };
  }
  if (through || hasAlias(node)) {
    // What an alias stands for is read from the text as it is now.
    const syn = parsedNow(editor);
    const recs = trail(syn, document, from);
    const rec = recs[from.length];
    if (rec === undefined) refuse("patch-path", `nothing at /${from.map(shortened).join("/")}`);
    item = itemAt(syn, rec, charge);
    keeps = aliasKeeper(syn, document, from, path, moving);
    const block =
      (field(syn, rec, S.INFO) & 15) !== S.ALIAS && ((field(syn, rec, S.INFO) >> 4) & 15) === 0;
    const collection = (field(syn, rec, S.INFO) & 15) !== S.SCALAR;
    const holder = holderOf(syn, recs);
    const start =
      block && collection ? Math.min(field(syn, rec, S.START), beginOf(syn, rec + 1)) : 0;
    source = {
      syn,
      rec,
      holder,
      lead: block && collection ? leadOf(syn.text, start) : [],
      tail: block && collection ? tailOf(syn.text, nodeAt(syn, rec).end, holder) : "",
    };
  } else {
    source = editor.excerpt(chain);
    item = itemAt(source.syn, source.rec, charge);
  }
  // Comments are copied too, and count.
  const comments = carry(source, item, keeps, editor.limits.maxInputBytes);
  if (comments > 0) charge(comments);
  return { item, block: undefined };
}

/** Adds what was carried, and sees that it reads as it did. */
function addCarried(
  editor: Editor,
  document: number,
  path: readonly string[],
  { item, block }: Value,
  source: Chain,
): void {
  // A tag that stays on a node that is replaced is no part of the value.
  const tagged = hasTag(editor, document, path);
  add(editor, document, path, item);
  if (block !== undefined && path.length > 0) {
    editor.keepBlock(placed(editor, document, path), block);
  }
  if (tagged || source.length === 0) return;
  const at = placed(editor, document, path);
  const node = targetOf(at);
  let found: Item;
  if (node.kind === ALIAS || hasAlias(node)) {
    const syn = parsedNow(editor);
    const names = at.slice(1).map(({ holder, i }) => {
      if (holder.kind !== MAPPING) return String(i);
      const key = peek(holder, i - 1);
      return keyText(key.syn, key.rec) as string;
    });
    found = itemAt(syn, find(syn, document, names), uncharged);
  } else {
    found = itemOfNode(node, uncharged);
  }
  if (!unchanged(found, item)) {
    refuse("patch-invalid", "the value cannot be written there as it reads");
  }
}

/** Whether a copy reads as what it was made from, entries in the same order. */
function unchanged(found: Item, expected: Item): boolean {
  const pending: [Item, Item][] = [[found, expected]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [a, b] = next;
    if (a.kind !== b.kind || a.items.length !== b.items.length) return false;
    if (a.kind === SCALAR_ITEM) {
      if (scalarIdentity(a) !== scalarIdentity(b)) return false;
    } else if (a.tag !== b.tag) return false;
    for (let i = 0; i < a.items.length; i++) pending.push([a.items[i] as Item, b.items[i] as Item]);
  }
  return true;
}

/** Whether there is a node at `path` that has a tag. */
function hasTag(editor: Editor, document: number, path: readonly string[]): boolean {
  const chain = rootChain(editor, document);
  for (const token of path) {
    const node = targetOf(chain);
    if (node.kind === MAPPING) {
      const i = member(node, token);
      if (i < 0) return false;
      chain.push({ holder: node, i });
    } else if (node.kind === SEQUENCE && isIndexText(token) && Number(token) < sizeOf(node)) {
      chain.push({ holder: node, i: Number(token) });
    } else {
      return false;
    }
  }
  return tagOfNode(targetOf(chain)) !== null;
}

/** The chain to what has just been added at `path`. */
function placed(editor: Editor, document: number, path: readonly string[]): Step[] {
  if (path[path.length - 1] !== "-") return locate(editor, document, path);
  const chain = locate(editor, document, path.slice(0, -1));
  const node = targetOf(chain);
  // In a mapping `-` is a key like any other.
  if (node.kind !== SEQUENCE) return locate(editor, document, path);
  return down(chain, node, sizeOf(node) - 1);
}

/** The same error, saying which operation it was. */
function during(error: unknown, context: string): unknown {
  if (!(error instanceof YAMLError)) return error;
  return yamlError(error.code, `${context}: ${reasonOf(error)}`);
}

export function patch(editor: Editor, document: number, list: Item): void {
  if (list.kind !== SEQUENCE_ITEM) refuse("patch-invalid", "a patch is an array of operations");
  const charge = copyBudget(editor.syn, editor.limits);
  const each = <T>(of: readonly T[], body: (entry: T) => void): void => {
    for (let i = 0; i < of.length; i++) {
      try {
        body(of[i] as T);
      } catch (error) {
        throw during(error, `operation ${i}`);
      }
    }
  };
  const operations: Operation[] = [];
  each(list.items, (item) => operations.push(parse(item)));
  each(operations, (operation) => {
    if (isFirst(editor, document)) applyToNothing(editor, operation, charge);
    else apply(editor, document, operation, charge);
  });
}

/**
 * A stream with no document is patched as one that holds an empty document: the
 * operation is tried on one, and what it writes there is the first document.
 */
function applyToNothing(editor: Editor, operation: Operation, charge: Charge): void {
  const source = "---\n";
  const empty = new Editor(parseSyntax(source, editor.limits), editor.limits);
  apply(empty, 0, operation, charge);
  // Only an `add` or `replace` of the root can have written anything.
  if (empty.text() !== source) editor.createDocument(operation.value);
}

// ---- JSON Merge Patch -------------------------------------------------------------

function isNull(item: Item): boolean {
  return item.kind === SCALAR_ITEM && item.tag === null && item.plain && item.text === "null";
}

function isObject(item: Item): boolean {
  return item.kind === MAPPING_ITEM && item.tag === null;
}

function nameOf(key: Item): string {
  if (key.kind !== SCALAR_ITEM || key.plain || key.tag !== null) {
    refuse("patch-invalid", "the keys of a merge patch are strings");
  }
  return key.text;
}

/** A merge patch value as what it creates: members that are null are left out. */
function withoutNulls(item: Item): Item {
  if (!isObject(item)) return item;
  const out = collectionItem(true);
  const pending: [Item, Item][] = [[item, out]];
  for (;;) {
    const next = pending.pop();
    if (next === undefined) return out;
    const [from, into] = next;
    for (let i = 0; i < from.items.length; i += 2) {
      const key = from.items[i] as Item;
      let value = from.items[i + 1] as Item;
      nameOf(key);
      if (isNull(value)) continue;
      if (isObject(value)) {
        const inner = collectionItem(true);
        pending.push([value, inner]);
        value = inner;
      }
      into.items.push(key, value);
    }
  }
}

type Work =
  | { readonly at: Step[]; readonly name: string | undefined; readonly object: Item }
  | { readonly at: Step[]; readonly removed: readonly string[] };

export function mergePatch(editor: Editor, document: number, patch: Item): void {
  if (isFirst(editor, document)) {
    // With nothing to merge into, the patch is applied to an empty mapping.
    // Where that leaves it empty, there is nothing worth writing.
    const made = withoutNulls(patch);
    if (!isObject(made) || made.items.length > 0) editor.createDocument(made);
    return;
  }
  if (!isObject(patch)) {
    replace(editor, document, [], patch);
    return;
  }
  // What is left to do, the next on top: an object to merge at a place, or the
  // members to remove from a mapping once all else in it is done.
  const work: Work[] = [{ at: rootChain(editor, document), name: undefined, object: patch }];
  for (;;) {
    const next = work.pop();
    if (next === undefined) return;
    if ("removed" in next) {
      for (const name of next.removed) {
        const map = targetOf(next.at);
        // Emptied, the mapping is written anew as `{}`.
        if (map.kind !== MAPPING) break;
        const at = member(map, name);
        if (at >= 0) editor.remove(down(next.at, map, at));
      }
      continue;
    }
    const { object, name } = next;
    // Looked up only now: an edit beside it may have rewritten the mapping.
    let chain = next.at;
    if (name !== undefined) {
      const map = targetOf(chain);
      chain = down(chain, map, member(map, name));
    }
    const node = targetOf(chain);
    // An alias to a mapping cannot be merged into; any other is replaced.
    if (node.kind === ALIAS && standsForMapping(editor, document, chain)) {
      refuse("refused-alias", "cannot merge into an alias");
    }
    if (node.kind !== MAPPING) {
      // A target that is no mapping is treated as an empty one.
      overwrite(editor, chain, withoutNulls(object));
      continue;
    }
    const nested: Work[] = [];
    const removed: string[] = [];
    for (let i = 0; i < object.items.length; i += 2) {
      const key = nameOf(object.items[i] as Item);
      const value = object.items[i + 1] as Item;
      if (isNull(value)) {
        removed.push(key);
        continue;
      }
      // Found again each time: the mapping may have been rewritten.
      const map = targetOf(chain);
      const at = member(map, key);
      if (at < 0) editor.insertMember(chain, scalarItem(key, false), withoutNulls(value));
      else if (isObject(value)) nested.push({ at: chain, name: key, object: value });
      else overwrite(editor, down(chain, map, at), value);
    }
    work.push({ at: chain, removed });
    for (let i = nested.length - 1; i >= 0; i--) work.push(nested[i] as Work);
  }
}
