// `Type`, `Schema` and the types and schemas of js-yaml 4.
//
// Tags resolve as js-yaml 4 documents them. That includes what YAML 1.2 does
// not have (`0b101`, `-0x1F`, timestamps, `<<`); where js-yaml misses a YAML 1.2
// form (`-.5`) or would change the value (an integer beyond the safe range, a
// date that does not exist), the value is kept.

import { YAMLException } from "./exception.ts";

export type Kind = "scalar" | "sequence" | "mapping";

export interface TypeConstructorOptions {
  kind?: Kind | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: what a node holds depends on its kind.
  resolve?: ((data: any) => boolean) | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: as above.
  construct?: ((data: any, type?: string) => any) | undefined;
  instanceOf?: object | undefined;
  predicate?: ((data: object) => boolean) | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: a type may represent a value as anything.
  represent?: ((data: object) => any) | { [x: string]: (data: object) => any } | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: as above.
  representName?: ((data: object) => any) | undefined;
  defaultStyle?: string | undefined;
  multi?: boolean | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: style names may be numbers.
  styleAliases?: { [x: string]: any } | undefined;
}

const OPTIONS = new Set([
  "kind",
  "multi",
  "resolve",
  "construct",
  "instanceOf",
  "predicate",
  "represent",
  "representName",
  "defaultStyle",
  "styleAliases",
]);

export class Type {
  declare tag: string;
  declare options: TypeConstructorOptions;
  declare kind: Kind | null;
  // biome-ignore lint/suspicious/noExplicitAny: what a node holds depends on its kind.
  declare resolve: (data: any) => boolean;
  // biome-ignore lint/suspicious/noExplicitAny: as above.
  declare construct: (data: any, type?: string) => any;
  declare instanceOf: object | null;
  declare predicate: ((data: object) => boolean) | null;
  declare represent: TypeConstructorOptions["represent"] | null;
  declare representName: TypeConstructorOptions["representName"] | null;
  declare defaultStyle: string | null;
  declare multi: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: style names may be numbers.
  declare styleAliases: { [x: string]: any };

  constructor(tag: string, opts?: TypeConstructorOptions) {
    const options = opts || {};
    for (const name of Object.keys(options)) {
      if (!OPTIONS.has(name)) {
        throw new YAMLException(
          `Unknown option "${name}" is met in definition of "${tag}" YAML type.`,
        );
      }
    }
    this.options = options;
    this.tag = tag;
    this.kind = options.kind || null;
    this.resolve = options.resolve || (() => true);
    this.construct = options.construct || ((data) => data);
    this.instanceOf = options.instanceOf || null;
    this.predicate = options.predicate || null;
    this.represent = options.represent || null;
    this.representName = options.representName || null;
    this.defaultStyle = options.defaultStyle || null;
    this.multi = options.multi || false;
    this.styleAliases = Object.create(null);
    for (const [style, aliases] of Object.entries(options.styleAliases || {})) {
      for (const alias of aliases) this.styleAliases[String(alias)] = style;
    }
    if (this.kind !== "scalar" && this.kind !== "sequence" && this.kind !== "mapping") {
      throw new YAMLException(`Unknown kind "${this.kind}" is specified for "${tag}" YAML type.`);
    }
  }
}

/** Also true of a type made by js-yaml itself, which some add-ons hand over. */
function isType(value: unknown): value is Type {
  if (value instanceof Type) return true;
  const type = value as Partial<Type> | null;
  return (
    typeof type === "object" &&
    type !== null &&
    typeof type.tag === "string" &&
    typeof type.kind === "string" &&
    typeof type.resolve === "function" &&
    typeof type.construct === "function"
  );
}

export interface SchemaDefinition {
  implicit?: Type[] | undefined;
  explicit?: Type[] | undefined;
}

type ByTag = Record<string, Type>;

export interface TypeMap {
  scalar: ByTag;
  sequence: ByTag;
  mapping: ByTag;
  fallback: ByTag;
  multi: Record<Kind | "fallback", Type[]>;
}

