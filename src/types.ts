/** YAML text, or its bytes in UTF-8, UTF-16 or UTF-32. */
export type Input = string | Uint8Array;

/**
 * Caps on what reading may spend, and on what an edit or `stringify` may write.
 * A value left out comes from `preset`. `Infinity` removes a cap. Exceeding one
 * throws `YAMLLimitError`.
 */
export interface Limits {
  /** Where unset values come from. Default: `"default"`. */
  preset?: LimitPreset;
  /** How deeply collections may nest. */
  maxDepth?: number;
  /** Size of the whole input, or of a document after an edit, in UTF-8 bytes. */
  maxInputBytes?: number;
  /** Size of one scalar or tag, in UTF-8 bytes. */
  maxScalarBytes?: number;
  /** Documents in one stream. */
  maxDocuments?: number;
  /** Digits in one integer. */
  maxNumberDigits?: number;
  /**
   * Guards against keys chosen to share a bucket in JavaScript's hash tables,
   * which makes reading them take quadratic time. It is off by default; the
   * `untrusted` preset sets 128.
   *
   * A mapping of 1,024 keys or more is refused when, on average, more than this
   * many earlier keys share a bucket of V8's `Map` with each of its keys. That
   * catches crafted integers, floats and `bigint`s. Strings longer than 16,383
   * characters, which V8 hashes by length alone, are counted over the whole
   * input: it is refused when the pairs of equal length among its long keys and
   * anchor names exceed 64 times this. The answer is the same on every runtime.
   *
   * It bounds the work per key, not the whole: many mappings of fewer than
   * 1,024 crafted keys each still read several times slower than ordinary ones.
   * It does not cover what other engines hash differently: keys can be crafted
   * that slow Bun down and pass. Tags and `%TAG` handles are not counted. Node
   * without the fix for CVE-2026-21717 also hashes strings of digits
   * predictably, which this does not catch: run 22.22.2, 24.14.1, 25.8.2 or a
   * later release of the same line, or 26 and up. Nor does it cover the tables
   * of the program that uses the values.
   */
  maxKeyCollisions?: number;
  /**
   * Nodes that following aliases may add, in each document by itself. Under the
   * `untrusted` preset, in all documents of a stream together.
   */
  maxAliasNodes?: number;
  /**
   * UTF-8 bytes of text that a document may stand for beyond what it holds, in
   * each document by itself or, under the `untrusted` preset, in all documents
   * of a stream together. Each alias counts what it brings in: values, anchor
   * names, and tags written out in full. So does each tag under a handle that
   * `%TAG` declares, over the whole stream. A patch that copies, and writing a
   * value that holds the same object more than once, are held to it too.
   */
  maxAliasBytes?: number;
}

/**
 * `default` is generous enough for real files, `untrusted` is for input from
 * strangers, and `none` removes every cap. The alias budgets, `maxAliasNodes`
 * and `maxAliasBytes`, count for each document by itself under `default`, and
 * for all documents of a stream together under `untrusted`, also when other
 * values are set beside it.
 */
export type LimitPreset = "default" | "untrusted" | "none";

/**
 * The options of `parseDocument`. A document shows what is written, so the
 * options that change how a value is read are not among these.
 */
export interface DocumentOptions {
  /**
   * Caps on what reading may spend: a preset, or single values over one.
   * `"untrusted"` is for input from strangers. Default: `"default"`.
   */
  limits?: LimitPreset | Limits;
  /**
   * Every string that an edit writes, keys included, is plain only where YAML
   * 1.1 reads it as a string too, as `stringify` writes it, so `no`, `12:30`
   * and `2024-05-01` are quoted. A value that replaces a plain string which
   * YAML 1.1 already misreads may stay plain, and `copy` and `move` keep what
   * was plain. With `false`, edits judge by YAML 1.2 alone. Default: true.
   */
  quoteYaml11?: boolean;
}

