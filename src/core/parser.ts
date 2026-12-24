// A YAML 1.2.2 parser: one pass over the decoded text into the record table of
// `syntax.ts`. Open block and flow collections are kept on explicit stacks, so
// no call depth follows the input.
import { reasonOf, YAMLError, type YAMLErrorCode, yamlError } from "../errors.ts";
import type { ResolvedLimits } from "../limits.ts";
import type { Input } from "../types.ts";
import {
  BOM,
  CR,
  classOf,
  FLOW,
  isBlank,
  isBreak,
  isWhite,
  LF,
  SPACE,
  TAB,
  utf8Length,
} from "./chars.ts";
import { decode, startsWithMark } from "./decode.ts";
import { notAllowed, shortened, TAB_INDENT } from "./errors.ts";
import { blockValue, flowValue } from "./scalars.ts";
import { NONE, Scanner } from "./scanner.ts";
import * as S from "./syntax.ts";

/** Where the block node being read sits, which decides what it may be. */
const ROOT = 0; // the root of a document that starts on a line of its own
const MARKER = 1; // after `---`
const ENTRY = 2; // after `-`
const KEY_AFTER_QUESTION = 3; // after `?`
const VALUE_AFTER_QUESTION = 4; // after the `:` of an explicit key
const VALUE = 5; // after the `:` of an implicit key
const KEY = 6; // the next implicit key of an open mapping

const SEQUENCE = 0;
const MAPPING = 1;
/** A mapping whose last `?` key has no `:` yet. */
const AWAITING_VALUE = 2;

/** What a flow collection expects next. */
const EXPECT_ENTRY = 0;
const AFTER_KEY = 1;
const AFTER_VALUE = 2;

interface FlowFrame {
  readonly mapping: boolean;
  /** Its start record. */
  readonly record: number;
  state: number;
  /** A `key: value` mapping is open inside this sequence. */
  pair: boolean;
  /** The current key was introduced by `?`. */
  explicit: boolean;
  /** The current key may be followed by `:` with no space, as in JSON. */
  json: boolean;
  keyRecord: number;
  keyStart: number;
  keyLine: number;
  /** The deepest nesting seen before the current key. */
  peak: number;
}

/** `,`, `]` or `}`: what may follow an entry of a flow collection. */
function closesEntry(code: number): boolean {
  return code === 0x2c || code === 0x5d || code === 0x7d;
}

const ONE_LINE = "a key must be on one line";
/** The same, of an unquoted key, which is what a slip with a line reads as. */
const KEY_LINES = `${ONE_LINE}; check this line and the one before for a missing ":" or extra spaces`;

class Parser extends Scanner {
  /** As `blockValue` says; it matters here only to `maxScalarBytes`. */
  endBreak = false;
  records: Int32Array;
  count = 0;
  // Open block collections.
  private readonly kinds: number[] = [];
  private readonly indents: number[] = [];
  private readonly opened: number[] = [];
  private depth = 0;
  private peak = 0;
  private documents = 0;
  /** The node to read next: its parent's indentation and its place. */
  private n = -1;
  private place = ROOT;
  /** The position is already at the content of a later line. */
  private atLine = false;
  /**
   * Records from here on were implied by a token not yet accepted, and are
   * dropped if an error comes first; -1 when there are none.
   */
  private tentative = -1;
  private documentPending = -1;
  private upperAnchor = -1;
  private upperTag = -1;
  private upperTagId = -1;
  /** Where the line of the latest implicit key of an open mapping begins. */
  private keyFrom = 0;

  constructor(text: string, limits: ResolvedLimits, table?: Int32Array) {
    super(text, limits);
    // A guess at the number of records; the table doubles when it is short.
    this.records = table ?? new Int32Array(S.FIELDS * (16 + Math.min(text.length >> 3, 1 << 16)));
  }

  /**
   * The next key of an open mapping is on one line, so whatever is found wrong
   * further on, the line break before it already cannot belong.
   */
  protected override fail(message: string, offset = this.pos, code?: YAMLErrorCode): never {
    if (this.exact && this.place === KEY && (code === undefined || code === "syntax")) {
      const end = this.lineEnd(this.keyFrom);
      if (offset > end) {
        const fits = message.startsWith("expected") || message.startsWith(ONE_LINE);
        // What was found further on does not fit the place, apart from its hint.
        const open = message.includes("opened at");
        const hint = open ? "; is a closing quote or bracket missing?" : "";
        super.fail(fits ? message : ONE_LINE + hint, end);
      }
    }
    super.fail(message, offset, code);
  }

  // ---- records -----------------------------------------------------------

  private reserve(extra: number): void {
    const needed = (this.count + extra) * S.FIELDS;
    if (needed <= this.records.length) return;
    const larger = new Int32Array(Math.max(needed, this.records.length * 2));
    larger.set(this.records);
    this.records = larger;
  }

  private put(
    index: number,
    info: number,
    start: number,
    end: number,
    anchor: number,
    tag: number,
    tagId: number,
    link: number,
  ): void {
    const records = this.records;
    const at = index * S.FIELDS;
    records[at] = info;
    records[at + 1] = start;
    records[at + 2] = end;
    records[at + 3] = anchor;
    records[at + 4] = tag;
    records[at + 5] = tagId;
    records[at + 6] = link;
  }

  private emit(
    info: number,
    start: number,
    end: number,
    anchor = -1,
    tag = -1,
    tagId = -1,
    link = 0,
  ): number {
    if (this.documentPending >= 0) this.startDocument();
    this.reserve(1);
    this.put(this.count, info, start, end, anchor, tag, tagId, link);
    return this.count++;
  }