/** A later type replaces an earlier one with the same tag and kind, in place. */
function compileList(types: readonly Type[]): Type[] {
  const places = new Map<string, number>();
  const result: Type[] = [];
  for (const type of types) {
    const identity = `${type.multi} ${type.kind} ${type.tag}`;
    const place = places.get(identity) ?? result.length;
    places.set(identity, place);
    result[place] = type;
  }
  return result;
}

function compileMap(types: readonly Type[]): TypeMap {
  const table = (): ByTag => Object.create(null) as ByTag;
  const map: TypeMap = {
    scalar: table(),
    sequence: table(),
    mapping: table(),
    fallback: table(),
    multi: { scalar: [], sequence: [], mapping: [], fallback: [] },
  };
  for (const type of types) {
    const kind = type.kind as Kind;
    if (type.multi) {
      map.multi[kind].push(type);
      map.multi.fallback.push(type);
    } else {
      map[kind][type.tag] = map.fallback[type.tag] = type;
    }
  }
  return map;
}

export class Schema {
  declare implicit: Type[];
  declare explicit: Type[];
  declare compiledImplicit: Type[];
  declare compiledExplicit: Type[];
  declare compiledTypeMap: TypeMap;

  constructor(definition: SchemaDefinition | Type[] | Type) {
    // biome-ignore lint/correctness/noConstructorReturn: `new Schema(x)` is an extension of nothing.
    return Schema.prototype.extend.call(Object.create(new.target.prototype), definition);
  }

  extend(definition: SchemaDefinition | Type[] | Type): Schema {
    let implicit: Type[] = [];
    let explicit: Type[] = [];
    const lists = definition as SchemaDefinition;
    if (Array.isArray(definition)) {
      explicit = definition;
    } else if (lists && (Array.isArray(lists.implicit) || Array.isArray(lists.explicit))) {
      implicit = implicit.concat(lists.implicit ?? []);
      explicit = explicit.concat(lists.explicit ?? []);
    } else if (isType(definition)) {
      explicit = [definition];
    } else {
      throw new YAMLException(
        "Schema.extend argument should be a Type, [ Type ], " +
          "or a schema definition ({ implicit: [...], explicit: [...] })",
      );
    }
    for (const type of [...implicit, ...explicit]) {
      if (!isType(type)) {
        throw new YAMLException(
          "Specified list of YAML types (or a single Type object) contains a non-Type object.",
        );
      }
    }
    for (const type of implicit) {
      const loadKind = (type as { loadKind?: string }).loadKind;
      if (loadKind && loadKind !== "scalar") {
        throw new YAMLException(
          "There is a non-scalar type in the implicit list of a schema. " +
            "Implicit resolving of such types is not supported.",
        );
      }
      if (type.multi) {
        throw new YAMLException(
          "There is a multi type in the implicit list of a schema. " +
            "Multi tags can only be listed as explicit.",
        );
      }
    }
    const result = Object.create(Schema.prototype) as Schema;
    result.implicit = (this.implicit || []).concat(implicit);
    result.explicit = (this.explicit || []).concat(explicit);
    result.compiledImplicit = compileList(result.implicit);
    result.compiledExplicit = compileList(result.explicit);
    result.compiledTypeMap = compileMap([...result.compiledImplicit, ...result.compiledExplicit]);
    return result;
  }
}

const CORE = "tag:yaml.org,2002:";
export const MERGE_TAG = `${CORE}merge`;

const classOf = (value: unknown): string => Object.prototype.toString.call(value);

// Failsafe.

const str = new Type(`${CORE}str`, {
  kind: "scalar",
  construct: (data) => (data !== null ? data : ""),
});
const seq = new Type(`${CORE}seq`, {
  kind: "sequence",
  construct: (data) => (data !== null ? data : []),
});
const map = new Type(`${CORE}map`, {
  kind: "mapping",
  construct: (data) => (data !== null ? data : {}),
});

// Null and booleans.

function isNull(data: string | null): boolean {
  return data === null || data === "~" || data === "null" || data === "Null" || data === "NULL";
}

function isTrue(data: string): boolean {
  return data === "true" || data === "True" || data === "TRUE";
}

function isBool(data: string): boolean {
  return isTrue(data) || data === "false" || data === "False" || data === "FALSE";
}

