// The lexical layer of the parser: the position in the text, lines and
// indentation, properties, directives and flow scalars. It records nothing.

import type { YAMLErrorCode } from "../errors.ts";
import type { ResolvedLimits } from "../limits.ts";
import {
  BOM,
  BREAK,
  CR,
  classOf,
  FLOW,
  hexValue,
  INDICATOR,
  isBlank,
  isBreak,
  isWhite,
  LF,
  SPACE,
  TAB,
  URI,
  utf8Length,
  WHITE,
  WORD,
} from "./chars.ts";
import { writtenLength } from "./cost.ts";
import { codePointName, errorAt, notAllowed, positionAt, shortened, TAB_INDENT } from "./errors.ts";
import { escapes } from "./scalars.ts";
import * as S from "./syntax.ts";
/** No character in the text is out of place. */
export const NONE = Number.MAX_SAFE_INTEGER;
// Characters that only some places allow: controls, byte order marks and two
// noncharacters. Surrogates here are pairs, which are fine.
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding them is the point.
const restricted = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f\ufeff\ufffe\uffff]/g;

const scheme = /[A-Za-z][A-Za-z0-9+.-]*/y;

/** The longest implicit key, in characters (productions 154 and 155). */
const MAX_KEY = 1024;

interface Prefix {
  readonly text: string;
  readonly bytes: number;
  /**
   * The length of the prefix written out, which each use of a declared handle
   * counts against the budget. The built-in handles have none.
   */
  readonly written?: number;
}

/** What the two handles stand for when no `%TAG` says otherwise. */
const DEFAULT_PREFIXES: ReadonlyMap<string, Prefix> = new Map([
  ["!", { text: "!", bytes: 1 }],
  ["!!", { text: "tag:yaml.org,2002:", bytes: 18 }],
]);

/** Decodes the `%XX` escapes of ASCII characters other than `%`. */
function percentDecode(uri: string): string {
  if (!uri.includes("%")) return uri;
  return uri.replace(/%([0-7][0-9A-Fa-f])/g, (written, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code === 0x25 ? written : String.fromCharCode(code);
  });
}

export class Scanner {
  /**
   * Where a line of a flow or quoted node is indented too little, for a caller
   * that accepts it. Unset, such a line is an error.
   */
  deficient: number[] | undefined;
  /**
   * Errors are placed at the first character that cannot belong. Unset, as for
   * the drop-in modules, they are mostly where the libraries those replace put
   * them, which is often where the refused token begins.
   */
  exact = true;
  protected readonly text: string;
  protected readonly length: number;
  protected readonly limits: ResolvedLimits;
  protected pos = 0;
  protected lineStart = 0;
  /** Leading spaces of the current line, set when a line is entered. */
  protected indent = 0;
  /** A tab was skipped on this line, before the current position. */
  protected tab = false;
  /** Just after the last indicator or content read. */
  protected last = 0;
  /** Just after the last plain scalar. */
  private plainEnd = -1;
  /** The `:` that starts a line which would otherwise continue a plain scalar. */
  private colonBelow = -1;
  /** Just after a quoted or flow node, or an alias, that a `:` could make a key. */
  protected openKey = -1;
  /** The next character that needs checking against where it stands. */
  protected bad = NONE;
  private readonly carriageReturns: boolean;
  readonly tags: string[] = [];
  // The properties read on the current line.
  protected anchor = -1;
  protected tag = -1;
  protected tagId = -1;
  protected readonly prefixes = new Map<string, Prefix>();
  protected readonly seenTags = new Map<string, number>();
  /** Per resolved tag, what a use of it costs the budget. */
  private readonly charges: number[] = [];
  /** What the tags under declared handles read so far have cost. */
  expanded = 0;
  private inputBytes: number | undefined;
  // The scalar just scanned.
  protected style = 0;
  protected processed = 0;

  constructor(text: string, limits: ResolvedLimits) {
    this.text = text;
    this.length = text.length;
    this.carriageReturns = text.includes("\r");
    this.limits = limits;
    this.findRestricted(0);
  }