  /** The implicit document starts when its first node is certain. */
  private startDocument(): void {
    const at = this.documentPending;
    this.documentPending = -1;
    this.emit(S.DOCUMENT_START, at, at);
  }

  private tooDeep(depth: number, offset: number): void {
    if (depth > this.limits.maxDepth) {
      this.fail("collections are nested deeper than maxDepth", offset, "limit");
    }
  }

  private open(
    info: number,
    start: number,
    anchor: number,
    tag: number,
    tagId: number,
    offset: number,
  ): number {
    this.tooDeep(this.depth + 1, offset);
    if (++this.depth > this.peak) this.peak = this.depth;
    return this.emit(info, start, start, anchor, tag, tagId);
  }

  /** Inserts the start of a mapping before its first key, already recorded. */
  private insertMapping(
    at: number,
    style: number,
    start: number,
    anchor: number,
    tag: number,
    tagId: number,
  ): void {
    this.reserve(1);
    const records = this.records;
    records.copyWithin((at + 1) * S.FIELDS, at * S.FIELDS, this.count * S.FIELDS);
    this.count++;
    for (let i = at + 1; i < this.count; i++) {
      const kind = S.kindOf(records[i * S.FIELDS] as number);
      if (kind !== S.SCALAR && kind !== S.ALIAS) {
        const link = i * S.FIELDS + S.LINK;
        records[link] = (records[link] as number) + 1;
      }
    }
    this.put(at, S.MAPPING_START | (style << 4), start, start, anchor, tag, tagId, 0);
    this.depth++;
  }

  private close(start: number, end: number): void {
    const records = this.records;
    const info = records[start * S.FIELDS] as number;
    const kind = S.kindOf(info) === S.SEQUENCE_START ? S.SEQUENCE_END : S.MAPPING_END;
    this.depth--;
    const index = this.emit(kind | (info & 0xf0), end, end, -1, -1, -1, start);
    // `emit` may have grown the table.
    this.records[start * S.FIELDS + S.END] = end;
    this.records[start * S.FIELDS + S.LINK] = index;
  }

  /** An empty plain scalar, carrying the node's properties if it has any. */
  private empty(at: number, anchor: number, tag: number, tagId: number): void {
    if (anchor < 0 && tag < 0 && this.tentative < 0) this.tentative = this.count;
    else if (anchor >= 0 || tag >= 0) this.tentative = -1;
    this.emit(S.SCALAR, at, at, anchor, tag, tagId);
  }

  /** Adds the properties of earlier lines to those of this one. */
  private joinProperties(): void {
    if (this.upperAnchor >= 0) {
      if (this.anchor >= 0) this.fail("a node can have only one anchor", this.anchor);
      this.anchor = this.upperAnchor;
      this.upperAnchor = -1;
    }
    if (this.upperTag >= 0) {
      if (this.tag >= 0) this.fail("a node can have only one tag", this.tag);
      this.tag = this.upperTag;
      this.tagId = this.upperTagId;
      this.upperTag = this.upperTagId = -1;
    }
  }

  // ---- scalars -------------------------------------------------------------

  /**
   * Refuses a scalar of `start..end` whose value exceeds maxScalarBytes,
   * pointing at `at`.
   */
  private measure(start: number, end: number, indent: number, at: number): void {
    const max = this.limits.maxScalarBytes;
    // A value never takes more than three bytes of UTF-8 per unit of source.
    if ((end - start) * 3 <= max) return;
    const text = this.text;
    const style = this.style;
    let value: string;
    if (style === S.LITERAL || style === S.FOLDED) {
      value = blockValue(text, start, end, indent, this.endBreak);
    } else if (style === S.PLAIN) value = flowValue(text, start, end, 0);
    else value = flowValue(text, start + 1, end - 1, style === S.SINGLE_QUOTED ? 0x27 : 0x22);
    if (utf8Length(value) <= max) return;
    if (this.documentPending >= 0 && this.processed) this.startDocument();
    this.fail("the scalar is longer than maxScalarBytes", at, "limit");
  }

  /**
   * A line of white space with a tab inside the indentation may follow a block
   * scalar only when nothing but comments and blank lines is left of the
   * document. The error is at that tab, however far on the next node is.
   */
  private strayTab(line: number, indent: number): void {
    const text = this.text;
    const spaces = this.countSpaces(line);
    const tab = line + spaces;
    if (spaces >= indent || text.charCodeAt(tab) !== TAB) return;
    let i = tab;
    while (isWhite(text.charCodeAt(i))) i++;
    if (!isBreak(text.charCodeAt(i))) return;
    for (;;) {
      while (i < this.length && isBlank(text.charCodeAt(i))) i++;
      if (text.charCodeAt(i) !== 0x23) break;
      i = this.lineEnd(i);
    }
    // A character that is not allowed is reported where it stands, and a byte
    // order mark ends the document.
    if (i >= this.length || i >= this.bad) return;
    if (isBreak(text.charCodeAt(i - 1)) && this.markerAt(i)) return;
    this.fail(TAB_INDENT, tab);
  }

