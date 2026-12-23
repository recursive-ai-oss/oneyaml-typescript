// `load` and `loadAll` as js-yaml 4 has them: the values are built here from the
// parser's record table, in one pass and without recursion, so that schemas,
// merge keys and string keys cost the main loader nothing.

import { utf8Length } from "../../core/chars.ts";
import { Chains, KeyGuard, LONG_KEY, numberHash } from "../../core/collisions.ts";
import { nodeCost } from "../../core/cost.ts";
import { decode } from "../../core/decode.ts";
import { parseSyntax } from "../../core/parser.ts";
import * as S from "../../core/syntax.ts";
import { reasonOf, YAMLError } from "../../errors.ts";
import { overBudget, type ResolvedLimits, resolveLimits } from "../../limits.ts";
import type { LimitPreset, Limits } from "../../types.ts";
import { Marks, YAMLException } from "./exception.ts";
import {
  Builtin,
  builtinOf,
  DEFAULT_SCHEMA,
  type Kind,
  MERGE_TAG,
  resolveBuiltin,
  type Schema,
  type Type,
  tooManyDigits,
} from "./schema.ts";

export type EventType = "open" | "close";

/** The parser state js-yaml hands a `listener`, which is refused here. */
export interface State {
  input: string;
  filename: string | null;
  schema: Schema;
  onWarning: (this: null, e: YAMLException) => void;
  json: boolean;
  length: number;
  position: number;
  line: number;
  lineStart: number;
  lineIndent: number;
  version: null | number;
  checkLineBreaks: boolean;
  kind: string;
  // biome-ignore lint/suspicious/noExplicitAny: the type js-yaml's declarations use.
  result: any;
  implicitTypes: Type[];
}

export interface LoadOptions {
  /** A file name for error and warning messages. */
  filename?: string | undefined;
  onWarning?(this: null, e: YAMLException): void;
  /** Default: `DEFAULT_SCHEMA`. */
  schema?: Schema | undefined;
  /** As `JSON.parse`: the last of two equal keys wins. */
  json?: boolean | undefined;
  /** Not supported: it would expose the parser's internals. */
  listener?(this: State, eventType: EventType, state: State): void;
  /** How deeply collections may nest. Default: 100. */
  maxDepth?: number | undefined;
  /** How many keys `<<` may copy in one call, or -1 for any number. Default: 10000. */
  maxTotalMergeKeys?: number | undefined;
  /** Not in js-yaml: raises or tightens this library's limits. */
  limits?: LimitPreset | Limits | undefined;
}

/** A mapping's next node is a key. */
const NO_KEY: unique symbol = Symbol("no key");

interface Frame {
  /** `S.SEQUENCE_START`, `S.MAPPING_START`, or 0 for a document's root. */
  readonly kind: number;
  // biome-ignore lint/suspicious/noExplicitAny: an array or an object, by `kind`.
  target: any;
  readonly record: number;
  /** In a mapping, the key whose value comes next. */
  key: unknown;
  keyRecord: number;
  /** The key is `<<`. */
  merge: boolean;
  /** Keys that `<<` added, which the mapping may still set itself. */
  merged: Set<string> | undefined;
  /** The keys of a mapping and the numeric ones among them, if they are limited. */
  keys: number;
  chains: Chains | undefined;
}

// Every frame has the same shape, which keeps the accesses to it fast.
function frameOf(kind: number, target: unknown, record: number): Frame {
  return {
    kind,
    target,
    record,
    key: NO_KEY,
    keyRecord: 0,
    merge: false,
    merged: undefined,
    keys: 0,
    chains: undefined,
  };
}

interface Anchor {
  value: unknown;
  /** The node is not finished: an alias to it makes a cycle. */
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
  readonly name: string;
  readonly anchor: Anchor;
  readonly nodes: number;
  readonly bytes: number;
  readonly peak: number;
}

const toText = (value: unknown): string => Object.prototype.toString.call(value);

