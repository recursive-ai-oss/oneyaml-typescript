// The lossless document. Its state is the text and the record table of that
// text. Reading works on the records. An edit builds a tree over them, changes
// it, and takes the new text only if a fresh parse of it reads as the tree
// does, so an edit applies whole or not at all. Changes of one scalar that
// cannot fail are noted instead, and written when something reads the text.
import { reasonOf, YAMLError, type YAMLErrorCode, yamlError } from "../errors.ts";
import type { ResolvedLimits } from "../limits.ts";
import { checkOptions } from "../options.ts";
import type { DocumentTarget, Input, PatchOperation, Path, YAMLDocument } from "../types.ts";
import { utf8Length } from "./chars.ts";
import { aliasesResolve, hasCoreTag, hasSimpleKeys, surelyReads } from "./check.ts";
import { Editor } from "./edit.ts";
import { type Encoding, encode, encodingOf } from "./encode.ts";
import { quoted } from "./errors.ts";
import { readAllOf, readDetached, validate } from "./load.ts";
import { parseSyntax, withoutMark } from "./parser.ts";
import { mergePatch, patch, removeAt, set as setAt } from "./patch.ts";
import { type Item, toItem } from "./prepare.ts";
import { detach, find, rootsOf } from "./read.ts";
import { reparse } from "./reparse.ts";
import { Swaps } from "./swap.ts";
import type * as S from "./syntax.ts";
import { verify } from "./verify.ts";

function checkStep(step: string): string {
  if (!(step as unknown as { isWellFormed(): boolean }).isWellFormed()) {
    throw yamlError("encoding", "the string holds a lone surrogate, which is not a character");
  }
  return step;
}

/** A path as the text each step matches a key by. */
function steps(path: Path): string[] {
  if (!Array.isArray(path)) throw new TypeError("a path is an array of keys and indexes");
  // A loop rather than `Array.from`, which costs much of a small edit.
  const out = new Array<string>(path.length);
  for (let i = 0; i < path.length; i++) {
    const step: unknown = path[i];
    if (typeof step === "string") out[i] = checkStep(step);
    else if (typeof step === "number") out[i] = String(step);
    else throw new TypeError("a path holds strings and numbers only");
  }
  return out;
}

/** A path as a message shows it, each step cut short by itself. */
function shownPath(path: Path): string {
  const steps = path.map((step) => (typeof step === "string" ? quoted(step) : String(step)));
  return `[${steps.join(",")}]`;
}

const TARGET_OPTIONS = ["document"];

function documentIndex(target: DocumentTarget | undefined, call: string): number {
  if (target === undefined) return 0;
  checkOptions(target, TARGET_OPTIONS, call);
  const index = target.document ?? 0;
  if (!Number.isInteger(index) || index < 0) {
    throw new TypeError("document must be a non-negative integer");
  }
  return index;
}

interface State {
  syn: S.Syntax;
  /** The bytes of an unedited document that was opened from bytes. */
  bytes: Uint8Array | undefined;
  /** Every key is a scalar, so an edit can be checked by what is around it. */
  local: boolean;
  /** Nothing in it needs the loader to tell that it reads. */
  plain: boolean;
  /** Changes of this record table that are not in the text yet. */
  swaps?: Swaps | undefined;
}

/**
 * Throws what reading a stream that parsed would. Returns whether later edits
 * of it can be checked by what is around them, and whether it is plain.
 */
function check(syn: S.Syntax, limits: ResolvedLimits): Pick<State, "local" | "plain"> {
  // The loader is only needed for what is not plain to see.
  const plain =
    !hasCoreTag(syn.tags) && surelyReads(syn, limits.maxNumberDigits) && aliasesResolve(syn);
  if (plain) return { local: true, plain };
  validate(syn, limits);
  return { local: hasSimpleKeys(syn), plain };
}

