// Folding long lines at `lineWidth`, at a space that reading turns back into
// the space it was.

export type FoldMode = "flow" | "block" | "quoted";

export interface FoldOptions {
  lineWidth: number;
  minContentWidth: number;
  /** The column the first line starts at, if not the indentation. */
  indentAtStart?: number | undefined;
  /** Called when a line stays too long for want of a place to split it. */
  onOverflow?: (() => void) | undefined;
}

/** The last break of the more-indented lines that start after `i`. */
function skipIndented(text: string, i: number, indent: number): number {
  let end = i;
  let at = i;
  let start = at + 1;
  let char = text[start];
  while (char === " " || char === "\t") {
    if (at < start + indent) {
      char = text[++at];
    } else {
      do {
        char = text[++at];
      } while (char && char !== "\n");
      end = at;
      start = at + 1;
      char = text[start];
    }
  }
  return end;
}

export function fold(text: string, indent: string, mode: FoldMode, options: FoldOptions): string {
  const { lineWidth, indentAtStart } = options;
  if (!lineWidth || lineWidth < 0) return text;
  const least = lineWidth < options.minContentWidth ? 0 : options.minContentWidth;
  const step = Math.max(1 + least, 1 + lineWidth - indent.length);
  if (text.length <= step) return text;

  const folds: number[] = [];
  const escaped = new Set<number>();
  let end = lineWidth - indent.length;
  if (typeof indentAtStart === "number") {
    if (indentAtStart > lineWidth - Math.max(2, least)) folds.push(0);
    else end = lineWidth - indentAtStart;
  }
  let split: number | undefined;
  let previous: string | undefined;
  let overflow = false;
  let i = -1;
  let escapeStart = -1;
  let escapeEnd = -1;
  if (mode === "block") {
    i = skipIndented(text, i, indent.length);
    if (i !== -1) end = i + step;
  }
  for (;;) {
    let char = text[++i];
    if (!char) break;
    if (mode === "quoted" && char === "\\") {
      escapeStart = i;
      const next = text[i + 1];
      i += next === "x" ? 3 : next === "u" ? 5 : next === "U" ? 9 : 1;
      escapeEnd = i;
    }
    if (char === "\n") {
      if (mode === "block") i = skipIndented(text, i, indent.length);
      end = i + indent.length + step;
      split = undefined;
    } else {
      if (char === " " && previous && previous !== " " && previous !== "\n" && previous !== "\t") {
        const next = text[i + 1];
        if (next && next !== " " && next !== "\n" && next !== "\t") split = i;
      }
      if (i >= end) {
        if (split) {
          folds.push(split);
          end = split + step;
          split = undefined;
        } else if (mode === "quoted") {
          // Trailing white space may reach past the width.
          while (previous === " " || previous === "\t") {
            previous = char;
            char = text[++i];
            overflow = true;
          }
          // Room for the `\` that escapes the break, without cutting an escape.
          const at = i > escapeEnd + 1 ? i - 2 : escapeStart - 1;
          if (escaped.has(at)) return text;
          folds.push(at);
          escaped.add(at);
          end = at + step;
          split = undefined;
        } else {
          overflow = true;
        }
      }
    }
    previous = char;
  }
  if (overflow) options.onOverflow?.();
  if (folds.length === 0) return text;

  let out = text.slice(0, folds[0]);
  for (let k = 0; k < folds.length; k++) {
    const at = folds[k] as number;
    const stop = folds[k + 1] || text.length;
    if (at === 0) {
      out = `\n${indent}${text.slice(0, stop)}`;
    } else {
      if (mode === "quoted" && escaped.has(at)) out += `${text[at]}\\`;
      out += `\n${indent}${text.slice(at + 1, stop)}`;
    }
  }
  return out;
}