  /**
   * Raises an error at `offset`. When errors are `exact`, a `:` that could still
   * be text, or still separate a key, is not the character that cannot belong:
   * the one after it is.
   */
  protected fail(message: string, offset = this.pos, code: YAMLErrorCode = "syntax"): never {
    let at = offset;
    let what = message;
    if (this.exact && code === "syntax" && this.text.charCodeAt(at) === 0x3a) {
      let end = at;
      while (isWhite(this.text.charCodeAt(end - 1))) end--;
      // A plain scalar takes a `:` that no white space follows.
      if (end === this.plainEnd || at === this.colonBelow) at++;
      else if (
        this.openKey >= 0 &&
        end === this.openKey &&
        !isBlank(this.text.charCodeAt(at + 1))
      ) {
        at++;
        // How a message begins is how one of the drop-in modules files it.
        what = message.startsWith("expected")
          ? 'expected white space after the ":" before this'
          : 'white space must follow the ":" before this';
      }
      if (at !== offset && at === this.bad) what = notAllowed(this.text, at);
    }
    throw errorAt(code, what, this.text, at);
  }

  protected findRestricted(from: number): void {
    restricted.lastIndex = from;
    const found = restricted.exec(this.text);
    this.bad = found ? found.index : NONE;
  }

  /** Refuses a restricted character before `end`, where only printable ones may be. */
  protected printable(end: number): void {
    if (end > this.bad) this.fail(notAllowed(this.text, this.bad), this.bad);
  }

  // ---- white space, comments and lines ------------------------------------

  protected countSpaces(from: number): number {
    const text = this.text;
    let i = from;
    while (text.charCodeAt(i) === SPACE) i++;
    return i - from;
  }

  /** Steps over the line break at `pos`. */
  protected newline(): void {
    const text = this.text;
    this.pos += text.charCodeAt(this.pos) === CR && text.charCodeAt(this.pos + 1) === LF ? 2 : 1;
    this.lineStart = this.pos;
    this.indent = this.countSpaces(this.pos);
    this.pos += this.indent;
    this.tab = false;
  }

  protected lineEnd(from: number): number {
    const text = this.text;
    // Without carriage returns the engine's own search finds the end faster.
    if (!this.carriageReturns) {
      const feed = text.indexOf("\n", from);
      return feed < 0 ? this.length : feed;
    }
    let i = from;
    while (i < this.length && !isBreak(text.charCodeAt(i))) i++;
    return i;
  }

  /** The offset of the line that follows the one holding `from`. */
  protected lineAfter(from: number): number {
    const at = this.lineEnd(from);
    return at + (this.text.charCodeAt(at) === CR && this.text.charCodeAt(at + 1) === LF ? 2 : 1);
  }

  /** Skips white space, comments and line breaks; true if it crossed a line. */
  protected separate(): boolean {
    const text = this.text;
    let crossed = false;
    for (;;) {
      const code = text.charCodeAt(this.pos);
      if (code === SPACE) {
        this.pos++;
      } else if (code === LF || code === CR) {
        this.newline();
        crossed = true;
      } else if (code === TAB) {
        this.tab = true;
        this.pos++;
      } else if (
        code === 0x23 &&
        (this.pos === this.lineStart || isWhite(text.charCodeAt(this.pos - 1)))
      ) {
        const end = this.lineEnd(this.pos);
        this.printable(end);
        this.pos = end;
      } else {
        return crossed;
      }
    }
  }

  /** `---` or `...` at `at`, which must be the start of a line. */
  protected markerAt(at: number): boolean {
    const text = this.text;
    const code = text.charCodeAt(at);
    return (
      (code === 0x2d || code === 0x2e) &&
      text.charCodeAt(at + 1) === code &&
      text.charCodeAt(at + 2) === code &&
      isBlank(text.charCodeAt(at + 3))
    );
  }

  /** The current position ends the document. */
  protected atBoundary(): boolean {
    if (this.pos >= this.length) return true;
    if (this.pos !== this.lineStart) return false;
    return this.text.charCodeAt(this.pos) === BOM || this.markerAt(this.pos);
  }

  /**
   * A quote or bracket still open, for a message: `opener` is where it stands.
   */
  protected openedAt(opener: number): string {
    const { line, column } = positionAt(this.text, opener);
    const mark = this.text[opener] as string;
    const what = mark === "[" || mark === "{" ? `"${mark}"` : "quoted text";
    return `the ${what} opened at line ${line}, column ${column}`;
  }

  private missing(opener: number): string {
    const mark = this.text[opener] as string;
    if (mark === "[") return 'is its "]" missing?';
    if (mark === "{") return 'is its "}" missing?';
    return `is its closing ${mark} missing?`;
  }