  /** Reads a `|` or `>` scalar under a node indented `n`, and records it. */
  private blockScalar(n: number): void {
    const text = this.text;
    const start = this.pos;
    let explicit = 0;
    let chomping = false;
    let i = start + 1;
    for (;;) {
      const code = text.charCodeAt(i);
      if (code >= 0x31 && code <= 0x39 && explicit === 0) explicit = code - 0x30;
      else if ((code === 0x2b || code === 0x2d) && !chomping) chomping = true;
      else break;
      i++;
    }
    const header = i;
    if (!isBlank(text.charCodeAt(i)))
      this.fail(
        'invalid block scalar header: after "|" or ">" come only a digit and "+" or "-"',
        i,
      );
    while (isWhite(text.charCodeAt(i))) i++;
    if (text.charCodeAt(i) === 0x23 && i > header) {
      const stop = this.lineEnd(i);
      this.printable(stop);
      i = stop;
    }
    if (i < this.length && !isBreak(text.charCodeAt(i))) {
      this.fail("only a comment may follow a block scalar header", i);
    }
    const after = (at: number): number =>
      at >= this.length
        ? this.length
        : at + (text.charCodeAt(at) === CR && text.charCodeAt(at + 1) === LF ? 2 : 1);
    const first = after(i);

    let indent = n + explicit;
    if (explicit === 0) {
      // The first line with content sets the indentation.
      let line = first;
      let widest = 0;
      indent = -1;
      while (line < this.length) {
        const spaces = this.countSpaces(line);
        const code = text.charCodeAt(line + spaces);
        if (code >= 0 && !isBreak(code)) {
          if (spaces > n && !(spaces === 0 && (code === BOM || this.markerAt(line)))) {
            indent = spaces;
          }
          break;
        }
        if (spaces > widest) {
          widest = spaces;
        }
        line = after(line + spaces);
      }
      if (indent < 0) indent = Math.max(widest, n + 1);
      else if (widest > indent) {
        if (this.documentPending >= 0) this.startDocument();
        this.fail("an empty line is indented more than the first content line", line + indent);
      }
    }

    let line = first;
    while (line < this.length) {
      const spaces = this.countSpaces(line);
      const at = line + spaces;
      const code = text.charCodeAt(at);
      if (code >= 0 && !isBreak(code)) {
        if (spaces < indent) break;
        if (spaces === 0 && (code === BOM || this.markerAt(line))) break;
      }
      line = after(this.lineEnd(at));
    }
    const end = line;
    this.strayTab(end, indent);
    // A byte order mark is refused after the scalar it sits in, a control
    // character before.
    const mark = end > this.bad && text.charCodeAt(this.bad) === BOM ? this.bad : NONE;
    if (mark === NONE) this.printable(end);
    this.style = text.charCodeAt(start) === 0x7c ? S.LITERAL : S.FOLDED;
    this.measure(start, end, indent, first);
    this.tentative = -1;
    this.emit(
      S.SCALAR | (this.style << 4) | S.PROCESSED,
      start,
      end,
      this.anchor,
      this.tag,
      this.tagId,
      indent,
    );
    if (mark !== NONE) this.fail(notAllowed(text, mark), mark);
    this.last = end;
    // Continue from the start of the line that ended it.
    this.pos = this.lineStart = end;
    this.indent = this.countSpaces(end);
    this.tab = false;
    this.atLine = true;
    if (end >= this.length) this.pos = this.length;
  }

  /** Records the flow scalar at `start..end` with the given properties. */
  private scalar(start: number, end: number, anchor: number, tag: number, tagId: number): void {
    this.measure(start, end, 0, this.nodeStart(start, anchor, tag));
    this.tentative = -1;
    this.emit(S.SCALAR | (this.style << 4) | this.processed, start, end, anchor, tag, tagId);
  }

  // ---- flow collections ------------------------------------------------------

  /** A `:` here separates a key from its value inside a flow collection. */
  private flowColon(json: boolean): boolean {
    if (this.text.charCodeAt(this.pos) !== 0x3a) return false;
    const next = this.text.charCodeAt(this.pos + 1);
    return json || isBlank(next) || (classOf(next) & FLOW) !== 0;
  }

  private openFlow(anchor: number, tag: number, tagId: number): FlowFrame {
    const start = this.pos;
    const mapping = this.text.charCodeAt(start) === 0x7b;
    const info = (mapping ? S.MAPPING_START : S.SEQUENCE_START) | (S.FLOW_STYLE << 4);
    this.tentative = -1;
    const record = this.open(info, start, anchor, tag, tagId, this.nodeStart(start, anchor, tag));
    this.pos = this.last = start + 1;
    return {
      mapping,
      record,
      state: EXPECT_ENTRY,
      pair: false,
      explicit: false,
      json: false,
      keyRecord: 0,
      keyStart: 0,
      keyLine: 0,
      peak: 0,
    };
  }

  /** Where the bracket of `frame` stands. */
  private bracket(frame: FlowFrame): number {
    return this.records[frame.record * S.FIELDS + S.START] as number;
  }

  /** Separation inside a flow collection, whose lines must be indented. */
  private flowSeparate(minIndent: number, frame: FlowFrame): void {
    if (this.separate() && this.pos < this.length) {
      this.continuation(minIndent, this.bracket(frame));
    }
  }

  /**
   * What is wrong with a character that no node starts with; `wanted` says that
   * a flow collection needs a value here.
   */
  private cannotStart(wanted: boolean): never {
    const code = this.text.codePointAt(this.pos) as number;
    if (code === BOM || this.pos === this.bad) this.fail(notAllowed(this.text, this.pos));
    // `-`, `?` and `:` can begin a plain scalar, so it is what follows one that
    // cannot belong.
    const begins = code === 0x2d || code === 0x3f || code === 0x3a;
    const at = begins && this.exact ? this.pos + 1 : this.pos;
    if (at === this.bad) this.fail(notAllowed(this.text, at), at);
    const character = String.fromCodePoint(code);
    const reserved = character === "@" || character === "`" ? "is reserved and " : "";
    const what = `"${shortened(character)}" ${reserved}cannot start a value`;
    const advice = "put the value in quotes";
    this.fail(wanted ? `expected a value: ${what}; ${advice}` : `${what}; ${advice}`, at);
  }

