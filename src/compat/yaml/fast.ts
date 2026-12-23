// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// `parse` for the input most programs have: the values straight from the record
// table, with no node tree. Anything that needs the tree's rules, an error
// included, is left to the full path.

import { resolvePlain, TOO_MANY_DIGITS } from "../../core/core-schema.ts";
import { parseSyntax } from "../../core/parser.ts";
import * as S from "../../core/syntax.ts";
import { resolveLimits } from "../../limits.ts";
import type { LimitPreset, Limits } from "../../types.ts";

const defaults = resolveLimits("default");

/** The answer that leaves the input to the full path. */
export const SLOW: unique symbol = Symbol("slow");

export function fastParse(source: string, given?: LimitPreset | Limits): unknown {
  const limits = given === undefined ? defaults : resolveLimits(given);
  // Keys are counted against the limit where the document is composed.
  if (limits.maxKeyCollisions !== Number.POSITIVE_INFINITY) return SLOW;
  if (source.includes("%YAML")) return SLOW;
  const syntax = parseSyntax(source, limits, undefined, undefined, true);
  if (syntax.error) return SLOW;
  const { records, count, text } = syntax;
  // The open collections, and the key of the innermost mapping whose value
  // comes next.
  const targets: any[] = [];
  let target: any = null;
  let key: string | null = null;
  let root: unknown = null;
  let documents = 0;
  for (let record = 0, at = 0; record < count; record++, at += S.FIELDS) {
    const info = records[at + S.INFO] as number;
    const kind = info & 15;
    if (kind === S.DOCUMENT_START) {
      if (documents++ > 0) return SLOW;
      continue;
    }
    if (kind === S.DOCUMENT_END) continue;
    if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      // The finished collection is in its parent already.
      target = targets.pop();
      key = null;
      continue;
    }
    if (kind === S.ALIAS || (records[at + S.ANCHOR] as number) >= 0) return SLOW;
    if ((records[at + S.TAG_ID] as number) >= 0) return SLOW;

    let value: any;
    if (kind === S.SCALAR) {
      const start = records[at + S.START] as number;
      const end = records[at + S.END] as number;
      const style = info & (0xf0 | S.PROCESSED);
      if (style === S.PLAIN << 4) {
        value = resolvePlain(text, start, end, limits.maxNumberDigits);
        if (value === TOO_MANY_DIGITS) return SLOW;
        if (value === 0 && text.charCodeAt(start) === 0x2d) value = -0;
      } else if (style === S.SINGLE_QUOTED << 4 || style === S.DOUBLE_QUOTED << 4) {
        value = text.slice(start + 1, end - 1);
      } else {
        value = S.scalarValue(syntax, record);
      }
    } else {
      value = kind === S.MAPPING_START ? {} : [];
    }

    if (target === null) root = value;
    else if (Array.isArray(target)) target.push(value);
    else if (key === null) {
      if (kind !== S.SCALAR) return SLOW;
      key = value === null ? "" : String(value);
      // A repeated key, or one that an object already has from its prototype.
      if (key in target) return SLOW;
      continue;
    } else {
      target[key] = value;
      key = null;
    }
    if (kind !== S.SCALAR) {
      targets.push(target);
      target = value;
      key = null;
    }
  }
  return root;
}
