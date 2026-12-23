// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// `Document`: a node tree with what was said about it, and for a parsed one, the
// source it came from.
import { type Composed, type Directives, directives, type Options } from "./compose.ts";
import { collectionFromPath, createNode } from "./create.ts";
import type { YAMLError } from "./errors.ts";
import {
  Alias,
  anchored,
  DOC,
  isAlias,
  isCollection,
  isEmptyPath,
  isNode,
  isPair,
  isScalar,
  NODE_TYPE,
  Pair,
  type Range,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "./nodes.ts";
import { Schema } from "./schema.ts";
import { type Origin, splice } from "./splice.ts";
import { nodeToJS } from "./to-js.ts";
import type {
  CreateNodeOptions,
  DocumentOptions,
  ParseOptions,
  Replacer,
  SchemaOptions,
  ToJSOptions,
  ToStringOptions,
} from "./types.ts";
import { writeDocument } from "./write.ts";

const origins = new WeakMap<object, Origin>();

export declare namespace Document {
  export interface Parsed<
    Contents extends ParsedContent = ParsedContent,
    Strict extends boolean = true,
  > extends Document<Contents, Strict> {
    range: Range;
  }
}
type ParsedContent = import("./nodes.ts").ParsedNode;
type AnyNode = import("./nodes.ts").Node;

export class Document<Contents extends AnyNode = AnyNode, Strict extends boolean = true> {
  declare readonly [NODE_TYPE]: symbol;
  /** A comment before this document. */
  commentBefore: string | null = null;
  /** A comment immediately after this document. */
  comment: string | null = null;
  declare contents: Strict extends true ? Contents | null : Contents;
  declare directives: Strict extends true ? Directives | undefined : Directives;
  errors: YAMLError[] = [];
  declare options: ParseOptions &
    DocumentOptions & {
      intAsBigInt: boolean;
      logLevel: NonNullable<DocumentOptions["logLevel"]>;
      prettyErrors: boolean;
      strict: boolean;
    };
  declare range?: Range;
  declare schema: Schema;
  warnings: YAMLError[] = [];

  constructor(
    value?: any,
    options?: DocumentOptions & SchemaOptions & ParseOptions & CreateNodeOptions,
  );
  constructor(
    value: any,
    replacer: null | Replacer,
    options?: DocumentOptions & SchemaOptions & ParseOptions & CreateNodeOptions,
  );
  constructor(value?: any, replacer?: any, options?: any) {
    Object.defineProperty(this, NODE_TYPE, { value: DOC });
    let chosen: Replacer | null = null;
    let settings = options;
    if (typeof replacer === "function" || Array.isArray(replacer)) chosen = replacer;
    else if (options === undefined && replacer) settings = replacer;
    this.options = {
      intAsBigInt: false,
      keepSourceTokens: false,
      logLevel: "warn",
      prettyErrors: true,
      strict: true,
      stringKeys: false,
      uniqueKeys: true,
      version: "1.2",
      ...settings,
    };
    const version = this.options.version ?? "1.2";
    this.directives = directives(version);
    this.setSchema(version, settings);
    this.contents = (
      value === undefined ? null : this.createNode(value, chosen, settings)
    ) as this["contents"];
  }

  clone(): Document<Contents, Strict> {
    const copy: Document<Contents, Strict> = Object.create(Object.getPrototypeOf(this));
    Object.defineProperty(copy, NODE_TYPE, { value: DOC });
    Object.assign(copy, this);
    copy.errors = this.errors.slice();
    copy.warnings = this.warnings.slice();
    copy.options = { ...this.options };
    if (this.directives) {
      copy.directives = structuredClone(this.directives) as this["directives"];
    }
    const contents: any = this.contents;
    if (isNode(contents)) {
      copy.contents = (
        isCollection(contents)
          ? (contents as YAMLMap).clone(copy.schema)
          : (contents as any).clone()
      ) as this["contents"];
    }
    if (this.range) copy.range = this.range.slice() as Range;
    const origin = origins.get(this);
    if (origin)
      origins.set(copy, { ...origin, made: follow(origin.made, contents, copy.contents) });
    return copy;
  }

  add(value: any): void {
    if (assertCollection(this.contents)) (this.contents as any).add(value);
  }

  addIn(path: Iterable<unknown>, value: unknown): void {
    if (assertCollection(this.contents)) (this.contents as any).addIn(path, value);
  }

  /** An alias of `node`, which is given an anchor if it has none. */
  createAlias(node: Scalar | YAMLMap | YAMLSeq, name?: string): Alias {
    if (!node.anchor) {
      const taken = anchorNames(this);
      node.anchor = !name || taken.has(name) ? freeName(name || "a", taken) : name;
    }
    return new Alias(node.anchor);
  }

  createNode<T = unknown>(value: T, options?: CreateNodeOptions): any;
  createNode<T = unknown>(
    value: T,
    replacer: Replacer | CreateNodeOptions | null,
    options?: CreateNodeOptions,
  ): any;
  createNode(input: unknown, replacer?: any, options?: any): any {
    let value = input;
    let chosen: Replacer | undefined;
    let settings: CreateNodeOptions | undefined = options;
    if (typeof replacer === "function") {
      value = replacer.call({ "": value }, "", value);
      chosen = replacer;
    } else if (Array.isArray(replacer)) {
      const extra = replacer
        .filter((v) => typeof v === "number" || v instanceof String || v instanceof Number)
        .map(String);
      chosen = extra.length > 0 ? replacer.concat(extra) : replacer;
    } else if (options === undefined && replacer) {
      settings = replacer;
    }
    return createNode(value, this.schema, chosen, {
      ...settings,
      taken: () => anchorNames(this),
    });
  }

  createPair<K extends AnyNode = AnyNode, V extends AnyNode = AnyNode>(
    key: unknown,
    value: unknown,
    options: CreateNodeOptions = {},
  ): Pair<K, V> {
    return new Pair(
      this.createNode(key, null, options) as K,
      this.createNode(value, null, options) as V,
    );
  }

  delete(key: unknown): boolean {
    return assertCollection(this.contents) ? (this.contents as any).delete(key) : false;
  }

  deleteIn(path: Iterable<unknown> | null): boolean {
    if (isEmptyPath(path)) {
      if (this.contents == null) return false;
      this.contents = null as this["contents"];
      return true;
    }
    return assertCollection(this.contents)
      ? (this.contents as any).deleteIn(path as Iterable<unknown>)
      : false;
  }

  get(key: unknown, keepScalar?: boolean): Strict extends true ? unknown : any {
    return (
      isCollection(this.contents) ? (this.contents as any).get(key, keepScalar) : undefined
    ) as any;
  }

  getIn(path: Iterable<unknown> | null, keepScalar?: boolean): Strict extends true ? unknown : any {
    const contents: any = this.contents;
    if (isEmptyPath(path)) {
      return !keepScalar && isScalar(contents) ? (contents.value as any) : contents;
    }
    return (
      isCollection(contents)
        ? (contents as YAMLMap).getIn(path as Iterable<unknown>, keepScalar)
        : undefined
    ) as any;
  }

  has(key: unknown): boolean {
    return isCollection(this.contents) ? (this.contents as any).has(key) : false;
  }

  hasIn(path: Iterable<unknown> | null): boolean {
    if (isEmptyPath(path)) return this.contents !== undefined;
    return isCollection(this.contents)
      ? (this.contents as any).hasIn(path as Iterable<unknown>)
      : false;
  }

  set(key: any, value: unknown): void {
    if (this.contents == null) {
      this.contents = collectionFromPath(this.schema, [key], value) as this["contents"];
    } else if (assertCollection(this.contents)) {
      (this.contents as any).set(key, value);
    }
  }

  setIn(path: Iterable<unknown> | null, value: unknown): void {
    if (isEmptyPath(path)) {
      this.contents = value as this["contents"];
    } else if (this.contents == null) {
      this.contents = collectionFromPath(
        this.schema,
        Array.from(path as Iterable<unknown>),
        value,
      ) as this["contents"];
    } else if (assertCollection(this.contents)) {
      (this.contents as any).setIn(path as Iterable<unknown>, value);
    }
  }

  /** Changes the YAML version and schema that writing uses. */
  setSchema(version: "1.1" | "1.2" | "next" | null, options: SchemaOptions = {}): void {
    const name = typeof version === "number" ? String(version) : version;
    let chosen: SchemaOptions;
    if (name === "1.1") chosen = { resolveKnownTags: false, schema: "yaml-1.1" };
    else if (name === "1.2" || name === "next") {
      chosen = { resolveKnownTags: true, schema: "core" };
    } else if (name === null) {
      throw new Error("`setSchema(null)` is not supported by oneyaml/compat/yaml");
    } else {
      throw new Error(
        `Expected '1.1', '1.2' or null as first argument, but found: ${JSON.stringify(name)}`,
      );
    }
    if (this.directives) this.directives.yaml.version = name;
    const limits = (options as ParseOptions).limits ?? this.options.limits;
    this.schema = new Schema({ ...chosen, ...options, limits }, name);
  }

  toJS(options: ToJSOptions & { [ignored: string]: unknown } = {}): any {
    return nodeToJS(this.contents, this, options);
  }

  toJSON(jsonArg?: string | null, onAnchor?: ToJSOptions["onAnchor"]): any {
    return nodeToJS(this.contents, this, {
      json: true,
      jsonArg,
      mapAsMap: false,
      ...(onAnchor && { onAnchor }),
    });
  }

  toString(options: ToStringOptions = {}): string {
    if (this.errors.length > 0) throw new Error("Document with errors cannot be stringified");
    if ("indent" in options && (!Number.isInteger(options.indent) || Number(options.indent) <= 0)) {
      throw new Error(
        `"indent" option must be a positive integer, not ${JSON.stringify(options.indent)}`,
      );
    }
    const origin = origins.get(this);
    if (origin) {
      const text = splice(origin, this, options);
      if (text !== null) return text;
    }
    return writeDocument(this, options);
  }
}

/** A parsed document over what the composer built. */
export function parsedDocument(composed: Composed, source: string, options: Options): Document {
  const doc: Document = Object.create(Document.prototype);
  Object.defineProperty(doc, NODE_TYPE, { value: DOC });
  const own = new Document(undefined, options as never);
  Object.assign(doc, own, {
    commentBefore: composed.commentBefore,
    comment: composed.comment,
    contents: composed.contents,
    directives: composed.directives,
    errors: composed.errors,
    warnings: composed.warnings,
    range: composed.range,
    schema: composed.schema,
  });
  const { made, start, end } = composed;
  origins.set(doc, { source: source.slice(start, end), options, made });
  return doc;
}

/** The nodes of a copied tree in the places the originals had. */
function follow(made: object[], from: unknown, to: unknown): object[] {
  const copies = new Map<unknown, unknown>();
  const stack: [any, any][] = [[from, to]];
  while (stack.length > 0) {
    const [node, copy] = stack.pop() as [any, any];
    if (!node || !copy || typeof node !== "object") continue;
    copies.set(node, copy);
    if (isPair(node)) stack.push([node.key, (copy as any).key], [node.value, (copy as any).value]);
    else if (isCollection(node)) {
      for (let i = 0; i < node.items.length; i++) {
        stack.push([node.items[i], (copy as any).items[i]]);
      }
    }
  }
  return made.map((node) => (copies.get(node) as object | undefined) ?? node);
}

function assertCollection(contents: unknown): boolean {
  if (isCollection(contents)) return true;
  throw new Error("Expected a YAML collection as document contents");
}

export function anchorNames(doc: Document<any, boolean>): Set<string> {
  const names = new Set<string>();
  for (const node of anchored(doc.contents)) {
    const { anchor } = node as { anchor?: string };
    if (!isAlias(node) && anchor) names.add(anchor);
  }
  return names;
}

function freeName(prefix: string, taken: Set<string>): string {
  let i = 1;
  while (taken.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}
