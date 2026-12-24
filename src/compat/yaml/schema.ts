// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// What scalars and tags mean under each schema.
import { type ResolvedLimits, resolveLimits } from "../../limits.ts";
import type { Pair, Scalar } from "./nodes.ts";
import { unsupported } from "./run.ts";
import type { ParseOptions, SchemaOptions, Tags, ToStringOptions } from "./types.ts";

export const CORE_TAG = "tag:yaml.org,2002:";

/** What a plain scalar resolves to, and how it was written. */
export interface Resolved {
  value: unknown;
  format?: string;
  minFractionDigits?: number;
}

export interface Resolver {
  /** The tag without its `tag:yaml.org,2002:` prefix. */
  readonly name: string;
  readonly format?: string;
  readonly test: RegExp;
  /** `maxDigits` is the caller's `maxNumberDigits`, if `limits` was given. */
  resolve(text: string, intAsBigInt: boolean, maxDigits?: number): Resolved;
}

const MAX_DIGITS = 4300;

/** An integer, exactly: a bigint when a number would round it. */
function integer(
  sign: string,
  digits: string,
  radix: number,
  big: boolean,
  max = MAX_DIGITS,
): number | bigint {
  if (digits.length > max) tooManyDigits(max);
  const prefix = radix === 16 ? "0x" : radix === 8 ? "0o" : radix === 2 ? "0b" : "";
  const near = Number.parseInt(digits, radix);
  if (!big && Number.isSafeInteger(near)) return sign === "-" ? -near : near;
  const exact = BigInt(prefix + digits);
  return sign === "-" ? -exact : exact;
}

function tooManyDigits(max: number): never {
  throw new RangeError(
    `the integer has more digits than ${max}; a higher maxNumberDigits raises it`,
  );
}

const plainNull = (test: RegExp): Resolver => ({
  name: "null",
  test,
  resolve: () => ({ value: null }),
});

function special(text: string): Resolved {
  const value =
    text.slice(-3).toLowerCase() === "nan"
      ? Number.NaN
      : text[0] === "-"
        ? Number.NEGATIVE_INFINITY
        : Number.POSITIVE_INFINITY;
  return { value };
}

function fraction(text: string): Resolved {
  const digits = text.replace(/_/g, "");
  const value = Number.parseFloat(digits);
  const dot = digits.indexOf(".");
  return dot !== -1 && digits[digits.length - 1] === "0"
    ? { value, minFractionDigits: digits.length - dot - 1 }
    : { value };
}

const exponent = (text: string): Resolved => ({
  value: Number.parseFloat(text.replace(/_/g, "")),
  format: "EXP",
});

const inf = /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/;
const coreNull = /^(?:~|[Nn]ull|NULL)?$/;

const core: Resolver[] = [
  plainNull(coreNull),
  {
    name: "bool",
    test: /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/,
    resolve: (text) => ({ value: text[0] === "t" || text[0] === "T" }),
  },
  {
    name: "int",
    format: "OCT",
    test: /^0o[0-7]+$/,
    resolve: (text, big, max) => ({
      value: integer("", text.slice(2), 8, big, max),
      format: "OCT",
    }),
  },
  {
    name: "int",
    test: /^[-+]?[0-9]+$/,
    resolve(text, big, max) {
      const sign = text[0] === "-" || text[0] === "+" ? text[0] : "";
      const value = integer(sign, text.slice(sign.length), 10, big, max);
      return { value };
    },
  },
  {
    name: "int",
    format: "HEX",
    test: /^0x[0-9a-fA-F]+$/,
    resolve: (text, big, max) => ({
      value: integer("", text.slice(2), 16, big, max),
      format: "HEX",
    }),
  },
  { name: "float", test: inf, resolve: special },
  {
    name: "float",
    format: "EXP",
    test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/,
    resolve: exponent,
  },
  { name: "float", test: /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/, resolve: fraction },
];

const json: Resolver[] = [
  plainNull(/^null$/),
  { name: "bool", test: /^true$|^false$/, resolve: (text) => ({ value: text === "true" }) },
  {
    name: "int",
    test: /^-?(?:0|[1-9][0-9]*)$/,
    resolve(text, big, max) {
      const sign = text[0] === "-" ? "-" : "";
      return { value: integer(sign, text.slice(sign.length), 10, big, max) };
    },
  },
  {
    name: "float",
    test: /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
    resolve: (text) => ({ value: Number.parseFloat(text) }),
  },
];

/** A YAML 1.1 integer in `radix`, whose digits start after `skip` characters. */
const legacyInt = (test: RegExp, skip: number, radix: number, format?: string): Resolver => ({
  name: "int",
  ...(format && { format }),
  test,
  resolve(text, big, max) {
    const sign = text[0] === "-" || text[0] === "+" ? text[0] : "";
    const digits = text.slice(sign.length + skip).replace(/_/g, "");
    const value = integer(sign, digits, radix, big, max);
    return format ? { value, format } : { value };
  },
});

