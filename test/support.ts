import type * as oneyaml from "oneyaml";
import { YAMLEncodingError, YAMLLimitError, YAMLSyntaxError } from "oneyaml";
import type { parseSyntax as ParseSyntax } from "../dist/core/parser.js";
import type { reparse as Reparse } from "../dist/core/reparse.js";
import type { resolveLimits as ResolveLimits } from "../dist/limits.js";
import type { LimitPreset, Limits } from "../dist/types.js";

interface Internals {
  events(
    input: oneyaml.Input,
    options?: { limits?: LimitPreset | Limits | undefined },
  ): { lines: string[]; error?: oneyaml.YAMLError };
  parseSyntax: typeof ParseSyntax;
  reparse: typeof Reparse;
  resolveLimits: typeof ResolveLimits;
}

// A path the compiler does not follow: the build has no declarations for it.
const built = new URL("../internal/internals.js", import.meta.url).href;
const internals = (await import(built)) as Internals;
export const { parseSyntax, reparse, resolveLimits } = internals;

// The internal build has its own copy of the error classes. Its errors are given
// those of the package, so that tests can compare them with `instanceof`.
const published = { YAMLEncodingError, YAMLLimitError, YAMLSyntaxError };
export const events: Internals["events"] = (input, options) => {
  const result = internals.events(input, options);
  if (result.error) {
    const name = result.error.name as keyof typeof published;
    Object.setPrototypeOf(result.error, published[name].prototype);
  }
  return result;
};
