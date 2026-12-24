// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// Builds the node trees of a stream from the parser's record table, with the
// comments and blank lines read out of the text between records.

import { Chains, KeyGuard, numberHash } from "../../core/collisions.ts";
import { aliasCosts, textCost } from "../../core/cost.ts";
import { parseSyntax } from "../../core/parser.ts";
import * as S from "../../core/syntax.ts";
import type { YAMLError as CoreError } from "../../errors.ts";
import { reasonOf, yamlError } from "../../errors.ts";
import { type ResolvedLimits, resolveLimits } from "../../limits.ts";
import {
  countLines,
  type ErrorCode,
  type LineCounter,
  type YAMLError,
  YAMLParseError,
  YAMLWarning,
} from "./errors.ts";
import {
  Alias,
  isNode,
  isScalar,
  Pair,
  type Range,
  Scalar,
  type ScalarType,
  YAMLMap,
  YAMLSeq,
} from "./nodes.ts";
import { CORE_TAG, type CustomTag, type Resolved, Schema } from "./schema.ts";
import { ALIAS_COST, type AliasBudget, type AliasCost } from "./to-js.ts";
import type { DocumentOptions, ParseOptions, SchemaOptions } from "./types.ts";

export type Options = ParseOptions & DocumentOptions & SchemaOptions;

export interface Directives {
  yaml: { version: "1.1" | "1.2" | "next"; explicit?: boolean };
  /** Tag handles and their prefixes. */
  tags: Record<string, string>;
  docStart: true | null;
  docEnd: boolean;
}

export interface Composed {
  contents: any;
  errors: YAMLError[];
  warnings: YAMLError[];
  commentBefore: string | null;
  comment: string | null;
  directives: Directives;
  schema: Schema;
  range: Range;
  /** The part of the stream that belongs to this document. */
  start: number;
  end: number;
  /** Every node and pair built, in the order they were built. */
  made: object[];
  /** Where each of `made` begins, its anchor and tag included. */
  begins: number[];
}

const styles: ScalarType[] = [
  "PLAIN",
  "QUOTE_SINGLE",
  "QUOTE_DOUBLE",
  "BLOCK_LITERAL",
  "BLOCK_FOLDED",
];

export function directives(version: "1.1" | "1.2" | "next" = "1.2"): Directives {
  return { yaml: { version }, tags: { "!!": CORE_TAG }, docStart: null, docEnd: false };
}

/** The column of `offset` in its line, 0-based. */
export function columnOf(text: string, offset: number): number {
  const start = offset <= 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
  return offset - start - (start === 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0);
}

/** The offset after what follows a node on its line: spaces, comment, break. */
export function lineTail(text: string, from: number): number {
  let i = from;
  while (text[i] === " " || text[i] === "\t") i++;
  if (text[i] === "#") {
    const end = text.indexOf("\n", i);
    return end < 0 ? text.length : end + 1;
  }
  if (text[i] === "\r") i++;
  if (text[i] === "\n") return i + 1;
  return i === text.length ? i : from;
}

function errorCode(error: CoreError): ErrorCode {
  const { code, message } = error;
  if (code === "limit") return "RESOURCE_EXHAUSTION";
  if (message.includes("tab")) return "TAB_AS_INDENT";
  if (message.includes("indent")) return "BAD_INDENT";
  if (message.includes("escape") || message.includes("hexadecimal")) return "BAD_DQ_ESCAPE";
  if (message.includes("one anchor")) return "MULTIPLE_ANCHORS";
  if (message.includes("one tag")) return "MULTIPLE_TAGS";
  if (message.includes("directive")) return "BAD_DIRECTIVE";
  if (message.includes("1024")) return "KEY_OVER_1024_CHARS";
  if (message.startsWith("expected") || message.includes("not closed")) return "MISSING_CHAR";
  return "UNEXPECTED_TOKEN";
}

const COLLIDING = "keys collide more often than maxKeyCollisions allows; a higher value raises it";

interface Costs {
  /** By the record of each alias, what it brings in. */
  readonly bytes: Map<number, number>;
  readonly nodes: Map<number, number>;
  readonly budget: AliasBudget;
}

/**
 * The nodes each alias brings in, by its record, those of the aliases inside
 * included, and the nodes the stream itself holds. An alias into itself shares
 * its node, and is free.
 */