  /**
   * Checks the line a flow or quoted node continues on; `opener` is where the
   * collection or quote around it begins.
   */
  protected continuation(minIndent: number, opener: number): void {
    if (this.pos === this.lineStart && this.markerAt(this.pos)) {
      const inside = this.openedAt(opener);
      // On a line indented enough, `---x` would still be text: what follows the
      // marker is what makes it one.
      const past = this.exact && (this.indent >= minIndent || this.deficient !== undefined);
      const at = past ? this.pos + 3 : this.pos;
      this.fail(`a document marker cannot appear inside ${inside}; ${this.missing(opener)}`, at);
    }
    if (this.indent < minIndent) {
      if (!this.deficient) this.fail(this.shallow(opener));
      this.deficient.push(this.pos);
    }
  }

  private shallow(opener: number): string {
    if (this.text.charCodeAt(this.lineStart + this.indent) === TAB) return TAB_INDENT;
    const inside = this.openedAt(opener);
    return `this line is not indented enough to continue ${inside}; ${this.missing(opener)}`;
  }

  // ---- properties ----------------------------------------------------------

  protected readAnchor(): void {
    const start = this.pos;
    // A character that is not printable is no part of a name.
    const end = Math.min(S.anchorEnd(this.text, start + 1), this.bad);
    if (end === start + 1) {
      const alias = this.text.charCodeAt(start) === 0x2a;
      this.fail("an anchor or alias needs a name", alias && !this.exact ? start : end);
    }
    this.pos = end;
  }

  protected uriEnd(from: number, tagChar: boolean): number {
    const text = this.text;
    let i = from;
    for (;;) {
      const code = text.charCodeAt(i);
      if (classOf(code) & URI) {
        if (tagChar && (code === 0x21 || classOf(code) & FLOW)) return i;
        i++;
      } else if (code === 0x25) {
        this.hex(i + 1, 2);
        i += 3;
      } else {
        return i;
      }
    }
  }

  /** Reads the tag at `pos` and returns the index of what it resolves to. */
  protected readTag(inFlow: boolean): number {
    const text = this.text;
    const start = this.pos;
    let handle = "";
    let from = start + 1;
    let end: number;
    if (text.charCodeAt(from) === 0x3c) {
      from++;
      end = this.uriEnd(from, false);
      if (end === from || text.charCodeAt(end) !== 0x3e) this.fail("malformed verbatim tag", end);
      // A local tag is `!` and more; a global one starts with a scheme.
      if (text.charCodeAt(from) === 0x21) {
        if (end === from + 1) this.fail("a verbatim tag is a local tag or a URI", end);
      } else {
        scheme.lastIndex = from;
        const stop = from + (scheme.exec(text)?.[0].length ?? 0);
        if (stop === from || text.charCodeAt(stop) !== 0x3a) {
          this.fail("a verbatim tag is a local tag or a URI", stop);
        }
      }
      end++;
    } else {
      if (text.charCodeAt(from) === 0x21) {
        handle = "!!";
        from++;
      } else {
        let i = from;
        while (classOf(text.charCodeAt(i)) & WORD) i++;
        if (i > from && text.charCodeAt(i) === 0x21) {
          from = i + 1;
          handle = text.slice(start, from);
        } else {
          handle = "!";
        }
      }
      end = this.uriEnd(from, true);
      // A lone `!` is the non-specific tag; other handles need a suffix.
      if (end === from && !(handle === "!" && from === start + 1)) {
        this.fail("a tag needs a suffix after its handle", end);
      }
    }
    this.pos = end;
    this.separated(inFlow);

    const source = text.slice(start, end);
    let id = this.seenTags.get(source);
    if (id !== undefined) {
      this.charge(this.charges[id] as number, start);
      return id;
    }
    let charge = 0;
    let resolved: string;
    let bytes: number;
    if (handle === "") {
      resolved = percentDecode(text.slice(from, end - 1));
      bytes = utf8Length(resolved);
    } else if (handle === "!" && from === end) {
      resolved = "!";
      bytes = 1;
    } else {
      const prefix = this.prefixes.get(handle) ?? DEFAULT_PREFIXES.get(handle);
      if (!prefix) {
        const at = this.nodeStart(start, this.anchor, this.tag);
        this.fail(`the tag handle ${shortened(handle)} is not declared by %TAG`, at);
      }
      const suffix = percentDecode(text.slice(from, end));
      if (prefix.written !== undefined) {
        // Its cost written out in full, not only what the prefix adds.
        charge = prefix.written + writtenLength(suffix, prefix.text.startsWith("!")) + 3;
      }
      // Joined without being walked, however long the prefix is.
      resolved = prefix.text + suffix;
      bytes = prefix.bytes + utf8Length(suffix);
    }
    if (bytes > this.limits.maxScalarBytes) {
      const at = this.nodeStart(start, this.anchor, -1);
      this.fail("the tag is longer than maxScalarBytes", at, "limit");
    }
    this.charge(charge, start);
    id = this.tags.push(resolved) - 1;
    this.charges.push(charge);
    this.seenTags.set(source, id);
    return id;
  }

