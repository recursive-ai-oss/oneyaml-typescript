// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// The options and callback types, named and shaped as in `yaml`.
import type { LimitPreset, Limits } from "../../types.ts";
import type { LineCounter } from "./errors.ts";
import type { Pair, ParsedNode, Scalar, ScalarType } from "./nodes.ts";
import type { CustomTag } from "./schema.ts";

export type Reviver = (this: any, key: any, value: any) => any;
export type Replacer = any[] | ((this: any, key: any, value: any) => unknown);
export type Tags = Array<CustomTag | string>;
export type ScalarTag = CustomTag;
export type CollectionTag = CustomTag;

export type ParseOptions = {
  /** Reads every integer as a bigint. */
  intAsBigInt?: boolean;
  /** Not supported. */
  keepSourceTokens?: boolean;
  /** Not in `yaml`: tightens or raises this library's limits. */
  limits?: LimitPreset | Limits | undefined;
  /** Collects the offsets of line starts. */
  lineCounter?: LineCounter;
  /** Adds the line, column and source text to error messages. Default: true. */
  prettyErrors?: boolean;
  /** Accepted; input is always read strictly. */
  strict?: boolean;
  /** Not supported. */
  stringKeys?: boolean;
  /** Whether a repeated key is an error, or a comparison of two keys. Default: true. */
  uniqueKeys?: boolean | ((a: ParsedNode, b: ParsedNode) => boolean);
};

export type DocumentOptions = {
  logLevel?: "silent" | "debug" | "error" | "warn" | undefined;
  version?: "1.1" | "1.2" | "next";
};

export type SchemaOptions = {
  /** Not supported. */
  compat?: string | Tags | null;
  customTags?: Tags | ((tags: Tags) => Tags) | null;
  merge?: boolean;
  resolveKnownTags?: boolean;
  schema?: string;
  sortMapEntries?: boolean | ((a: Pair<any, any>, b: Pair<any, any>) => number);
  toStringDefaults?: ToStringOptions;
};

export type CreateNodeOptions = {
  aliasDuplicateObjects?: boolean;
  anchorPrefix?: string;
  flow?: boolean;
  keepUndefined?: boolean | null;
  /** Not supported. */
  onTagObj?: (tag: CustomTag) => void;
  tag?: string;
};

export type ToJSOptions = {
  mapAsMap?: boolean;
  maxAliasCount?: number;
  onAnchor?: (value: unknown, count: number) => void;
  reviver?: Reviver;
};

export type ToStringOptions = {
  blockQuote?: boolean | "folded" | "literal";
  collectionStyle?: "any" | "block" | "flow";
  commentString?: (comment: string) => string;
  defaultKeyType?: ScalarType | null;
  defaultStringType?: Scalar.Type;
  directives?: boolean | null;
  doubleQuotedAsJSON?: boolean;
  doubleQuotedMinMultiLineLength?: number;
  falseStr?: string;
  flowCollectionPadding?: boolean;
  indent?: number;
  indentSeq?: boolean;
  lineWidth?: number;
  minContentWidth?: number;
  nullStr?: string;
  simpleKeys?: boolean;
  singleQuote?: boolean | null;
  trailingComma?: boolean;
  trueStr?: string;
  verifyAliasOrder?: boolean;
};