  /** Reads one node inside a flow collection; a collection is left open. */
  private flowNode(stack: FlowFrame[], frame: FlowFrame, minIndent: number): void {
    const text = this.text;
    let anchor = -1;
    let tag = -1;
    let tagId = -1;
    let code = text.charCodeAt(this.pos);
    while (code === 0x26 || code === 0x21) {
      this.anchor = anchor;
      this.tag = tag;
      this.tagId = tagId;
      this.property(true);
      anchor = this.anchor;
      tag = this.tag;
      tagId = this.tagId;
      this.flowSeparate(minIndent, frame);
      code = text.charCodeAt(this.pos);
    }
    const start = this.pos;
    this.anchor = anchor;
    this.tag = tag;
    frame.json = false;
    if (code === 0x5b || code === 0x7b) {
      frame.json = true;
      stack.push(this.openFlow(anchor, tag, tagId));
    } else if (code === 0x22 || code === 0x27) {
      frame.json = true;
      const end = this.quoted(minIndent);
      this.scalar(start, end, anchor, tag, tagId);
    } else if (code === 0x2a) {
      if (anchor >= 0 || tag >= 0) this.fail("an alias cannot have an anchor or tag");
      this.readAnchor();
      this.tentative = -1;
      this.emit(S.ALIAS, start, this.pos);
      this.last = this.pos;
    } else if (code >= 0 && this.plainStart(code, true)) {
      const end = this.plain(minIndent, true);
      // A value that turns out to be followed by `:` is never complete.
      const key = !frame.mapping && !frame.explicit;
      if (this.processed && (key || frame.state === AFTER_VALUE)) {
        this.flowSeparate(minIndent, frame);
        if (text.charCodeAt(this.pos) === 0x3a) {
          if (!this.exact) this.fail(ONE_LINE, start);
          this.fail(key ? ONE_LINE : 'a ":" cannot follow this value; is a "," missing?');
        }
      }
      this.scalar(start, end, anchor, tag, tagId);
    } else if (
      (anchor >= 0 || tag >= 0) &&
      (code === 0x2c || code === 0x5d || code === 0x7d || code === 0x3a)
    ) {
      this.tentative = -1;
      this.emit(S.SCALAR, this.last, this.last, anchor, tag, tagId);
    } else if (code === 0x3f) {
      // Before `,[]{}` it starts no plain scalar either [126]: a `?` can go
      // on, so what follows is what cannot belong.
      const at = this.pos + 1;
      let wrong = "white space must follow this ?";
      if (at === this.bad) wrong = notAllowed(text, at);
      else if (isBlank(text.charCodeAt(at))) wrong = 'a "?" cannot stand here';
      this.fail(wrong, at);
    } else {
      // Past the end there is no character, and `code` is NaN.
      if (this.pos >= this.length) this.unclosed(this.bracket(frame));
      this.cannotStart(true);
    }
  }

  /** Reads the flow collection at `pos`, whose lines are indented `minIndent`. */
  private flow(minIndent: number, anchor: number, tag: number, tagId: number): void {
    const text = this.text;
    const stack: FlowFrame[] = [this.openFlow(anchor, tag, tagId)];
    for (;;) {
      const frame = stack[stack.length - 1] as FlowFrame;
      const crossed = this.separate();
      // A pair ends with its value, whatever is wrong with what follows.
      if (frame.state === AFTER_VALUE && frame.pair) {
        frame.pair = false;
        this.close(frame.keyRecord, this.last);
      }
      if (crossed && this.pos < this.length) this.continuation(minIndent, this.bracket(frame));
      if (this.pos >= this.length) this.unclosed(this.bracket(frame));
      const code = text.charCodeAt(this.pos);
      const closer = frame.mapping ? 0x7d : 0x5d;

      if (frame.state === EXPECT_ENTRY) {
        if (code !== closer) {
          if (code === 0x2c) this.fail("a flow collection entry cannot be empty");
          this.flowEntry(stack, frame, minIndent);
          continue;
        }
      } else if (frame.state === AFTER_KEY) {
        this.flowAfterKey(stack, frame, minIndent);
        continue;
      } else {
        if (code === 0x2c) {
          this.pos = this.last = this.pos + 1;
          frame.state = EXPECT_ENTRY;
          continue;
        }
        if (code !== closer) this.fail(this.wantsComma(frame));
      }
      this.pos = this.last = this.pos + 1;
      this.close(frame.record, this.pos);
      stack.pop();
      if (stack.length === 0) return;
    }
  }

  private wantsComma(frame: FlowFrame): string {
    const closer = frame.mapping ? "}" : "]";
    const inside = this.openedAt(this.bracket(frame));
    return `expected "," or "${closer}" (${inside} is still open)`;
  }

