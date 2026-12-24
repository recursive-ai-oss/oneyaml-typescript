// Reading the text around an edit: lines, comments and indicators. Nothing here
// knows the tree.
import { BOM } from "./chars.ts";

export function isBreakAt(text: string, at: number): boolean {
  const code = text.charCodeAt(at);
  return code === 0x0a || code === 0x0d;
}

/** Where the line of `pos` starts, past byte order marks, which have no width. */
export function lineStart(text: string, pos: number): number {
  let i = pos;
  while (i > 0 && !isBreakAt(text, i - 1)) i--;
  while (i < pos && text.charCodeAt(i) === BOM) i++;
  return i;
}

export function lineEnd(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && !isBreakAt(text, i)) i++;
  return i;
}

export function nextLine(text: string, pos: number): number {
  const i = lineEnd(text, pos);
  if (i >= text.length) return i;
  return text.charCodeAt(i) === 0x0d && text.charCodeAt(i + 1) === 0x0a ? i + 2 : i + 1;
}

export function prevLine(text: string, start: number): number {
  let i = start - 1;
  if (i > 0 && text.charCodeAt(i) === 0x0a && text.charCodeAt(i - 1) === 0x0d) i--;
  return lineStart(text, i);
}

/** Whether the text from `from` to `to` is spaces, tabs and marks only. */
export function isBlankRange(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const code = text.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09 && code !== BOM) return false;
  }
  return true;
}

/** Where the spaces and tabs that end at `end` start. */
export function blanksStart(text: string, end: number): number {
  let i = end;
  while (text.charCodeAt(i - 1) === 0x20 || text.charCodeAt(i - 1) === 0x09) i--;
  return i;
}

export function onlyBlanksBefore(text: string, pos: number): boolean {
  return isBlankRange(text, lineStart(text, pos), pos);
}

export const anyBreak = /\r\n|\r|\n/g;

export function findBreak(text: string, from: number): string | undefined {
  anyBreak.lastIndex = from;
  return anyBreak.exec(text)?.[0];
}

export function hasBreak(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (isBreakAt(text, i)) return true;
  return false;
}

/**
 * How many line breaks follow `pos` back to back: the end of its line and the
 * blank lines after it. A value that keeps its final breaks counts them.
 */
export function followingBreaks(text: string, pos: number): number {
  let k = lineEnd(text, pos);
  if (!isBlankRange(text, pos, k) || k >= text.length) return 0;
  let j = nextLine(text, k);
  let n = 1;
  while (j < text.length) {
    k = lineEnd(text, j);
    if (k >= text.length || !isBlankRange(text, j, k)) break;
    n++;
    j = nextLine(text, k);
  }
  return n;
}

/** The leading lines of `text` from `pos` that are empty or white space. */
export function blankLines(text: string, pos: number): string {
  let end = pos;
  for (;;) {
    const k = lineEnd(text, end);
    if (k >= text.length || !isBlankRange(text, end, k)) break;
    end = nextLine(text, k);
  }
  return text.slice(pos, end);
}

/**
 * How deep a block scalar written before the lines that follow `pos` would have
 * to be indented not to take one in: the indentation of the comment line that
 * comes next, or one less than that of a longer line of spaces before it, and
 * -1 without either. A line of white space with a tab counts as one at any
 * depth: a block scalar right before it would be broken by it too.
 */
export function commentAfter(text: string, pos: number): number {
  // What is left of a line that `pos` is inside is no line of its own.
  const inside = pos > 0 && !isBreakAt(text, pos - 1);
  let j = inside && isBlankRange(text, pos, lineEnd(text, pos)) ? nextLine(text, pos) : pos;
  let spaces = -1;
  while (j < text.length) {
    const k = lineEnd(text, j);
    let i = j;
    while (i < k && (text.charCodeAt(i) === 0x20 || text.charCodeAt(i) === 0x09)) i++;
    if (i < k) return text.charCodeAt(i) === 0x23 ? Math.max(spaces, i - j) : spaces;
    if (text.slice(j, k).includes("\t")) return Number.MAX_SAFE_INTEGER;
    spaces = Math.max(spaces, k - j - 1);
    j = nextLine(text, k);
  }
  return spaces;
}

export const comment = /[ \t]*#[^\r\n]*/y;

/** The white space and comment that end the line at `pos`, or nothing. */
export function lineComment(text: string, pos: number): string {
  // A comment right after a break is a line of its own.
  if (pos > 0 && isBreakAt(text, pos - 1)) return "";
  comment.lastIndex = pos;
  return comment.exec(text)?.[0] ?? "";
}

