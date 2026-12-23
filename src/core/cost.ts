// What the text a document stands for costs, in bytes of UTF-8: tags written out
// in full, and nodes that aliases bring in. Everything that holds text to
// `maxAliasBytes` takes its lengths from here.
import { utf8Length } from "./chars.ts";
import * as S from "./syntax.ts";

/** What a tag may hold without being percent-encoded: in `!<...>`, and after `!`. */
const inUri = /[0-9A-Za-z\-#;/?:@&=+$,_.!~*'()[\]]/;
const inSuffix = /[0-9A-Za-z\-#;/?:@&=+$_.~*'()]/;

/**
 * The length of part of a tag once it is percent-encoded to be written. A part
 * of a local tag, one that starts with `!`, is held to the narrower set.
 */
export function writtenLength(part: string, local: boolean): number {
  const unencoded = local ? inSuffix : inUri;
  let length = 0;
  for (let i = 0; i < part.length; i++) {
    const code = part.charCodeAt(i);
    if (code < 0x80) length += unencoded.test(part[i] as string) ? 1 : 3;
    // Three for each byte of UTF-8; a surrogate is half of four bytes.
    else length += code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? 6 : 9;
  }
  return length;
}

/** A resolved tag written out in full, `!<` and `>` around it. */
export function tagCost(tag: string): number {
  return writtenLength(tag, tag.startsWith("!")) + 3;
}

/** The text of a string that is written or copied again. */
export function textCost(text: string): number {
  return utf8Length(text);
}

// By the table of resolved tags, so that a long one is walked once.
const tagCosts = new WeakMap<readonly string[], number[]>();

/** The longer of a tag written out and the tag as the input writes it. */
function nodeTagCost(syntax: S.Syntax, id: number, at: number): number {
  const { text, tags } = syntax;
  let costs = tagCosts.get(tags);
  if (costs === undefined) {
    costs = [];
    tagCosts.set(tags, costs);
  }
  let cost = costs[id];
  if (cost === undefined) {
    cost = tagCost(tags[id] as string);
    costs[id] = cost;
  }
  // A handle may be longer than the prefix it stands for.
  let end = at;
  if (text.startsWith("!<", at)) end = text.indexOf(">", at) + 1;
  else while (end < text.length && !" \t\r\n,[]{}".includes(text[end] as string)) end++;
  return Math.max(cost, utf8Length(text, at, end));
}

/**
 * The most text a call can hand out for the node at `record` itself: its value,
 * its anchor name and its tag. A collection costs this and what its nodes
 * cost, which whoever walks it adds up. The value is measured as the input
 * writes it, escapes and quotes included, which a copy may write again.
 */
export function nodeCost(syntax: S.Syntax, record: number): number {
  const { text, records } = syntax;
  const at = record * S.FIELDS;
  let cost = 0;
  if (((records[at + S.INFO] as number) & 15) === S.SCALAR) {
    const start = records[at + S.START] as number;
    cost = utf8Length(text, start, records[at + S.END] as number);
    // A hexadecimal integer is longer in decimal.
    if (text.startsWith("0x", start)) cost += cost >> 2;
  }
  const anchor = records[at + S.ANCHOR] as number;
  if (anchor >= 0) cost += utf8Length(S.anchorName(text, anchor));
  const tag = records[at + S.TAG_ID] as number;
  if (tag >= 0) cost += nodeTagCost(syntax, tag, records[at + S.TAG] as number);
  return cost;
}

/**
 * For each alias, by its record, the cost of what it brings in, the aliases
 * inside that included. For a reader that builds its values from something
 * other than the records. An alias into itself shares its node, and is free.
 */
export function aliasCosts(syntax: S.Syntax): Map<number, number> {
  const { text, records, count } = syntax;
  const costs = new Map<number, number>();
  const anchors = new Map<string, number>();
  // Each open collection adds up what is below it. A difference of running
  // totals would lose a small cost after a large one, to rounding.
  const open: { name: string | undefined; cost: number }[] = [];
  for (let record = 0, at = 0; record < count; record++, at += S.FIELDS) {
    const kind = (records[at + S.INFO] as number) & 15;
    if (kind === S.DOCUMENT_START) {
      anchors.clear();
      open.length = 0;
    } else if (kind === S.DOCUMENT_END) {
    } else if (kind === S.ALIAS) {
      const cost = anchors.get(S.anchorName(text, records[at + S.START] as number)) ?? 0;
      costs.set(record, cost);
      const within = open[open.length - 1];
      if (within !== undefined) within.cost += cost;
    } else if (kind === S.MAPPING_END || kind === S.SEQUENCE_END) {
      const node = open.pop();
      if (node === undefined) continue;
      if (node.name !== undefined) anchors.set(node.name, node.cost);
      const within = open[open.length - 1];
      if (within !== undefined) within.cost += node.cost;
    } else {
      const anchor = records[at + S.ANCHOR] as number;
      const name = anchor < 0 ? undefined : S.anchorName(text, anchor);
      const cost = nodeCost(syntax, record);
      if (kind !== S.SCALAR) {
        open.push({ name, cost });
        if (name !== undefined) anchors.delete(name);
      } else {
        if (name !== undefined) anchors.set(name, cost);
        const within = open[open.length - 1];
        if (within !== undefined) within.cost += cost;
      }
    }
  }
  return costs;
}