export function openDocument(
  input: Input,
  limits: ResolvedLimits,
  quoteYaml11 = true,
): YAMLDocument {
  const bytes = typeof input === "string" ? undefined : new Uint8Array(input);
  const syn = parseSyntax(bytes ?? input, limits);
  let checked = { local: false, plain: false };
  // An error found while validating comes before the one that stopped the parser.
  try {
    checked = check(syn, limits);
  } catch (error) {
    if (!(error instanceof YAMLError) || bytes === undefined) throw error;
    throw withoutMark(error, bytes);
  }
  if (syn.error) throw syn.error;
  const encoding = bytes === undefined ? "utf-8" : encodingOf(bytes);
  return new LosslessDocument({ syn, bytes, ...checked }, encoding, limits, quoteYaml11);
}

class LosslessDocument implements YAMLDocument {
  // What `console.log` shows, however the build renames the class. A field, so
  // that a bundler still drops the class from a program that does not use it.
  static readonly name = "YAMLDocument";

  readonly #state: State;
  readonly #encoding: Encoding;
  readonly #limits: ResolvedLimits;

  /** Whether strings an edit writes are quoted for readers of YAML 1.1 too. */
  readonly #yaml11: boolean;

  constructor(state: State, encoding: Encoding, limits: ResolvedLimits, yaml11: boolean) {
    this.#yaml11 = yaml11;
    this.#state = state;
    this.#encoding = encoding;
    this.#limits = limits;
  }