  private flowEntry(stack: FlowFrame[], frame: FlowFrame, minIndent: number): void {
    const text = this.text;
    let code = text.charCodeAt(this.pos);
    frame.explicit = false;
    frame.state = AFTER_KEY;
    frame.json = false;
    const next = text.charCodeAt(this.pos + 1);
    // Only white space or a break makes `?` an indicator here [142, 150].
    if (code === 0x3f && isBlank(next)) {
      frame.explicit = true;
      if (!frame.mapping) {
        frame.keyRecord = this.count;
        this.tentative = -1;
        this.open(S.MAPPING_START | (S.PAIR << 4), this.pos, -1, -1, -1, this.pos);
        frame.pair = true;
      }
      this.pos = this.last = this.pos + 1;
      this.flowSeparate(minIndent, frame);
      code = text.charCodeAt(this.pos);
      if (code === 0x2c || code === (frame.mapping ? 0x7d : 0x5d) || this.flowColon(false)) {
        this.emit(S.SCALAR, this.last, this.last);
        return;
      }
    } else {
      frame.keyRecord = this.count;
      frame.keyStart = this.pos;
      frame.keyLine = this.lineStart;
      frame.peak = this.peak;
      this.peak = this.depth;
      if (this.flowColon(false)) {
        // The pair this key belongs to may yet be refused.
        if (!frame.mapping) this.tentative = this.count;
        this.emit(S.SCALAR, this.pos, this.pos);
        return;
      }
    }
    this.flowNode(stack, frame, minIndent);
  }

  private flowAfterKey(stack: FlowFrame[], frame: FlowFrame, minIndent: number): void {
    const text = this.text;
    frame.state = AFTER_VALUE;
    const peak = this.peak;
    if (!frame.explicit) this.peak = Math.max(peak, frame.peak);
    if (this.flowColon(frame.json)) {
      const colon = this.pos;
      if (!frame.mapping && !frame.pair) {
        // An implicit key in a sequence is bounded like a block one.
        if (this.lineStart !== frame.keyLine || this.tooLong(frame.keyStart, colon)) {
          this.fail(ONE_LINE, this.lineStart !== frame.keyLine ? colon : colon + 1);
        }
        this.tooDeep(peak + 1, colon);
        this.insertMapping(frame.keyRecord, S.PAIR, frame.keyStart, -1, -1, -1);
        this.tentative = -1;
        this.peak = Math.max(this.peak, peak + 1);
        frame.pair = true;
      }
      this.pos = this.last = colon + 1;
      // Without a space, only a JSON-like key can be followed by a value.
      const separated = frame.json || isBlank(text.charCodeAt(this.pos));
      this.flowSeparate(minIndent, frame);
      const code = text.charCodeAt(this.pos);
      if (closesEntry(code)) {
        this.emit(S.SCALAR, colon + 1, colon + 1);
      } else if (!separated) {
        this.fail("white space must follow this :");
      } else {
        const depth = stack.length;
        this.flowNode(stack, frame, minIndent);
        if (stack.length === depth) this.last = this.pos;
      }
    } else {
      if (!closesEntry(text.charCodeAt(this.pos))) {
        // Only an alias leaves a `:` that white space has to follow.
        const colon = text.charCodeAt(this.pos) === 0x3a;
        if (this.exact && colon && this.records[(this.count - 1) * S.FIELDS] === S.ALIAS) {
          const same = frame.mapping || this.lineStart === frame.keyLine;
          if (same) this.fail('expected white space after ":"', this.pos + 1);
        }
        this.fail(this.wantsComma(frame));
      }
      if (frame.mapping || frame.pair) this.emit(S.SCALAR, this.last, this.last);
    }
  }

  // ---- block structure -------------------------------------------------------

  /** Why no block collection may begin where one does. */
  private noCollection(sequence: boolean, fresh: boolean, tabbed: boolean): string {
    const what = sequence ? "sequence" : "mapping";
    const own = fresh || this.place !== VALUE;
    if (tabbed && own) return TAB_INDENT;
    if (this.place === MARKER && !fresh) return `a ${what} cannot start on the --- line`;
    if (this.place === VALUE && !fresh) {
      const hint = sequence ? "" : '; a value that holds ": " needs quotes';
      return `a ${what} cannot start on the same line as its key${hint}`;
    }
    if (this.anchor >= 0 || this.tag >= 0) {
      return `a ${what} cannot start after an anchor or tag on the same line`;
    }
    return `a ${what} cannot start here`;
  }

  private push(kind: number, indent: number, record: number): void {
    this.kinds.push(kind);
    this.indents.push(indent);
    this.opened.push(record);
  }

  /** Closes the innermost block collection. */
  private pop(): void {
    if (this.kinds.pop() === AWAITING_VALUE) this.empty(this.last, -1, -1, -1);
    this.indents.pop();
    this.close(this.opened.pop() as number, this.last);
  }

  /**
   * Where a line that had to be `---` or `...` stops being one, for the `-` or
   * `.` at `at`; `at` itself for anything else.
   */
  private pastMarker(at: number): number {
    const code = this.text.charCodeAt(at);
    if (!this.exact || at !== this.lineStart || (code !== 0x2d && code !== 0x2e)) return at;
    let end = at + 1;
    while (end < at + 3 && this.text.charCodeAt(end) === code) end++;
    return end;
  }

  private blankAfter(at: number): boolean {
    return isBlank(this.text.charCodeAt(at + 1));
  }