/** The indentation of the comment line at `pos`, or -1 if it is not one. */
export function commentLine(text: string, pos: number): number {
  let i = pos;
  while (text.charCodeAt(i) === 0x20 || text.charCodeAt(i) === 0x09) i++;
  return text.charCodeAt(i) === 0x23 ? i - pos : -1;
}

// Text of any length is scanned by hand here: a regular expression that repeats
// a group keeps state for every repetition, and runs out of room for it.

/** Whether nothing but empty and comment lines stands between `pos` and a `---`. */
function headsDocument(text: string, pos: number): boolean {
  let at = pos;
  for (;;) {
    let i = text.charCodeAt(at) === BOM ? at + 1 : at;
    while (text.charCodeAt(i) === 0x20 || text.charCodeAt(i) === 0x09) i++;
    if (text.charCodeAt(i) === 0x23) i = lineEnd(text, i);
    if (!isBreakAt(text, i)) break;
    at = nextLine(text, i);
  }
  if (text.charCodeAt(at) === BOM) at++;
  if (!text.startsWith("---", at)) return false;
  return at + 3 === text.length || " \t\r\n".includes(text[at + 3] as string);
}

/**
 * Past the comment lines from `pos` that are indented deeper than `column`.
 * Comments right above a `---` head the next document and belong to nothing
 * here.
 */
export function deeperComments(text: string, pos: number, column: number): number {
  let at = pos;
  while (at < text.length && commentLine(text, at) > column) at = nextLine(text, at);
  if (at === pos) return pos;
  return headsDocument(text, pos) ? pos : at;
}

/** Past white space, breaks and comments. */
export function skipSeparation(text: string, pos: number): number {
  let i = pos;
  for (;;) {
    const code = text.charCodeAt(i);
    if (code === 0x23) i = lineEnd(text, i);
    else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === BOM) i++;
    else return i;
  }
}

/**
 * The last indicator `code` (`-` of an item, `?` of an explicit key) that
 * stands alone in `text` from `from` to `to`, or -1.
 */
export function lastIndicator(text: string, from: number, to: number, code: number): number {
  let found = -1;
  for (let i = skipSeparation(text, from); i < to; i = skipSeparation(text, i)) {
    let end = i;
    while (end < to && !" \t\r\n".includes(text[end] as string)) end++;
    if (end === i + 1 && text.charCodeAt(i) === code) found = i;
    i = Math.max(end, i + 1);
  }
  return found;
}

/** Where an entry begins: its `?` for an explicit key, else its key. */
export function entryStart(text: string, pos: number): number {
  let j = pos;
  while (j > 0 && (text[j - 1] === " " || text[j - 1] === "\t")) j--;
  if (j > 0 && text[j - 1] === "?" && (j === 1 || " \t\r\n[{,-".includes(text[j - 2] as string))) {
    return j - 1;
  }
  return pos;
}

export function lastDash(text: string, from: number, to: number): number {
  return lastIndicator(text, from, to, 0x2d);
}

/** Where the entry whose key is at `key` begins, its `?` maybe lines above. */
export function keyEntryStart(text: string, from: number, key: number): number {
  const mark = lastIndicator(text, from, key, 0x3f);
  return mark >= 0 && skipSeparation(text, mark + 1) >= key ? mark : key;
}

/** Past the comment lines above the line at `start` that lead its entry. */
export function leadingComments(
  text: string,
  start: number,
  column: number,
  hasPrevious: boolean,
): number {
  let a = start;
  while (a > 0) {
    const above = prevLine(text, a);
    let i = above;
    while (i < a && (text[i] === " " || text[i] === "\t")) i++;
    const indent = i - above;
    while (i < a && " \t\r\n\ufeff".includes(text[i] as string)) i++;
    if (i >= a || text[i] !== "#" || (hasPrevious && indent > column)) break;
    a = above;
  }
  return a;
}

/** The comment on the line of a block scalar's header, with the space before it. */
export function headerComment(text: string, start: number): string {
  const line = text.slice(start, lineEnd(text, start));
  for (let at = line.indexOf("#"); at >= 0; at = line.indexOf("#", at + 1)) {
    const space = blanksStart(line, at);
    if (space < at) return line.slice(space);
  }
  return "";
}

/** The indentation of the first content line of a block scalar, or -1. */
export function contentIndent(text: string, start: number, end: number): number {
  for (let j = nextLine(text, start); j < end; ) {
    const k = lineEnd(text, j);
    if (!isBlankRange(text, j, k)) {
      let i = j;
      while (text[i] === " ") i++;
      return i - j;
    }
    j = nextLine(text, k);
  }
  return -1;
}
