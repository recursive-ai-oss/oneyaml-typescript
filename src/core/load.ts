// Builds JavaScript values from the record table of `syntax.ts`, in one pass and
// without recursion: open collections are frames on an explicit stack.
//
// A mapping is built as a plain object for as long as an object can hold it.
// The first key that it cannot hold turns it into a `Map`.
import { reasonOf, YAMLError, type YAMLErrorCode, yamlError } from "../errors.ts";
import { overBudget, type ResolvedLimits } from "../limits.ts";
import { Tagged } from "../tagged.ts";
import type { Input } from "../types.ts";
import { utf8Length } from "./chars.ts";
import { Chains, KeyGuard, numberHash } from "./collisions.ts";
import { isIntegerText, resolvePlain, TOO_MANY_DIGITS } from "./core-schema.ts";
import { nodeCost } from "./cost.ts";
import { errorAt, shortened } from "./errors.ts";
import { parseSyntax, withoutMark } from "./parser.ts";
import * as S from "./syntax.ts";

export interface LoadSettings {
  readonly limits: ResolvedLimits;
  /** Every mapping is a `Map` with typed keys. */
  readonly maps: boolean;
  /** A plain `<<` key adds the entries of the mappings it names. */
  readonly merge?: boolean;
  /** The stream may hold one document at most. */
  readonly single: boolean;
  /**
   * Keeps apart what YAML keeps apart and JavaScript cannot, such as `1` and
   * `1.0`, so that only keys that are equal in YAML are duplicates. The values
   * built are then only good for checking a stream.
   */
  readonly exact?: boolean;
}

/** What a frame's collection is. */
const ROOT = 0;
const SEQUENCE = 1;
const OBJECT = 2;
const MAP = 3;

/** A mapping's next node is a key. */
const NO_KEY: unique symbol = Symbol("no key");
/** A mapping's next node is what its `<<` names. */
const MERGE: unique symbol = Symbol("merge");

/** What the `<<` of one mapping has added to it. */
interface Merged {
  /** The record of the `<<` key, where the added entries stand. */
  readonly keyRecord: number;
  /** The added entries, in order. */
  readonly entries: [unknown, unknown][];
  /** The added scalar keys that the mapping may still set itself. */
  readonly keys: Set<unknown>;
  /** The same for collection keys, by identity. */
  readonly complex: Map<number, unknown>;
}

interface Frame {
  kind: number;
  // biome-ignore lint/suspicious/noExplicitAny: an array, a plain object or a Map, by `kind`.
  target: any;
  /** In a mapping, the key whose value comes next. */
  key: unknown;
  /** The collection's start record. */
  readonly record: number;
  /** Identities of the collection keys, which a `Map` cannot compare. */
  complex: Set<number> | undefined;
  /** The keys of a mapping and the numeric ones among them, if they are limited. */
  keys: number;
  chains: Chains | undefined;
  merged: Merged | undefined;
}

// Every frame has the same shape, which keeps the accesses to it fast.
function frameOf(kind: number, target: unknown, record: number): Frame {
  return {
    kind,
    target,
    key: NO_KEY,
    record,
    complex: undefined,
    keys: 0,
    chains: undefined,
    merged: undefined,
  };
}

/** The typed keys, by text, of an object that has keys other than strings. */
type TypedKeys = WeakMap<object, Map<string, unknown>>;

interface Anchor {
  value: unknown;
  /** The node is not finished, so an alias to it would make a cycle. */
  open: boolean;
  /** What a copy would hold: nodes, cost in bytes of text, and levels of nesting. */
  nodes: number;
  bytes: number;
  height: number;
  /** The record of the anchored node. */
  readonly record: number;
}

/** An anchored collection being built. */
interface Measure {
  readonly record: number;
  readonly anchor: Anchor;
  readonly nodes: number;
  readonly bytes: number;
  readonly peak: number;
}

const CORE = "tag:yaml.org,2002:";

/** The text that stands for a scalar key in a plain object. */
function keyText(key: unknown): string {
  if (typeof key === "string") return key;
  if (typeof key === "number" && !Number.isFinite(key)) {
    return Number.isNaN(key) ? ".nan" : key > 0 ? ".inf" : "-.inf";
  }
  return String(key);
}