const nullType = new Type(`${CORE}null`, {
  kind: "scalar",
  resolve: isNull,
  construct: () => null,
  predicate: (object: unknown) => object === null,
  represent: {
    canonical: () => "~",
    lowercase: () => "null",
    uppercase: () => "NULL",
    camelcase: () => "Null",
    empty: () => "",
  },
  defaultStyle: "lowercase",
});

const bool = new Type(`${CORE}bool`, {
  kind: "scalar",
  resolve: (data) => data !== null && isBool(data),
  construct: isTrue,
  predicate: (object) => classOf(object) === "[object Boolean]",
  represent: {
    lowercase: (object: unknown) => (object ? "true" : "false"),
    uppercase: (object: unknown) => (object ? "TRUE" : "FALSE"),
    camelcase: (object: unknown) => (object ? "True" : "False"),
  },
  defaultStyle: "lowercase",
});

// Numbers.

const INTEGER = /^[-+]?(?:[0-9]+|0b[01]+|0o[0-7]+|0x[0-9a-fA-F]+)$/;
const FLOAT =
  /^(?:[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/** The integer `data` matches `INTEGER`, exactly. */
function integer(data: string): number | bigint {
  const first = data.charCodeAt(0);
  const digits = first === 0x2b || first === 0x2d ? data.slice(1) : data;
  // `Number` and `BigInt` read the prefixes but no sign before them.
  const near = Number(digits);
  const value = Number.isSafeInteger(near) ? near : BigInt(digits);
  if (first !== 0x2d) return value;
  // An integer has no negative zero.
  return value === 0 ? 0 : -value;
}

/** Whether `data` is an integer with more than `max` digits. */
export function tooManyDigits(data: string, max: number): boolean {
  return INTEGER.test(data) && data.replace(/^[-+]?(?:0[box])?/, "").length > max;
}

/** The value of a plain number, or `undefined` if `data` is none. */
function float(data: string): number | undefined {
  if (!FLOAT.test(data)) return undefined;
  const value = Number.parseFloat(data);
  if (Number.isFinite(value)) return value;
  // A number too large to hold stays a string, so only the named ones are left.
  const last = data.charCodeAt(data.length - 1) | 0x20;
  if (last === 0x66) return data.charCodeAt(0) === 0x2d ? -Infinity : Infinity;
  return last === 0x6e ? Number.NaN : undefined;
}

/**
 * An integer a number cannot hold exactly is written as a float, which reads
 * back as the same number and not as a `bigint`.
 */
function unsafe(object: number): boolean {
  return !Number.isSafeInteger(Number(object));
}

function radix(base: number, prefix: string): (object: unknown) => string {
  return (object) => {
    const value = object as number | bigint;
    if (typeof value !== "bigint" && unsafe(value)) return decimal(value);
    const digits = value.toString(base);
    const upper = base === 16 ? digits.toUpperCase() : digits;
    return value >= 0 ? prefix + upper : `-${prefix}${upper.slice(1)}`;
  };
}

function decimal(object: unknown): string {
  const value = object as number | bigint;
  const text = value.toString(10);
  if (typeof value === "bigint" || !unsafe(value)) return text;
  // With an exponent it is a float already; js-yaml adds the dot.
  return text.includes("e") ? text : `${text}.0`;
}

const int = new Type(`${CORE}int`, {
  kind: "scalar",
  resolve: (data) => data !== null && INTEGER.test(data),
  construct: integer,
  predicate: (object: unknown) =>
    typeof object === "bigint" ||
    (classOf(object) === "[object Number]" &&
      (object as number) % 1 === 0 &&
      !Object.is(Number(object), -0)),
  represent: {
    binary: radix(2, "0b"),
    octal: radix(8, "0o"),
    decimal,
    hexadecimal: radix(16, "0x"),
  },
  defaultStyle: "decimal",
  styleAliases: {
    binary: [2, "bin"],
    octal: [8, "oct"],
    decimal: [10, "dec"],
    hexadecimal: [16, "hex"],
  },
});

function representFloat(object: unknown, style?: string): string {
  const value = Number(object);
  if (!Number.isFinite(value)) {
    const name = Number.isNaN(value) ? "nan" : "inf";
    const sign = value === -Infinity ? "-" : "";
    if (style === "uppercase") return `${sign}.${name.toUpperCase()}`;
    if (style === "camelcase") return `${sign}.${name === "nan" ? "NaN" : "Inf"}`;
    return `${sign}.${name}`;
  }
  if (Object.is(value, -0)) return "-0.0";
  const text = value.toString(10);
  // YAML 1.1 wants a dot before an exponent.
  return /^[-+]?[0-9]+e/.test(text) ? text.replace("e", ".e") : text;
}

const floatType = new Type(`${CORE}float`, {
  kind: "scalar",
  resolve: (data) => data !== null && float(data) !== undefined,
  construct: (data) => float(data),
  predicate: (object: unknown) =>
    classOf(object) === "[object Number]" &&
    ((object as number) % 1 !== 0 || Object.is(Number(object), -0)),
  represent: representFloat as (data: object) => string,
  defaultStyle: "lowercase",
});

// Timestamps.

const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const TIMESTAMP =
  /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:[Tt]|[ \t]+)([0-9]{1,2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]*))?(?:[ \t]*(Z|([-+])([0-9]{1,2})(?::([0-9]{2}))?))?$/;

