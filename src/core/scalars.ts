// The value of a scalar, decoded from its source range. The parser has already
// accepted the text, so nothing here can fail.
import { CR, hexValue, isBreak, isWhite, LF, SPACE } from "./chars.ts";

/**
 * Folds a flow scalar written over several lines (plain, `'…'` or `"…"`) and
 * resolves its escapes. `start` and `end` exclude the quotes; `quote` is `0`
 * for a plain scalar.
 */
export function flowValue(text: string, start: number, end: number, quote: number): string {
  let out = "";
  let from = start;
  let i = start;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (code === 0x5c && quote === 0x22) {
      out += text.slice(from, i);
      const next = text.charCodeAt(i + 1);
      if (isBreak(next)) {
        // An escaped break joins the lines; empty lines after it still count.
        i += 1;
        let breaks = 0;
        for (;;) {
          i += text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
          while (i < end && isWhite(text.charCodeAt(i))) i++;
          if (i >= end || !isBreak(text.charCodeAt(i))) break;
          breaks++;
        }
        out += "\n".repeat(breaks);
      } else if (next === 0x78 || next === 0x75 || next === 0x55) {
        const digits = next === 0x78 ? 2 : next === 0x75 ? 4 : 8;
        let point = 0;
        for (let k = 0; k < digits; k++) point = point * 16 + hexValue(text.charCodeAt(i + 2 + k));
        // Two escaped surrogates in a row concatenate into their character.
        out += String.fromCodePoint(point);
        i += 2 + digits;
      } else {
        out += escapes.get(next) as string;
        i += 2;
      }
      from = i;
    } else if (code === 0x27 && quote === 0x27) {
      out += text.slice(from, i + 1);
      i += 2;
      from = i;
    } else if (code === LF || code === CR) {
      let stop = i;
      while (stop > from && isWhite(text.charCodeAt(stop - 1))) stop--;
      out += text.slice(from, stop);
      let breaks = -1;
      do {
        i += text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
        breaks++;
        while (i < end && isWhite(text.charCodeAt(i))) i++;
      } while (i < end && isBreak(text.charCodeAt(i)));
      out += breaks === 0 ? " " : "\n".repeat(breaks);
      from = i;
    } else {
      i++;
    }
  }
  return out + text.slice(from, end);
}

/** What each single-character escape of a double-quoted scalar stands for. */
export const escapes: ReadonlyMap<number, string> = new Map(
  (
    [
      ["0", "\0"],
      ["a", "\x07"],
      ["b", "\b"],
      ["t", "\t"],
      ["\t", "\t"],
      ["n", "\n"],
      ["v", "\v"],
      ["f", "\f"],
      ["r", "\r"],
      ["e", "\x1b"],
      [" ", " "],
      ['"', '"'],
      ["/", "/"],
      ["\\", "\\"],
      ["N", "\x85"],
      ["_", "\xa0"],
      ["L", "\u2028"],
      ["P", "\u2029"],
    ] as const
  ).map(([letter, value]) => [letter.charCodeAt(0), value]),
);

/**
 * The value of a block scalar: `header` is the offset of `|` or `>`, `end` the
 * end of its last line and `indent` the indentation of its content.
 *
 * A last line that the input ends without a line break has no break to keep
 * [165], unless it holds only spaces, where the test suite reads one. With
 * `endBreak` the end of input counts as a break, as in js-yaml 4 and yaml 2.
 */
export function blockValue(
  text: string,
  header: number,
  end: number,
  indent: number,
  endBreak = false,
): string {
  const folded = text.charCodeAt(header) === 0x3e;
  let chomping = 0;
  let i = header + 1;
  for (; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x2b) chomping = 1;
    else if (code === 0x2d) chomping = -1;
    else if (code < 0x31 || code > 0x39) break;
  }
  while (i < end && !isBreak(text.charCodeAt(i))) i++;
  i += text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;

  let out = "";
  // Line breaks seen but not yet written: what they become depends on what follows.
  let empty = 0;
  let content = false;
  let spaced = false;
  let cut = false;
  while (i < end) {
    let stop = i;
    while (stop < end && !isBreak(text.charCodeAt(stop))) stop++;
    const next =
      stop >= end
        ? end
        : stop + (text.charCodeAt(stop) === CR && text.charCodeAt(stop + 1) === LF ? 2 : 1);
    if (stop - i <= indent) {
      empty++;
    } else {
      const first = text.charCodeAt(i + indent);
      const more = first === SPACE || first === 0x09;
      if (!content) out += "\n".repeat(empty);
      else if (!folded || more || spaced) out += "\n".repeat(empty + 1);
      else out += empty === 0 ? " " : "\n".repeat(empty);
      out += text.slice(i + indent, stop);
      // Only the last line of the input can lack its break.
      if (stop >= end)
        cut = !endBreak && !isBreak(text.charCodeAt(end - 1)) && !spaces(text, i, end);
      content = true;
      spaced = more;
      empty = 0;
    }
    i = next;
  }
  if (chomping < 0 || cut) return out;
  // With `endBreak`, or on a line of spaces, the end of input counts as a break.
  if (chomping > 0) return out + "\n".repeat(empty + (content ? 1 : 0));
  return content ? `${out}\n` : out;
}

function spaces(text: string, start: number, end: number): boolean {
  let i = start;
  while (i < end && text.charCodeAt(i) === SPACE) i++;
  return i === end;
}