function aliasSizes(syntax: S.Syntax): { each: Map<number, number>; total: number } {
  const { text, records, count } = syntax;
  const each = new Map<number, number>();
  const anchors = new Map<string, number>();
  const open: { name: string | undefined; size: number }[] = [];
  let total = 0;
  const add = (size: number): void => {
    const within = open[open.length - 1];
    if (within !== undefined) within.size += size;
  };
  for (let record = 0, at = 0; record < count; record++, at += S.FIELDS) {
    const kind = (records[at + S.INFO] as number) & 15;
    if (kind === S.DOCUMENT_START) {
      anchors.clear();
      open.length = 0;
    } else if (kind === S.DOCUMENT_END) {
    } else if (kind === S.ALIAS) {
      const size = anchors.get(S.anchorName(text, records[at + S.START] as number)) ?? 0;
      each.set(record, size);
      add(size);
    } else if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      const node = open.pop();
      if (node === undefined) continue;
      if (node.name !== undefined) anchors.set(node.name, node.size);
      add(node.size);
    } else {
      total++;
      const anchor = records[at + S.ANCHOR] as number;
      const name = anchor < 0 ? undefined : S.anchorName(text, anchor);
      if (kind !== S.SCALAR) {
        open.push({ name, size: 1 });
        if (name !== undefined) anchors.delete(name);
      } else {
        if (name !== undefined) anchors.set(name, 1);
        add(1);
      }
    }
  }
  return { each, total };
}

/** A comment line found between two nodes. */
interface Comment {
  text: string;
  column: number;
  /** Blank lines just before it. */
  blank: number;
  /** It follows content on the same line. */
  trailing: boolean;
  /** Nothing but space comes before it on its line. */
  alone: boolean;
}

interface Gap {
  comments: Comment[];
  /** Blank lines after the last comment. */
  blank: number;
}

/** The comments and blank lines of `text[from..to]`, which holds no content. */
function scanGap(text: string, from: number, to: number, blanks = 0): Gap {
  const comments: Comment[] = [];
  let blank = blanks;
  // A block scalar ends with its line break; anything else ends mid-line.
  let content = from > 0 && text[from - 1] !== "\n";
  let marks = content;
  // Only what is on the line where the last node ended can trail it.
  let first = content;
  for (let i = from; i < to; i++) {
    const char = text[i];
    if (char === "\n") {
      if (!marks) blank++;
      content = marks = first = false;
    } else if (char === "#") {
      let end = text.indexOf("\n", i);
      if (end < 0 || end > to) end = to;
      comments.push({
        text: text.slice(i + 1, end).replace(/\r$/, ""),
        column: columnOf(text, i),
        blank,
        trailing: content && first,
        alone: !marks,
      });
      blank = 0;
      marks = true;
      content = false;
      i = end - 1;
    } else if (char !== " " && char !== "\t" && char !== "\r") {
      marks = true;
    }
  }
  return { comments, blank };
}

/** Comment lines as a `commentBefore` or `comment` string. */
function joined(comments: Comment[], trailingBlank: number): string {
  let out = "";
  comments.forEach((comment, i) => {
    if (i > 0) out += "\n".repeat(comment.blank + 1);
    out += comment.text;
  });
  return out + "\n".repeat(trailingBlank);
}

const isBlockScalar = (node: any): boolean =>
  node?.type === "BLOCK_LITERAL" || node?.type === "BLOCK_FOLDED";

const append = (node: any, comment: string): void => {
  node.comment = node.comment ? `${node.comment}\n${comment}` : comment;
};

/**
 * Hears of each entry of a collection once nothing more can be said about it,
 * which is when the next one begins, so that the composed tree need not be kept
 * whole. The last entry of a collection stays until the one holding it does.
 */
export interface Settler {
  /** `made` and `begins` are wanted. */
  readonly records: boolean;
  /** The collection that a settled tree has where `frame` was opened, if any. */
  expect(parent: Frame | undefined): any;
  /**
   * Entry `index` of `frame` is final. Its nodes are `made[from..to]`. The
   * answer says whether it was as expected.
   */
  settle(doc: Composed, frame: Frame, index: number, from: number, to: number): boolean;
}