  get documentCount(): number {
    return rootsOf(this.#open().syn).length;
  }

  has(path: Path, target?: DocumentTarget): boolean {
    const at = steps(path);
    const document = documentIndex(target, "has");
    return find(this.#open().syn, document, at) >= 0;
  }

  get(path: Path, target?: DocumentTarget): unknown {
    const at = steps(path);
    const document = documentIndex(target, "get");
    const { syn } = this.#open();
    const rec = find(syn, document, at);
    return rec < 0 ? undefined : readDetached(detach(syn, rec, this.#limits), this.#limits);
  }

  toJSON(): unknown {
    // Not `get` for each document, which would give each one the budgets that
    // the documents of a stream may have to share.
    const values = readAllOf(this.#open().syn, this.#limits);
    return values.length < 2 ? values[0] : values;
  }

  set(path: Path, value: unknown, target?: DocumentTarget): void {
    const at = steps(path);
    const document = documentIndex(target, "set");
    if (this.#swap(document, at, value)) return;
    // From this step on, the caller gave names: no number among them.
    let names = at.length;
    while (names > 0 && typeof path[names - 1] === "string") names--;
    const item = this.#item(value, this.#limits.maxDepth);
    this.#edit(
      (editor) => setAt(editor, document, at, names, item),
      () => `cannot set ${shownPath(path)}: `,
    );
  }

  delete(path: Path, target?: DocumentTarget): boolean {
    const at = steps(path);
    const document = documentIndex(target, "delete");
    if (this.#isMissing(document, at)) return false;
    this.#edit(
      (editor) => removeAt(editor, document, at),
      () => `cannot delete ${shownPath(path)}: `,
    );
    return true;
  }

  /** Whether `has` would say there is nothing at `path`. */
  #isMissing(document: number, path: readonly string[]): boolean {
    try {
      return find(this.#open().syn, document, path) < 0;
    } catch (error) {
      // A step that two keys match: the edit says why it cannot go there.
      if (error instanceof YAMLError) return false;
      throw error;
    }
  }

  patch(operations: readonly PatchOperation[], target?: DocumentTarget): void {
    if (!Array.isArray(operations)) {
      throw yamlError("patch-invalid", "a patch is an array of operations");
    }
    const document = documentIndex(target, "patch");
    // A JSON Patch wraps each value in an array and an object.
    const list = this.#item(operations, this.#limits.maxDepth + 2);
    this.#edit((editor) => patch(editor, document, list));
  }

  mergePatch(value: unknown, target?: DocumentTarget): void {
    const document = documentIndex(target, "mergePatch");
    const item = this.#item(value, this.#limits.maxDepth);
    this.#edit((editor) => mergePatch(editor, document, item));
  }

  toString(): string {
    return this.#open().syn.text;
  }

  toBytes(): Uint8Array {
    const { syn, bytes } = this.#open();
    return bytes === undefined ? encode(syn.text, this.#encoding) : bytes.slice();
  }

  /** The state, with every change in its text and records. */
  #open(): State {
    const state = this.#state;
    if (state.swaps?.pending) state.syn = state.swaps.write();
    return state;
  }

  /** Whether setting `value` at `path` could be noted for later. */
  #swap(document: number, path: readonly string[], value: unknown): boolean {
    const state = this.#state;
    if (!state?.plain) return false;
    state.swaps ??= new Swaps(state.syn);
    if (!state.swaps.set(document, path, value, this.#limits, this.#yaml11)) return false;
    if (state.swaps.pending) state.bytes = undefined;
    return true;
  }

  /**
   * A caller's value, read before the document is looked at: a getter or
   * `toJSON` that uses this same document then runs to completion first.
   */
  #item(value: unknown, maxDepth: number): Item {
    return toItem(value, this.#limits, maxDepth);
  }

  /** The new state from the entries around the change, if that can tell. */
  #readLocally(state: State, editor: Editor, text: string): S.Syntax | undefined {
    if (!state.local) return undefined;
    const limits = this.#limits;
    const found = reparse(state.syn, text, limits);
    if (found === undefined) return undefined;
    const { read, patch, start, stop, shift } = found;
    // A core tag says what its value has to look like, which only the loader
    // checks. It can read the entries by themselves when no alias leads out.
    if (hasCoreTag(read.tags)) {
      try {
        validate(read, limits);
      } catch (error) {
        if (error instanceof YAMLError) return undefined;
        throw error;
      }
    }
    // Keys can only have become equal where entries were read: in the mappings
    // found there, and in the collection that holds them.
    const maxDigits = limits.maxNumberDigits;
    if (!surelyReads(read, maxDigits, 2, read.count) || !found.distinct(maxDigits)) {
      return undefined;
    }
    verify(editor.stream, { base: state.syn, start, stop, shift, read: patch });
    // An alias needs an asterisk, and only a change to an anchor or an alias
    // can leave one with nothing to stand for.
    if (found.anchored && text.includes("*")) {
      const syn = found.apply(false);
      return aliasesResolve(syn) ? syn : undefined;
    }
    // Nothing refuses the edit from here on, so the old table can be reused.
    return found.apply(true);
  }

  #readAll(state: State, editor: Editor, text: string): S.Syntax {
    const syn = parseSyntax(text, this.#limits);
    if (syn.error) throw syn.error;
    verify(editor.stream, syn);
    Object.assign(state, check(syn, this.#limits));
    return syn;
  }

  #edit(change: (editor: Editor) => void, context: () => string = () => ""): void {
    const state = this.#open();
    const limits = this.#limits;
    try {
      const editor = new Editor(state.syn, limits, this.#yaml11);
      change(editor);
      const text = editor.text();
      if (text === state.syn.text) return;
      if (text.length * 3 > limits.maxInputBytes && utf8Length(text) > limits.maxInputBytes) {
        throw yamlError("limit", "the edited document would be larger than maxInputBytes");
      }
      const syn = this.#readLocally(state, editor, text) ?? this.#readAll(state, editor, text);
      state.syn = syn;
      state.swaps = undefined;
      state.bytes = undefined;
    } catch (error) {
      if (!(error instanceof YAMLError)) throw error;
      // What makes the result unreadable is a refusal of the edit, not a
      // syntax error of the caller's, and has no place in their input.
      let code: YAMLErrorCode = error.code;
      if (code === "syntax" || code === "duplicate-key") code = "patch-invalid";
      throw yamlError(code, context() + reasonOf(error));
    }
  }
}
