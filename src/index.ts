import { loadEditor } from "#editor";
import { dump } from "./core/dump.ts";
import { loadDocuments } from "./core/load.ts";
import { resolveLimits } from "./limits.ts";
import { checkOptions, type LoadOptions, type ReadOptions, type WriteOptions } from "./options.ts";
import type {
  DocumentOptions,
  Input,
  ParseOptions,
  StringifyOptions,
  YAMLDocument,
} from "./types.ts";

export {
  YAMLDuplicateKeyError,
  YAMLEditError,
  YAMLEncodingError,
  YAMLError,
  type YAMLErrorCode,
  YAMLLimitError,
  YAMLSyntaxError,
} from "./errors.ts";
export { Tagged } from "./tagged.ts";
export type * from "./types.ts";

// The names each call takes. The types make each list hold all of them.
const DOCUMENT_NAMES = Object.keys({
  limits: 0,
  quoteYaml11: 0,
} satisfies Record<keyof DocumentOptions, 0>);
const PARSE_NAMES = Object.keys({
  limits: 0,
  maps: 0,
  merge: 0,
} satisfies Record<keyof ParseOptions, 0>);
const STRINGIFY_NAMES = Object.keys({
  limits: 0,
  indent: 0,
  flow: 0,
  sortKeys: 0,
} satisfies Record<keyof StringifyOptions, 0>);

function readOptions(options: DocumentOptions): ReadOptions {
  checkOptions(options, DOCUMENT_NAMES, "parseDocument");
  return { limits: resolveLimits(options.limits) };
}

function loadOptions(options: ParseOptions, call: "parse" | "parseAll"): LoadOptions {
  checkOptions(options, PARSE_NAMES, call);
  const { maps = false, merge = false } = options;
  if (typeof maps !== "boolean") throw new TypeError("maps must be true or false");
  if (typeof merge !== "boolean") throw new TypeError("merge must be true or false");
  return { limits: resolveLimits(options.limits), maps, merge };
}

function writeOptions(options: StringifyOptions): WriteOptions {
  checkOptions(options, STRINGIFY_NAMES, "stringify");
  const { indent = 2, flow = false, sortKeys = false } = options;
  if (!Number.isInteger(indent) || indent < 1 || indent > 16) {
    throw new TypeError("indent must be an integer from 1 to 16");
  }
  if (typeof flow !== "boolean" || typeof sortKeys !== "boolean") {
    throw new TypeError("flow and sortKeys must be booleans");
  }
  return { limits: resolveLimits(options.limits), indent, flow, sortKeys };
}

// Not `instanceof`, which is false for bytes made in another realm, such as a
// `Buffer` inside a test runner's sandbox.
function isBytes(input: unknown): boolean {
  return (
    ArrayBuffer.isView(input) && Object.prototype.toString.call(input) === "[object Uint8Array]"
  );
}

function checkInput(input: Input): void {
  if (typeof input !== "string" && !isBytes(input)) {
    throw new TypeError("input must be a string or a Uint8Array");
  }
}

/**
 * The value of a YAML stream holding at most one document, `null` if it holds
 * none.
 *
 * A mapping is a plain object, or a `Map` when an object cannot hold every
 * entry: it has a collection or tagged key, or two keys that read as the same
 * text. An integer beyond the safe range is a `bigint`, and aliases share the
 * object they name.
 *
 * @param input YAML text, or its bytes.
 * @param options How to read, and the limits.
 * @returns The value of the document.
 * @throws {@link YAMLError} if the input is not valid YAML, holds more than one
 * document, or goes past a limit.
 * @throws `TypeError` for an argument or option of the wrong kind.
 * @example
 * parse("name: api\nports: [80, 443]"); // { name: "api", ports: [80, 443] }
 */
export function parse(input: Input, options: ParseOptions = {}): unknown {
  checkInput(input);
  const [value = null] = loadDocuments(input, { ...loadOptions(options, "parse"), single: true });
  return value;
}

/**
 * The value of every document in a YAML stream.
 *
 * It returns every document at once, so on the default limits a stream of many
 * small documents can expand to the alias limits once for each of them.
 * `limits: "untrusted"` holds all of them to one.
 *
 * @param input YAML text, or its bytes.
 * @param options How to read, and the limits.
 * @returns One value for each document, in order; none for an empty stream.
 * @throws {@link YAMLError} if the input is not valid YAML or goes past a limit.
 * @throws `TypeError` for an argument or option of the wrong kind.
 * @example
 * parseAll("a: 1\n---\nb: 2"); // [{ a: 1 }, { b: 2 }]
 */
export function parseAll(input: Input, options: ParseOptions = {}): unknown[] {
  checkInput(input);
  return loadDocuments(input, { ...loadOptions(options, "parseAll"), single: false });
}

/**
 * A value written as one YAML document. It reads back as the same value, but for
 * what YAML has no type for: a `Date` comes back as a string, a `Set` as an
 * array. A string is quoted wherever some reader would take it for something
 * else. A cycle, or a value that is nothing in YAML such as `undefined`, is a
 * `TypeError`.
 *
 * @param value The value to write.
 * @param options Layout, and the limits.
 * @returns The YAML text, ending in a line break.
 * @throws {@link YAMLLimitError} if the value goes past a limit.
 * @throws {@link YAMLEncodingError} for a string holding a lone surrogate.
 * @throws `TypeError` for a value or option that cannot be written.
 * @example
 * stringify({ name: "api", on: "no" }); // "name: api\n'on': 'no'\n"
 */
export function stringify(value: unknown, options: StringifyOptions = {}): string {
  return dump(value, writeOptions(options));
}

/**
 * A stream opened for editing without losing its comments or layout.
 *
 * Invalid input throws here, as in `parse`. A stream may hold any number of
 * documents, none included.
 *
 * @param input YAML text, or its bytes.
 * @param options The limits.
 * @returns The open document.
 * @throws {@link YAMLError} if the input is not valid YAML or goes past a limit.
 * @throws `TypeError` for an argument or option of the wrong kind.
 * @example
 * const doc = parseDocument("replicas: 1 # per zone\n");
 * doc.set(["replicas"], 3);
 * doc.toString(); // "replicas: 3 # per zone\n"
 */
export function parseDocument(input: Input, options: DocumentOptions = {}): YAMLDocument {
  checkInput(input);
  const { limits } = readOptions(options);
  const { quoteYaml11 = true } = options;
  if (typeof quoteYaml11 !== "boolean") throw new TypeError("quoteYaml11 must be true or false");
  return loadEditor().openDocument(input, limits, quoteYaml11);
}