/** The options of `parse` and `parseAll`. */
export interface ParseOptions extends Omit<DocumentOptions, "quoteYaml11"> {
  /**
   * Reads every mapping as a `Map` with typed keys, in document order, instead
   * of a plain object. Default: false.
   */
  maps?: boolean;
  /**
   * Reads a plain `<<` key as YAML 1.1's merge key, which is an ordinary key
   * otherwise. Its value is a mapping, or a sequence of mappings, or an alias
   * to either, and their entries are added where the `<<` stands. The
   * mapping's own keys win wherever they are written, and in a sequence the
   * earlier mapping wins. A quoted `"<<"` is always an ordinary key.
   *
   * The entries a merge adds count against `maxAliasNodes`. Default: false.
   */
  merge?: boolean;
}

/** The options of `stringify`. */
export interface StringifyOptions {
  /**
   * Of these, writing uses `maxDepth` and the two alias budgets, which bound
   * what an object that appears more than once may add. Default: `"default"`.
   */
  limits?: LimitPreset | Limits;
  /** Spaces per level of block style, from 1 to 16. Default: 2. */
  indent?: number;
  /** Writes every collection in `[]` or `{}`, on one line. Default: false. */
  flow?: boolean;
  /**
   * Writes mapping keys in order, not as they were inserted: strings by UTF-16
   * code units, as `sort` compares them. In a `Map`, numbers come before the
   * strings, by value, and keys of any other kind after them. Default: false.
   */
  sortKeys?: boolean;
}

/** Mapping keys and sequence indexes leading from a document's root to a node. */
export type Path = readonly (string | number)[];

/** An RFC 6902 operation. `path` and `from` are RFC 6901 JSON Pointers. */
export type PatchOperation =
  | { op: "add" | "replace" | "test"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "move" | "copy"; from: string; path: string };

/** Which document of a stream a call works on. */
export interface DocumentTarget {
  /** Index of the document in the stream. Default: 0. */
  document?: number;
}

/**
 * A stream that keeps its source text. `toString()` returns the input
 * unchanged until an edit, and an edit changes only the text it must. An edit
 * that fails throws and leaves the document as it was.
 *
 * A stream with no document, such as an empty file or one of comments only,
 * takes `set`, `mergePatch` and, in `patch`, an `add` or `replace` at `""` for
 * document 0: they write the document after what is there. To `patch` it is
 * otherwise like an empty document.
 *
 * A path leads from a document's root. In a mapping, a step matches a key by
 * its text, so `80` and `"80"` both find the key `80`, and a step that two keys
 * match is `refused-ambiguous`. In a sequence, a step is an index. Reading
 * follows aliases; writing below one is `refused-alias`.
 *
 * A path that is not an array of strings and numbers, or a `target` of the wrong
 * kind, is a `TypeError`. A string with a lone surrogate, in a path or a value,
 * is a `YAMLEncodingError`.
 */