  /**
   * Tags under the handles that `%TAG` declares count as written out in full,
   * against the budget that aliases have.
   */
  private charge(bytes: number, start: number): void {
    if (bytes === 0) return;
    this.expanded += bytes;
    const { factor, floor } = this.limits.aliasBytes;
    if (this.expanded <= floor) return;
    this.inputBytes ??= utf8Length(this.text);
    if (this.expanded <= factor * this.inputBytes) return;
    const at = this.nodeStart(start, this.anchor, this.tag);
    this.fail(
      "the tags under %TAG handles exceed maxAliasBytes; a higher value raises it",
      at,
      "limit",
    );
  }

  /** A property ends at white space, or at the end of a flow entry. */
  protected separated(inFlow: boolean): void {
    const code = this.text.charCodeAt(this.pos);
    if (isBlank(code) || (inFlow && (code === 0x2c || code === 0x5d || code === 0x7d))) return;
    this.fail("expected a space after an anchor or tag");
  }

  /** Reads one `&anchor` or `!tag` into the current line's properties. */
  protected property(inFlow: boolean): void {
    const start = this.pos;
    if (this.text.charCodeAt(start) === 0x26) {
      this.readAnchor();
      this.separated(inFlow);
      if (this.anchor >= 0) this.fail("a node can have only one anchor", start);
      this.anchor = start;
    } else {
      const id = this.readTag(inFlow);
      if (this.tag >= 0) this.fail("a node can have only one tag", start);
      this.tag = start;
      this.tagId = id;
    }
    this.last = this.pos;
  }

  /** The end of the plain text on the line, without trailing white space. */
  protected plainLine(from: number, inFlow: boolean): number {
    const text = this.text;
    let end = from;
    for (let i = from; i < this.length; i++) {
      const code = text.charCodeAt(i);
      if (code > 0x3a) {
        if (inFlow && (code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d)) break;
      } else if (code === SPACE || code === TAB) {
        continue;
      } else if (code === LF || code === CR) {
        break;
      } else if (code === 0x3a) {
        const next = text.charCodeAt(i + 1);
        if (isBlank(next) || (inFlow && classOf(next) & FLOW)) break;
      } else if (code === 0x23) {
        if (i > from && isWhite(text.charCodeAt(i - 1))) break;
      } else if (code === 0x2c && inFlow) {
        break;
      }
      end = i + 1;
    }
    return end;
  }

  /** Scans a plain scalar, continuation lines included, and returns its end. */
  protected plain(minIndent: number, inFlow: boolean): number {
    const text = this.text;
    const start = this.pos;
    let end = this.plainLine(start, inFlow);
    this.style = S.PLAIN;
    this.processed = 0;
    for (;;) {
      let i = end;
      while (isWhite(text.charCodeAt(i))) i++;
      if (!isBreak(text.charCodeAt(i))) break;
      // Look for the next line with content.
      let line = i;
      let spaces = 0;
      // An empty line may hold tabs only past the indentation.
      let stray = false;
      do {
        stray ||= line !== i && spaces < minIndent && text.charCodeAt(line + spaces) === TAB;
        line = i + (text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF ? 2 : 1);
        spaces = this.countSpaces(line);
        i = line + spaces;
        while (isWhite(text.charCodeAt(i))) i++;
      } while (isBreak(text.charCodeAt(i)));
      if (i >= this.length || spaces < minIndent || stray) break;
      if (i === line && (text.charCodeAt(i) === BOM || this.markerAt(i))) break;
      const code = text.charCodeAt(i);
      if (code === 0x23 || (inFlow && classOf(code) & FLOW)) break;
      const next = this.plainLine(i, inFlow);
      if (next === i) this.colonBelow = i;
      if (next === i || i >= this.bad) break;
      end = next;
      this.lineStart = line;
      this.indent = spaces;
      this.tab = false;
      this.processed = S.PROCESSED;
    }
    // A character that is not printable is no part of a plain scalar.
    if (end > this.bad) {
      end = this.bad;
      // Nor is a `:` that only such a character follows.
      if (text.charCodeAt(end - 1) === 0x3a) end--;
      while (isWhite(text.charCodeAt(end - 1))) end--;
    }
    this.pos = this.last = this.plainEnd = end;
    return end;
  }

