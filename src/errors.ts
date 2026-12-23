/** Stable names for what went wrong. Messages may change; these do not. */
export type YAMLErrorCode =
  | "syntax"
  | "encoding"
  | "limit"
  | "duplicate-key"
  | "patch-path"
  | "patch-test"
  | "patch-invalid"
  | "refused-alias"
  | "refused-ambiguous";

/** Where in the input an error was found. */
export interface Position {
  /** 1-based. LF, CR LF and a lone CR each end a line. */
  line: number;
  /** 1-based, counted in characters (code points). */
  column: number;
  /**
   * 0-based, in UTF-16 code units. For string input, an index into the string
   * exactly as passed, so `input.slice(offset)` starts at the error. For byte
   * input, an index into the decoded text without its one leading byte order
   * mark, which is what `TextDecoder` returns. `line` and `column` never count
   * a byte order mark that starts a line.
   */
  offset: number;
}

/**
 * Base class of every error about YAML input or output. The position is
 * `undefined` when the error is not about a place in the input; one that has a
 * position also ends its message with it, as in ` (line 3, column 1)`.
 */
export abstract class YAMLError extends Error {
  /** What went wrong. The values stay the same between versions. */
  readonly code: YAMLErrorCode;
  /** 1-based line, if the error has a place in the input. LF, CR LF and a lone CR each end one. */
  readonly line: number | undefined;
  /** 1-based column, counted in code points. */
  readonly column: number | undefined;
  /**
   * 0-based index in UTF-16 code units. For string input, an index into the
   * string exactly as passed, so `input.slice(offset)` starts at the error. For
   * byte input, an index into the decoded text without its one leading byte
   * order mark, which is what `TextDecoder` returns.
   */
  readonly offset: number | undefined;

  /** @internal */
  protected constructor(code: YAMLErrorCode, message: string, position?: Position) {
    super(position === undefined ? message : message + place(position.line, position.column));
    this.name = new.target.name;
    this.code = code;
    this.line = position?.line;
    this.column = position?.column;
    this.offset = position?.offset;
  }
}

function place(line: number, column: number): string {
  return ` (line ${line}, column ${column})`;
}

/**
 * The message of an error without the position at its end, for whoever places
 * the error itself.
 *
 * @internal
 */
export function reasonOf({ message, line, column }: YAMLError): string {
  if (line === undefined || column === undefined) return message;
  return message.slice(0, -place(line, column).length);
}

/**
 * The text is not valid YAML, a value does not fit its tag, or `parse` found a
 * second document.
 */
export class YAMLSyntaxError extends YAMLError {
  declare readonly code: "syntax";

  /** Only the library makes these, which `never` tells the type checker. */
  constructor(code: never, message: never, position?: never) {
    super(code, message, position);
  }
}
/** Bytes that are not valid text, or a string that holds half a surrogate pair. */
export class YAMLEncodingError extends YAMLError {
  declare readonly code: "encoding";

  /** Only the library makes these, which `never` tells the type checker. */
  constructor(code: never, message: never, position?: never) {
    super(code, message, position);
  }
}
/** The input, a value or an edit goes past one of the `Limits`. */
export class YAMLLimitError extends YAMLError {
  declare readonly code: "limit";

  /** Only the library makes these, which `never` tells the type checker. */
  constructor(code: never, message: never, position?: never) {
    super(code, message, position);
  }
}
/** A mapping has the same key twice. */
export class YAMLDuplicateKeyError extends YAMLError {
  declare readonly code: "duplicate-key";

  /** Only the library makes these, which `never` tells the type checker. */
  constructor(code: never, message: never, position?: never) {
    super(code, message, position);
  }
}
/**
 * An edit or patch that could not be applied, which leaves the document
 * unchanged. `get` and `has` throw it too, for a step that two keys match.
 */
export class YAMLEditError extends YAMLError {
  declare readonly code:
    | "patch-path"
    | "patch-test"
    | "patch-invalid"
    | "refused-alias"
    | "refused-ambiguous";

  /** Only the library makes these, which `never` tells the type checker. */
  constructor(code: never, message: never, position?: never) {
    super(code, message, position);
  }
}

const classes = {
  syntax: YAMLSyntaxError,
  encoding: YAMLEncodingError,
  limit: YAMLLimitError,
  "duplicate-key": YAMLDuplicateKeyError,
  "patch-path": YAMLEditError,
  "patch-test": YAMLEditError,
  "patch-invalid": YAMLEditError,
  "refused-alias": YAMLEditError,
  "refused-ambiguous": YAMLEditError,
} as const satisfies Record<YAMLErrorCode, unknown>;

/**
 * The one way errors are built, so that a code always picks the same class.
 *
 * @internal
 */
export function yamlError(code: YAMLErrorCode, message: string, position?: Position): YAMLError {
  // The types of the constructors take nothing, so that callers cannot build one.
  type Build = new (code: YAMLErrorCode, message: string, position?: Position) => YAMLError;
  return new (classes[code] as unknown as Build)(code, message, position);
}
