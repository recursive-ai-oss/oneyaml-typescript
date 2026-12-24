// The errors of the `yaml` package: a code, a range in the source, and after
// prettifying, the line and column with the text around them.

export type ErrorCode =
  | "ALIAS_PROPS"
  | "BAD_ALIAS"
  | "BAD_DIRECTIVE"
  | "BAD_DQ_ESCAPE"
  | "BAD_INDENT"
  | "BAD_PROP_ORDER"
  | "BAD_SCALAR_START"
  | "BLOCK_AS_IMPLICIT_KEY"
  | "BLOCK_IN_FLOW"
  | "DUPLICATE_KEY"
  | "IMPOSSIBLE"
  | "KEY_OVER_1024_CHARS"
  | "MISSING_CHAR"
  | "MULTILINE_IMPLICIT_KEY"
  | "MULTIPLE_ANCHORS"
  | "MULTIPLE_DOCS"
  | "MULTIPLE_TAGS"
  | "NON_STRING_KEY"
  | "RESOURCE_EXHAUSTION"
  | "TAB_AS_INDENT"
  | "TAG_RESOLVE_FAILED"
  | "UNEXPECTED_TOKEN"
  | "BAD_COLLECTION_TYPE";

export type LinePos = { line: number; col: number };

export class YAMLError extends Error {
  override name: "YAMLParseError" | "YAMLWarning";
  code: ErrorCode;
  pos: [number, number];
  linePos?: [LinePos] | [LinePos, LinePos];

  constructor(name: YAMLError["name"], pos: [number, number], code: ErrorCode, message: string) {
    super();
    this.name = name;
    this.code = code;
    this.message = message;
    this.pos = pos;
  }
}

export class YAMLParseError extends YAMLError {
  constructor(pos: [number, number], code: ErrorCode, message: string) {
    super("YAMLParseError", pos, code, message);
  }
}

export class YAMLWarning extends YAMLError {
  constructor(pos: [number, number], code: ErrorCode, message: string) {
    super("YAMLWarning", pos, code, message);
  }
}

/** Offsets of the line starts of a text, and the way from an offset to them. */
export class LineCounter {
  lineStarts: number[] = [];

  addNewLine = (offset: number): number => this.lineStarts.push(offset);

  /** 1-based line and column of `offset`; line 0 if no line start is known. */
  linePos = (offset: number): LinePos => {
    let low = 0;
    let high = this.lineStarts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((this.lineStarts[mid] as number) < offset) low = mid + 1;
      else high = mid;
    }
    if (this.lineStarts[low] === offset) return { line: low + 1, col: 1 };
    if (low === 0) return { line: 0, col: offset };
    return { line: low, col: offset - (this.lineStarts[low - 1] as number) + 1 };
  };
}

export function countLines(source: string, counter: LineCounter): void {
  counter.addNewLine(0);
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) {
    counter.addNewLine(i + 1);
  }
}

/** Adds the position and the source line to an error's message. */
export function prettify(source: string, counter: LineCounter, error: YAMLError): void {
  if (error.pos[0] === -1) return;
  const linePos = error.pos.map((offset) => counter.linePos(offset)) as [LinePos, LinePos];
  error.linePos = linePos;
  const { line, col } = linePos[0];
  error.message += ` at line ${line}, column ${col}`;

  let at = col - 1;
  const starts = counter.lineStarts;
  let shown = source.substring(starts[line - 1] as number, starts[line]);
  let stop = shown.length;
  while (shown[stop - 1] === "\n" || shown[stop - 1] === "\r") stop--;
  shown = shown.substring(0, stop);
  // At most 80 characters, with the column kept in view.
  if (at >= 60 && shown.length > 80) {
    const from = Math.min(at - 39, shown.length - 79);
    shown = `…${shown.substring(from)}`;
    at -= from - 1;
  }
  if (shown.length > 80) shown = `${shown.substring(0, 79)}…`;
  if (line > 1 && /^ *$/.test(shown.substring(0, at))) {
    let previous = source.substring(starts[line - 2] as number, starts[line - 1]);
    if (previous.length > 80) previous = `${previous.substring(0, 79)}…\n`;
    shown = previous + shown;
  }
  if (/[^ ]/.test(shown)) {
    const end = linePos[1];
    const count = end.line === line && end.col > col ? Math.min(end.col - col, 80 - at) : 1;
    error.message += `:\n\n${shown}\n${" ".repeat(at)}${"^".repeat(Math.max(1, count))}\n`;
  }
}