export interface YAMLDocument {
  /** How many documents the stream has: 0 until one is written into it. */
  readonly documentCount: number;
  /**
   * Whether there is a node at `path`. It tells a null, which is a node, from
   * nothing.
   *
   * @param path Keys and indexes from the document's root; `[]` is the root.
   * @param target Which document of the stream. Default: the first.
   * @returns `true` if there is a node, null included.
   * @throws {@link YAMLEditError} if a step matches two keys.
   * @example
   * parseDocument("a: null").has(["a"]); // true
   */
  has(path: Path, target?: DocumentTarget): boolean;
  /**
   * The value at `path`, or `undefined` if there is nothing there, as in a
   * stream with no document. Each call has the alias budgets to itself.
   *
   * It returns a copy: changing what it returns does not change the document.
   * Use `set` for that.
   *
   * @param path Keys and indexes from the document's root; `[]` is the root.
   * @param target Which document of the stream. Default: the first.
   * @returns The value, read as `parse` reads it.
   * @throws {@link YAMLEditError} if a step matches two keys.
   * @throws {@link YAMLLimitError} if the value goes past a limit.
   * @example
   * parseDocument("tags: [x]").get(["tags"]); // ["x"]
   */
  get(path: Path, target?: DocumentTarget): unknown;
  /**
   * Replaces the value at `path`, or adds it: a new key, or the item after a
   * sequence's last one.
   *
   * Missing parents are created as mappings, where every step from the first
   * missing one on is a string; a number there could mean a list, and is an
   * error. A parent that is there and is not a collection, null included, is
   * never replaced: the error says what is there and what to set first. A key
   * that is added is a string, also where its step is a number.
   *
   * @param path Keys and indexes from the document's root; `[]` is the root.
   * @param value What `stringify` would take.
   * @param target Which document of the stream. Default: the first.
   * @throws {@link YAMLEditError} if the edit cannot be made.
   * @throws {@link YAMLLimitError} if the result goes past a limit.
   * @throws `TypeError` for a value that is nothing in YAML, such as a function,
   * or that holds a cycle.
   * @example
   * const doc = parseDocument("port: 80 # http\n");
   * doc.set(["port"], 8080);
   * doc.toString(); // "port: 8080 # http\n"
   */
  set(path: Path, value: unknown, target?: DocumentTarget): void;
  /**
   * Removes the entry at `path`, with the comment on its line and the comment
   * lines directly above it, and returns true. A collection that loses its last
   * entry becomes `{}` or `[]`. Where `has` would be false, it returns false.
   * An entry that is there and cannot go is an error: the root, one below an
   * alias, or one holding an anchor that an alias uses.
   *
   * @param path Keys and indexes from the document's root.
   * @param target Which document of the stream. Default: the first.
   * @returns `true` if an entry was removed.
   * @throws {@link YAMLEditError} if the entry is there and cannot be removed,
   * or a step matches two keys.
   * @example
   * const doc = parseDocument("a: 1\nb: 2\n");
   * doc.delete(["a"]); // true
   * doc.toString(); // "b: 2\n"
   */
  delete(path: Path, target?: DocumentTarget): boolean;
  /**
   * Applies an RFC 6902 JSON Patch: all operations, or none if one fails. The
   * message of an operation that failed starts with its index, counted from 0,
   * as in `operation 1: `.
   *
   * @param operations The operations, applied in order.
   * @param target Which document of the stream. Default: the first.
   * @throws {@link YAMLEditError} if an operation fails or is not valid.
   * @throws {@link YAMLLimitError} if the result goes past a limit.
   * @throws `TypeError` for a value that holds a cycle.
   * @example
   * const doc = parseDocument("a: 1\n");
   * doc.patch([{ op: "replace", path: "/a", value: 2 }]);
   * doc.toString(); // "a: 2\n"
   */
  patch(operations: readonly PatchOperation[], target?: DocumentTarget): void;
  /**
   * Applies an RFC 7396 merge patch, whole or not at all: null removes a key, an
   * object is merged into the mapping there, and any other value replaces what
   * is there.
   *
   * @param patch The merge patch.
   * @param target Which document of the stream. Default: the first.
   * @throws {@link YAMLEditError} if the patch cannot be applied.
   * @throws {@link YAMLLimitError} if the result goes past a limit.
   * @throws `TypeError` for a patch that is nothing in YAML, such as `undefined`,
   * or that holds a cycle.
   * @example
   * const doc = parseDocument("a: 1\nb: 2\n");
   * doc.mergePatch({ a: null, b: 3 });
   * doc.toString(); // "b: 3\n"
   */
  mergePatch(patch: unknown, target?: DocumentTarget): void;
  /**
   * The content as values, which is what `JSON.stringify` writes: the value of
   * the document, or, for a stream of several, an array with each of them. A
   * stream with no document gives `undefined`. It reads the whole stream as
   * `parseAll` does: aliases share the object they name, where `get` copies it,
   * and under `"untrusted"` all documents share one alias budget, where each
   * `get` has its own. As with `get`, a `bigint` or a `Map` in it is not
   * something JSON can write.
   *
   * @returns A copy of the content.
   * @throws {@link YAMLLimitError} if the stream goes past a limit.
   * @example
   * JSON.stringify(parseDocument("a: 1")); // '{"a":1}'
   */
  toJSON(): unknown;
  /**
   * The stream as text, with every edit in it.
   *
   * @returns The stream's text; for byte input, the text decoded from it. A byte
   * order mark that starts the input stays.
   * @example
   * parseDocument("a:  1 # kept\n").toString(); // "a:  1 # kept\n"
   */
  toString(): string;
  /**
   * The stream as bytes, in the encoding of the byte input (UTF-8 for string
   * input), so an unedited document gives back exactly the bytes it was given.
   *
   * @returns The bytes of the text.
   * @example
   * parseDocument("a: 1\n").toBytes(); // Uint8Array of 5 bytes
   */
  toBytes(): Uint8Array;
}
