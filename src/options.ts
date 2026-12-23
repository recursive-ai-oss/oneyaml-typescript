// The options of each call, checked and with every default filled in.
import type { ResolvedLimits } from "./limits.ts";

export interface ReadOptions {
  readonly limits: ResolvedLimits;
}

export interface LoadOptions extends ReadOptions {
  /** Every mapping is a `Map` with typed keys. */
  readonly maps: boolean;
  /** A plain `<<` key merges. */
  readonly merge: boolean;
}

export interface WriteOptions {
  readonly limits: ResolvedLimits;
  readonly indent: number;
  readonly flow: boolean;
  readonly sortKeys: boolean;
}

/**
 * Refuses options that are not an object, and a name the call does not take:
 * a misspelt one would be silently ignored, and the call would do something
 * else than was asked. `undefined` is the same as leaving a name out.
 */
export function checkOptions(options: unknown, names: readonly string[], call: string): void {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError(`the options of ${call} must be an object`);
  }
  // Not `Object.keys`, which would make an array on every call.
  for (const name in options) {
    if (names.includes(name) || !Object.hasOwn(options, name)) continue;
    if ((options as Record<string, unknown>)[name] !== undefined) {
      throw new TypeError(`unknown option of ${call}: ${name}`);
    }
  }
}