/** Sets an entry without ever reaching the prototype. */
function setEntry(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

interface Settings {
  readonly schema: Schema;
  readonly json: boolean;
  readonly onWarning: LoadOptions["onWarning"] | undefined;
  readonly limits: ResolvedLimits;
  readonly maxDepth: number;
  readonly maxMergeKeys: number;
}

class Builder {
  private readonly syntax: S.Syntax;
  private readonly text: string;
  private readonly records: Int32Array;
  private readonly settings: Settings;
  private readonly marks: Marks;
  private readonly builtin: Builtin;
  readonly documents: unknown[] = [];
  /** A type's own code is running, whose errors are not ours to reword. */
  inType = false;
  private frame = frameOf(0, null, 0);
  private readonly parents: Frame[] = [];
  /** The scalar just read is a `<<` key. */
  private isMerge = false;
  private mergeKeys = 0;
  private readonly guard: KeyGuard | undefined;

  // Anchors and aliases, per document.
  private anchors: Map<string, Anchor> | undefined;
  /** Anchored collections being built, innermost last. */
  private readonly measures: Measure[] = [];
  private nodes = 0;
  private bytes = 0;
  private peak = 0;
  private documentRecord = 0;
  private documentStart = 0;
  private documentEnd = 0;
  private ends = 0;
  private aliases = 0;
  private aliasNodes = 0;
  private aliasBytes = 0;
  private counted = 0;
  private countedTo = 0;
  /** The UTF-8 length of the whole input, once it is needed. */
  private inputBytes: number | undefined;

  /** Lines indented too little, in order; js-yaml accepts them with a warning. */
  private readonly deficient: readonly number[];
  private warned = 0;

  constructor(syntax: S.Syntax, settings: Settings, marks: Marks, deficient: number[]) {
    this.deficient = deficient;
    this.syntax = syntax;
    this.text = syntax.text;
    this.records = syntax.records;
    this.settings = settings;
    this.marks = marks;
    this.builtin = builtinOf(settings.schema);
    this.guard = KeyGuard.of(settings.limits.maxKeyCollisions);
  }

  /** The offset where the node at `record` starts, its properties included. */
  private startOf(record: number): number {
    const at = record * S.FIELDS;
    let start = this.records[at + S.START] as number;
    const anchor = this.records[at + S.ANCHOR] as number;
    const tag = this.records[at + S.TAG] as number;
    if (anchor >= 0 && anchor < start) start = anchor;
    return tag >= 0 && tag < start ? tag : start;
  }

  private fail(message: string, record: number): never {
    throw new YAMLException(message, this.marks.at(this.startOf(record)));
  }

  build(): void {
    const records = this.records;
    const count = this.syntax.count;
    for (let record = 0, at = 0; record < count; record++, at += S.FIELDS) {
      const kind = (records[at + S.INFO] as number) & 15;
      switch (kind) {
        case S.SCALAR: {
          const value = this.scalar(record);
          if ((records[at + S.ANCHOR] as number) >= 0) this.anchor(record, value, false);
          if (this.measures.length > 0) {
            this.nodes++;
            this.bytes += nodeCost(this.syntax, record);
          }
          this.place(value, record, this.isMerge);
          break;
        }
        case S.MAPPING_START:
        case S.SEQUENCE_START:
          this.open(kind, record);
          break;
        case S.MAPPING_END:
        case S.SEQUENCE_END:
          this.close(records[at + S.LINK] as number);
          break;
        case S.ALIAS:
          this.alias(record);
          break;
        case S.DOCUMENT_START:
          this.startDocument(record);
          break;
        default:
          this.documents.push(this.frame.target);
          this.documentEnd = records[at + S.END] as number;
          if (this.settings.onWarning) {
            this.checkLineBreaks();
            this.checkIndentation(this.documentEnd);
          }
      }
    }
  }

  private startDocument(record: number): void {
    this.frame = frameOf(0, null, record);
    this.anchors = undefined;
    this.documentRecord = record;
    this.documentStart = this.records[record * S.FIELDS + S.START] as number;
    // Under a budget for the whole stream the tallies run on, and only the two
    // marker records of each earlier document are taken out of the node count.
    const whole = this.settings.limits.aliasStream;
    if (whole) this.documentRecord = 2 * this.documents.length;
    if (!whole || this.documents.length === 0) {
      this.countedTo = this.documentStart;
      this.counted = this.ends = this.aliases = this.aliasNodes = 0;
      this.aliasBytes = 0;
    }
    this.nodes = this.bytes = 0;
    if (this.settings.onWarning) this.checkDirectives();
  }

  // ---- warnings ------------------------------------------------------------

  private warn(message: string, offset: number): void {
    this.settings.onWarning?.call(null, new YAMLException(message, this.marks.at(offset)));
  }

  /** Under `%YAML 1.1`, line breaks that YAML 1.2 reads as content. */
  private versionOne = false;

  /** Reads the directives between the last document and this one. */
  private checkDirectives(): void {
    this.versionOne = false;
    const directive = /^%([^ \t\r\n]*)(?:[ \t]+([^ \t\r\n]*))?[^\r\n]*/gm;
    const between = this.text.slice(this.documentEnd, this.documentStart);
    for (const match of between.matchAll(directive)) {
      // js-yaml warns from where the next thing starts.
      const space = /(?:[ \t\r\n]+|#[^\r\n]*)*/y;
      space.lastIndex = this.documentEnd + match.index + match[0].length;
      space.exec(this.text);
      const end = space.lastIndex;
      const [, name, argument = ""] = match;
      if (name === "YAML") {
        const minor = Number(argument.slice(argument.indexOf(".") + 1));
        this.versionOne = minor < 2;
        if (minor !== 1 && minor !== 2) this.warn("unsupported YAML version of the document", end);
      } else if (name !== "TAG") {
        this.warn(`unknown document directive "${name}"`, end);
      }
    }
  }

  private checkLineBreaks(): void {
    if (!this.versionOne) return;
    if (/[\x85\u2028\u2029]/.test(this.text.slice(this.documentStart, this.documentEnd))) {
      this.warn("non-ASCII line breaks are interpreted as content", this.documentEnd);
    }
  }

  /** Warns of the lines before `end` that are indented too little. */
  checkIndentation(end: number): void {
    const deficient = this.deficient;
    while (this.warned < deficient.length && (deficient[this.warned] as number) <= end) {
      this.warn("deficient indentation", deficient[this.warned++] as number);
    }
  }

  // ---- scalars and tags ----------------------------------------------------

  private scalar(record: number): unknown {
    const at = record * S.FIELDS;
    const info = this.records[at + S.INFO] as number;
    this.isMerge = false;
    if ((this.records[at + S.TAG_ID] as number) >= 0) return this.taggedScalar(record);
    const style = info & (0xf0 | S.PROCESSED);
    const start = this.records[at + S.START] as number;
    const end = this.records[at + S.END] as number;
    if (style === S.PLAIN << 4) {
      return start === end ? null : this.plain(this.text.slice(start, end), record);
    }
    if (style === S.SINGLE_QUOTED << 4 || style === S.DOUBLE_QUOTED << 4) {
      return this.text.slice(start + 1, end - 1);
    }
    const value = S.scalarValue(this.syntax, record);
    // What is left is a block scalar, or a plain one over several lines.
    return (info & 0xf0) === S.PLAIN << 4 ? this.plain(value, record) : value;
  }

  /** What a plain scalar means: the first implicit type that takes it. */
  private plain(data: string, record: number): unknown {
    const builtin = this.builtin;
    // Longer than an integer may be: count its digits before making it.
    const maxDigits = this.settings.limits.maxNumberDigits;
    if (data.length > maxDigits && builtin !== Builtin.None && tooManyDigits(data, maxDigits)) {
      this.fail("the integer has more digits than maxNumberDigits", record);
    }
    if (builtin === Builtin.Default) {
      if (data === "<<") this.isMerge = true;
      return resolveBuiltin(data, true);
    }
    if (builtin === Builtin.Json) return resolveBuiltin(data, false);
    if (builtin === Builtin.None) return data;
    this.inType = true;
    let value: unknown = data;
    for (const type of this.settings.schema.compiledImplicit) {
      if (type.resolve(data)) {
        value = type.construct(data);
        this.isMerge = type.tag === MERGE_TAG;
        break;
      }
    }
    this.inType = false;
    return value;
  }

  private taggedScalar(record: number): unknown {
    const at = record * S.FIELDS;
    const tag = this.syntax.tags[this.records[at + S.TAG_ID] as number] as string;
    const empty =
      ((this.records[at + S.INFO] as number) & (0xf0 | S.PROCESSED)) === S.PLAIN << 4 &&
      this.records[at + S.START] === this.records[at + S.END];
    const source = empty ? "" : S.scalarValue(this.syntax, record);
    if (tag === "!") return source;
    this.isMerge = tag === MERGE_TAG;
    // js-yaml hands a type `null`, not an empty string, for a node with no text.
    return this.apply(tag, empty ? null : source, empty ? "fallback" : "scalar", record);
  }

  private apply(tag: string, data: unknown, kind: Kind | "fallback", record: number): unknown {
    const types = this.settings.schema.compiledTypeMap;
    // A tag read from the input must not become a property name if it is long:
    // engines hash long names by length alone.
    const exact =
      tag.length <= LONG_KEY
        ? types[kind][tag]
        : Object.values(types[kind]).find((each) => each.tag === tag);
    const type = exact ?? types.multi[kind].find((multi) => tag.startsWith(multi.tag));
    if (!type) this.fail(`unknown tag !<${tag}>`, record);
    if (data !== null && type.kind !== kind) {
      this.fail(
        `unacceptable node kind for !<${tag}> tag; it should be "${type.kind}", not "${kind}"`,
        record,
      );
    }
    this.inType = true;
    const resolve = type.resolve as (this: Type, data: unknown, tag: string) => boolean;
    if (!resolve.call(type, data, tag)) {
      this.inType = false;
      this.fail(`cannot resolve a node with !<${tag}> explicit tag`, record);
    }
    const value = type.construct(data, tag);
    this.inType = false;
    return value;
  }

  // ---- collections ---------------------------------------------------------

  private place(value: unknown, record: number, merge: boolean): void {
    const frame = this.frame;
    if (frame.kind === S.SEQUENCE_START) {
      frame.target.push(value);
    } else if (frame.kind === S.MAPPING_START) {
      if (frame.key === NO_KEY) {
        frame.key = value;
        frame.keyRecord = record;
        frame.merge = merge;
        if (this.guard !== undefined) this.guardKey(frame, value, record);
      } else {
        this.pair(frame, value);
        frame.key = NO_KEY;
      }
    } else {
      frame.target = value;
    }
  }

  private pair(frame: Frame, value: unknown): void {
    if (frame.merge) {
      if (!Array.isArray(value)) {
        this.mergeFrom(frame, value);
        return;
      }
      if (value.length > 100) this.fail("abnormal merge sequence size", frame.keyRecord);
      for (const source of value) this.mergeFrom(frame, source);
      return;
    }
    const key =
      typeof frame.key === "string" ? frame.key : this.keyText(frame.key, frame.keyRecord);
    // A key made of others, such as a sequence's, may be long where they are not.
    if (typeof frame.key !== "string") this.guardString(key, frame.keyRecord);
    const target = frame.target;
    if (Object.hasOwn(target, key) && !frame.merged?.delete(key) && !this.settings.json) {
      this.fail("duplicated mapping key", frame.keyRecord);
    }
    setEntry(target, key, value);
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

  private guardString(text: string, record: number): void {
    if (this.guard?.string(text) === false) this.collides(record);
  }

  private collides(record: number): never {
    this.fail("keys collide more often than maxKeyCollisions allows", record);
  }

  /** The property name a key becomes, as `String` has it in js-yaml. */
  private keyText(key: unknown, record: number): string {
    if (Array.isArray(key)) {
      const items = key.map((item) => {
        if (Array.isArray(item)) this.fail("nested arrays are not supported inside keys", record);
        return toText(item) === "[object Object]" ? "[object Object]" : item;
      });
      return String(items);
    }
    if (typeof key === "object" && toText(key) === "[object Object]") return "[object Object]";
    return String(key);
  }

  private mergeFrom(frame: Frame, source: unknown): void {
    if (typeof source !== "object" || source === null || Array.isArray(source)) {
      this.fail(
        "cannot merge mappings; the provided source object is unacceptable",
        frame.keyRecord,
      );
    }
    // The source counts too, which bounds a sequence of empty mappings.
    this.chargeMerge(frame);
    const target = frame.target;
    frame.merged ??= new Set();
    for (const key of Object.keys(source)) {
      this.chargeMerge(frame);
      if (!Object.hasOwn(target, key)) {
        setEntry(target, key, (source as Record<string, unknown>)[key]);
        frame.merged.add(key);
      }
    }
  }

  private chargeMerge(frame: Frame): void {
    const max = this.settings.maxMergeKeys;
    if (++this.mergeKeys > max && max !== -1) {
      this.fail(`merge keys exceeded maxTotalMergeKeys (${max})`, frame.keyRecord);
    }
  }

  private open(kind: number, record: number): void {
    const parents = this.parents;
    parents.push(this.frame);
    const frame = frameOf(kind, kind === S.SEQUENCE_START ? [] : {}, record);
    this.frame = frame;
    if ((this.records[record * S.FIELDS + S.ANCHOR] as number) >= 0) {
      const anchor = this.anchor(record, frame.target, true);
      const name = S.anchorName(this.text, this.records[record * S.FIELDS + S.ANCHOR] as number);
      const { nodes, bytes, peak } = this;
      this.measures.push({ record, name, anchor, nodes, bytes, peak });
      this.peak = parents.length;
    } else if (this.measures.length > 0 && parents.length > this.peak) {
      this.peak = parents.length;
    }
    if (this.measures.length > 0) {
      this.nodes++;
      this.bytes += nodeCost(this.syntax, record);
    }
  }

  private close(start: number): void {
    this.ends++;
    const frame = this.frame;
    const depth = this.parents.length;
    this.frame = this.parents.pop() as Frame;
    let value: unknown = frame.target;
    const tagId = this.records[start * S.FIELDS + S.TAG_ID] as number;
    const tag = tagId < 0 ? "!" : (this.syntax.tags[tagId] as string);
    if (tag !== "!") {
      const kind = frame.kind === S.SEQUENCE_START ? "sequence" : "mapping";
      value = this.apply(tag, value, kind, start);
    }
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
      // A constructed value takes the name back from anchors inside it.
      if (tag !== "!") this.anchors?.set(measure.name, anchor);
    }
    this.place(value, start, tag === MERGE_TAG);
  }

  // ---- anchors and aliases -------------------------------------------------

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
    const name = S.anchorName(this.text, this.records[record * S.FIELDS + S.START] as number);
    const anchor = this.anchors?.get(name);
    if (!anchor) this.fail(`unidentified alias "${name}"`, record);
    // Inside its own node an alias closes a cycle, which copies nothing.
    if (!anchor.open) {
      if (anchor.bytes < 0) anchor.bytes = nodeCost(this.syntax, anchor.record);
      this.charge(anchor, record);
      if (this.measures.length > 0) {
        this.nodes += anchor.nodes;
        this.bytes += anchor.bytes;
        this.peak = Math.max(this.peak, this.parents.length + anchor.height);
      }
    }
    this.place(anchor.value, record, false);
  }

  /**
   * An alias shares its value, but whoever walks the result pays for a copy, so
   * each one is charged what a copy would hold.
   */
  private charge(anchor: Anchor, record: number): void {
    const { maxDepth, aliasNodes, aliasBytes } = this.settings.limits;
    if (this.parents.length + anchor.height > Math.max(maxDepth, this.settings.maxDepth)) {
      this.fail("collections are nested deeper than maxDepth", record);
    }
    this.aliasNodes += anchor.nodes;
    this.aliasBytes += anchor.bytes;
    // The nodes the document itself wrote before this alias.
    const own = record - this.documentRecord - 1 - this.ends - this.aliases++;
    if (this.aliasNodes > aliasNodes.floor && this.aliasNodes > aliasNodes.factor * own) {
      const what = "aliases expand to more nodes";
      this.fail(overBudget(what, "maxAliasNodes", this.settings.limits), record);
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
      this.fail(overBudget(what, "maxAliasBytes", this.settings.limits), record);
    }
  }
}

function isBytes(input: unknown): input is Uint8Array {
  return ArrayBuffer.isView(input) && toText(input) === "[object Uint8Array]";
}

function settingsOf(options: LoadOptions): Settings {
  if (options.listener) {
    throw new YAMLException("the listener option is not supported by this compatibility layer");
  }
  const limits = resolveLimits(options.limits);
  const stated = typeof options.limits === "object" ? options.limits.maxDepth : undefined;
  const { maxDepth, maxTotalMergeKeys } = options;
  return {
    schema: options.schema || DEFAULT_SCHEMA,
    json: Boolean(options.json),
    onWarning: options.onWarning,
    limits,
    maxDepth: typeof maxDepth === "number" ? maxDepth : (stated ?? 100),
    maxMergeKeys: typeof maxTotalMergeKeys === "number" ? maxTotalMergeKeys : 10000,
  };
}

/** A parser error as js-yaml would report it. */
function reword(error: unknown, marks: Marks | undefined): unknown {
  if (!(error instanceof YAMLError)) return error;
  const mark = marks && error.offset !== undefined ? marks.at(error.offset) : undefined;
  return new YAMLException(reasonOf(error), mark);
}

function loadDocuments(input: unknown, options: LoadOptions | null | undefined): unknown[] {
  const given = options || {};
  const settings = settingsOf(given);
  let text: string;
  try {
    // Bytes are decoded strictly, where `String` would replace what is wrong.
    text = isBytes(input) ? decode(input, settings.limits.maxInputBytes) : String(input);
  } catch (error) {
    throw reword(error, undefined);
  }
  const last = text.charCodeAt(text.length - 1);
  let buffer = text === "" || last === 0x0a || last === 0x0d ? text : `${text}\n`;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    buffer = buffer.slice(1);
  }
  const marks = new Marks(buffer, given.filename || null);
  const nul = text.indexOf("\0");
  if (nul >= 0) {
    // js-yaml makes this mark before it appends anything to the input.
    const early = new Marks(buffer.slice(0, text.length), given.filename || null);
    throw new YAMLException("null byte is not allowed in input", early.at(nul));
  }
  // The parser holds what is written to the depth; aliases are charged later.
  const limits = { ...settings.limits, maxDepth: settings.maxDepth };
  const deficient: number[] = [];
  const syntax = parseSyntax(text, limits, undefined, deficient, true);
  const builder = new Builder(syntax, settings, marks, deficient);
  try {
    builder.build();
  } catch (error) {
    // A collection larger than the JavaScript engine can make.
    if (error instanceof RangeError && !builder.inType) {
      throw new YAMLException("the document is too large for this JavaScript engine");
    }
    throw error;
  }
  if (settings.onWarning) builder.checkIndentation(text.length);
  if (syntax.error) throw reword(syntax.error, marks);
  const documents = builder.documents;
  // js-yaml reads any input but an empty line as at least one document.
  if (documents.length === 0 && !/^ *[\s\S]?$/.test(buffer)) documents.push(null);
  return documents;
}

export function loadAll(str: string, iterator?: null, opts?: LoadOptions): unknown[];
export function loadAll(str: string, iterator: (doc: unknown) => void, opts?: LoadOptions): void;
export function loadAll(str: string, opts: LoadOptions): unknown[];
export function loadAll(
  str: string,
  iterator?: ((doc: unknown) => void) | LoadOptions | null,
  opts?: LoadOptions,
): unknown[] | undefined {
  const onlyOptions = iterator !== null && typeof iterator === "object" && opts === undefined;
  const documents = loadDocuments(str, onlyOptions ? iterator : opts);
  if (typeof iterator !== "function") return documents;
  for (const document of documents) iterator(document);
  return undefined;
}

export function load(str: string, opts?: LoadOptions): unknown {
  const documents = loadDocuments(str, opts);
  if (documents.length > 1) {
    throw new YAMLException("expected a single document in the stream, but found more");
  }
  return documents[0];
}