export interface Frame {
  node: any;
  map: boolean;
  /** The pair whose value comes next. */
  pair: Pair<any, any> | null;
  /** Scalar key values so far, to find repeats. */
  keys: Set<unknown> | null;
  /** The numeric keys, as `maxKeyCollisions` counts them. */
  chains: Chains | undefined;
  /** The column of the entries of a block collection, else -1. */
  column: number;
  record: number;
  tag: string | undefined;
  /** Entries are not settled: a custom tag reads them when the collection ends. */
  held: boolean;
  /** What `Settler.expect` answered. */
  expect: any;
  /** Where in `made` the current entry begins. */
  entry: number;
  /** An earlier entry was not as expected, or something in the current one. */
  dirty: boolean;
  inner: boolean;
}

class Composer {
  private readonly text: string;
  private readonly syntax: S.Syntax;
  private readonly options: Options;
  private readonly stack: Frame[] = [];
  private doc!: Composed;
  /** Where the last node ended. */
  private at = 0;
  /** The node that a comment on the current line belongs to. */
  private last: any = null;
  /** Block collections closed since the last node began, innermost first. */
  private closed: { node: any; column: number }[] = [];
  private fresh = true;
  /** Worked out at the first alias: most streams have none. */
  private costs: Costs | undefined;
  private readonly limits: ResolvedLimits;
  private readonly guard: KeyGuard | undefined;
  /** `maxNumberDigits`, if the caller gave limits. */
  private readonly maxDigits: number | undefined;
  /** Where a key went past `maxKeyCollisions`, which ends the reading. */
  private refused: number | undefined;
  readonly documents: Composed[] = [];

  private readonly settler: Settler | undefined;

  constructor(syntax: S.Syntax, options: Options, limits: ResolvedLimits, settler?: Settler) {
    this.limits = limits;
    this.guard = KeyGuard.of(limits.maxKeyCollisions);
    this.maxDigits = options.limits === undefined ? undefined : limits.maxNumberDigits;
    // A caller's test of which keys are equal is given the earlier ones.
    this.settler = typeof options.uniqueKeys === "function" ? undefined : settler;
    this.syntax = syntax;
    this.text = syntax.text;
    this.options = options;
  }

  private warn(range: Range, code: ErrorCode, message: string): void {
    this.doc.warnings.push(new YAMLWarning([range[0], range[1]], code, message));
  }

  private error(range: [number, number], code: ErrorCode, message: string): void {
    this.doc.errors.push(new YAMLParseError(range, code, message));
  }

  private startDocument(record: number, marked: boolean): void {
    const text = this.text;
    const offset = this.syntax.records[record * S.FIELDS + S.START] as number;
    const prelude = text.slice(this.at, offset);
    let version = this.options.version ?? "1.2";
    let explicit = false;
    const tags: Record<string, string> = { "!!": CORE_TAG };
    let hasDirective = false;
    for (const [, name, first, second] of prelude.matchAll(
      /^%(\S+)[ \t]+(\S+)(?:[ \t]+(\S+))?/gm,
    )) {
      hasDirective = true;
      if (name === "YAML") {
        if (first === "1.1" || first === "1.2") version = first;
        explicit = true;
      } else if (name === "TAG" && first && second) tags[first] = second;
    }
    const before = this.documents[this.documents.length - 1];
    this.doc = {
      contents: null,
      errors: [],
      warnings: [],
      commentBefore: null,
      comment: null,
      directives: {
        yaml: { version, explicit },
        tags,
        docStart: marked ? true : null,
        docEnd: false,
      },
      schema: new Schema(this.options, version),
      range: [offset, offset, offset],
      start: before ? before.end : 0,
      end: text.length,
      made: [],
      begins: [],
    };
    this.last = null;
    this.fresh = true;
    this.closed = [];
    if (marked || hasDirective) {
      // Comments before `---` belong to the document itself.
      const end = hasDirective ? this.at + prelude.search(/^%/m) : offset;
      const gap = scanGap(text, this.at, end);
      if (gap.comments.length > 0) this.doc.commentBefore = joined(gap.comments, 0);
      this.at = marked ? offset + 3 : offset;
    }
  }