function sexagesimal(text: string, big: boolean): number | bigint {
  const sign = text[0];
  const parts = (sign === "-" || sign === "+" ? text.slice(1) : text).replace(/_/g, "").split(":");
  if (big) {
    const value = parts.reduce((sum, part) => sum * 60n + BigInt(part), 0n);
    return sign === "-" ? -value : value;
  }
  const value = parts.reduce((sum, part) => sum * 60 + Number(part), 0);
  return sign === "-" ? -value : value;
}

const timestampTest =
  /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:(?:t|T|[ \t]+)([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2}(\.[0-9]+)?)(?:[ \t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?$/;

const timestamp: Resolver = {
  name: "timestamp",
  test: timestampTest,
  resolve(text) {
    const match = text.match(timestampTest);
    if (!match) throw new Error("!!timestamp expects a date, starting with yyyy-mm-dd");
    const [, year = 0, month = 0, day, hour, minute, second] = match.map(Number);
    const milliseconds = match[7] ? Number(`${match[7]}00`.slice(1, 4)) : 0;
    let date = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0, milliseconds);
    const zone = match[8];
    if (zone && zone !== "Z") {
      let offset = sexagesimal(zone, false) as number;
      if (Math.abs(offset) < 30) offset *= 60;
      date -= 60_000 * offset;
    }
    return { value: new Date(date) };
  },
};

const intTime: Resolver = {
  name: "int",
  format: "TIME",
  test: /^[-+]?[0-9][0-9_]*(?=:)(?![0-9:]*:(?![0-5]?[0-9](?::|$)))[0-9:]*$/,
  resolve(text, big, max = MAX_DIGITS) {
    if (text.length > max && text.replace(/[-+_:]/g, "").length > max) {
      tooManyDigits(max);
    }
    return { value: sexagesimal(text, big), format: "TIME" };
  },
};
const floatTime: Resolver = {
  name: "float",
  format: "TIME",
  test: /^[-+]?[0-9][0-9_]*(?=:)(?![0-9:]*:(?![0-5]?[0-9][:.]))[0-9:]*\.[0-9_]*$/,
  resolve: (text) => ({ value: sexagesimal(text, false), format: "TIME" }),
};

/** Stands for a `<<` key, which merges its value into the mapping. */
export const MERGE: unique symbol = Symbol("<<");

const merge: Resolver = { name: "merge", test: /^<<$/, resolve: () => ({ value: Symbol("<<") }) };

const legacy: Resolver[] = [
  plainNull(coreNull),
  {
    name: "bool",
    test: /^(?:Y|y|[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/,
    resolve: () => ({ value: true }),
  },
  {
    name: "bool",
    test: /^(?:N|n|[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
    resolve: () => ({ value: false }),
  },
  legacyInt(/^[-+]?0b[0-1_]+$/, 2, 2, "BIN"),
  legacyInt(/^[-+]?0[0-7_]+$/, 1, 8, "OCT"),
  legacyInt(/^[-+]?[0-9][0-9_]*$/, 0, 10),
  legacyInt(/^[-+]?0x[0-9a-fA-F_]+$/, 2, 16, "HEX"),
  { name: "float", test: inf, resolve: special },
  {
    name: "float",
    format: "EXP",
    test: /^[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+$/,
    resolve: exponent,
  },
  { name: "float", test: /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*$/, resolve: fraction },
  merge,
  intTime,
  floatTime,
  timestamp,
];

/** A tag the caller defines. */
export interface CustomTag {
  tag: string;
  collection?: "map" | "seq";
  default?: boolean | "key";
  format?: string;
  test?: RegExp;
  identify?: (value: unknown) => boolean;
  resolve?: (value: any, onError: (message: string) => void, options: any) => unknown;
  stringify?: (
    item: Scalar,
    context: any,
    onComment?: () => void,
    onChompKeep?: () => void,
  ) => string;
}

/** Tags known by name, which `customTags` may also list. */
const named: Record<string, string[]> = {
  binary: ["binary"],
  merge: ["merge"],
  omap: ["omap"],
  pairs: ["pairs"],
  set: ["set"],
  timestamp: ["timestamp"],
  intTime: ["intTime"],
  floatTime: ["floatTime"],
};

const firsts = {
  core: /^[-+.0-9~ntfNTF]/,
  json: /^[-0-9ntf]/,
  "yaml-1.1": /^[-+.0-9~ntfNTFyYoO<]/,
};

export class Schema {
  readonly name: string;
  readonly resolvers: Resolver[];
  readonly custom: CustomTag[] = [];
  /** Standard tags beyond the schema's own that explicit tags may name. */
  readonly knownTags: boolean;
  readonly merge: boolean;
  /** `!!binary` values are written and read as bytes without an explicit tag. */
  readonly binary: boolean;
  readonly timestamps: boolean;
  readonly sortMapEntries: ((a: Pair<any, any>, b: Pair<any, any>) => number) | undefined;
  readonly toStringOptions: ToStringOptions | undefined;
  /** The caller's limits, `undefined` if none were given. */
  readonly limits: ResolvedLimits | undefined;
  private readonly first: RegExp | undefined;

  constructor(options: SchemaOptions & Pick<ParseOptions, "limits">, version: string) {
    this.limits = options.limits === undefined ? undefined : resolveLimits(options.limits);
    const legacyVersion = version === "1.1";
    let name = options.schema ?? (legacyVersion ? "yaml-1.1" : "core");
    if (typeof name !== "string") unsupported("a Schema object as the `schema` option");
    name = name || "core";
    if (name === "yaml11") name = "yaml-1.1";
    if (!["core", "failsafe", "json", "yaml-1.1"].includes(name)) {
      throw new Error(
        `Unknown schema "${name}"; use one of "core", "failsafe", "json", "yaml-1.1"`,
      );
    }
    if (options.compat) unsupported("the `compat` option");
    this.name = name;

    const extra: Resolver[] = [];
    let added = options.customTags ?? [];
    if (typeof added === "function") {
      const base: Tags = [];
      added = added(base);
      if (!Array.isArray(added)) unsupported("a `customTags` function that removes schema tags");
    }
    let wantsMerge = options.merge ?? name === "yaml-1.1";
    let binary = name === "yaml-1.1";
    let timestamps = name === "yaml-1.1";
    for (const tag of added as readonly unknown[]) {
      if (typeof tag === "string") {
        const known = named[tag];
        if (!known) unsupported(`the custom tag "${tag}"`);
        if (tag === "merge") wantsMerge = true;
        else if (tag === "binary") binary = true;
        else if (tag === "timestamp") {
          timestamps = true;
          extra.push(timestamp);
        } else if (tag === "intTime") extra.push(intTime);
        else if (tag === "floatTime") extra.push(floatTime);
        continue;
      }
      const custom = tag as CustomTag & { createNode?: unknown; nodeClass?: unknown };
      if (custom.createNode || custom.nodeClass) {
        unsupported(`a custom tag with createNode or nodeClass (${custom.tag})`);
      }
      this.custom.push(custom);
    }

    let resolvers =
      name === "core" ? core : name === "json" ? json : name === "failsafe" ? [] : legacy;
    if (name === "core" && wantsMerge) resolvers = [...resolvers, merge];
    if (name === "yaml-1.1" && !wantsMerge) resolvers = resolvers.filter((r) => r !== merge);
    if (extra.length > 0) resolvers = [...resolvers, ...extra];
    this.resolvers = resolvers;
    this.merge = wantsMerge;
    this.binary = binary;
    this.timestamps = timestamps;
    this.knownTags = options.resolveKnownTags ?? !legacyVersion;
    this.first =
      extra.length > 0 || (wantsMerge && name !== "yaml-1.1")
        ? undefined
        : firsts[name as keyof typeof firsts];
    this.sortMapEntries =
      options.sortMapEntries === true
        ? byKey
        : typeof options.sortMapEntries === "function"
          ? options.sortMapEntries
          : undefined;
    this.toStringOptions = options.toStringDefaults;
  }

  /** The resolver a plain scalar's text matches, if it is not just a string. */
  match(text: string): Resolver | undefined {
    if (this.first && text !== "" && !this.first.test(text)) return undefined;
    for (const resolver of this.resolvers) if (resolver.test.test(text)) return resolver;
    return undefined;
  }

  /** The built-in resolver for a scalar that names `name` as its tag. */
  explicit(name: string, text: string): Resolver | undefined {
    let found: Resolver | undefined;
    for (const resolver of this.resolvers) {
      if (resolver.name !== name) continue;
      if (resolver.test.test(text)) return resolver;
      found ??= resolver;
    }
    if (found) return undefined;
    if (!this.knownTags) return undefined;
    if (name === "timestamp") return timestamp;
    if (name === "merge") return merge;
    return undefined;
  }

  /** The caller's scalar tag that a plain scalar matches. */
  customMatch(text: string): CustomTag | undefined {
    for (const tag of this.custom) {
      if (!tag.collection && tag.default && tag.test?.test(text)) return tag;
    }
    return undefined;
  }
}

/** The order `sortMapEntries: true` gives. */
function byKey(a: Pair<any, any>, b: Pair<any, any>): number {
  const x = a.key?.value ?? a.key;
  const y = b.key?.value ?? b.key;
  return x < y ? -1 : x > y ? 1 : 0;
}
