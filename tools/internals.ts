// What the tests of this package and its conformance checks need beyond the
// API. It is built by itself into internal/, which is not published, and so has
// its own copy of every class: an error from here is not an instance of the
// classes of the package.
import { eventLines } from "../src/core/events.ts";
import { parseSyntax } from "../src/core/parser.ts";
import type { YAMLError } from "../src/errors.ts";
import { resolveLimits } from "../src/limits.ts";
import type { Input, LimitPreset, Limits } from "../src/types.ts";

export { reparse } from "../src/core/reparse.ts";
export { parseSyntax, resolveLimits };

// Parse events, one per line of the yaml-test-suite event notation. A syntax,
// encoding or limit error is returned, not thrown, with the lines read before it.
export function events(
  input: Input,
  options: { limits?: LimitPreset | Limits | undefined } = {},
): { lines: string[]; error?: YAMLError } {
  const syntax = parseSyntax(input, resolveLimits(options.limits));
  const lines = eventLines(syntax);
  return syntax.error ? { lines, error: syntax.error } : { lines };
}
