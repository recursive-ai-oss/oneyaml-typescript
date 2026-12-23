// `YAMLException` with the fields, message and source snippet of js-yaml 4.

/** A place in the input. `line` and `column` are 0-based, in UTF-16 units. */
export interface Mark {
  buffer: string;
  column: number;
  line: number;
  /** The `filename` option, or `null`. */
  name: string;
  position: number;
  snippet: string;
}

function describe(exception: YAMLException, compact: boolean | undefined): string {
  const message = exception.reason || "(unknown reason)";
  const mark = exception.mark;
  if (!mark) return message;
  const file = mark.name ? `in "${mark.name}" ` : "";
  const snippet = !compact && mark.snippet ? `\n\n${mark.snippet}` : "";
  return `${message} ${file}(${mark.line + 1}:${mark.column + 1})${snippet}`;
}

export class YAMLException extends Error {
  declare reason: string;
  declare mark: Mark;

  constructor(reason?: string, mark?: Mark) {
    super();
    this.name = "YAMLException";
    this.reason = reason as string;
    this.mark = mark as Mark;
    this.message = describe(this, false);
  }

  override toString(compact?: boolean): string {
    return `${this.name}: ${describe(this, compact)}`;
  }
}

const WIDTH = 79;
const LINES_BEFORE = 3;
const LINES_AFTER = 2;

/** A snippet ends a line at a NUL as well, as js-yaml's does. */
function isLineEnd(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0;
}

/** The offset of the line break at or after `from`, or the end. */
function lineEnd(buffer: string, from: number): number {
  let i = from;
  while (i < buffer.length) {
    const code = buffer.charCodeAt(i);
    if (isLineEnd(code)) break;
    i++;
  }
  return i;
}

/** The start of the line before the one that starts at `start`. */
function previousLine(buffer: string, start: number): [number, number] {
  let end = start - 1;
  if (buffer.charCodeAt(end) === 0x0a && buffer.charCodeAt(end - 1) === 0x0d) end--;
  let from = end;
  while (from > 0) {
    const code = buffer.charCodeAt(from - 1);
    if (isLineEnd(code)) break;
    from--;
  }
  return [from, end];
}

/** The part of a line around `column` that fits in `width`. */
function excerpt(
  buffer: string,
  start: number,
  end: number,
  column: number,
  width: number,
): { text: string; at: number } {
  const half = Math.floor(width / 2) - 1;
  const position = start + column;
  let from = start;
  let to = end;
  let head = "";
  let tail = "";
  if (column > half) {
    head = " ... ";
    from = position - half + head.length;
  }
  if (end - position > half) {
    tail = " ...";
    to = position + half - tail.length;
  }
  return {
    text: head + buffer.slice(from, to).replace(/\t/g, "→") + tail,
    at: position - from + head.length,
  };
}

/**
 * The lines around a position, with a caret under it. Only those lines are
 * read, so that many warnings about one large input stay cheap.
 */
function snippet(buffer: string, lineStart: number, line: number, column: number): string {
  const before: [number, number][] = [];
  for (let start = lineStart; before.length < LINES_BEFORE && start > 0; ) {
    const previous = previousLine(buffer, start);
    before.push(previous);
    start = previous[0];
  }
  const lines: [number, number][] = [[lineStart, lineEnd(buffer, lineStart)]];
  for (let end = (lines[0] as [number, number])[1]; lines.length <= LINES_AFTER; ) {
    const start = end + (buffer.startsWith("\r\n", end) ? 2 : 1);
    if (start >= buffer.length) break;
    end = lineEnd(buffer, start);
    lines.push([start, end]);
  }
  // The gutter is as wide as the last number that could be shown.
  const total = line + (lineStart < buffer.length ? lines.length : 0);
  const digits = String(Math.min(line + LINES_AFTER, total)).length;
  const width = WIDTH - (digits + 4);
  const row = (number: number, text: string): string =>
    ` ${String(number).padStart(digits)} | ${text}\n`;
  let result = "";
  for (let i = before.length; i > 0; i--) {
    const [start, end] = before[i - 1] as [number, number];
    result += row(line - i + 1, excerpt(buffer, start, end, column, width).text);
  }
  for (const [index, [start, end]] of lines.entries()) {
    const shown = excerpt(buffer, start, end, column, width);
    result += row(line + index + 1, shown.text);
    if (index === 0) result += `${"-".repeat(digits + 4 + shown.at)}^\n`;
  }
  return result.slice(0, -1);
}

/** Makes the marks of one input, whose positions mostly move forwards. */
export class Marks {
  private line = 0;
  private lineStart = 0;
  private scanned = 0;
  private readonly buffer: string;
  private readonly name: string | null;

  constructor(buffer: string, name: string | null) {
    this.buffer = buffer;
    this.name = name;
  }

  at(position: number): Mark {
    const buffer = this.buffer;
    if (position < this.scanned) this.line = this.lineStart = this.scanned = 0;
    for (let i = this.scanned; i < position; i++) {
      const code = buffer.charCodeAt(i);
      if (code === 0x0a || (code === 0x0d && buffer.charCodeAt(i + 1) !== 0x0a)) {
        this.line++;
        this.lineStart = i + 1;
      }
    }
    this.scanned = position;
    const { line, lineStart } = this;
    const column = position - lineStart;
    return {
      name: this.name as string,
      buffer,
      position,
      line,
      column,
      snippet: buffer ? snippet(buffer, lineStart, line, column) : (null as unknown as string),
    };
  }
}