  private endDocument(record: number, marked: boolean): void {
    const offset = this.syntax.records[record * S.FIELDS + S.START] as number;
    const doc = this.doc;
    this.distribute(this.gap(offset), 0, null);
    let end = offset;
    if (marked) {
      doc.directives.docEnd = true;
      end = lineTail(this.text, offset + 3);
      const after = scanGap(this.text, offset + 3, end);
      if (after.comments.length > 0) append(doc, joined(after.comments, 0));
    }
    doc.end = end;
    doc.range[1] = doc.contents?.range?.[2] ?? offset;
    doc.range[2] = end;
    this.at = end;
    this.documents.push(doc);
  }

  /**
   * Gives the comments of a gap to the node before it, to the collections that
   * ended there, or to the node after it, which sits at `column`.
   */
  private distribute(gap: Gap, column: number, next: any): void {
    const { comments } = gap;
    let i = 0;
    const first = comments[0];
    if (first?.trailing && this.last) {
      append(this.last, first.text);
      i = 1;
    }
    // Deeper than what follows: the comment ends a collection.
    let level = 0;
    const inner = this.closed[0]?.column ?? this.stack[this.stack.length - 1]?.column ?? 0;
    while (i < comments.length) {
      const comment = comments[i] as Comment;
      if (comment.column <= column || !comment.alone) break;
      // Deeper than any collection that ended: it continues the last value.
      if (this.last && !isBlockScalar(this.last) && comment.column > inner) {
        append(this.last, comment.text);
        i++;
        continue;
      }
      while (
        level < this.closed.length &&
        (this.closed[level] as { column: number }).column > comment.column
      ) {
        level++;
      }
      const owner = this.closed[level];
      if (!owner) break;
      append(owner.node, (comment.blank && !owner.node.comment ? "\n" : "") + comment.text);
      i++;
    }
    const rest = comments.slice(i);
    if (!next) {
      // What is left at the end of a document is the document's.
      if (rest.length > 0) append(this.doc, joined(rest, 0));
      return;
    }
    if (rest.length > 0) {
      next.commentBefore = joined(rest, gap.blank);
      if ((rest[0] as Comment).blank > 0 && !this.fresh) next.spaceBefore = true;
    } else if (gap.blank > 0 && !this.fresh) {
      next.spaceBefore = true;
    }
  }

  /** The comments of the gap from the last node to `to`. */
  private gap(to: number): Gap {
    return scanGap(this.text, this.at, to, this.emptyLines);
  }

  private make<T extends object>(node: T, begin: number): T {
    if (this.settler?.records === false) return node;
    this.doc.made.push(node);
    this.doc.begins.push(begin);
    return node;
  }

  /** Puts a node, just built, where it goes. */
  private attach(node: any, begin: number): void {
    const frame = this.stack[this.stack.length - 1];
    if (!frame) {
      this.doc.contents = node;
    } else if (!frame.map) {
      frame.node.items.push(node);
    } else if (frame.pair) {
      frame.pair.value = node;
      frame.pair = null;
    } else {
      frame.pair = this.make(new Pair(node, null), begin);
      frame.node.items.push(frame.pair);
    }
  }

  private isKey(): boolean {
    const frame = this.stack[this.stack.length - 1];
    return !!frame?.map && !frame.pair;
  }

  /** Counts a key, before any table holds it, against `maxKeyCollisions`. */
  private guardKey(key: any): boolean {
    const guard = this.guard;
    if (guard === undefined || !isScalar(key)) return true;
    const value: unknown = key.value;
    let within = true;
    if (typeof value === "string") within = guard.string(value);
    else {
      const hash = numberHash(value);
      if (hash >= 0) {
        const frame = this.stack[this.stack.length - 1] as Frame;
        frame.chains ??= new Chains();
        within = guard.numeric(frame.chains, hash, frame.node.items.length);
      }
    }
    if (!within) this.refused = (key.range as Range)[0];
    return within;
  }