function isCollection(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Whether a value is what a mapping without a tag of its own reads as. */
function isMapping(value: unknown): value is object {
  return (
    isCollection(value) &&
    !Array.isArray(value) &&
    !(value instanceof Tagged) &&
    !(value instanceof Uint8Array)
  );
}

function isAwaitingKey(frame: Frame): boolean {
  return frame.key === NO_KEY && (frame.kind === OBJECT || frame.kind === MAP);
}

/**
 * Numbers values so that two have the same number when they are the same YAML
 * node content. Each object is numbered once, however often it is shared.
 *
 * A collection's number comes from its children's one pair at a time, so no
 * table is keyed by a long string: engines hash those by length alone.
 */
class Identities {
  private readonly scalars = new Map<unknown, number>();
  /** Numbers, by their text: V8 hashes numbers themselves predictably. */
  private readonly numbers = new Map<string, number>();
  private readonly pairs = new Map<string, number>();
  private readonly objects = new Map<object, number>();
  private readonly typed: TypedKeys;
  private count = 0;

  /** Told of each string that is about to become a table's key. */
  private readonly hashing: (value: unknown) => void;

  constructor(typed: TypedKeys, hashing: (value: unknown) => void) {
    this.typed = typed;
    this.hashing = hashing;
  }

  private scalar(value: unknown): number {
    if (typeof value === "number" || typeof value === "bigint") {
      // The mark keeps digits from reading as an index, which V8 hashes by value.
      return this.numberOf(this.numbers, typeof value === "bigint" ? `#${value}n` : `#${value}`);
    }
    this.hashing(value);
    return this.numberOf(this.scalars, value);
  }

  private pair(first: number, second: number): number {
    return this.numberOf(this.pairs, `${first},${second}`);
  }

  private numberOf<K>(table: Map<K, number>, key: K): number {
    const known = table.get(key);
    if (known !== undefined) return known;
    table.set(key, this.count);
    return this.count++;
  }

  of(value: object): number {
    const pending: object[] = [value];
    for (;;) {
      const node = pending[pending.length - 1] as object;
      if (!this.objects.has(node)) {
        const waiting = pending.length;
        const id = (child: unknown): number => {
          if (!isCollection(child)) return this.scalar(child);
          const known = this.objects.get(child);
          if (known !== undefined) return known;
          pending.push(child);
          return 0;
        };
        // What kind of node it is, as a number no child's number starts from.
        let kind: number;
        let parts: number[];
        if (Array.isArray(node)) {
          kind = -1;
          parts = node.map(id);
        } else if (node instanceof Tagged) {
          kind = -2;
          parts = [this.scalar(node.tag), id(node.value)];
        } else if (node instanceof Uint8Array) {
          kind = -3;
          parts = Array.from(node);
        } else {
          kind = -4;
          let entries: [unknown, unknown][];
          if (node instanceof Map) entries = [...node];
          else {
            const typed = this.typed.get(node);
            entries = Object.entries(node).map(([text, item]) => [
              typed?.has(text) ? typed.get(text) : text,
              item,
            ]);
          }
          // Equal mappings may hold their entries in any order.
          parts = entries
            .map(([key, item]) => [id(key), id(item)] as const)
            .sort((a, b) => a[0] - b[0])
            .flat();
        }
        // Children to number first: come back to this one afterwards.
        if (pending.length > waiting) continue;
        let number = kind;
        for (const part of parts) number = this.pair(number, part);
        this.objects.set(node, number);
      }
      pending.pop();
      if (pending.length === 0) return this.objects.get(value) as number;
    }
  }
}

/** Sets an entry whose name every object inherits, `__proto__` among them. */
function define(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

class Builder {
  private readonly syntax: S.Syntax;
  private readonly text: string;
  private readonly records: Int32Array;
  private readonly limits: ResolvedLimits;
  private readonly maps: boolean;
  private readonly exact: boolean;
  private readonly merge: boolean;
  private readonly guard: KeyGuard | undefined;
  /** In an exact build, what stands for each float, by its canonical text. */
  private floats: Map<string, symbol> | undefined;
  readonly documents: unknown[] = [];
  private frame = frameOf(ROOT, null, 0);
  private readonly parents: Frame[] = [];

  // Anchors and aliases, per document.
  private anchors: Map<string, Anchor> | undefined;
  /** Anchored collections being built, innermost last. */
  private readonly measures: Measure[] = [];
  /** Nodes and bytes built inside anchored collections, aliases expanded. */
  private nodes = 0;
  private bytes = 0;
  /** The deepest nesting seen inside the innermost anchored collection. */
  private peak = 0;
  /** The values of the aliases that were mapping keys, by record. */
  private aliasKeys: Map<number, unknown> | undefined;
  private identities: Identities | undefined;
  /** The key that `identities` is numbering. */
  private identityRecord = 0;
  private readonly typed: TypedKeys = new WeakMap();
  /** How many of the open collections are inside a mapping key. */
  private inKey = 0;
  private documentRecord = 0;
  private documentStart = 0;
  private ends = 0;
  private aliases = 0;
  private aliasNodes = 0;
  private aliasBytes = 0;
  /** The UTF-8 length of the document up to `countedTo`. */
  private counted = 0;
  private countedTo = 0;
  /** The UTF-8 length of the whole input, once it is needed. */
  private inputBytes: number | undefined;

  constructor(syntax: S.Syntax, settings: LoadSettings) {
    this.syntax = syntax;
    this.text = syntax.text;
    this.records = syntax.records;
    this.limits = settings.limits;
    this.maps = settings.maps;
    this.exact = settings.exact === true;
    this.merge = settings.merge === true;
    this.guard = KeyGuard.of(settings.limits.maxKeyCollisions);
  }

  private float(value: unknown, source: string, record: number): unknown {
    if (typeof value !== "number" && typeof value !== "bigint") return value;
    if (isIntegerText(source)) return value;
    // A float too large or too small for a double is its exact decimal.
    const lost =
      (value === 0 && /^[^eE]*[1-9]/.test(source)) ||
      (!Number.isFinite(value) && /^[-+]?\.?[0-9]/.test(source));
    return this.symbol(lost ? exactDecimal(source) : String(value), record);
  }

  private symbol(canonical: string, record: number): symbol {
    this.guardString(canonical, record);
    this.floats ??= new Map();
    let symbol = this.floats.get(canonical);
    if (symbol === undefined) {
      symbol = Symbol(canonical);
      this.floats.set(canonical, symbol);
    }
    return symbol;
  }

  private fail(message: string, record: number, code: YAMLErrorCode = "syntax"): never {
    const offset = this.records[record * S.FIELDS + S.START] as number;
    throw errorAt(code, message, this.text, offset);
  }

  build(single: boolean): void {
    const records = this.records;
    const text = this.text;
    const count = this.syntax.count;
    const maxDigits = this.limits.maxNumberDigits;
    for (let record = 0, at = 0; record < count; record++, at += S.FIELDS) {
      const info = records[at + S.INFO] as number;
      switch (info & 15) {
        case S.SCALAR: {
          const start = records[at + S.START] as number;
          const end = records[at + S.END] as number;
          let value: unknown;
          if ((records[at + S.TAG_ID] as number) < 0) {
            const style = info & (0xf0 | S.PROCESSED);
            if (style === S.PLAIN << 4) {
              value = resolvePlain(text, start, end, maxDigits);
              if (value === TOO_MANY_DIGITS) value = this.tooManyDigits(record, start, end);
              else if (this.exact) value = this.float(value, text.slice(start, end), record);
            } else if (style === S.SINGLE_QUOTED << 4 || style === S.DOUBLE_QUOTED << 4) {
              value = text.slice(start + 1, end - 1);
            } else {
              value = S.scalarValue(this.syntax, record);
            }
          } else {
            value = this.tagged(record);
          }
          if ((records[at + S.ANCHOR] as number) >= 0) this.anchor(record, value, false);
          if (this.measures.length > 0) {
            this.nodes++;
            this.bytes += nodeCost(this.syntax, record);
          }
          if (this.merge && this.isMergeKey(record)) this.mergeKey(record);
          else this.place(value, record);
          break;
        }
        case S.MAPPING_START:
          this.open(this.maps ? MAP : OBJECT, record);
          break;
        case S.SEQUENCE_START:
          this.open(SEQUENCE, record);
          break;
        case S.MAPPING_END:
        case S.SEQUENCE_END:
          this.close(records[at + S.LINK] as number);
          break;
        case S.ALIAS:
          this.alias(record);
          break;
        case S.DOCUMENT_START:
          if (single && this.documents.length > 0) {
            this.fail("the stream holds more than one document; parseAll reads them all", record);
          }
          this.startDocument(record);
          break;
        default:
          this.documents.push(this.frame.target);
      }
    }
  }

  private startDocument(record: number): void {
    this.frame = frameOf(ROOT, null, record);
    this.anchors = undefined;
    this.aliasKeys = undefined;
    this.identities = undefined;
    this.documentRecord = record;
    this.documentStart = this.records[record * S.FIELDS + S.START] as number;
    // Under a budget for the whole stream the tallies run on, and only the two
    // marker records of each earlier document are taken out of the node count.
    const whole = this.limits.aliasStream;
    if (whole) this.documentRecord = 2 * this.documents.length;
    if (!whole || this.documents.length === 0) {
      this.countedTo = this.documentStart;
      this.counted = this.ends = this.aliases = this.aliasNodes = 0;
      this.aliasBytes = 0;
    }
    this.nodes = this.bytes = 0;
  }

  /** Puts a finished node into the collection that holds it. */
  private place(value: unknown, record: number): void {
    const frame = this.frame;
    if (frame.key === MERGE) {
      frame.key = NO_KEY;
      this.addMerged(frame, value, record);
      return;
    }
    if (this.guard !== undefined && isAwaitingKey(frame)) this.guardKey(frame, value, record);
    switch (frame.kind) {
      case SEQUENCE:
        frame.target.push(value);
        break;
      case OBJECT: {
        const key = frame.key;
        if (key !== NO_KEY) {
          frame.target[key as string] = value;
          frame.key = NO_KEY;
          break;
        }
        if (isCollection(value)) {
          this.toMap(frame, record);
          this.mapKey(frame, value, record);
          break;
        }
        const text = typeof value === "string" ? value : keyText(value);
        const target = frame.target;
        // No value is ever `undefined`, so anything else is here already,
        // either as an entry or as something every object inherits.
        if (target[text] !== undefined) {
          if (!Object.hasOwn(target, text)) {
            define(target, text, null);
          } else if (!frame.merged?.keys.delete(value)) {
            // Keys of different types may share a text.
            this.toMap(frame, record);
            this.mapKey(frame, value, record);
            break;
          }
        }
        frame.key = text;
        // A key of this object may be asked for its type when the object is
        // part of a mapping key, at once or through an alias.
        // A merge asks too, of the mapping itself and of what it merges.
        if (text !== value && (this.merge || this.inKey > 0 || this.measures.length > 0)) {
          this.keepType(target, text, value);
        }
        break;
      }
      case MAP:
        if (frame.key !== NO_KEY) {
          frame.target.set(frame.key, value);
          frame.key = NO_KEY;
        } else {
          this.mapKey(frame, value, record);
        }
        break;
      default:
        frame.target = value;
    }
  }

  /** Takes the next key of a `Map`, refusing one it already holds. */
  private mapKey(frame: Frame, key: unknown, record: number): void {
    if (isCollection(key)) {
      frame.complex ??= new Set();
      const identity = this.identityOf(key, record);
      if (!frame.complex.has(identity)) {
        frame.complex.add(identity);
      } else {
        // The mapping's own value replaces a merged one, where that stands.
        const merged = frame.merged?.complex.get(identity);
        if (merged === undefined) this.duplicate(record, key);
        frame.merged?.complex.delete(identity);
        frame.key = merged;
        return;
      }
    } else if (frame.target.has(key) && !frame.merged?.keys.delete(key)) {
      this.duplicate(record, key);
    }
    frame.key = key;
  }

  private identityOf(key: object, record: number): number {
    this.identityRecord = record;
    this.identities ??= new Identities(this.typed, (text) =>
      this.guardString(text, this.identityRecord),
    );
    return this.identities.of(key);
  }

  private keepType(target: object, text: string, key: unknown): void {
    const keys = this.typed.get(target) ?? new Map<string, unknown>();
    this.typed.set(target, keys.set(text, key));
  }

  /** Whether the scalar at `record` is a `<<` that merges. */
  private isMergeKey(record: number): boolean {
    const at = record * S.FIELDS;
    const records = this.records;
    const start = records[at + S.START] as number;
    if (
      ((records[at + S.INFO] as number) & (0xf0 | S.PROCESSED)) !== S.PLAIN << 4 ||
      (records[at + S.END] as number) - start !== 2 ||
      !this.text.startsWith("<<", start) ||
      !isAwaitingKey(this.frame)
    ) {
      return false;
    }
    const tag = records[at + S.TAG_ID] as number;
    return tag < 0 || this.syntax.tags[tag] === `${CORE}merge`;
  }

  private mergeKey(record: number): void {
    const frame = this.frame;
    if (frame.merged !== undefined) this.duplicate(record, "<<");
    frame.merged = { keyRecord: record, entries: [], keys: new Set(), complex: new Map() };
    frame.key = MERGE;
  }

  /**
   * Adds what a `<<` names to its mapping: the entries of one mapping, or of
   * each in a sequence. A key that is there already stays as it is.
   */
  private addMerged(frame: Frame, value: unknown, record: number): void {
    const several = Array.isArray(value);
    const sources: unknown[] = several ? (value as unknown[]) : [value];
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      if (!isMapping(source)) {
        const at = several ? this.itemRecord(record, i) : record;
        this.fail("<< takes a mapping or a sequence of mappings", at);
      }
      if (source instanceof Map) {
        this.chargeMerge(source.size, record);
        for (const [key, item] of source) this.addEntry(frame, key, item, record);
      } else {
        const texts = Object.keys(source);
        this.chargeMerge(texts.length, record);
        const typed = this.typed.get(source);
        for (const text of texts) {
          const key = typed?.has(text) ? typed.get(text) : text;
          this.addEntry(frame, key, (source as Record<string, unknown>)[text], record);
        }
      }
    }
  }

  /** The record of item `index` of the sequence at `record`, or of its alias. */
  private itemRecord(record: number, index: number): number {
    const records = this.records;
    if (((records[record * S.FIELDS] as number) & 15) === S.ALIAS) return record;
    let item = record + 1;
    for (let i = 0; i < index; i++) item = this.endOf(item) + 1;
    return item;
  }

  /** The last record of the node at `record`. */
  private endOf(record: number): number {
    const kind = (this.records[record * S.FIELDS] as number) & 15;
    return kind === S.MAPPING_START || kind === S.SEQUENCE_START
      ? (this.records[record * S.FIELDS + S.LINK] as number)
      : record;
  }

  /**
   * A merge copies entries, and merges of merges copy them again, so each one
   * counts as a node that an alias added.
   */
  private chargeMerge(entries: number, record: number): void {
    const { aliasNodes } = this.limits;
    this.aliasNodes += entries;
    const own = this.endOf(record) - this.documentRecord - 1 - this.ends - this.aliases;
    if (this.aliasNodes > aliasNodes.floor && this.aliasNodes > aliasNodes.factor * own) {
      const what = "merge keys add more entries";
      this.fail(overBudget(what, "maxAliasNodes", this.limits), record, "limit");
    }
  }

  private addEntry(frame: Frame, key: unknown, value: unknown, record: number): void {
    const merged = frame.merged as Merged;
    if (frame.kind === OBJECT) {
      if (!isCollection(key)) {
        const text = typeof key === "string" ? key : keyText(key);
        const target = frame.target;
        const inherited = target[text] !== undefined;
        if (!inherited || !Object.hasOwn(target, text)) {
          this.countMerged(frame, key, record);
          // Defining `__proto__` makes an entry, where assigning it would not.
          if (inherited) define(target, text, value);
          else target[text] = value;
          if (text !== key) this.keepType(target, text, key);
          merged.keys.add(key);
          merged.entries.push([key, value]);
          return;
        }
        const types = this.typed.get(target);
        if (Object.is(types?.has(text) ? types.get(text) : text, key)) return;
      }
      // An object cannot hold this key beside the ones it has.
      this.toMap(frame, merged.keyRecord);
      for (const [earlier, item] of merged.entries) {
        if (!frame.target.has(earlier)) frame.target.set(earlier, item);
      }
    }
    if (isCollection(key)) {
      frame.complex ??= new Set();
      const identity = this.identityOf(key, record);
      if (frame.complex.has(identity)) return;
      frame.complex.add(identity);
      merged.complex.set(identity, key);
    } else {
      if (frame.target.has(key)) return;
      merged.keys.add(key);
    }
    this.countMerged(frame, key, record);
    frame.target.set(key, value);
    merged.entries.push([key, value]);
  }

  /**
   * Counts a merged key for `maxKeyCollisions`. A long string was counted where
   * it was read, and the engine hashes it no second time.
   */
  private countMerged(frame: Frame, key: unknown, record: number): void {
    if (this.guard === undefined) return;
    if (typeof key === "string") frame.keys++;
    else this.guardKey(frame, key, record);
  }

  /** Refuses a key, before any table holds it, that costs more than the limit. */
  private guardKey(frame: Frame, key: unknown, record: number): void {
    const guard = this.guard as KeyGuard;
    frame.keys++;
    if (typeof key === "string") {
      this.guardString(key, record);
      return;
    }
    const hash = numberHash(key);
    if (hash < 0) return;
    frame.chains ??= new Chains();
    if (!guard.numeric(frame.chains, hash, frame.keys)) this.collides(record);
  }

  private guardString(text: unknown, record: number): void {
    if (typeof text === "string" && this.guard?.string(text) === false) this.collides(record);
  }

  private collides(record: number): never {
    this.fail("keys collide more often than maxKeyCollisions allows", record, "limit");
  }

  private duplicate(record: number, key: unknown): never {
    this.fail(`the mapping has ${named(key)} twice`, record, "duplicate-key");
  }

  /**
   * Turns the object of `frame` into a `Map`. The keys so far are all scalars;
   * their types and order are read from the records again, up to `until`.
   */
  private toMap(frame: Frame, until: number): void {
    const records = this.records;
    const object = frame.target;
    const map = new Map<unknown, unknown>();
    let record = frame.record + 1;
    while (record < until) {
      if (record === frame.merged?.keyRecord) {
        for (const [key, value] of frame.merged.entries) {
          if (!map.has(key)) map.set(key, value);
        }
        record = this.endOf(record + 1) + 1;
        continue;
      }
      const info = records[record * S.FIELDS] as number;
      let key: unknown;
      if ((info & 15) === S.ALIAS) key = this.aliasKeys?.get(record);
      else if ((records[record * S.FIELDS + S.TAG_ID] as number) >= 0) key = this.tagged(record);
      else if (((info >> 4) & 15) !== S.PLAIN || info & S.PROCESSED) {
        key = S.scalarValue(this.syntax, record);
      } else {
        const start = records[record * S.FIELDS + S.START] as number;
        const end = records[record * S.FIELDS + S.END] as number;
        key = resolvePlain(this.text, start, end, this.limits.maxNumberDigits);
      }
      map.set(key, object[keyText(key)]);
      // Step over the value.
      record = this.endOf(record + 1) + 1;
    }
    frame.target = map;
    frame.kind = MAP;
  }

  private open(kind: number, record: number): void {
    const at = record * S.FIELDS;
    const tagId = this.records[at + S.TAG_ID] as number;
    if (tagId >= 0) this.checkCollectionTag(this.syntax.tags[tagId] as string, record);
    const parent = this.frame;
    if (this.inKey > 0 || isAwaitingKey(parent)) this.inKey++;
    this.parents.push(parent);
    const frame = frameOf(kind, kind === SEQUENCE ? [] : kind === MAP ? new Map() : {}, record);
    this.frame = frame;
    if ((this.records[at + S.ANCHOR] as number) >= 0) {
      const anchor = this.anchor(record, frame.target, true);
      const { nodes, bytes, peak } = this;
      this.measures.push({ record, anchor, nodes, bytes, peak });
      this.peak = this.parents.length;
    } else if (this.measures.length > 0 && this.parents.length > this.peak) {
      this.peak = this.parents.length;
    }
    if (this.measures.length > 0) {
      this.nodes++;
      this.bytes += nodeCost(this.syntax, record);
    }
  }

  private close(start: number): void {
    this.ends++;
    const tagId = this.records[start * S.FIELDS + S.TAG_ID] as number;
    let value: unknown = this.frame.target;
    if (tagId >= 0) {
      const tag = this.syntax.tags[tagId] as string;
      if (tag !== "!" && tag !== `${CORE}map` && tag !== `${CORE}seq`) {
        value = new Tagged(tag, value);
      }
    }
    const depth = this.parents.length;
    this.frame = this.parents.pop() as Frame;
    if (this.inKey > 0) this.inKey--;
    const measures = this.measures;
    if (measures.length > 0 && (measures[measures.length - 1] as Measure).record === start) {
      const measure = measures.pop() as Measure;
      const anchor = measure.anchor;
      anchor.value = value;
      anchor.open = false;
      anchor.nodes = this.nodes - measure.nodes;
      anchor.bytes = this.bytes - measure.bytes;
      anchor.height = this.peak - depth + 1;
      this.peak = Math.max(this.peak, measure.peak);
    }
    this.place(value, start);
  }

  /** Records that the anchor of the node at `record` now names `value`. */
  private anchor(record: number, value: unknown, open: boolean): Anchor {
    const name = S.anchorName(this.text, this.records[record * S.FIELDS + S.ANCHOR] as number);
    // A scalar's size is only worked out if an alias asks for it.
    const anchor = { value, open, nodes: 1, bytes: -1, height: 0, record };
    this.guardString(name, record);
    this.anchors ??= new Map();
    this.anchors.set(name, anchor);
    return anchor;
  }

  private alias(record: number): void {
    const start = this.records[record * S.FIELDS + S.START] as number;
    const name = S.anchorName(this.text, start);
    const anchor = this.anchors?.get(name);
    if (!anchor)
      this.fail(
        `the alias *${shortened(name)} has no anchor; quote the value if the "*" is part of it`,
        record,
      );
    if (anchor.open) this.fail(`the alias *${shortened(name)} is inside the node it names`, record);
    if (anchor.bytes < 0) anchor.bytes = nodeCost(this.syntax, anchor.record);
    this.charge(anchor, record);
    if (this.measures.length > 0) {
      this.nodes += anchor.nodes;
      this.bytes += anchor.bytes;
      this.peak = Math.max(this.peak, this.parents.length + anchor.height);
    }
    const frame = this.frame;
    if (isAwaitingKey(frame)) {
      this.aliasKeys ??= new Map();
      this.aliasKeys.set(record, anchor.value);
    }
    this.place(anchor.value, record);
  }

  /**
   * An alias shares its value, but whoever walks the result pays for a copy, so
   * each one is charged what a copy would hold.
   */
  private charge(anchor: Anchor, record: number): void {
    const { maxDepth, aliasNodes, aliasBytes } = this.limits;
    if (this.parents.length + anchor.height > maxDepth) {
      this.fail("collections are nested deeper than maxDepth", record, "limit");
    }
    this.aliasNodes += anchor.nodes;
    this.aliasBytes += anchor.bytes;
    // The nodes the document itself wrote before this alias.
    const own = record - this.documentRecord - 1 - this.ends - this.aliases++;
    if (this.aliasNodes > aliasNodes.floor && this.aliasNodes > aliasNodes.factor * own) {
      const what = "aliases expand to more nodes";
      this.fail(overBudget(what, "maxAliasNodes", this.limits), record, "limit");
    }
    // Tags and aliases share the one budget. The tags of the whole stream were
    // counted as it was parsed, so with them the input is all of it; aliases by
    // themselves are held to what was read before them.
    const total = this.aliasBytes + (this.syntax.expanded ?? 0);
    if (total <= aliasBytes.floor) return;
    const at = this.records[record * S.FIELDS + S.START] as number;
    this.counted += utf8Length(this.text, this.countedTo, at);
    this.countedTo = at;
    this.inputBytes ??= utf8Length(this.text);
    const early =
      this.aliasBytes > aliasBytes.floor && this.aliasBytes > aliasBytes.factor * this.counted;
    if (early || total > aliasBytes.factor * this.inputBytes) {
      const what = "aliases expand to more bytes";
      this.fail(overBudget(what, "maxAliasBytes", this.limits), record, "limit");
    }
  }

  private tooManyDigits(record: number, start: number, end: number): symbol {
    // How long a number is only matters to whoever reads it.
    if (this.exact) return this.symbol(this.text.slice(start, end), record);
    this.fail("the integer has more digits than maxNumberDigits", record, "limit");
  }

  private checkCollectionTag(tag: string, record: number): void {
    if (!tag.startsWith(CORE)) return;
    const name = tag.slice(CORE.length);
    const mapping = ((this.records[record * S.FIELDS] as number) & 15) === S.MAPPING_START;
    const wrong =
      name === "map"
        ? !mapping
        : name === "seq"
          ? mapping
          : /^(str|int|float|bool|null)$/.test(name);
    if (wrong || name === "binary") {
      this.fail(`the tag !!${name} does not fit a ${mapping ? "mapping" : "sequence"}`, record);
    }
  }

  /** The value of the scalar at `record`, which has a tag. */
  private tagged(record: number): unknown {
    const tag = this.syntax.tags[this.records[record * S.FIELDS + S.TAG_ID] as number] as string;
    const source = S.scalarValue(this.syntax, record);
    if (tag === "!") return source;
    if (!tag.startsWith(CORE)) return new Tagged(tag, source);
    const name = tag.slice(CORE.length);
    switch (name) {
      case "str":
        return source;
      case "binary":
        // Checked only when it is read, and keys compare by their text.
        return this.exact ? new Tagged(tag, source) : this.binary(source, record);
      case "null":
      case "bool":
      case "int":
      case "float": {
        const value = resolvePlain(source, 0, source.length, this.limits.maxNumberDigits);
        if (value === TOO_MANY_DIGITS) return this.tooManyDigits(record, 0, 0);
        if (name === "null" && value === null) return value;
        if (name === "bool" && typeof value === "boolean") return value;
        if (name === "int" && typeof value !== "string" && isIntegerText(source)) return value;
        if (name === "float" && (typeof value === "number" || typeof value === "bigint")) {
          if (!isIntegerText(source)) return this.exact ? this.float(value, source, record) : value;
          if (!/^0[ox]/.test(source)) return Number(source);
        }
        return this.fail(`the text is not a valid !!${name}`, record);
      }
      case "map":
      case "seq":
        return this.fail(`the tag !!${name} does not fit a scalar`, record);
      default:
        return new Tagged(tag, source);
    }
  }

  private binary(source: string, record: number): Uint8Array {
    const encoded = source.replace(/[ \t\r\n]+/g, "");
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    const body = encoded.slice(0, encoded.length - padding);
    if (encoded.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(body)) {
      this.fail("the text of a !!binary scalar is not base64", record);
    }
    const decoded = atob(encoded);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
    return bytes;
  }
}

// Nothing keeps the record table once the values are built, and allocating one
// is a large part of reading a small document, so the next load fills it again.
// A load calls no code of the caller's, so two never run at once.
let table: Int32Array | undefined;
const KEPT = 1 << 17;

/**
 * The value of every document of `input`. Errors are thrown in reading order:
 * one found here comes before the syntax error that stopped the parser.
 */
export function loadDocuments(input: Input, settings: LoadSettings): unknown[] {
  const syntax = parseSyntax(input, settings.limits, table);
  if (syntax.records.length > 0 && syntax.records.length <= KEPT) table = syntax.records;
  const builder = new Builder(syntax, settings);
  try {
    builder.build(settings.single);
  } catch (error) {
    if (error instanceof YAMLError) {
      throw typeof input === "string" ? error : withoutMark(error, input);
    }
    // A collection or a `Map` larger than the JavaScript engine can make.
    if (error instanceof RangeError) {
      throw yamlError("limit", "the document is too large for this JavaScript engine");
    }
    throw error;
  }
  if (syntax.error) throw syntax.error;
  return builder.documents;
}

/** A decimal as its significant digits and the power of ten of the last one. */
function exactDecimal(source: string): string {
  const [mantissa = "", power = "0"] = source.split(/[eE]/);
  const [whole = "", fraction = ""] = mantissa.replace(/^[-+]/, "").split(".");
  const all = (whole + fraction).replace(/^0+/, "");
  // By hand: `/0+$/` takes time with the square of a run of zeros inside.
  let end = all.length;
  while (all.charCodeAt(end - 1) === 0x30) end--;
  const digits = all.slice(0, end);
  const exponent = BigInt(power) - BigInt(fraction.length) + BigInt(all.length - digits.length);
  return `${source.startsWith("-") ? "-" : ""}${digits}e${exponent}`;
}

/** A repeated key as a message names it. A collection is too long to show. */
function named(key: unknown): string {
  if (typeof key === "string") return `the key "${shortened(key)}"`;
  if (typeof key === "symbol") return `the key ${shortened(key.description as string)}`;
  if (key === null || typeof key !== "object") return `the key ${shortened(String(key))}`;
  return "the same key";
}

/** Refuses what a stream holds that `parse` would, keys equal only in JavaScript aside. */
export function validate(syntax: S.Syntax, limits: ResolvedLimits): void {
  // Nothing is copied here, so what aliases would cost is left to the read.
  const free = { factor: 0, floor: Number.POSITIVE_INFINITY };
  const open = {
    ...limits,
    maxDepth: Number.POSITIVE_INFINITY,
    aliasNodes: free,
    aliasBytes: free,
  };
  build(syntax, { limits: open, maps: true, single: false, exact: true });
}

/** The value of a stream of one document that holds no alias. */
export function readDetached(syntax: S.Syntax, limits: ResolvedLimits): unknown {
  try {
    return build(syntax, { limits, maps: false, single: true })[0];
  } catch (error) {
    // A repeated key is one only in JavaScript, and has no place of its own.
    if (error instanceof YAMLError && error.code === "duplicate-key") {
      throw yamlError("duplicate-key", reasonOf(error));
    }
    throw error;
  }
}

/** Every document of an open stream, on the budgets that `parseAll` has. */
export function readAllOf(syntax: S.Syntax, limits: ResolvedLimits): unknown[] {
  return build(syntax, { limits, maps: false, single: false });
}

function build(syntax: S.Syntax, settings: LoadSettings): unknown[] {
  const builder = new Builder(syntax, settings);
  try {
    builder.build(settings.single);
  } catch (error) {
    // A collection or a `Map` larger than the JavaScript engine can make.
    if (error instanceof RangeError) {
      throw yamlError("limit", "the document is too large for this JavaScript engine");
    }
    throw error;
  }
  return builder.documents;
}
