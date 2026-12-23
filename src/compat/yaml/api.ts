// Everything the entry point exports, apart so that it can also be the default.
// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
import { resolveLimits } from "../../limits.ts";
import { compose, type Directives, type Options } from "./compose.ts";
import { Document, parsedDocument } from "./document.ts";
import {
  countLines,
  LineCounter,
  prettify,
  YAMLError,
  YAMLParseError,
  YAMLWarning,
} from "./errors.ts";
import { fastParse, SLOW } from "./fast.ts";
import {
  Alias,
  isAlias,
  isCollection,
  isDocument,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  Pair,
  Scalar,
  YAMLMap,
  YAMLSeq,
} from "./nodes.ts";
import { unsupported } from "./run.ts";
import { warn } from "./to-js.ts";
import type {
  CreateNodeOptions,
  DocumentOptions,
  ParseOptions,
  Replacer,
  Reviver,
  SchemaOptions,
  ToJSOptions,
  ToStringOptions,
} from "./types.ts";
import { visit, visitAsync } from "./visit.ts";

export type { Directives } from "./compose.ts";
export type { ErrorCode, LinePos } from "./errors.ts";
export type { Node, ParsedNode, Range } from "./nodes.ts";
export type { CustomTag } from "./schema.ts";
export type {
  CollectionTag,
  CreateNodeOptions,
  DocumentOptions,
  ParseOptions,
  Replacer,
  Reviver,
  ScalarTag,
  SchemaOptions,
  Tags,
  ToJSOptions,
  ToStringOptions,
} from "./types.ts";
export type { asyncVisitor, asyncVisitorFn, visitor, visitorFn } from "./visit.ts";

export interface EmptyStream extends Array<Document.Parsed>, StreamInfo {
  empty: true;
}

interface StreamInfo {
  comment: string;
  directives: Directives;
  errors: YAMLError[];
  warnings: YAMLError[];
}

type All = ParseOptions & DocumentOptions & SchemaOptions;

/** The documents of `source`, and what the stream holds if it has none. */
function read(source: string, options: Options, single: boolean) {
  const pretty = options.prettyErrors !== false;
  const { documents, empty } = compose(source, options);
  const composed = documents.length > 0 ? documents : [empty];
  const count = single ? 1 : composed.length;
  const last = composed[count - 1];
  // Trailing comments stay with the last document.
  if (last && count === composed.length) last.end = source.length;
  if (single && composed.length > 1 && options.logLevel !== "silent") {
    const next = composed[1] as (typeof composed)[number];
    (composed[0] as typeof next).errors.push(
      new YAMLParseError(
        [next.range[0], next.range[1]],
        "MULTIPLE_DOCS",
        "Source contains multiple documents; please use YAML.parseAllDocuments()",
      ),
    );
  }
  if (pretty) {
    let counter = options.lineCounter;
    for (const { errors, warnings } of composed) {
      for (const error of [...errors, ...warnings]) {
        if (!counter) {
          counter = new LineCounter();
          countLines(source, counter);
        }
        prettify(source, counter, error);
      }
    }
  }
  const parsed = composed.slice(0, count).map((doc) => parsedDocument(doc, source, options));
  return { parsed, none: documents.length === 0 };
}

type Node = import("./nodes.ts").Node;
type ParsedNode = import("./nodes.ts").ParsedNode;

/** A parsed document, typed by what its caller says it holds. */
type Parsed<Contents extends Node, Strict extends boolean> = Contents extends ParsedNode
  ? Document.Parsed<Contents, Strict>
  : Document<Contents, Strict>;

/** One document from `source`; errors are collected on it, not thrown. */
export function parseDocument<Contents extends Node = ParsedNode, Strict extends boolean = true>(
  source: string,
  options: All = {},
): Parsed<Contents, Strict> {
  return read(source, options, true).parsed[0] as never;
}