  /** Scans a quoted scalar and returns its end. */
  protected quoted(minIndent: number): number {
    const text = this.text;
    const start = this.pos;
    const quote = text.charCodeAt(start);
    let i = start + 1;
    let processed = 0;
    for (;;) {
      const code = text.charCodeAt(i);
      if (code === quote) {
        if (quote === 0x22 || text.charCodeAt(i + 1) !== quote) break;
        processed = S.PROCESSED;
        i += 2;
      } else if (code === 0x5c && quote === 0x22) {
        processed = S.PROCESSED;
        i = isBreak(text.charCodeAt(i + 1)) ? i + 1 : this.escape(i);
      } else if (code === LF || code === CR) {
        processed = S.PROCESSED;
        this.pos = i;
        do {
          this.newline();
          while (isWhite(text.charCodeAt(this.pos))) this.pos++;
          if (this.indent < minIndent && text.charCodeAt(this.lineStart + this.indent) === TAB) {
            this.fail(TAB_INDENT, this.exact ? this.lineStart + this.indent : this.pos);
          }
        } while (isBreak(text.charCodeAt(this.pos)));
        if (this.pos < this.length) this.continuation(minIndent, start);
        i = this.pos;
      } else if (code >= SPACE || code === TAB) {
        i++;
      } else {
        if (code >= 0) {
          const name = codePointName(code);
          this.fail(
            `the control character ${name} must be written as an escape, in double quotes`,
            this.exact ? i : this.nodeStart(start, this.anchor, this.tag),
          );
        }
        this.unclosed(start, i);
      }
    }
    const end = i + 1;
    // Quoted text may hold what other places may not.
    if (end > this.bad) this.findRestricted(end);
    this.style = quote === 0x22 ? S.DOUBLE_QUOTED : S.SINGLE_QUOTED;
    this.processed = processed;
    this.pos = this.last = end;
    return end;
  }

  /** The input ends inside the quoted text or collection opened at `opener`. */
  protected unclosed(opener: number, at = this.pos): never {
    const mark = this.text[opener] as string;
    const end = mark === "[" || mark === "{" ? "is never closed" : `has no closing ${mark}`;
    this.fail(`${this.openedAt(opener)} ${end}; the input ends`, at);
  }

  /** Validates the escape at `at` and returns the offset after it. */
  protected escape(at: number): number {
    const text = this.text;
    const letter = text.charCodeAt(at + 1);
    if (letter !== 0x78 && letter !== 0x75 && letter !== 0x55) {
      if (!escapes.has(letter)) this.fail(this.badEscape(at + 1), at + 1);
      return at + 2;
    }
    const digits = letter === 0x78 ? 2 : letter === 0x75 ? 4 : 8;
    const point = this.hex(at + 2, digits);
    const end = at + 2 + digits;
    if (point > 0x10ffff) this.fail("the escape is past the last character", end);
    if (point >= 0xdc00 && point <= 0xdfff) this.fail("lone surrogate escape", end);
    if (point < 0xd800 || point > 0xdbff) return end;
    // A high surrogate needs its low one escaped right after it, as in JSON.
    const next = text.charCodeAt(end + 1);
    if (text.charCodeAt(end) === 0x5c && (next === 0x75 || next === 0x55)) {
      const more = next === 0x75 ? 4 : 8;
      let low = 0;
      for (let i = end + 2; i < end + 2 + more; i++) {
        const digit = hexValue(text.charCodeAt(i));
        // A digit that is missing puts `low` out of range for good.
        low = digit < 0 ? Number.NEGATIVE_INFINITY : low * 16 + digit;
      }
      if (low >= 0xdc00 && low <= 0xdfff) return end + 2 + more;
    }
    this.fail("lone surrogate escape", end);
  }

  private badEscape(at: number): string {
    const code = this.text.codePointAt(at);
    if (code === undefined) return "unfinished escape: the input ends after a backslash";
    const letter = shortened(String.fromCodePoint(code));
    return `unknown escape \\${letter} in double-quoted text; a backslash is written \\\\`;
  }