  /**
   * Reads the block node that `n` and `place` describe. Returns true when it
   * opened a collection whose first child is to be read next.
   */
  private blockNode(): boolean {
    const text = this.text;
    const n = this.n;
    const place = this.place;
    const before = this.pos;
    this.anchor = this.tag = this.tagId = -1;
    this.upperAnchor = this.upperTag = this.upperTagId = -1;

    let fresh = this.atLine;
    this.atLine = false;
    if (!fresh) {
      this.tab = false;
      fresh = this.separate();
    } else if (place === ROOT) {
      fresh = true;
    }

    // The offset where the node's line content starts, properties included.
    let start = this.pos;
    let tabbed = this.tab;
    let code: number;
    for (;;) {
      code = text.charCodeAt(this.pos);
      if (this.atBoundary()) {
        if (place === KEY) this.fail("expected : after a key");
        return this.absent(place === ROOT ? before : this.last);
      }
      if (fresh && this.indent <= n) {
        // A sequence may sit at the indentation of the mapping it is a value of.
        const sequence =
          this.indent === n &&
          code === 0x2d &&
          this.blankAfter(this.pos) &&
          (place === VALUE || place === KEY_AFTER_QUESTION || place === VALUE_AFTER_QUESTION) &&
          !this.tab;
        if (!sequence && place !== KEY) return this.absent(this.last);
      }
      if (code !== 0x26 && code !== 0x21) break;
      if (this.anchor < 0 && this.tag < 0) {
        start = this.pos;
        tabbed = this.tab;
      }
      this.property(false);
      if (this.separate()) {
        if (place === KEY) {
          let at = this.last;
          while (isWhite(text.charCodeAt(at))) at++;
          this.fail("expected : after a key", at);
        }
        fresh = true;
        // Properties on a line of their own show that there is a node.
        if (this.documentPending >= 0) this.startDocument();
        if (this.upperAnchor >= 0 && this.anchor >= 0) {
          this.fail("a node can have only one anchor", this.anchor);
        }
        if (this.upperTag >= 0 && this.tag >= 0) {
          this.fail("a node can have only one tag", this.tag);
        }
        if (this.anchor >= 0) this.upperAnchor = this.anchor;
        if (this.tag >= 0) {
          this.upperTag = this.tag;
          this.upperTagId = this.tagId;
        }
        this.anchor = this.tag = this.tagId = -1;
        start = this.pos;
        tabbed = this.tab;
      }
    }
    const properties = this.anchor >= 0 || this.tag >= 0;
    if (!properties) {
      start = this.pos;
      tabbed = this.tab;
    }
    // Whether a block collection may begin here.
    const compact =
      place === ENTRY || place === KEY_AFTER_QUESTION || place === VALUE_AFTER_QUESTION;
    const collection = (fresh || compact) && !tabbed;
    const column = start - this.lineStart;

    if ((code === 0x2d || code === 0x3f || code === 0x3a) && this.blankAfter(this.pos)) {
      const at = this.pos;
      if (code === 0x3a) {
        if (place === KEY) {
          this.tentative = -1;
          this.empty(at, this.anchor, this.tag, this.tagId);
          this.tentative = -1;
        } else {
          // `:x` would be a plain scalar, so what follows cannot belong.
          if (!collection)
            this.fail(this.noCollection(false, fresh, tabbed), this.exact ? at + 1 : start);
          this.tentative = -1;
          const record = this.open(
            S.MAPPING_START,
            start,
            this.upperAnchor,
            this.upperTag,
            this.upperTagId,
            at,
          );
          this.push(MAPPING, column, record);
          this.empty(start, this.anchor, this.tag, this.tagId);
          this.tentative = -1;
          this.n = column;
        }
        this.place = VALUE;
      } else {
        if (!collection || properties || place === KEY) {
          this.fail(this.noCollection(code === 0x2d, fresh, tabbed), this.exact ? at + 1 : start);
        }
        this.tentative = -1;
        const sequence = code === 0x2d;
        const record = this.open(
          sequence ? S.SEQUENCE_START : S.MAPPING_START,
          at,
          this.upperAnchor,
          this.upperTag,
          this.upperTagId,
          at,
        );
        this.push(sequence ? SEQUENCE : AWAITING_VALUE, column, record);
        this.n = column;
        this.place = sequence ? ENTRY : KEY_AFTER_QUESTION;
      }
      this.pos = this.last = at + 1;
      return true;
    }

    if (code === 0x7c || code === 0x3e) {
      if (place === KEY) this.fail("a block scalar cannot be a key");
      this.joinProperties();
      this.blockScalar(n);
      return false;
    }

    const line = this.lineStart;
    const contentStart = this.pos;
    const record = this.count + (this.documentPending >= 0 ? 1 : 0);
    const minIndent = n + 1;
    const flow = code === 0x5b || code === 0x7b;
    let end = 0;
    let alias = false;
    // What a flow node that turns out to be no key leaves undecided.
    let held = -1;
    if (flow) {
      const anchor = this.anchor;
      const tag = this.tag;
      const tagId = this.tagId;
      const peak = this.peak;
      held = this.tentative;
      this.peak = this.depth;
      this.flow(minIndent, anchor, tag, tagId);
      // Flow nodes use the same fields for their own properties.
      this.anchor = anchor;
      this.tag = tag;
      this.tagId = tagId;
      end = this.pos;
      this.tentative = -1;
      const inside = this.peak;
      this.peak = Math.max(peak, inside);
      if (place !== KEY && this.keyFollows()) this.tooDeep(inside + 1, start);
    } else if (code === 0x22 || code === 0x27) {
      end = this.quoted(minIndent);
    } else if (code === 0x2a) {
      if (properties) this.fail("an alias cannot have an anchor or tag");
      this.readAnchor();
      end = this.last = this.pos;
      alias = true;
    } else if (this.plainStart(code, false)) {
      end = this.plain(minIndent, false);
    } else {
      this.cannotStart(false);
    }

    if (this.keyFollows()) {
      const colon = this.pos;
      // The key shows that the document has a node, refused or not.
      if (this.documentPending >= 0) this.startDocument();
      // Each form of key is refused at its own place, which also settles
      // whether a scalar is recorded before the refusal.
      if (this.lineStart !== line) {
        // The node is a valid value up to here: the `:` is what cannot follow
        // it, or what follows a `:` that plain text would have taken.
        if (flow) {
          this.count--;
          this.fail(ONE_LINE, this.exact ? colon : end - 1);
        }
        if (this.style !== S.PLAIN) this.fail(ONE_LINE, this.exact ? colon : start);
        const next = place === KEY && !this.exact;
        this.fail(KEY_LINES, next ? this.lineAfter(start) : colon + 1);
      }
      const quoted = !flow && !alias && this.style !== S.PLAIN;
      if (this.tooLong(start, colon)) {
        if (quoted) this.scalar(contentStart, end, this.anchor, this.tag, this.tagId);
        this.fail("an implicit key is at most 1024 characters", colon + 1);
      }
      if (place !== KEY) {
        if (!collection) {
          const inline = place === VALUE && !fresh && !alias;
          if (quoted) this.scalar(contentStart, end, this.anchor, this.tag, this.tagId);
          let at = flow || quoted || alias ? colon : colon + 1;
          if (!this.exact) at = flow || quoted ? colon : inline ? colon + 1 : start;
          this.fail(this.noCollection(false, fresh, tabbed), at);
        }
        if (!flow) this.tooDeep(this.depth + 1, start);
        this.tentative = -1;
        let mapping: number;
        if (flow) {
          this.insertMapping(
            record,
            S.BLOCK,
            start,
            this.upperAnchor,
            this.upperTag,
            this.upperTagId,
          );
          mapping = record;
        } else {
          mapping = this.open(
            S.MAPPING_START,
            start,
            this.upperAnchor,
            this.upperTag,
            this.upperTagId,
            start,
          );
        }
        this.push(MAPPING, column, mapping);
        this.n = column;
      }
      this.tentative = -1;
      if (alias) this.emit(S.ALIAS, contentStart, end);
      else if (!flow) this.scalar(contentStart, end, this.anchor, this.tag, this.tagId);
      this.pos = this.last = colon + 1;
      this.place = VALUE;
      return true;
    }

    this.openKey = collection && this.lineStart === line ? this.pos : -1;
    if (place === KEY) {
      let at = this.pos;
      if (flow && this.lineStart === line) {
        at = start;
        this.count = record;
        this.tentative = held;
      } else if (flow) {
        // Lines may still follow before it is certain that no `:` does.
        this.separate();
        at = this.pos;
      } else if (!flow && this.style === S.PLAIN && this.lineStart !== line) {
        at = this.plainLine(contentStart, false);
      }
      // White space may still come before the `:`.
      while (this.exact && isWhite(text.charCodeAt(at))) at++;
      this.fail("expected : after a key", at);
    }
    if (flow) {
      // Properties of the lines above belong to the collection too.
      this.joinProperties();
      const at = record * S.FIELDS;
      this.records[at + S.ANCHOR] = this.anchor;
      this.records[at + S.TAG] = this.tag;
      this.records[at + S.TAG_ID] = this.tagId;
    } else if (alias) {
      if (this.upperAnchor >= 0 || this.upperTag >= 0) {
        this.fail("an alias cannot have an anchor or tag", contentStart);
      }
      this.tentative = -1;
      this.emit(S.ALIAS, contentStart, end);
    } else {
      this.joinProperties();
      this.scalar(contentStart, end, this.anchor, this.tag, this.tagId);
    }
    return false;
  }