/** Every document of a stream. */
export function parseAllDocuments<
  Contents extends Node = ParsedNode,
  Strict extends boolean = true,
>(source: string, options: All = {}): Array<Parsed<Contents, Strict>> | EmptyStream {
  const { parsed, none } = read(source, options, false);
  if (!none) return parsed as never;
  const doc = parsed[0] as Document;
  return Object.assign([], {
    empty: true as const,
    comment: doc.comment ?? "",
    directives: doc.directives as Directives,
    errors: doc.errors,
    warnings: doc.warnings,
  }) as never;
}

// Options under which `parse` reads the same as without them.
const harmless = new Set(["prettyErrors", "strict", "logLevel", "maxAliasCount", "limits"]);

/** The value of a stream of one document. */
export function parse(src: string, options?: All & ToJSOptions): any;
export function parse(src: string, reviver: Reviver, options?: All & ToJSOptions): any;
export function parse(src: string, second?: any, third?: any): any {
  let reviver: Reviver | undefined;
  let options = third;
  if (typeof second === "function") reviver = second;
  else if (third === undefined && second && typeof second === "object") options = second;
  if (
    !reviver &&
    typeof src === "string" &&
    (!options || Object.keys(options).every((key) => harmless.has(key)))
  ) {
    const value = fastParse(src, options?.limits);
    if (value !== SLOW) return value;
  }
  const doc = parseDocument(src, options) as Document;
  const level = doc.options.logLevel;
  if (level === "warn" || level === "debug") {
    for (const warning of doc.warnings) {
      // An unresolved tag is thrown below instead.
      if (!warning.message.startsWith("Unresolved tag")) warn(warning);
    }
  }
  if (doc.errors.length > 0) {
    if (level !== "silent") throw doc.errors[0];
    doc.errors = [];
  }
  return doc.toJS({ reviver, ...options });
}

type StringifyOptions = DocumentOptions &
  SchemaOptions &
  ParseOptions &
  CreateNodeOptions &
  ToStringOptions;

/** A value as a YAML document. */
export function stringify(value: any, options?: StringifyOptions | number | string): string;
export function stringify(
  value: any,
  replacer?: Replacer | null,
  options?: StringifyOptions | number | string,
): string;
export function stringify(value: any, second?: any, third?: any): string | undefined {
  let replacer: Replacer | null = null;
  let options = third;
  if (typeof second === "function" || Array.isArray(second)) replacer = second;
  else if (third === undefined && second) options = second;
  if (typeof options === "string") options = options.length;
  if (typeof options === "number") {
    const indent = Math.round(options);
    options = indent < 1 ? undefined : indent > 8 ? { indent: 8 } : { indent };
  }
  // A misspelt limit is an error even where nothing is left to hold to it.
  if (options?.limits !== undefined) resolveLimits(options.limits);
  if (value === undefined) {
    const { keepUndefined } = options ?? second ?? {};
    if (!keepUndefined) return undefined;
  }
  if (isDocument(value) && !replacer) return (value as Document).toString(options);
  return new Document(value, replacer, options).toString(options);
}

/** Something of `yaml` that is not here: using it says so. */
function missing(name: string): any {
  const fail = (): never => unsupported(`\`${name}\``);
  // A class, so that it can be called and constructed as well as read from.
  return new Proxy(class {}, { apply: fail, construct: fail, get: fail });
}

export const Composer: any = /* @__PURE__ */ missing("Composer");
export const CST: any = /* @__PURE__ */ missing("CST");
export const Lexer: any = /* @__PURE__ */ missing("Lexer");
export const Parser: any = /* @__PURE__ */ missing("Parser");
export const Schema: any = /* @__PURE__ */ missing("Schema");

export {
  Alias,
  Document,
  isAlias,
  isCollection,
  isDocument,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  Pair,
  Scalar,
  visit,
  visitAsync,
  YAMLError,
  YAMLMap,
  YAMLParseError,
  YAMLSeq,
  YAMLWarning,
};
