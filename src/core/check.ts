// The quick half of checking a stream. Without core tags, what reading refuses
// is a mapping with two equal keys and an alias with nothing to stand for, and
// telling that needs no values built. Whatever is less plain is left to the
// loader, which has the final word and the place of the error.
import { LONG_KEY } from "./collisions.ts";
import { isIntegerText, resolvePlain, TOO_MANY_DIGITS } from "./core-schema.ts";
import * as S from "./syntax.ts";
import { after, field, isStart } from "./tree.ts";

/** Above this many keys a mapping is searched with a `Set`. */
const FEW = 8;

/** Whether a plain scalar starting with `code` may be something else than a string. */
function mayResolve(code: number): boolean {
  // Digits, signs and dots, `~`, and the first letters of null, true and false.
  return (
    (code >= 0x2b && code <= 0x39) ||
    code === 0x7e ||
    code === 0x6e ||
    code === 0x4e ||
    code === 0x74 ||
    code === 0x54 ||
    code === 0x66 ||
    code === 0x46
  );
}

/**
 * The key at `rec` by what it equals: its text for a string, else its type and
 * value behind a character no YAML string holds unescaped. `undefined` when
 * that takes the loader.
 */
export function identity(syn: S.Syntax, rec: number, maxDigits: number): string | undefined {
  const info = field(syn, rec, S.INFO);
  const plain = (info & (0xf0 | S.PROCESSED)) === S.PLAIN << 4;
  const start = field(syn, rec, S.START);
  const end = field(syn, rec, S.END);
  // A `Set` of long strings is what `maxKeyCollisions` guards: the loader counts.
  if (end - start > LONG_KEY) return undefined;
  if (!plain) return S.scalarValue(syn, rec);
  const source = syn.text.slice(start, end);
  if (start !== end && !mayResolve(source.charCodeAt(0))) return source;
  const value = resolvePlain(source, 0, source.length, maxDigits);
  if (typeof value === "string") return source;
  if (value === null || typeof value === "boolean") return `\x00${value}`;
  if (value === TOO_MANY_DIGITS) return undefined;
  // Floats are the loader's: one out of range equals by its decimal digits.
  return isIntegerText(source) ? `\x00${String(value)}` : undefined;
}

/** A scalar without a tag, which can be compared where it stands. */
export function isSimpleKey(syn: S.Syntax, rec: number): boolean {
  return (field(syn, rec, S.INFO) & 15) === S.SCALAR && field(syn, rec, S.TAG_ID) < 0;
}

/**
 * Whether the mapping whose start record is `rec` surely has distinct keys.
 * Its values are stepped over.
 */
export function distinctKeys(syn: S.Syntax, rec: number, maxDigits: number): boolean {
  const stop = field(syn, rec, S.LINK);
  const few: string[] = [];
  let many: Set<string> | undefined;
  for (let key = rec + 1; key < stop; key = after(syn, key + 1)) {
    if (!isSimpleKey(syn, key)) return false;
    const text = identity(syn, key, maxDigits);
    if (text === undefined) return false;
    if (many !== undefined) {
      if (many.has(text)) return false;
      many.add(text);
      continue;
    }
    if (few.includes(text)) return false;
    if (few.push(text) > FEW) many = new Set(few);
  }
  return true;
}

/**
 * Whether the mappings that start in the records `from..to` of a stream without
 * tags and aliases surely read: `false` means that the loader has to look.
 */
export function surelyReads(syn: S.Syntax, maxDigits: number, from = 0, to = syn.count): boolean {
  const { records } = syn;
  for (let rec = from; rec < to; rec++) {
    if (((records[rec * S.FIELDS] as number) & 15) !== S.MAPPING_START) continue;
    if (!distinctKeys(syn, rec, maxDigits)) return false;
  }
  return true;
}

/** Whether a tag is one of those that say what a value has to look like. */
export function hasCoreTag(tags: readonly string[]): boolean {
  return tags.some((tag) => tag.startsWith("tag:yaml.org,2002:"));
}

/**
 * Whether every alias follows an anchor of its document that it is not inside.
 */
export function aliasesResolve(syn: S.Syntax): boolean {
  const { text, records, count } = syn;
  // The end record of each anchored node, built once an anchor is seen.
  let anchors: Map<string, number> | undefined;
  for (let rec = 0; rec < count; rec++) {
    const at = rec * S.FIELDS;
    const kind = (records[at] as number) & 15;
    if (kind === S.ALIAS) {
      const name = S.anchorName(text, records[at + S.START] as number);
      const end = anchors?.get(name);
      if (end === undefined || end >= rec) return false;
    } else if (kind === S.DOCUMENT_START) {
      anchors?.clear();
    } else if ((records[at + S.ANCHOR] as number) >= 0) {
      const name = S.anchorName(text, records[at + S.ANCHOR] as number);
      if (name.length > LONG_KEY) return false;
      anchors ??= new Map();
      anchors.set(name, isStart(syn, rec) ? (records[at + S.LINK] as number) : -1);
    }
  }
  return true;
}

/**
 * Whether every key of the stream is a scalar without a tag, so that no edit
 * elsewhere can make two keys equal.
 */
export function hasSimpleKeys(syn: S.Syntax): boolean {
  for (let rec = 0; rec < syn.count; rec++) {
    if ((field(syn, rec, S.INFO) & 15) !== S.MAPPING_START) continue;
    const stop = field(syn, rec, S.LINK);
    for (let key = rec + 1; key < stop; key = after(syn, key + 1)) {
      if (!isSimpleKey(syn, key)) return false;
    }
  }
  return true;
}