  /** Skips to a `:` that would make the flow node just read a key. */
  private keyFollows(): boolean {
    const text = this.text;
    let i = this.pos;
    let code = text.charCodeAt(i);
    while (code === SPACE || code === TAB) code = text.charCodeAt(++i);
    if (code !== 0x3a || !isBlank(text.charCodeAt(i + 1))) return false;
    this.pos = i;
    return true;
  }

  /** The node is empty: there is nothing for it before what comes next. */
  private absent(at: number): false {
    if (this.upperAnchor >= 0 || this.upperTag >= 0) this.joinProperties();
    this.empty(at, this.anchor, this.tag, this.tagId);
    this.atLine = true;
    return false;
  }

  /**
   * Finds what follows a node and which collections that closes.
   * Returns false at the end of the document.
   */
  private afterNode(): boolean {
    const text = this.text;
    let fresh = this.atLine;
    this.atLine = false;
    if (this.separate()) fresh = true;
    if (!fresh && this.pos < this.length) {
      // A character that is not printable ends a plain scalar where it stands.
      this.fail(
        this.pos === this.bad ? notAllowed(text, this.pos) : "unexpected content after a value",
      );
    }
    const kinds = this.kinds;
    const indents = this.indents;
    if (this.atBoundary()) {
      while (kinds.length > 0) this.pop();
      return false;
    }
    const indent = this.indent;
    while (kinds.length > 0 && (indents[indents.length - 1] as number) > indent) {
      // A dedent is certain, and so is what it closes.
      this.tentative = -1;
      this.pop();
      this.tentative = -1;
    }
    if (kinds.length === 0) {
      this.fail(
        "unexpected content after the document's top-level value",
        this.pastMarker(this.pos),
      );
    }
    const top = kinds.length - 1;
    if ((indents[top] as number) < indent || this.tab) {
      this.fail(
        this.tab ? TAB_INDENT : 'wrong indentation: this line lines up with no key or "-" above it',
      );
    }

    const at = this.pos;
    const code = text.charCodeAt(at);
    const blank = this.blankAfter(at);
    this.n = indent;
    if (kinds[top] === SEQUENCE) {
      if (code === 0x2d && blank) {
        this.tentative = -1;
        this.pos = this.last = at + 1;
        this.place = ENTRY;
        return true;
      }
      // A sequence at its mapping's indentation ends at the next key.
      if (top === 0 || indents[top - 1] !== indent) {
        // A `-` could still begin the next item, or a marker.
        const past = top === 0 ? this.pastMarker(at) : at;
        const dash = this.exact && past === at && code === 0x2d ? at + 1 : past;
        this.fail('expected "-" to start the next item of the sequence', dash);
      }
      if (this.tentative < 0) this.tentative = this.count;
      this.pop();
    }
    const last = kinds.length - 1;
    if (kinds[last] === AWAITING_VALUE) {
      kinds[last] = MAPPING;
      if (code === 0x3a && blank) {
        this.tentative = -1;
        this.pos = this.last = at + 1;
        this.place = VALUE_AFTER_QUESTION;
        return true;
      }
      this.empty(this.last, -1, -1, -1);
    }
    if (code === 0x3f && blank) {
      this.tentative = -1;
      kinds[last] = AWAITING_VALUE;
      this.pos = this.last = at + 1;
      this.place = KEY_AFTER_QUESTION;
    } else {
      if (code === 0x2d && blank) this.fail("expected a mapping key", at + 1);
      this.place = KEY;
      this.keyFrom = at;
      this.atLine = true;
    }
    return true;
  }