function isTimestamp(data: string | null): boolean {
  return data !== null && (DATE.test(data) || TIMESTAMP.test(data));
}

/** The date a timestamp names, or the text itself if there is no such date. */
function timestamp(data: string): Date | string {
  const match = (DATE.exec(data) ?? TIMESTAMP.exec(data)) as RegExpExecArray;
  const part = (index: number): number => Number(match[index] ?? 0);
  const year = part(1);
  const month = part(2);
  const day = part(3);
  const date = new Date(0);
  // Not `Date.UTC`, which takes the years 0 to 99 for 1900 to 1999.
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return data;
  if (match[4] === undefined) return date;
  if (part(4) > 23 || part(5) > 59 || part(6) > 60) return data;
  const milliseconds = Number((match[7] ?? "").slice(0, 3).padEnd(3, "0"));
  date.setUTCHours(part(4), part(5), part(6), milliseconds);
  if (match[9] !== undefined) {
    const offset = (part(10) * 60 + part(11)) * 60000;
    date.setTime(date.getTime() - (match[9] === "-" ? -offset : offset));
  }
  return date;
}

const timestampType = new Type(`${CORE}timestamp`, {
  kind: "scalar",
  resolve: isTimestamp,
  construct: timestamp,
  instanceOf: Date,
  represent: ((object: Date) => {
    if (Number.isNaN(object.getTime())) throw new YAMLException("cannot dump an invalid date");
    return object.toISOString();
  }) as (data: object) => string,
});

const merge = new Type(MERGE_TAG, {
  kind: "scalar",
  resolve: (data) => data === "<<" || data === null,
});

// Collections and bytes.

function isBinary(data: string | null): boolean {
  if (data === null) return false;
  const text = data.replace(/[ \t\r\n]+/g, "");
  return text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text);
}