  private checkKey(key: any): void {
    if (!this.guardKey(key)) return;
    const unique = this.options.uniqueKeys ?? true;
    if (!unique) return;
    const frame = this.stack[this.stack.length - 1] as Frame;
    let repeated = false;
    if (typeof unique === "function") {
      const items = frame.node.items as Pair<any, any>[];
      repeated = items.slice(0, -1).some((pair) => unique(pair.key, key));
    } else if (isScalar(key) && !Number.isNaN(key.value)) {
      frame.keys ??= new Set();
      repeated = frame.keys.has(key.value);
      frame.keys.add(key.value);
    }
    if (repeated) {
      const range = key.range as Range;
      this.error([range[0], range[0] + 1], "DUPLICATE_KEY", "Map keys must be unique");
    }
  }

  private tagName(record: number): string | undefined {
    const id = this.syntax.records[record * S.FIELDS + S.TAG_ID] as number;
    return id < 0 ? undefined : (this.syntax.tags[id] as string);
  }

  private scalar(record: number): Scalar {
    const { records } = this.syntax;
    const base = record * S.FIELDS;
    const style = S.styleOf(records[base + S.INFO] as number);
    const start = records[base + S.START] as number;
    const end = records[base + S.END] as number;
    const source = S.scalarValue(this.syntax, record);
    const tag = this.tagName(record);
    const schema = this.doc.schema;
    const range: Range = [start, end, style >= S.LITERAL ? end : lineTail(this.text, end)];
    const fail = (message: string): void => this.warn(range, "TAG_RESOLVE_FAILED", message);
    let resolved: Resolved = { value: source };
    let custom: CustomTag | undefined;
    try {
      if (tag === undefined) {
        if (style === S.PLAIN) {
          const resolver = schema.match(source);
          custom = resolver ? undefined : schema.customMatch(source);
          if (resolver)
            resolved = resolver.resolve(source, this.options.intAsBigInt === true, this.maxDigits);
          else if (custom) resolved = this.custom(custom, source, fail);
          else if (schema.name === "json") {
            this.error(
              [start, end],
              "TAG_RESOLVE_FAILED",
              `Unresolved plain scalar ${JSON.stringify(source)}`,
            );
          }
        }
      } else if (tag !== "!") {
        custom = schema.custom.find(
          (t) => !t.collection && t.tag === tag && (!t.test || t.test.test(source)),
        );
        if (custom) resolved = this.custom(custom, source, fail);
        else resolved = this.standard(tag, source, fail);
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    const value = resolved.value;
    const node = isScalar(value) ? (value as Scalar) : new Scalar(value);
    node.range = range;
    node.source = source;
    node.type = styles[style] as ScalarType;
    if (style >= S.LITERAL) {
      const header = /^[|>][-+0-9]*[ \t]+#([^\r\n]*)/.exec(this.text.slice(start, end));
      if (header) node.comment = header[1] as string;
    }
    if (tag !== undefined) node.tag = tag;
    const format = resolved.format ?? custom?.format;
    if (format) node.format = format;
    if (resolved.minFractionDigits) node.minFractionDigits = resolved.minFractionDigits;
    return node;
  }

  private custom(tag: CustomTag, source: string, fail: (message: string) => void): Resolved {
    return { value: tag.resolve ? tag.resolve(source, fail, this.options) : source };
  }

  /** A scalar under one of the tags of YAML's own repository. */
  private standard(tag: string, source: string, fail: (message: string) => void): Resolved {
    const name = tag.startsWith(CORE_TAG) ? tag.slice(CORE_TAG.length) : "";
    const schema = this.doc.schema;
    if (name === "str") return { value: source };
    if (name === "binary" && (schema.binary || schema.knownTags)) {
      return { value: binary(source) };
    }
    const resolver = schema.explicit(name, source);
    if (resolver) {
      return resolver.resolve(source, this.options.intAsBigInt === true, this.maxDigits);
    }
    if (name === "float" && schema.match(source)?.name === "int") {
      return { value: Number(source) };
    }
    fail(`Unresolved tag: ${tag}`);
    return { value: source };
  }

  private open(record: number, map: boolean, node: any): void {
    const { records } = this.syntax;
    const base = record * S.FIELDS;
    const flow = S.styleOf(records[base + S.INFO] as number) !== S.BLOCK;
    const start = records[base + S.START] as number;
    if (flow) node.flow = true;
    node.range = [start, start, start];
    const tag = this.tagName(record);
    if (tag !== undefined && tag !== "!") node.tag = tag;
    const parent = this.stack[this.stack.length - 1];
    const held =
      !!parent?.held ||
      (tag !== undefined && this.doc.schema.custom.some((t) => t.collection && t.tag === tag));
    // Only the first document of a text is compared with anything.
    const settling = !held && this.documents.length === 0;
    this.stack.push({
      held: !settling,
      expect: settling ? this.settler?.expect(parent) : undefined,
      entry: this.doc.made.length,
      dirty: false,
      inner: false,
      node,
      map,
      pair: null,
      keys: null,
      chains: undefined,
      column: flow ? -1 : columnOf(this.text, start),
      record,
      tag,
    });
  }

  private close(): void {
    const frame = this.stack.pop() as Frame;
    const { node, tag } = frame;
    const outer = this.stack[this.stack.length - 1];
    if (outer && (frame.dirty || frame.inner)) outer.inner = true;
    if (node.flow) this.emptyLines = 0;
    const end = this.syntax.records[frame.record * S.FIELDS + S.END] as number;
    const range = node.range as Range;
    if (node.flow) {
      const { comments } = scanGap(this.text, this.at, end - 1);
      for (const comment of comments) {
        append(comment.trailing && this.last ? this.last : node, comment.text);
      }
      range[1] = end;
      range[2] = lineTail(this.text, end);
      this.at = end;
      this.last = node;
    } else {
      const items = node.items;
      const lastItem = items[items.length - 1];
      const inner = lastItem instanceof Pair ? (lastItem.value ?? lastItem.key) : lastItem;
      range[1] = range[2] = (inner as any)?.range?.[2] ?? end;
      this.closed.push({ node, column: frame.column });
    }
    if (tag !== undefined && tag !== "!") this.collectionTag(frame, tag);
    else if (frame.map && this.options.stringKeys) throw new Error("`stringKeys` is not supported");
  }

  private collectionTag(frame: Frame, tag: string): void {
    const { node } = frame;
    const schema = this.doc.schema;
    const kind = frame.map ? "map" : "seq";
    const range = node.range as Range;
    const custom = schema.custom.find((t) => t.collection === kind && t.tag === tag);
    if (custom) {
      const fail = (message: string): void => this.warn(range, "TAG_RESOLVE_FAILED", message);
      const result = custom.resolve ? custom.resolve(node, fail, this.options) : node;
      if (result !== node) {
        const next: any = isNode(result) ? result : new Scalar(result);
        next.tag = tag;
        next.range = range;
        this.replace(node, next);
      }
      return;
    }
    const name = tag.startsWith(CORE_TAG) ? tag.slice(CORE_TAG.length) : "";
    const known =
      name === kind ||
      (schema.knownTags || schema.name === "yaml-1.1"
        ? frame.map
          ? name === "set"
          : name === "omap" || name === "pairs"
        : false);
    if (!known) this.warn(range, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tag}`);
  }

  /** Puts `next` where the collection just closed was. */
  private replace(node: any, next: any): void {
    const frame = this.stack[this.stack.length - 1];
    if (!frame) {
      this.doc.contents = next;
    } else {
      const items = frame.node.items as any[];
      const lastItem = items[items.length - 1];
      if (lastItem === node) items[items.length - 1] = next;
      else if (lastItem?.value === node) lastItem.value = next;
      else if (lastItem?.key === node) lastItem.key = next;
    }
    const at = this.doc.made.lastIndexOf(node);
    if (at >= 0) this.doc.made[at] = next;
  }

  /** Notes what the alias at `record` brings in, for `toJS` to charge. */
  private measure(alias: Alias, record: number): void {
    if (this.costs === undefined) {
      const { aliasBytes, aliasNodes, aliasStream } = this.limits;
      const { each, total } = aliasSizes(this.syntax);
      this.costs = {
        bytes: aliasCosts(this.syntax),
        nodes: each,
        budget: {
          bytes: Math.max(aliasBytes.floor, aliasBytes.factor * textCost(this.text)),
          nodes: Math.max(aliasNodes.floor, aliasNodes.factor * total),
          tags: this.syntax.expanded ?? 0,
          stream: aliasStream ? { documents: new Map(), bytes: 0, nodes: 0 } : undefined,
        },
      };
    }
    const { bytes, nodes, budget } = this.costs;
    const value: AliasCost = {
      cost: bytes.get(record) ?? 0,
      nodes: nodes.get(record) ?? 0,
      document: this.documents.length,
      budget,
    };
    Object.defineProperty(alias, ALIAS_COST, { value, configurable: true });
  }

  private node(record: number, kind: number): void {
    const { records } = this.syntax;
    const base = record * S.FIELDS;
    const start = records[base + S.START] as number;
    const anchorAt = records[base + S.ANCHOR] as number;
    const tagAt = records[base + S.TAG] as number;
    let begin = start;
    if (anchorAt >= 0 && anchorAt < begin) begin = anchorAt;
    if (tagAt >= 0 && tagAt < begin) begin = tagAt;

    let node: any;
    if (kind === S.SCALAR) {
      node = this.scalar(record);
    } else if (kind === S.ALIAS) {
      node = new Alias(S.anchorName(this.text, start));
      this.measure(node, record);
      const end = records[base + S.END] as number;
      node.range = [start, end, lineTail(this.text, end)];
    } else {
      node = kind === S.MAPPING_START ? new YAMLMap(this.doc.schema) : new YAMLSeq(this.doc.schema);
    }
    if (anchorAt >= 0) node.anchor = S.anchorName(this.text, anchorAt);

    const parent = this.stack[this.stack.length - 1];
    // A value with no `:` before it was not written at all.
    if (
      kind === S.SCALAR &&
      begin === records[base + S.END] &&
      parent?.pair &&
      !/:/.test(this.text.slice(this.at, begin).replace(/#.*/g, "")) &&
      this.text[begin - 1] !== ":"
    ) {
      parent.pair = null;
      return;
    }

    // Comments of the gap before this node.
    if (begin >= this.at) {
      // Before a `,` they belong to the entry that the comma ends.
      if (parent && parent.column < 0 && this.last) {
        const comma = this.text
          .slice(this.at, begin)
          .replace(/#.*/g, (c) => " ".repeat(c.length))
          .indexOf(",");
        if (comma > 0) {
          for (const comment of this.gap(this.at + comma).comments) append(this.last, comment.text);
          this.at += comma + 1;
          this.last = null;
        }
      }
      const gap = this.gap(begin);
      if (gap.comments.length > 0 || gap.blank > 0) {
        const column = gap.comments.length > 0 ? columnOf(this.text, begin) : 0;
        const frame = this.stack[this.stack.length - 1];
        // A comment after `key:` or `-` belongs to what follows.
        if (this.isKey() === false && frame?.map) this.last = null;
        let target = node;
        const isCollectionStart = kind === S.MAPPING_START || kind === S.SEQUENCE_START;
        // Comments before the first entry of a document with no `---`
        // describe that entry rather than the whole collection.
        if (isCollectionStart && !frame && this.doc.directives.docStart === null && !node.flow) {
          target = null;
        }
        if (target) this.distribute(gap, column, target);
        else this.pending = gap;
      }
      this.at = begin;
    }
    if (this.pending && (kind === S.SCALAR || kind === S.ALIAS)) {
      // A blank line at the very top of a stream is not one before a node.
      this.fresh = this.documents.length === 0 && this.doc.directives.docStart === null;
      this.distribute(this.pending, 0, node);
      this.pending = null;
    }
    this.fresh = false;
    this.closed = [];

    const asKey = this.isKey();
    const first = this.doc.made.length;
    this.make(node, begin);
    this.attach(node, begin);
    if (asKey) this.checkKey(node);
    if (parent && (asKey || !parent.map)) this.settle(parent, first);
    if (kind === S.SCALAR || kind === S.ALIAS) {
      this.at = records[base + S.END] as number;
      this.last = node;
      this.emptyLines = isBlockScalar(node) && node.value !== "" ? this.trailing(begin) : 0;
    } else {
      this.open(record, kind === S.MAPPING_START, node);
      this.last = null;
      this.emptyLines = 0;
      if (node.flow)
        this.at = start + (this.text[start] === "[" || this.text[start] === "{" ? 1 : 0);
    }
  }

  /** A new entry of `frame` began at `made[next]`, so the one before is final. */
  private settle(frame: Frame, next: number): void {
    const index = frame.node.items.length - 2;
    if (this.settler && !frame.held && index >= 0) {
      // What changed within cannot be as expected, so it is not looked at again.
      if (frame.inner || !this.settler.settle(this.doc, frame, index, frame.entry, next)) {
        frame.dirty = true;
      }
    }
    frame.inner = false;
    frame.entry = next;
  }

  private pending: Gap | null = null;
  /** Empty lines that ended the last block scalar without being part of it. */
  private emptyLines = 0;

  /** The empty lines a block scalar that ends at `at` does not keep. */
  private trailing(begin: number): number {
    const source = this.text.slice(begin, this.at);
    if (/^[^\n#]*\+/.test(source)) return 0;
    // The breaks in the white space that ends it, less one.
    let breaks = 0;
    for (let i = source.length - 1; i >= 0 && " \t\r\n".includes(source[i] as string); i--) {
      if (source[i] === "\n") breaks++;
    }
    return Math.max(0, breaks - 1);
  }

  compose(): void {
    const { records, count } = this.syntax;
    for (let record = 0; record < count; record++) {
      const info = records[record * S.FIELDS + S.INFO] as number;
      const kind = S.kindOf(info);
      if (kind === S.DOCUMENT_START) this.startDocument(record, (info & S.MARKED) !== 0);
      else if (kind === S.DOCUMENT_END) this.endDocument(record, (info & S.MARKED) !== 0);
      else if (kind === S.SEQUENCE_END || kind === S.MAPPING_END) this.close();
      else this.node(record, kind);
      if (this.refused !== undefined) break;
    }
    const failure =
      this.refused === undefined
        ? this.syntax.error
        : yamlError("limit", COLLIDING, { line: 0, column: 0, offset: this.refused });
    if (!failure) return;
    if (!this.doc || this.documents[this.documents.length - 1] === this.doc) {
      const offset = Math.min(this.at, this.text.length);
      const marked = this.text.startsWith("---", offset);
      this.startDocumentAt(offset, marked);
    }
    while (this.stack.length > 0) this.close();
    const offset = failure.offset ?? 0;
    const code = errorCode(failure);
    this.doc.errors.push(new YAMLParseError([offset, offset + 1], code, reasonOf(failure)));
    this.documents.push(this.doc);
  }

  /** A document for an error that comes before any document began. */
  private startDocumentAt(offset: number, marked: boolean): void {
    this.doc = emptyDocument(this.options, this.at, this.text.length);
    this.doc.range = [offset, offset, offset];
    if (marked) this.doc.directives.docStart = true;
  }
}

function emptyDocument(options: Options, start: number, end: number): Composed {
  const version = options.version ?? "1.2";
  return {
    contents: null,
    errors: [],
    warnings: [],
    commentBefore: null,
    comment: null,
    directives: directives(version),
    schema: new Schema(options, version),
    range: [start, start, end],
    start,
    end,
    made: [],
    begins: [],
  };
}

/** `!!binary` text as bytes, a `Buffer` where there is one. */
function binary(source: string): Uint8Array {
  const Buffer = (globalThis as any).Buffer;
  if (typeof Buffer === "function") return Buffer.from(source, "base64");
  const decoded = atob(source.replace(/\s+/g, ""));
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

export interface Stream {
  documents: Composed[];
  /** What a stream with no document holds. */
  empty: Composed;
}

export function compose(
  source: string,
  options: Options,
  settler?: Settler,
  limits = resolveLimits(options.limits),
): Stream {
  if (typeof source !== "string") throw new TypeError("source is not a string");
  if (options.keepSourceTokens)
    throw new Error("`keepSourceTokens` is not supported by oneyaml/compat/yaml");
  if (options.stringKeys) throw new Error("`stringKeys` is not supported by oneyaml/compat/yaml");
  if (options.lineCounter) countLines(source, options.lineCounter as LineCounter);
  const composer = new Composer(
    parseSyntax(source, limits, undefined, undefined, true),
    options,
    limits,
    settler,
  );
  composer.compose();
  const empty = emptyDocument(options, 0, source.length);
  if (composer.documents.length === 0) {
    const gap = scanGap(source, 0, source.length);
    if (gap.comments.length > 0) empty.comment = joined(gap.comments, 0);
  }
  return { documents: composer.documents, empty };
}