  stream(): void {
    const text = this.text;
    // Directives and bare documents may follow the start and `...` only.
    let ended = true;
    let directives = false;
    const seen = { yaml: false, handles: new Set<string>() };
    this.indent = this.countSpaces(0);
    for (;;) {
      this.separate();
      if (this.pos === this.lineStart && text.charCodeAt(this.pos) === BOM) {
        // A mark opens a document, and directives are already inside one.
        if (directives) this.fail("directives must be followed by ---");
        if (this.bad === this.pos) this.findRestricted(this.pos + 1);
        this.pos++;
        this.lineStart = this.pos;
        this.indent = this.countSpaces(this.pos);
        continue;
      }
      const at = this.pos;
      if (at >= this.length) {
        if (directives) this.fail("directives must be followed by ---");
        return;
      }
      const column0 = at === this.lineStart;
      const marker = column0 && this.markerAt(at);
      const explicit = marker && text.charCodeAt(at) === 0x2d;
      if (column0 && ended && text.charCodeAt(at) === 0x25) {
        this.directive(seen);
        directives = true;
        continue;
      }
      if (marker && !explicit) {
        if (directives) this.fail("directives must be followed by ---");
        this.documentEnd();
        ended = true;
        continue;
      }
      if (!explicit) {
        if (directives) this.fail("directives must be followed by ---", this.pastMarker(at));
        if (!ended) this.fail("a new document needs --- here", this.pastMarker(at));
      }
      if (this.documents++ >= this.limits.maxDocuments) {
        this.fail("the stream has more documents than maxDocuments", at, "limit");
      }
      let start: number;
      if (explicit) {
        start = this.emit(S.DOCUMENT_START | S.MARKED, at, at + 3);
        this.pos = this.last = at + 3;
        this.place = MARKER;
        this.atLine = false;
      } else {
        start = this.count;
        this.documentPending = at;
        this.last = at;
        this.place = ROOT;
        this.atLine = true;
      }
      this.n = -1;
      // Each node either opens a collection or leads to what follows it.
      while (this.blockNode() || this.afterNode());
      this.tentative = -1;
      const stop = this.pos;
      ended = stop < this.length && this.markerAt(stop) && text.charCodeAt(stop) === 0x2e;
      const last = ended
        ? this.emit(S.DOCUMENT_END | S.MARKED, stop, stop + 3, -1, -1, -1, start)
        : this.emit(S.DOCUMENT_END, stop, stop, -1, -1, -1, start);
      this.records[start * S.FIELDS + S.LINK] = last;
      if (ended) this.documentEnd();
      directives = false;
      seen.yaml = false;
      seen.handles.clear();
      this.resetTags();
    }
  }

  /** Drops the records that the failing token had implied. */
  rollback(): void {
    if (this.tentative >= 0) this.count = this.tentative;
  }
}

/**
 * For byte input, offsets count the decoded text without its byte order mark,
 * as `TextDecoder` gives it: one mark is left out, and any further one counts.
 */
export function withoutMark(error: YAMLError, bytes: Uint8Array): YAMLError {
  const { code, line, column, offset } = error;
  if (!offset || line === undefined || column === undefined || !startsWithMark(bytes)) {
    return error;
  }
  return yamlError(code, reasonOf(error), { line, column, offset: offset - 1 });
}

/**
 * Parses `input`. An error does not throw: it is part of the result. `table` is
 * a record table to fill, for a caller that is done with an earlier result;
 * `deficient` as in `Scanner`, `endBreak` as in `blockValue`.
 */
export function parseSyntax(
  input: Input,
  limits: ResolvedLimits,
  table?: Int32Array,
  deficient?: number[],
  endBreak = false,
): S.Syntax {
  let parser: Parser | undefined;
  let text = "";
  try {
    text = decode(input, limits.maxInputBytes);
    parser = new Parser(text, limits, table);
    parser.deficient = deficient;
    parser.endBreak = endBreak;
    // Only the drop-in modules read the end of input as a line break.
    parser.exact = !endBreak;
    parser.stream();
    const { records, count, tags, expanded } = parser;
    return { text, records, count, tags, expanded, endBreak };
  } catch (error) {
    if (!(error instanceof YAMLError)) throw error;
    parser?.rollback();
    return {
      text,
      records: parser?.records ?? new Int32Array(0),
      count: parser?.count ?? 0,
      tags: parser?.tags ?? [],
      expanded: parser?.expanded ?? 0,
      endBreak,
      error: typeof input === "string" ? error : withoutMark(error, input),
    };
  }
}