function decodeBinary(data: string): Uint8Array {
  const decoded = atob(data.replace(/[ \t\r\n]+/g, ""));
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

function encodeBinary(object: Uint8Array): string {
  let text = "";
  for (let i = 0; i < object.length; i += 8192) {
    text += String.fromCharCode.apply(null, object.subarray(i, i + 8192) as unknown as number[]);
  }
  return btoa(text);
}

const binary = new Type(`${CORE}binary`, {
  kind: "scalar",
  resolve: isBinary,
  construct: decodeBinary,
  predicate: (object) => classOf(object) === "[object Uint8Array]",
  represent: encodeBinary as (data: object) => string,
});

/** The only key of a one-entry mapping, or `undefined`. */
function onlyKey(pair: unknown): string | undefined {
  if (classOf(pair) !== "[object Object]") return undefined;
  const keys = Object.keys(pair as object);
  return keys.length === 1 ? keys[0] : undefined;
}

const omap = new Type(`${CORE}omap`, {
  kind: "sequence",
  resolve: (data: unknown[] | null) => {
    const seen = new Set<string>();
    for (const pair of data ?? []) {
      const key = onlyKey(pair);
      if (key === undefined || seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  },
  construct: (data) => data ?? [],
});

const pairs = new Type(`${CORE}pairs`, {
  kind: "sequence",
  resolve: (data: unknown[] | null) => (data ?? []).every((pair) => onlyKey(pair) !== undefined),
  construct: (data: Record<string, unknown>[] | null) =>
    (data ?? []).map((pair) => Object.entries(pair)[0]),
});

const set = new Type(`${CORE}set`, {
  kind: "mapping",
  resolve: (data: object | null) => Object.values(data ?? {}).every((value) => value === null),
  construct: (data) => data ?? {},
});

export const types = {
  binary,
  float: floatType,
  map,
  null: nullType,
  pairs,
  set,
  timestamp: timestampType,
  bool,
  int,
  merge,
  omap,
  seq,
  str,
};

export const FAILSAFE_SCHEMA = new Schema({ explicit: [str, seq, map] });
export const JSON_SCHEMA = FAILSAFE_SCHEMA.extend({ implicit: [nullType, bool, int, floatType] });
export const CORE_SCHEMA = JSON_SCHEMA;
export const DEFAULT_SCHEMA = CORE_SCHEMA.extend({
  implicit: [timestampType, merge],
  explicit: [binary, omap, pairs, set],
});

// Plain scalars under the built-in implicit types, without asking each in turn.

/** Which built-in implicit types a schema has, when it has no others. */
export const Builtin = { None: 0, Json: 1, Default: 2, Custom: 3 } as const;
export type Builtin = (typeof Builtin)[keyof typeof Builtin];

export function builtinOf(schema: Schema): Builtin {
  const implicit = schema.compiledImplicit;
  if (implicit.length === 0) return Builtin.None;
  const all = DEFAULT_SCHEMA.compiledImplicit;
  const count = implicit.length;
  if ((count === 4 || count === 6) && implicit.every((type, index) => type === all[index])) {
    return count === 4 ? Builtin.Json : Builtin.Default;
  }
  return Builtin.Custom;
}

/**
 * The value of the plain scalar `data` under `JSON_SCHEMA`, or with timestamps
 * under `DEFAULT_SCHEMA`: the text itself if it is nothing else.
 */
export function resolveBuiltin(data: string, timestamps: boolean): unknown {
  const first = data.charCodeAt(0);
  if (first > 0x39) {
    if (data.length > 5) return data;
    if (first === 0x6e || first === 0x4e) return isNull(data) ? null : data;
    if (first === 0x74 || first === 0x66 || first === 0x54 || first === 0x46) {
      return isBool(data) ? isTrue(data) : data;
    }
    return data === "~" ? null : data;
  }
  if (first < 0x2b || first === 0x2c || first === 0x2f) return data;
  // A short run of digits, by far the most common number.
  const length = data.length;
  if (length < 16) {
    let i = first === 0x2d ? 1 : 0;
    let value = 0;
    for (; i < length; i++) {
      const digit = data.charCodeAt(i) - 0x30;
      if (digit >>> 0 > 9) break;
      value = value * 10 + digit;
    }
    if (i === length && (first !== 0x2d || length > 1)) {
      return first === 0x2d ? 0 - value : value;
    }
  }
  if (INTEGER.test(data)) return integer(data);
  const number = float(data);
  if (number !== undefined) return number;
  return timestamps && data.charCodeAt(4) === 0x2d && isTimestamp(data) ? timestamp(data) : data;
}

/**
 * Whether a plain scalar with this text is something other than the string
 * under the built-in implicit types, without working out what.
 */
export function isBuiltin(data: string, timestamps: boolean): boolean {
  const first = data.charCodeAt(0);
  if (first > 0x39) {
    if (timestamps && data === "<<") return true;
    return data.length <= 5 && (isNull(data) || isBool(data));
  }
  if (first < 0x2b || first === 0x2c || first === 0x2f) return false;
  if (INTEGER.test(data) || float(data) !== undefined) return true;
  return timestamps && data.charCodeAt(4) === 0x2d && isTimestamp(data);
}

/** The types whose predicates no string, and no plain object or array, passes. */
export const builtinTypes: ReadonlySet<Type> = new Set(Object.values(types));