  protected hex(from: number, digits: number): number {
    let value = 0;
    for (let i = from; i < from + digits; i++) {
      const digit = hexValue(this.text.charCodeAt(i));
      if (digit < 0) this.fail("expected a hexadecimal digit", i);
      value = value * 16 + digit;
    }
    return value;
  }

  /** Where the node begins: at its properties, if they share its line. */
  protected nodeStart(start: number, anchor: number, tag: number): number {
    let at = start;
    if (anchor >= this.lineStart && anchor < at) at = anchor;
    if (tag >= this.lineStart && tag < at) at = tag;
    return at;
  }

  /** Whether a plain scalar may start at `pos`. */
  protected plainStart(code: number, inFlow: boolean): boolean {
    if (!(classOf(code) & INDICATOR)) return code > SPACE && this.pos !== this.bad;
    if (code !== 0x2d && code !== 0x3f && code !== 0x3a) return false;
    const next = this.text.charCodeAt(this.pos + 1);
    if (this.pos === this.bad) return false;
    return !isBlank(next) && !(inFlow && classOf(next) & FLOW) && this.pos + 1 !== this.bad;
  }

  /** Whether the implicit key from `start` to `end` has too many characters. */
  protected tooLong(start: number, end: number): boolean {
    if (end - start <= MAX_KEY) return false;
    let characters = 0;
    for (let i = start; i < end && characters <= MAX_KEY; i++) {
      const code = this.text.charCodeAt(i);
      if (code < 0xdc00 || code > 0xdfff) characters++;
    }
    return characters > MAX_KEY;
  }

  // ---- the stream ------------------------------------------------------------

  protected directive(seen: { yaml: boolean; handles: Set<string> }): void {
    const text = this.text;
    const start = this.pos;
    const end = this.lineEnd(start);
    const words: string[] = [];
    let i = start + 1;
    let stop = i;
    for (;;) {
      let j = i;
      while (j < end && !(classOf(text.charCodeAt(j)) & (WHITE | BREAK))) j++;
      words.push(text.slice(i, j));
      stop = j;
      while (isWhite(text.charCodeAt(j))) j++;
      if (j >= end || j === stop || text.charCodeAt(j) === 0x23) break;
      i = j;
    }
    const [name, first, second] = words;
    // A byte order mark spoils the directive as a whole.
    if (this.bad < stop && text.charCodeAt(this.bad) === BOM) {
      this.fail("malformed directive", this.exact ? this.bad : start);
    }
    const malformed = (): never => this.fail("malformed directive", start);
    if (name === "") malformed();
    if (name === "YAML") {
      const version = words.length === 2 ? /^([0-9]+)\.[0-9]+$/.exec(first as string) : null;
      if (!version) malformed();
      else if (Number(version[1]) !== 1) this.fail("unsupported YAML major version", stop);
      if (seen.yaml) this.fail("a document can have only one %YAML directive", start);
      seen.yaml = true;
    } else if (name === "TAG") {
      if (words.length !== 3) malformed();
      const handle = first as string;
      const prefix = second as string;
      if (!/^!(?:[0-9A-Za-z-]*!)?$/.test(handle)) malformed();
      const from = text.indexOf(prefix, start + 5 + handle.length);
      if (this.uriEnd(from, false) !== from + prefix.length || /^[,[\]{}]/.test(prefix))
        malformed();
      if (seen.handles.has(handle)) this.fail("a tag handle is declared twice", stop);
      seen.handles.add(handle);
      const decoded = percentDecode(prefix);
      const bytes = utf8Length(decoded);
      if (bytes > this.limits.maxScalarBytes) {
        this.fail("the tag prefix is longer than maxScalarBytes", start, "limit");
      }
      this.prefixes.set(handle, {
        text: decoded,
        bytes,
        written: writtenLength(decoded, decoded.startsWith("!")),
      });
    }
    this.printable(stop);
    this.pos = stop;
  }

  /** Forgets what the directives and tags of a document declared. */
  protected resetTags(): void {
    // Most documents have neither, and clearing an empty map still costs.
    if (this.prefixes.size > 0) this.prefixes.clear();
    if (this.seenTags.size > 0) this.seenTags.clear();
  }

  /** `...` and the rest of its line. */
  protected documentEnd(): void {
    this.pos = this.last = this.pos + 3;
    this.tab = false;
    if (!this.separate() && this.pos < this.length) {
      this.fail("only a comment may follow ... on its line");
    }
  }
}
