// Edits to the tree: replace a node, add an entry, remove one. An edit changes
// the text of one place and nothing else, and the new text copies the document:
// its line break, indentation, quoting and the way sibling collections are laid
// out.
//
// The work is done on a window: the text of the line before the place, the gap
// before it, the node (or a stand-in for a collection, whose inside no edit of
// it reads) and the gap after it. That keeps the cost of an edit to what is
// around it, however large the document is.
import { type YAMLErrorCode, yamlError } from "../errors.ts";
import type { ResolvedLimits } from "../limits.ts";
import { leadOf, type Source, tailOf } from "./carry.ts";
import { BOM } from "./chars.ts";
import { resolvePlain } from "./core-schema.ts";
import { shortened } from "./errors.ts";
import {
  blankLines,
  blanksStart,
  commentAfter,
  commentLine,
  contentIndent,
  deeperComments,
  entryStart,
  findBreak,
  followingBreaks,
  hasBreak,
  headerComment,
  isBlankRange,
  isBreakAt,
  keyEntryStart,
  lastDash,
  leadingComments,
  lineComment,
  lineEnd,
  lineStart,
  nextLine,
  onlyBlanksBefore,
  prevLine,
  skipSeparation,
} from "./lines.ts";
import { parseSyntax } from "./parser.ts";
import {
  BINARY,
  collectionItem,
  type Item,
  MAPPING_ITEM,
  SCALAR_ITEM,
  SEQUENCE_ITEM,
} from "./prepare.ts";
import { keyText } from "./read.ts";
import { tagText } from "./scalar-writer.ts";
import * as S from "./syntax.ts";
import {
  ALIAS,
  after,
  anchorOfNode,
  columnAt,
  field,
  gapAt,
  insertKids,
  isBlockScalar,
  isFlow,
  isPair,
  keeps,
  kidOf,
  lastBreak,
  MAPPING,
  type Node,
  nodeAt,
  peek,
  propsOf,
  removeKids,
  SCALAR,
  SEQUENCE,
  STREAM,
  scalarStyle,
  setGapAt,
  setKid,
  sizeOf,
  streamNode,
  tagOfNode,
  textOf,
} from "./tree.ts";
import {
  atEndOfInput,
  openScalar,
  staysOpen,
  strippedHeader,
  unterminated,
} from "./unterminated.ts";
import {
  gapOf,
  lineBefore,
  type Ref,
  refsAfter,
  refsBefore,
  setGap,
  spreadAfter,
  spreadBefore,
  standIn,
  type Window,
} from "./window.ts";
import {
  blockScalar,
  blockText,
  canBePlain,
  carriedFlow,
  flowText,
  type Hint,
  inlineScalar,
  isMisread,
  type Layout,
  tagPrefix,
} from "./write.ts";
export function refuse(code: YAMLErrorCode, message: string): never {
  throw yamlError(code, message);
}

const CORE = "tag:yaml.org,2002:";

/**
 * One step of the way down to a node: a collection and the index of a child.
 * A chain of steps starts at the stream, whose children are the documents.
 */
export interface Step {
  readonly holder: Node;
  readonly i: number;
}

export type Chain = readonly Step[];

export function targetOf(chain: Chain): Node {
  const step = chain[chain.length - 1] as Step;
  return kidOf(step.holder, step.i);
}

export function down(chain: Chain, node: Node, i: number): Step[] {
  return [...chain, { holder: node, i }];
}

// ---- the editor ---------------------------------------------------------------

export class Editor {
  readonly syn: S.Syntax;
  readonly stream: Node;
  readonly limits: ResolvedLimits;
  private readonly lineBreak: string;
  /** The document being edited, whose directives its tags may use. */
  private document = 0;
  private aliased: Set<string> | undefined;
  private readonly steps = new Map<Node, number>();
  /** Bytes of new text written so far, which stops a runaway edit early. */
  private written = 0;

  /** Whether new strings are quoted for readers of YAML 1.1 too. */
  private readonly yaml11: boolean;

  /** The block scalar that had no line break to end it, if the text had one. */
  private open: Node | undefined;

  constructor(syn: S.Syntax, limits: ResolvedLimits, yaml11 = false) {
    this.yaml11 = yaml11;
    this.syn = syn;
    this.stream = streamNode(syn);
    this.limits = limits;
    this.lineBreak = findBreak(syn.text, 0) ?? "\n";
    if (unterminated(syn.text)) this.open = openScalar(this.stream);
  }

  text(): string {
    const text = textOf(this.stream);
    if (this.open === undefined && !unterminated(text)) return text;
    return atEndOfInput(this.stream, this.open, text, this.breakNear(text, text.length));
  }

  private charge(length: number): void {
    this.written += length;
    if (this.written > this.limits.maxInputBytes) {
      refuse("limit", "the edited document would be larger than maxInputBytes");
    }
  }

  private breakNear(text: string, near: number): string {
    return findBreak(text, near) ?? findBreak(text, 0) ?? this.lineBreak;
  }

  private window(chain: Chain): Window {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    this.document = (chain[0] as Step).i;
    const { refs: before, level } = refsBefore(chain);
    const behind = refsAfter(chain);
    // Nothing done inside a flow collection looks at columns, and its line may
    // be the whole document; the marker stands for what is not read.
    const line = parent.kind !== STREAM && isFlow(parent) ? "\x02" : lineBefore(chain, level);
    const gap = before.map(gapOf).join("");
    const { text, st, en } = standIn(node);
    const ps = line.length + gap.length;
    return {
      text: line + gap + text + behind.map(gapOf).join(""),
      head: line.length,
      ps,
      st: ps + st,
      en: ps + en,
      ext: ps + text.length,
      before,
      behind,
    };
  }

  /**
   * The node `chain` leads to, to be copied or moved: its text parsed by
   * itself, and the comments around it that are its own.
   */
  excerpt(chain: Chain): Source {
    const win = this.window(chain);
    const node = targetOf(chain);
    const { text, st, en, ps } = win;
    // The column of the block collection that holds it.
    let holder = -1;
    for (let level = chain.length - 1; level >= 1; level--) {
      const outer = (chain[level] as Step).holder;
      if (!isFlow(outer)) {
        holder = this.column(outer);
        break;
      }
    }
    const block = (node.kind === MAPPING || node.kind === SEQUENCE) && !isFlow(node);
    const pad = block ? " ".repeat(columnAt(text, ps)) : "";
    let body = textOf(node);
    // As it stands, a last block scalar has the break that follows it.
    if (unterminated(body) && /^[^\r\n]*[\r\n]/.test(text.slice(en)))
      body += this.breakNear(text, en);
    // The break is added above only where the text has one.
    const { root } = this.parse("", pad + body, "", 1, true);
    return {
      syn: root.syn,
      rec: 1,
      holder,
      lead: block ? leadOf(text, st) : [],
      tail: block ? tailOf(text, en, holder) : "",
    };
  }

  /**
   * The node that `text` is when it follows `wrap` and is followed by `rest`,
   * with where its text starts and ends, counted from the start of `text`.
   */
  private parse(wrap: string, text: string, rest: string, rec: number, atEnd = false): Parsed {
    let head = wrap;
    if (text.includes("!")) {
      const above = gapAt(this.stream, this.document);
      const directives = above.match(/^%[^\r\n]*/gm);
      if (directives !== null) head = `${directives.join("\n")}\n---\n${wrap}`;
    }
    let source = head + text + rest;
    // A block scalar ends the text it is read from here, not the document, so it
    // gets the break its value was written to have.
    if (rec !== 2 && !atEnd && unterminated(source))
      source += this.breakNear(source, source.length);
    const syn = parseSyntax(source, { ...this.limits, maxInputBytes: Number.POSITIVE_INFINITY });
    if (syn.error) {
      if (syn.error.code === "limit") throw syn.error;
      refuse("patch-invalid", "the edit would not read back as written");
    }
    // What is added stays with the tree until the call ends, so only the records
    // there are stay with it, not the room the parser made for more.
    const records = syn.records.slice(0, syn.count * S.FIELDS);
    const node = nodeAt({ ...syn, records }, rec);
    const shift = head.length;
    return { root: node, from: node.start - shift, to: node.end - shift };
  }

  /**
   * Replaces `a..b` of the window by `full`, in which the new node's text runs
   * from `from` to `to`. It is read as it stands behind `wrap`.
   */
  private commit(
    chain: Chain,
    win: Window,
    a: number,
    b: number,
    full: string,
    from: number,
    to: number,
    wrap: string,
    rec: number,
    atEnd = false,
  ): void {
    this.charge(full.length - (b - a));
    const { text } = win;
    const rest = rec === 2 ? "]" : full.slice(to) + blankLines(text, b);
    const parsed = this.parse(wrap, full.slice(from, to), rest, rec, atEnd);
    const start = from + parsed.from;
    let end = from + parsed.to;
    let body = full;
    let stop = b;
    // A value that keeps its final breaks takes those that follow.
    if (end > body.length) {
      const extra = end - body.length;
      body += text.slice(b, b + extra);
      stop += extra;
      end = body.length;
    }
    spreadBefore(win.before, text.slice(win.head, a) + body.slice(0, start));
    spreadAfter(win.behind, body.slice(end) + text.slice(stop));
    const step = chain[chain.length - 1] as Step;
    setKid(step.holder, step.i, parsed.root);
  }

  // ---- layout -----------------------------------------------------------------

  private column(node: Node): number {
    return columnAt(node.syn.text, field(node.syn, node.rec, S.START));
  }

  /** The indentation step used where a new collection goes. */
  private documentStep(chain: Chain): number {
    // The mapping itself first, then those around it.
    for (let level = chain.length - 1; level >= 1; level--) {
      const { holder: outer, i } = chain[level] as Step;
      const inner = peek(outer, i);
      if (inner.kind === MAPPING && outer.kind === MAPPING && !isFlow(inner)) {
        const step = this.column(inner) - this.column(outer);
        if (step > 0) return step;
      }
    }
    const node = targetOf(chain);
    let step = this.steps.get(node);
    if (step === undefined) {
      step = this.precedingStep(node);
      this.steps.set(node, step);
    }
    return step;
  }

  /** The step of the nearest nested block mapping written before `node`. */
  private precedingStep(node: Node): number {
    const { syn } = this;
    const { text } = syn;
    const limit = node.syn === syn ? node.rec : syn.count;
    for (let rec = limit - 1; rec > 0; rec--) {
      const info = field(syn, rec, S.INFO);
      if ((info & 15) !== S.MAPPING_START || ((info >> 4) & 15) !== S.BLOCK) continue;
      const key = rec - 1;
      if ((field(syn, key, S.INFO) & 15) !== S.SCALAR) continue;
      const colon = skipSeparation(text, field(syn, key, S.END));
      const start = field(syn, rec, S.START);
      if (text[colon] !== ":" || start <= colon) continue;
      const entry = entryStart(text, field(syn, key, S.START));
      const step = columnAt(text, start) - columnAt(text, entry);
      if (step > 0 && onlyBlanksBefore(text, entry)) return step;
    }
    return 2;
  }

  /**
   * The quoting that `item`, new in `node`, copies: that of the nearest sibling
   * that is an untagged string, quoted or plain. Where `item` can be plain, a
   * sibling that had to be quoted says nothing about quoting either.
   */
  private hint(node: Node, before: number, keys: boolean, item: Item): Hint {
    const flow = isFlow(node);
    const free =
      item.kind === SCALAR_ITEM &&
      !item.plain &&
      canBePlain(item.text, flow, this.yaml11 && !item.asWritten);
    const mapping = node.kind === MAPPING;
    if (keys && !mapping) return null;
    const stride = mapping ? 2 : 1;
    const first = mapping && !keys ? 1 : 0;
    const count = Math.floor(sizeOf(node) / stride);
    const split = Math.min(Math.ceil(before / stride), count);
    // Only the siblings nearby: a long run without a scalar says nothing, and
    // searching all of it for every new entry would be quadratic.
    for (let n = 0; n < Math.min(count, NEARBY); n++) {
      // Backwards from the new entry, then forwards from it.
      const entry = n < split ? split - 1 - n : n;
      const kid = peek(node, entry * stride + first);
      if (kid.kind !== SCALAR || tagOfNode(kid) !== null) continue;
      const style = scalarStyle(kid);
      if (style === S.SINGLE_QUOTED || style === S.DOUBLE_QUOTED) {
        if (free && !canBePlain(S.scalarValue(kid.syn, kid.rec), flow, this.yaml11)) continue;
        return style;
      }
      // A plain number, boolean or null, as `parse` reads it, has no quoting to
      // show, and nor has an empty value.
      if (style === S.PLAIN && isPlainString(S.scalarValue(kid.syn, kid.rec))) return null;
    }
    return null;
  }

  /**
   * The layout of new block text in the collection `chain` leads to, or at the
   * root with no chain.
   */
  private layout(chain: Chain | null, lineBreak: string): Layout {
    const maxLength = this.limits.maxInputBytes;
    if (chain === null) {
      const root = 2;
      const { yaml11 } = this;
      return { step: root, seqStep: root, lineBreak, hint: null, keyHint: null, yaml11, maxLength };
    }
    const node = targetOf(chain);
    const parent = (chain[chain.length - 1] as Step).holder;
    if (node.step === undefined) {
      node.step = node.seqStep = null;
      if (node.kind === MAPPING && !isFlow(node)) {
        const column = this.column(node);
        const size = sizeOf(node);
        for (let i = 1; i < size; i += 2) {
          const value = peek(node, i);
          if (value.kind !== MAPPING && value.kind !== SEQUENCE) continue;
          if (isFlow(value)) continue;
          const step = this.column(value) - column;
          if (value.kind === MAPPING) node.step ??= step;
          else node.seqStep ??= step;
          if (node.step !== null && node.seqStep !== null) break;
        }
      } else if (node.kind === SEQUENCE && parent.kind === MAPPING && !isFlow(node)) {
        // A sequence nested in an item of this one lines up with it when this
        // one is flush with its key.
        if (this.column(node) === this.column(parent)) node.seqStep = 0;
      }
    }
    let step = node.step;
    if (step === null || step <= 0) step = this.documentStep(chain);
    let seqStep = node.seqStep;
    if (seqStep === null || seqStep === undefined || seqStep < 0) seqStep = step;
    const { yaml11 } = this;
    return { step, seqStep, lineBreak, hint: null, keyHint: null, yaml11, maxLength };
  }

  // ---- anchors and tags -------------------------------------------------------

  /**
   * Refuses when an anchor defined in one of `nodes` is used by an alias that
   * would stay. With `own` false the node's own anchor stays on it.
   */
  private anchorsFree(chain: Chain, nodes: readonly Node[], own: boolean): void {
    const names = new Set<string>();
    for (const node of nodes) {
      walk(node, (name, alias, first) => {
        if (!alias && (own || !first)) names.add(name);
        return false;
      });
    }
    if (names.size === 0) return;
    // A new value holds no alias, so only the names the document used matter.
    this.aliased ??= aliasNames(this.syn);
    const { aliased } = this;
    for (const name of names) if (!aliased.has(name)) names.delete(name);
    if (names.size === 0) return;
    const rest: Node[] = [];
    for (let level = chain.length - 1; level >= 1; level--) {
      const { holder: node, i } = chain[level] as Step;
      const size = sizeOf(node);
      for (let k = i + 1; k < size; k++) rest.push(peek(node, k));
    }
    for (const node of rest) {
      walk(node, (name, alias) => {
        if (!names.has(name)) return false;
        if (alias) refuse("refused-alias", `the anchor &${shortened(name)} is used by an alias`);
        names.delete(name);
        return names.size === 0;
      });
      if (names.size === 0) return;
    }
  }

  /** The properties of a node that survive an edit, ending in a space, or nothing. */
  private keptProps(node: Node, keepTag: boolean): string {
    const props = propsOf(node).replace(/(^|[ \t\r\n])#[^\r\n]*/g, "$1");
    const kept = props
      .split(/[ \t\r\n]+/)
      .filter((part) => part[0] === "&" || (part[0] === "!" && keepTag));
    return kept.length === 0 ? "" : `${kept.join(" ")} `;
  }

  // ---- move ---------------------------------------------------------------------

  /**
   * The block scalar `chain` leads to as it is written, for a move to keep, or
   * `undefined` for any other node. Its tag goes with it, its anchor does not.
   */
  blockSource(chain: Chain): BlockSource | undefined {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    if (parent.kind === STREAM || isFlow(parent) || !isBlockScalar(node)) return undefined;
    const { syn, rec } = node;
    const start = field(syn, rec, S.START);
    // Lines and the breaks between them, in turn.
    const lines = syn.text.slice(start, field(syn, rec, S.END)).split(/(\r\n|\r|\n)/);
    const indent = field(syn, rec, S.LINK);
    if (!keeps(syn.text, start)) {
      // What follows the last line of the value is layout, and stays behind.
      while (lines.length > 1) {
        const last = lines[lines.length - 1] as string;
        if (last.length > indent || /[^ ]/.test(last)) break;
        lines.length -= 2;
      }
    }
    const value = S.scalarValue(syn, rec);
    return { lines, from: indent, indent: indent - this.column(parent), value };
  }

  /**
   * Gives the value that a move wrote at `chain` the text it had, indented for
   * its new place. It stays as written where that text would not read as the
   * value: in a flow collection, or before a line it would take in.
   */
  keepBlock(chain: Chain, kept: BlockSource): void {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    if (parent.kind === STREAM || isFlow(parent) || node.kind !== SCALAR) return;
    // Only a tag can be there, the one that was carried.
    const props = propsOf(node);
    if (props !== "" && !props.startsWith("!")) return;
    this.document = (chain[0] as Step).i;
    const win = this.window(chain);
    const { text, ps: a, en } = win;
    const column = this.column(parent);
    const [header = "", ...rest] = kept.lines;
    // A comment on the line of the value that is replaced would be lost.
    const comment = isBlockScalar(node) ? headerComment(text, a) : lineComment(text, en);
    if (comment.trim() !== "" && !header.endsWith(comment)) return;

    const lineBreak = this.breakNear(text, en);
    let b = isBlockScalar(node) ? win.ext : en;
    const consumed = b > a && isBreakAt(text, b - 1);
    const last = win.behind[win.behind.length - 1] as Ref;
    const followed = last[0] !== this.stream || last[1] !== sizeOf(this.stream);
    // A value without a final break, from a header that would give one to a line
    // that ends: it keeps the header only where it ends the input.
    const open = kept.value !== "" && !kept.value.endsWith("\n") && !/^[|>][1-9]?-/.test(header);
    const atEnd = open && !followed && !consumed && !/[\r\n]/.test(text.slice(b));

    let body = props + (open && !atEnd ? strippedHeader(header) : header);
    for (let i = 0; i < rest.length; i += 2) {
      const line = rest[i + 1] as string;
      body += (rest[i] as string) + reindented(line, kept.from, column + kept.indent);
    }
    const ended = /[\r\n]$/.test(body);
    if (ended && isBreakAt(text, b)) b += text.startsWith("\r\n", b) ? 2 : 1;

    // Read with all that follows it, but for the indentation of the next node.
    let tail = text.slice(b);
    if (followed) tail = tail.slice(0, Math.max(lastBreak(tail), 0));
    const wrap = `${" ".repeat(column)}k: `;
    let source = wrap + body + tail;
    if (!atEnd && unterminated(source)) source += lineBreak;
    const syn = parseSyntax(source, { ...this.limits, maxInputBytes: Number.POSITIVE_INFINITY });
    // Record 3: after those of the document, the mapping and the key.
    if (syn.error || S.scalarValue(syn, 3) !== kept.value) return;

    const full = consumed && !ended ? body + lineBreak : body;
    this.commit(chain, win, a, b, full, 0, body.length, wrap, 3, atEnd);
    if (atEnd) this.open = targetOf(chain);
  }

  // ---- replace ------------------------------------------------------------------

  /** Makes the node `chain` leads to hold `item`, changing only its text. */
  replace(chain: Chain, value: Item, emptied = false): void {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    const inFlow = parent.kind !== STREAM && isFlow(parent);
    this.anchorsFree(chain, [node], false);
    let item = value;
    // A node that keeps its anchor cannot become an alias.
    if (item.raw?.startsWith("*") && anchorOfNode(node) !== null) {
      item = { ...item, raw: undefined };
    }
    const alias = item.raw?.startsWith("*") === true;
    const newTag = alias ? null : item.tag;
    const oldTag = tagOfNode(node);
    // Emptying a collection by removing its entries never drops its tag.
    const written = item.rawTag !== undefined || item.kept?.tag || "";
    const keepOld = !alias && !written && newTag === null && (emptied || tagSurvives(oldTag, item));
    const tag = keepOld ? oldTag : newTag;
    // An existing null keeps its spelling.
    if (newTag === null && item.raw === undefined && isNullItem(item) && isNullNode(node)) return;
    let props: string;
    // A tag that the value brings is written with it, or before its entries.
    if (newTag === null || written) {
      props = this.keptProps(node, keepOld);
    } else {
      const anchor = anchorOfNode(node);
      props = `${anchor === null ? "" : `&${anchor} `}${tagText(newTag)} `;
    }
    const win = this.window(chain);
    const slot = this.slot(chain, win);
    const entries = item.kind !== SCALAR_ITEM && item.items.length > 0;
    if (item.kept?.block || (entries && item.raw === undefined && item.kept === undefined)) {
      // The entries follow their tag, as written.
      if (item.kept?.tag) props += `${item.kept.tag} `;
      else if (item.rawTag !== undefined) props += `${item.rawTag} `;
      this.putCollection(chain, win, item, props, slot, inFlow, emptied);
    } else {
      this.putInline(chain, win, item, tag, props, slot, inFlow, emptied);
    }
  }

  /** How the node is reached: after a `:`, a `-` or a `---`, or in a flow collection. */
  private slot(chain: Chain, win: Window): Slot {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const { text, head, ps } = win;
    if (parent.kind === STREAM) {
      marker.lastIndex = 0;
      let end = -1;
      const above = text.slice(0, ps);
      while (marker.exec(above)) end = marker.lastIndex;
      return { kind: "root", end };
    }
    if (isFlow(parent)) return { kind: "flow", end: -1 };
    if (parent.kind === MAPPING) {
      const colon = skipSeparation(text, head);
      const found =
        text[colon] === ":" &&
        (!hasBreak(text, head, colon) || columnAt(text, colon) === this.column(parent));
      return { kind: "map", end: found ? colon + 1 : -1 };
    }
    return { kind: "seq", end: lastDash(text, head, ps) + 1 };
  }

  /** The column of the key or dash that leads to the node, or -1. */
  private slotColumn(chain: Chain, slot: Slot, emptied: boolean): number {
    if (emptied || (slot.kind !== "map" && slot.kind !== "seq")) return -1;
    return this.column((chain[chain.length - 1] as Step).holder);
  }

  /**
   * The end of the node. A block collection also takes the comment of its last
   * line and the comment lines indented deeper than `above`, or than itself.
   */
  private extent(node: Node, win: Window, above: number): number {
    if (node.kind !== MAPPING && node.kind !== SEQUENCE) return win.ext;
    if (win.ext > win.en) return win.ext;
    if (isFlow(node)) return win.en;
    const { text } = win;
    let end = win.en + lineComment(text, win.en).length;
    const column = above < 0 ? this.column(node) : above;
    const from = end > 0 && isBreakAt(text, end - 1) ? end : nextLine(text, end);
    const stop = deeperComments(text, from, column);
    if (stop > from) end = stop;
    return end;
  }

  /** Where inline text for the node goes, and what surrounds it. */
  private inlineTarget(chain: Chain, win: Window, slot: Slot, emptied: boolean): Target {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    const { text, head, ps, st, en } = win;
    const space = (at: number): boolean => text[at] === " " || text[at] === "\t";
    if (node.kind === SCALAR && ps === st && st === en) {
      let a: number;
      let prefix = "";
      if (slot.kind === "map" || slot.kind === "seq") {
        a = slot.end;
        if (space(a)) a++;
        else prefix = " ";
      } else if (slot.kind === "root") {
        a = slot.end >= 0 ? slot.end : st;
        if (slot.end >= 0) {
          if (space(a)) a++;
          else prefix = " ";
        }
      } else {
        a = st;
        if (parent.kind === MAPPING) {
          // A key with no value in a flow mapping needs its colon.
          if (a === head) {
            // A `:` directly after an alias would be part of its name, and
            // after a key without content part of its anchor or tag, or of a
            // plain scalar that the `?` starts.
            const key = peek(parent, (chain[chain.length - 1] as Step).i - 1);
            const bare =
              key.kind === ALIAS ||
              (key.kind === SCALAR &&
                field(key.syn, key.rec, S.START) === field(key.syn, key.rec, S.END));
            prefix = bare ? " : " : ": ";
          } else if (text[a - 1] === ":") {
            if (space(a)) a++;
            else prefix = " ";
          }
        }
      }
      return { a, b: a, prefix, suffix: text[a] === "#" ? " " : "" };
    }
    const collection = node.kind === MAPPING || node.kind === SEQUENCE;
    if (collection && !isFlow(node) && (slot.kind === "map" || slot.kind === "seq")) {
      // A block collection that becomes inline stays on the key's line, with
      // the comment there.
      const end = this.extent(node, win, this.slotColumn(chain, slot, emptied));
      return {
        a: slot.end,
        b: end + (end === en ? lineComment(text, end).length : 0),
        prefix: " ",
        suffix:
          ps > slot.end ? lineComment(text, slot.end) || headComment(node) : headComment(node),
      };
    }
    let b = en;
    if (isBlockScalar(node)) b = win.ext;
    else if (collection) b = this.extent(node, win, -1);
    return { a: ps, b, prefix: "", suffix: "" };
  }

  private putInline(
    chain: Chain,
    win: Window,
    item: Item,
    tag: string | null,
    props: string,
    slot: Slot,
    inFlow: boolean,
    emptied: boolean,
  ): void {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    const { text, head, ps, st, en } = win;
    const style = node.kind === SCALAR ? scalarStyle(node) : S.PLAIN;
    const oldTag = node.kind === SCALAR ? tagOfNode(node) : null;
    const oldBlock = isBlockScalar(node);
    const wasEmpty = node.kind === SCALAR && ps === st && st === en;
    const lineBreak = this.breakNear(text, en);
    let block: string | null = null;
    // Whether the block ends the input and keeps its header, with no break.
    let open = false;
    let content: string;
    // The comment on a block scalar's header line stays with the entry.
    const note = oldBlock ? headerComment(text, st) : "";
    const column = parent.kind === STREAM ? -1 : this.column(parent);
    if (item.kept !== undefined && !inFlow) {
      content = tagPrefix(item) + carriedFlow(item.kept, column, lineBreak);
    } else if (item.kind !== SCALAR_ITEM) {
      content =
        inFlow && (item.raw !== undefined || item.kept !== undefined || item.lost)
          ? flowText(item, null, this.limits.maxInputBytes, this.yaml11)
          : ((item.raw !== undefined ? tagPrefix(item) + item.raw : undefined) ??
            (item.kind === SEQUENCE_ITEM ? "[]" : "{}"));
    } else {
      if (item.lost) refuse("patch-invalid", "a comment inside the value would be lost");
      const string = !item.plain && item.tag !== BINARY;
      if (string && oldBlock && !inFlow && item.raw === undefined) {
        const laid = this.blockFor(chain, win, item.text, lineBreak);
        if (laid !== null) ({ text: block, open } = laid);
      } else if (
        string &&
        item.raw === undefined &&
        item.text.includes("\n") &&
        (node.kind === MAPPING || node.kind === SEQUENCE) &&
        !isFlow(node)
      ) {
        // Text with line breaks that takes the place of a block collection is
        // new content, so it is a literal block. A flow collection stands on a
        // line, where the text stays, quoted.
        block = this.blockOverCollection(chain, win, item.text, slot, lineBreak);
      }
      const quoted = style === S.SINGLE_QUOTED || style === S.DOUBLE_QUOTED;
      const hint = quoted && !wasEmpty ? style : null;
      // What replaces a plain string that YAML 1.1 already misreads may be plain.
      const asWritten =
        item.asWritten ||
        (node.kind === SCALAR &&
          style === S.PLAIN &&
          oldTag === null &&
          isMisread(S.scalarValue(node.syn, node.rec)));
      content =
        (item.rawTag === undefined ? "" : tagPrefix(item)) +
        (block ?? inlineScalar({ ...item, tag, asWritten }, hint, inFlow, false, this.yaml11).text);
    }
    const wrap = inFlow ? "[" : column < 0 ? "" : `${" ".repeat(column)}k: `;
    const rec = inFlow ? 2 : column < 0 ? 1 : 3;
    const written = props + content;
    if (slot.kind === "map" && slot.end < 0) {
      // An explicit key with no `:` gets one, on a line of its own.
      const a = lineEnd(text, head);
      const lead = `${this.breakNear(text, head)}${" ".repeat(column)}: `;
      const full = lead + written;
      this.commit(chain, win, a, a, full, lead.length, full.length, wrap, rec);
      return;
    }
    const { a, b, prefix, suffix } = this.inlineTarget(chain, win, slot, emptied);
    let full = prefix + written + (block === null ? note : "") + suffix;
    // The old text ended with its line break: give it back.
    if (b > a && isBreakAt(text, b - 1) && !/[\r\n]$/.test(full)) {
      full += lineBreak;
    }
    const stop = prefix.length + written.length;
    this.commit(chain, win, a, b, full, prefix.length, stop, wrap, rec, open);
    // Its header is made to strip if text comes to follow it.
    if (open) this.open = targetOf(chain);
  }

  /**
   * A literal or folded scalar laid out like the old one, or `null`. It is
   * `open` if it ends the input and keeps a header that would give its value a
   * final break, were its line to end.
   */
  private blockFor(
    chain: Chain,
    win: Window,
    value: string,
    lineBreak: string,
  ): { text: string; open: boolean } | null {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const node = targetOf(chain);
    const style = scalarStyle(node);
    const { text, st, en, ext } = win;
    header.lastIndex = st;
    const found = header.exec(text) as RegExpExecArray;
    const chomp = found[2] ?? found[3] ?? "";
    const inRoot = parent.kind === STREAM;
    let indent = contentIndent(text, st, en);
    // At the root, the indicator of an empty scalar is not needed, and would
    // put the content at column 0, which many readers get wrong.
    const digit = inRoot && indent < 0 ? undefined : (found[1] ?? found[4]);
    const column = inRoot ? 0 : this.column(parent);
    // A root node is read as if its parent were at column -1.
    const above = inRoot ? -1 : column;
    if (digit !== undefined) indent = above + Number(digit);
    else if (indent < 0) indent = column + 2;
    // At column 0 such a line would be a document marker.
    if (indent <= 0 && /^(?:---|\.\.\.)(?=[ \t\n]|$)/m.test(value)) return null;
    // With no content to set its indentation, a comment that follows would
    // become the content.
    if (/^\n*$/.test(value) && commentAfter(text, ext) > above) return null;
    const written = blockScalar(
      value,
      style,
      indent,
      lineBreak,
      chomp,
      above,
      digit !== undefined,
      this.limits.maxInputBytes,
    );
    if (written === null) return null;
    let body = written.text;
    const first = body.indexOf(lineBreak);
    if ((first < 0 ? body : body.slice(0, first)).endsWith("+")) {
      const extra = written.trailing - followingBreaks(text, ext);
      // Blank lines that follow would become part of the value.
      if (extra < 0) return null;
      body += lineBreak.repeat(extra);
    } else if (ext > en && isBreakAt(text, ext - 1)) {
      body += lineBreak;
    }
    let end = lineEnd(body, 0);
    const [behind, next] = win.behind[win.behind.length - 1] as Ref;
    const open =
      chomp !== "-" &&
      behind === this.stream &&
      next === sizeOf(this.stream) &&
      staysOpen(text, ext, S.scalarValue(node.syn, node.rec), value);
    if (open) {
      // The old header as it was, unless the value now needs an indicator.
      const kept = digit === undefined ? body.slice(0, body.indexOf("-")) + chomp : found[0];
      body = kept + body.slice(end);
      end = kept.length;
    }
    return { text: body.slice(0, end) + headerComment(text, st) + body.slice(end), open };
  }

  private blockOverCollection(
    chain: Chain,
    win: Window,
    value: string,
    slot: Slot,
    lineBreak: string,
  ): string | null {
    const { holder: parent } = chain[chain.length - 1] as Step;
    const { text } = win;
    let above = 0;
    let indent: number;
    if (slot.kind === "map" || slot.kind === "seq") {
      if (lineComment(text, slot.end).trim() !== "") return null;
      if (slot.kind === "map") {
        above = this.column(parent);
        indent = above + this.layout(chain.slice(0, -1), lineBreak).step;
      } else {
        above = columnAt(text, slot.end - 1);
        indent = above + 2;
      }
    } else if (slot.kind === "root") {
      indent = 2;
    } else {
      return null;
    }
    const written = blockScalar(
      value,
      S.LITERAL,
      indent,
      lineBreak,
      "",
      above,
      false,
      this.limits.maxInputBytes,
    );
    // A comment as deep as the content would become part of it.
    if (written === null || commentAfter(text, this.extent(targetOf(chain), win, -1)) >= indent) {
      return null;
    }
    // An indentation indicator at the root reads differently; quote instead.
    if (slot.kind === "root" && /^.[0-9]/.test(written.text)) return null;
    if (written.trailing <= 1) return written.text;
    const extra = written.trailing - followingBreaks(text, this.extent(targetOf(chain), win, -1));
    return extra < 0 ? null : written.text + lineBreak.repeat(extra);
  }

  /**
   * A collection with entries takes the node's place, in flow style where it is in a
   * flow collection or was one, else in block style under the key or after the
   * dash.
   */
  private putCollection(
    chain: Chain,
    win: Window,
    item: Item,
    props: string,
    slot: Slot,
    inFlow: boolean,
    emptied: boolean,
  ): void {
    const node = targetOf(chain);
    const { holder: parent } = chain[chain.length - 1] as Step;
    const { text, ps, st, en } = win;
    const collection = node.kind === MAPPING || node.kind === SEQUENCE;
    // A carried block collection keeps its form where a flow one was.
    if (inFlow || (collection && isFlow(node) && !item.kept?.block)) {
      const body =
        props +
        flowText(
          { ...item, tag: null, rawTag: undefined },
          null,
          this.limits.maxInputBytes,
          this.yaml11,
        );
      const { a, b, prefix, suffix } = this.inlineTarget(chain, win, slot, emptied);
      const full = prefix + body + suffix;
      this.commit(chain, win, a, b, full, prefix.length, prefix.length + body.length, "[", 2);
      return;
    }
    const sequence = item.kind === SEQUENCE_ITEM;
    if (slot.kind === "map" && slot.end < 0) {
      // An explicit key with no `:` gets one, on a line of its own.
      const column = this.column((chain[chain.length - 1] as Step).holder);
      const layout = this.layout(chain.slice(0, -1), this.breakNear(text, win.head));
      const inner = column + (sequence ? layout.seqStep : layout.step);
      const a = lineEnd(text, win.head);
      const lead = `${layout.lineBreak}${" ".repeat(column)}:`;
      const anchored = props.trimEnd();
      const head = lead + (anchored === "" ? "" : ` ${anchored}`);
      const body = blockText(
        item,
        inner,
        layout,
        false,
        followingBreaks(text, a),
        commentAfter(text, a),
        column,
      );
      const full = head + layout.lineBreak + body;
      const from = anchored === "" ? head.length + layout.lineBreak.length : lead.length + 1;
      this.commit(chain, win, a, a, full, from, full.length, "", 1);
      return;
    }
    const wasEmpty = node.kind === SCALAR && ps === st && st === en;
    const lineBreak = this.breakNear(text, en);
    const anchored = props.trimEnd();
    let indent: number;
    let layout: Layout;
    if (slot.kind === "root") {
      layout = this.layout(null, lineBreak);
      // A tab cannot indent a block collection, so one before the node goes.
      const blank = onlyBlanksBefore(text, st);
      indent =
        blank && !text.slice(lineStart(text, st), st).includes("\t") ? columnAt(text, st) : 0;
    } else {
      layout = this.layout(chain.slice(0, -1), lineBreak);
      indent =
        slot.kind === "map"
          ? this.column((chain[chain.length - 1] as Step).holder) +
            (sequence ? layout.seqStep : layout.step)
          : columnAt(text, slot.end - 1) + 2;
    }
    const write = (compact: boolean, pos: number, extra: number): string =>
      blockText(
        item,
        indent,
        layout,
        compact,
        extra + followingBreaks(text, pos),
        commentAfter(text, pos),
        slot.kind === "root" ? -1 : slot.kind === "map" ? this.column(parent) : indent - 2,
      );
    // A collection written after `head`: the properties lead the new text.
    const below = (a: number, b: number, head: string): void => {
      const consumed = b > a && isBreakAt(text, b - 1);
      const body = write(false, b, consumed ? 1 : 0);
      const full = head + lineBreak + body + (consumed ? lineBreak : "");
      const from = anchored === "" ? head.length + lineBreak.length : 1;
      const stop = head.length + lineBreak.length + body.length;
      this.commit(chain, win, a, b, full, from, stop, "", 1);
    };
    const flowsOn = (end: number): number => end + lineComment(text, end).length;
    if (slot.kind === "root") {
      const marker = slot.end;
      if (marker >= 0 && (wasEmpty || !hasBreak(text, marker, ps))) {
        let b: number;
        let tail: string;
        if (wasEmpty) {
          tail = lineComment(text, marker);
          b = marker + tail.length;
        } else {
          const end = node.kind === SCALAR ? win.ext : en;
          tail = isBlockScalar(node) ? headerComment(text, st) : lineComment(text, end);
          b = isBlockScalar(node) ? end : end + tail.length;
        }
        below(marker, b, (anchored === "" ? "" : ` ${anchored}`) + tail);
        return;
      }
      // The new text brings its own indentation.
      const a = anchored === "" && onlyBlanksBefore(text, ps) ? lineStart(text, ps) : ps;
      let b = this.extent(node, win, -1);
      if (b === en) b = flowsOn(b);
      const consumed = b > a && isBreakAt(text, b - 1);
      const body = write(false, b, consumed ? 1 : 0);
      const lead = anchored === "" ? "" : anchored + lineBreak;
      const full = lead + body + (consumed ? lineBreak : "");
      this.commit(chain, win, a, b, full, 0, lead.length + body.length, "", 1);
      return;
    }
    const a = slot.end;
    let b: number;
    let tail: string;
    if (isBlockScalar(node)) {
      // The header's comment stays on the key's line.
      tail = headerComment(text, st);
      b = win.ext;
    } else if (wasEmpty) {
      tail = lineComment(text, a);
      b = a + tail.length;
    } else if (ps > a && hasBreak(text, a, ps)) {
      // The key's line keeps the comment that is on it.
      tail = lineComment(text, a);
      b = this.extent(node, win, this.slotColumn(chain, slot, emptied));
      if (b === en) b = flowsOn(b);
    } else if (collection && !isFlow(node)) {
      // A block collection that starts on the key's line takes its comments
      // along, but for one that follows its properties on that line.
      tail = headComment(node);
      b = this.extent(node, win, this.slotColumn(chain, slot, emptied));
    } else {
      const end = node.kind === SCALAR ? win.ext : en;
      tail = lineComment(text, end);
      b = end + tail.length;
    }
    // A comment above the first entry would become that of the dash's line.
    if (slot.kind === "seq" && anchored === "" && tail.trim() === "" && !item.kept?.lead) {
      const consumed = b > a && isBreakAt(text, b - 1);
      const body = write(true, b, consumed ? 1 : 0);
      const full = ` ${body}${consumed ? lineBreak : ""}`;
      this.commit(chain, win, a, b, full, 1, 1 + body.length, " ".repeat(indent), 1);
      return;
    }
    below(a, b, (anchored === "" ? "" : ` ${anchored}`) + tail);
  }

  // ---- add ----------------------------------------------------------------------

  /**
   * Writes the first document of a stream that has none, after all that is
   * there: comments, blank lines, `...` and a byte order mark.
   */
  createDocument(item: Item): void {
    const { text } = this.syn;
    // A byte order mark is no part of a line.
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === BOM) end--;
    // A last line that has no break gets one before the document, and then, as
    // after any addition, the text still ends without one.
    const open = end > 0 && !isBreakAt(text, end - 1);
    const before = open ? this.lineBreak : "";
    const after = open ? "" : this.lineBreak;
    let body: string;
    if (item.kind !== SCALAR_ITEM && item.items.length > 0) {
      const layout = this.layout(null, this.lineBreak);
      const entries = blockText(item, 0, layout, false, open ? 0 : 1, commentAfter("", 0));
      body = item.tag === null ? entries : `${tagText(item.tag)}${this.lineBreak}${entries}`;
    } else {
      const tag = item.tag === null ? "" : `${tagText(item.tag)} `;
      if (item.kind === SCALAR_ITEM)
        body = tag + inlineScalar(item, null, false, false, this.yaml11).text;
      else body = tag + (item.kind === SEQUENCE_ITEM ? "[]" : "{}");
    }
    this.charge(before.length + body.length + after.length);
    const { root, from, to } = this.parse("", body, after, 1);
    const source = body + after;
    setGapAt(this.stream, 0, text + before + source.slice(0, from));
    insertKids(this.stream, 0, [root], [source.slice(to)]);
  }

  /** Adds a member to the mapping `chain` leads to, which has no such key. */
  insertMember(chain: Chain, key: Item, value: Item): void {
    let map = targetOf(chain);
    if (isPair(map)) map = this.braces(chain);
    if (isFlow(map)) {
      this.insertFlow(chain, sizeOf(map), key, value);
      return;
    }
    const member = collectionItem(true);
    member.items.push(key, value);
    this.append(chain, member);
  }

  /** Adds an item to the sequence `chain` leads to, at `index`. */
  insertItem(chain: Chain, index: number, value: Item): void {
    const sequence = targetOf(chain);
    const size = sizeOf(sequence);
    if (index > size) refuse("patch-path", `index ${index} is out of range`);
    if (isFlow(sequence)) {
      this.insertFlow(chain, index, null, value);
      return;
    }
    const single = collectionItem(false);
    single.items.push(value);
    if (index === size) {
      this.append(chain, single);
      return;
    }
    const at = down(chain, sequence, index);
    const win = this.window(at);
    const { text, head, ps } = win;
    const column = this.column(sequence);
    const dash = lastDash(text, head, ps);
    const lineBreak = this.breakNear(text, ps);
    const layout = this.layout(chain, lineBreak);
    const hinted = { ...layout, hint: this.hint(sequence, index, false, value) };
    const own = onlyBlanksBefore(text, dash);
    // An item that shares its line with an outer `- ` gives up that line.
    const pos = own ? leadingComments(text, lineStart(text, dash), column, index > 0) : dash;
    const body = blockText(
      single,
      column,
      hinted,
      !own,
      1 + followingBreaks(text, pos),
      commentAfter(text, pos),
    );
    // The indentation of the item that moves to a line of its own is added after
    // the new one is read: at the end of a text, it would count as a blank line.
    const indent = own ? "" : " ".repeat(columnAt(text, dash));
    this.charge(body.length + lineBreak.length + indent.length);
    const { root: node, from } = this.parse(own ? "" : " ".repeat(column), body, lineBreak, 1);
    const item = peek(node, 0);
    const source = body + lineBreak;
    // Where `source` begins in the parsed text.
    const origin = node.start - from;
    const lead = source.slice(0, item.start - origin);
    const rest = source.slice(item.end - origin) + indent;
    // The new item's `- ` heads the sequence; what stays above it stays there.
    const above = win.before.slice(0, -1);
    const nearest = win.before[win.before.length - 1] as Ref;
    const outer = above.map(gapOf).join("");
    const offset = pos - head;
    if (offset >= outer.length) {
      setGap(nearest, gapOf(nearest).slice(0, offset - outer.length) + lead);
    } else {
      spreadBefore(above, outer.slice(0, offset));
      setGap(nearest, lead);
    }
    insertKids(sequence, index, [item], [rest + text.slice(pos, ps)]);
  }

  /** Adds the one entry of `entry` after the last one of a block collection. */
  private append(chain: Chain, entry: Item): void {
    const node = targetOf(chain);
    const stride = node.kind === MAPPING ? 2 : 1;
    const count = sizeOf(node);
    const last = down(chain, node, count - 1);
    const win = this.window(last);
    const { text } = win;
    const column = this.column(node);
    const value = peek(node, count - 1);
    // Past the last line of the last entry and the comment lines that are its.
    const end = this.extent(value, win, -1);
    const from = end > win.en && isBreakAt(text, end - 1) ? end : nextLine(text, end);
    const pos = deeperComments(text, from, column);
    const lineBreak = this.breakNear(text, pos);
    const reachesEnd = (win.behind[win.behind.length - 1] as Ref)[0] === this.stream;
    const lastRef = win.behind[win.behind.length - 1] as Ref;
    const atEnd =
      pos >= text.length &&
      reachesEnd &&
      lastRef[1] === sizeOf(this.stream) &&
      !/[\r\n]$/.test(text);
    const layout = this.layout(chain, lineBreak);
    const hinted = {
      ...layout,
      hint: this.hint(node, count, false, entry.items[stride - 1] as Item),
      keyHint: this.hint(node, count, true, entry.items[0] as Item),
    };
    const body = blockText(
      entry,
      column,
      hinted,
      false,
      (atEnd ? 0 : 1) + followingBreaks(text, pos),
      commentAfter(text, pos),
    );
    this.charge(body.length + lineBreak.length);
    const behind = text.slice(win.ext, pos);
    const following = text.slice(pos);
    const join = atEnd ? "" : lineBreak;
    const rest = join + blankLines(text, pos);
    const { root: parsed, from: begins } = this.parse("", body, rest, 1);
    // Where `source` begins in the parsed text.
    const origin = parsed.start - begins;
    const added = childList(parsed);
    const source = body + rest;
    const first = added[0] as Node;
    const final = added[added.length - 1] as Node;
    const lead = source.slice(0, first.start - origin);
    const taken = Math.max(0, final.end - origin - body.length - join.length);
    const trail = source.slice(final.end - origin, body.length + join.length + taken);
    setGapAt(node, count, behind + (atEnd ? lineBreak : "") + lead);
    const gaps = stride === 2 ? [gapAt(parsed, 1), ""] : [""];
    insertKids(node, count, added, gaps);
    const tailChain = down(chain, node, count + added.length - 1);
    spreadAfter(refsAfter(tailChain), trail + following.slice(taken));
    if (stride === 2) indexKey(node, first);
  }

  /** Adds a member or item to a flow collection before child `index`. */
  private insertFlow(chain: Chain, index: number, key: Item | null, value: Item): void {
    const node = targetOf(chain);
    const size = sizeOf(node);
    const max = this.limits.maxInputBytes;
    const hint = this.hint(node, size, false, value);
    let body = flowText(value, hint, max, this.yaml11);
    if (key !== null) {
      const keyHint = this.hint(node, size, true, key);
      const written =
        key.kind === SCALAR_ITEM
          ? `${key.tag === null ? "" : `${tagText(key.tag)} `}${inlineScalar(key, keyHint, true, true, this.yaml11).text}`
          : `? ${flowText(key, null, max, this.yaml11)}`;
      body = `${written}: ${body}`;
    }
    this.charge(body.length + 2);
    const mapping = node.kind === MAPPING;
    const parsed = this.parse("", mapping ? `{${body}}` : `[${body}]`, "", 1).root;
    const added = childList(parsed);
    const middle = key === null ? [] : [gapAt(parsed, 1)];
    if (size === 0) {
      const only = gapAt(node, 0);
      const inside = field(node.syn, node.rec, S.START) - node.start + 1;
      setGapAt(node, 0, only.slice(0, inside));
      insertKids(node, 0, added, [...middle, only.slice(inside)]);
    } else if (index >= size) {
      const tail = gapAt(node, size);
      setGapAt(node, size, endsInQuestion(node, size) ? " , " : ", ");
      insertKids(node, size, added, [...middle, tail]);
    } else {
      insertKids(node, index, added, [...middle, ", "]);
    }
    if (key !== null) indexKey(node, added[0] as Node);
  }

  /** Gives a pair inside `[]` the braces of the mapping it stands for. */
  private braces(chain: Chain): Node {
    const pair = targetOf(chain);
    const body = `{${textOf(pair)}${endsInQuestion(pair, 2) ? " " : ""}}`;
    this.document = (chain[0] as Step).i;
    const { root: node } = this.parse("[", body, "]", 2);
    const step = chain[chain.length - 1] as Step;
    setKid(step.holder, step.i, node);
    return node;
  }

  // ---- remove ---------------------------------------------------------------------

  /** Removes the entry whose value `chain` leads to. */
  remove(chain: Chain): void {
    const { holder: parent, i } = chain[chain.length - 1] as Step;
    if (parent.kind === STREAM) refuse("patch-invalid", "the document root cannot be removed");
    const size = sizeOf(parent);
    const mapping = parent.kind === MAPPING;
    const stride = mapping ? 2 : 1;
    const first = mapping ? i - 1 : i;
    const key = peek(parent, first);
    const entry = mapping ? [key, peek(parent, i)] : [key];
    this.anchorsFree(chain, entry, true);
    // An entry that can be named has a key no other entry reads as.
    if (mapping && parent.index !== undefined) {
      const text = key.kind === SCALAR || key.kind === ALIAS ? keyText(key.syn, key.rec) : null;
      if (text !== null) parent.index.delete(text);
    }
    // Emptied, a collection is written anew as `{}` or `[]`, unless it is a flow
    // one with a comment that stays.
    const commented =
      isFlow(parent) &&
      !isPair(parent) &&
      aroundRemoved(gapAt(parent, first), gapAt(parent, first + stride), true).includes("#");
    if (size === stride && !commented) {
      this.empty(chain, first);
    } else if (isFlow(parent)) {
      removeFlow(parent, first, stride);
    } else {
      this.removeBlock(chain, first, stride);
    }
  }

  /** The window of a whole entry of a block collection. */
  private entryWindow(chain: Chain, first: number, stride: number): Window & { key: number } {
    const above = chain.slice(0, -1);
    const parent = (chain[chain.length - 1] as Step).holder;
    const head = this.window(down(above, parent, first));
    if (stride === 1) return { ...head, key: head.en };
    const value = down(above, parent, first + 1);
    const node = targetOf(value);
    const shown = standIn(node);
    const behind = refsAfter(value);
    const middle = gapAt(parent, first + 1);
    const start = head.ext + middle.length;
    return {
      ...head,
      text: head.text.slice(0, head.ext) + middle + shown.text + behind.map(gapOf).join(""),
      en: start + shown.en,
      ext: start + shown.text.length,
      key: head.en,
      behind,
    };
  }

  private removeBlock(chain: Chain, first: number, stride: number): void {
    const parent = (chain[chain.length - 1] as Step).holder;
    const win = this.entryWindow(chain, first, stride);
    const { text, head, ps } = win;
    const mapping = stride === 2;
    const column = this.column(parent);
    const start = mapping ? keyEntryStart(text, head, ps) : lastDash(text, head, ps);
    const isLast = first + stride === sizeOf(parent);
    let a: number;
    let b: number;
    if (!onlyBlanksBefore(text, start)) {
      // The first entry of a collection after `- ` or `? `: the next takes its place.
      a = start;
      const next = text.length;
      b = mapping ? keyEntryStart(text, win.ext, next) : lastDash(text, win.ext, next);
    } else {
      const hasPrevious = first > 0;
      a = leadingComments(text, lineStart(text, start), column, hasPrevious);
      const value = peek(parent, first + stride - 1);
      const end = Math.max(this.extent(value, win, -1), win.key);
      const from = end > win.en && isBreakAt(text, end - 1) ? end : nextLine(text, end);
      b = deeperComments(text, from, column);
      // A line of white space after a block scalar would join it once the
      // entry is gone.
      let keepsBreaks = false;
      if (hasPrevious) {
        const leaf = lastLeaf(peek(parent, first - 1));
        if (isBlockScalar(leaf)) {
          keepsBreaks = keeps(leaf.syn.text, field(leaf.syn, leaf.rec, S.START));
          while (b < text.length) {
            const eol = lineEnd(text, b);
            // The window ends with the indentation of the next node, no line.
            if (eol >= text.length) break;
            if (!isBlankRange(text, b, eol) || (eol === b && !keepsBreaks)) break;
            b = nextLine(text, eol);
          }
        }
      }
      // The last line has no break of its own: the break before it goes too.
      if (b >= text.length && !/[\r\n]$/.test(text) && a > 0 && !keepsBreaks) {
        const above = prevLine(text, a);
        let stop = a;
        while (stop > above && isBreakAt(text, stop - 1)) stop--;
        a = stop;
      }
    }
    spreadBefore(win.before, text.slice(head, a));
    spreadAfter(win.behind, text.slice(b));
    const merged = gapAt(parent, first) + gapAt(parent, first + stride);
    // A block collection ends with its last entry.
    const outer = isLast && win.behind.length > 1;
    removeKids(parent, first, stride, outer ? "" : merged);
    if (outer) {
      const next = win.behind[1] as Ref;
      setGap(next, merged + gapOf(next));
    }
  }

  /** Removes the only entry: the collection becomes `{}` or `[]`. */
  private empty(chain: Chain, first: number): void {
    const parentChain = chain.slice(0, -1);
    const parent = targetOf(parentChain);
    const mapping = parent.kind === MAPPING;
    if (isPair(parent)) {
      const { root: node } = this.parse("[", "{}", "]", 2);
      const step = parentChain[parentChain.length - 1] as Step;
      setKid(step.holder, step.i, node);
      return;
    }
    const block = !isFlow(parent);
    let column = 0;
    let comments = "";
    if (block) {
      const win = this.entryWindow(chain, first, mapping ? 2 : 1);
      const { text, head, ps } = win;
      column = this.column(parent);
      const start = mapping ? keyEntryStart(text, head, ps) : lastDash(text, head, ps);
      const lead = leadingComments(text, lineStart(text, start), column, false);
      if (onlyBlanksBefore(text, start)) comments = text.slice(lead, lineStart(text, start));
    }
    this.replace(parentChain, collectionItem(mapping), true);
    if (block) this.dropComments(parentChain, column, comments);
  }

  /**
   * The comments the last entry owned go with it: those below, indented deeper
   * than its key, and at the root those right above it.
   */
  private dropComments(chain: Chain, column: number, above: string): void {
    const win = this.window(chain);
    const { text } = win;
    const q = win.en;
    if (isBlankRange(text, q, lineEnd(text, q))) {
      const next = nextLine(text, q);
      const j = deeperComments(text, next, column);
      if (j > next) {
        // With no final line break, the break before the comment goes too.
        const a = j >= text.length && !/[\r\n]$/.test(text) ? q : next;
        spreadAfter(win.behind, text.slice(win.ext, a) + text.slice(j));
      }
    }
    if (above !== "" && chain.length === 1) {
      const ref = win.before[win.before.length - 1] as Ref;
      const gap = gapOf(ref);
      const at = gap.lastIndexOf(above);
      if (at >= 0) setGap(ref, gap.slice(0, at) + gap.slice(at + above.length));
    }
  }
}

// ---- helpers ------------------------------------------------------------------

/** A block scalar as a move takes it from where it was. */
export interface BlockSource {
  /** The header line, then each line break and the line after it, in turn. */
  readonly lines: readonly string[];
  /** The indentation of the content, and how much that is past the collection's. */
  readonly from: number;
  readonly indent: number;
  readonly value: string;
}

/** A content line of a block scalar, indented by `to` where it was by `from`. */
function reindented(line: string, from: number, to: number): string {
  // A line with nothing on it stays so at any depth.
  if (from === to || line === "") return line;
  if (line.length <= from && !/[^ ]/.test(line)) {
    // A line of spaces that are not content stays one.
    return " ".repeat(Math.max(0, Math.min(to, line.length + to - from)));
  }
  return " ".repeat(to) + line.slice(from);
}

interface Parsed {
  readonly root: Node;
  readonly from: number;
  readonly to: number;
}

interface Slot {
  readonly kind: "root" | "flow" | "map" | "seq";
  /** Past the `---`, `:` or `-` that leads to the node, or -1 without one. */
  readonly end: number;
}

interface Target {
  readonly a: number;
  readonly b: number;
  readonly prefix: string;
  readonly suffix: string;
}

/**
 * How many siblings are looked at for the quoting of a new entry, those before
 * it first. The number decides what is written, so changing it changes the text
 * that existing programs write. It also bounds the cost of adding to a long list.
 */
const NEARBY = 16;

const marker = /^\ufeff?---(?=[ \t\r\n]|$)/gm;
const header = /[|>](?:([1-9])([+-]?)|([+-]?)([1-9])?)/y;

/** The comment on the line of a block collection's properties. */
function headComment(node: Node): string {
  const props = propsOf(node);
  // From the first `#` of the first line, if a space or tab is before it.
  const at = props.search(/[#\r\n]/);
  if (props[at] !== "#" || blanksStart(props, at) === at) return "";
  return props.slice(blanksStart(props, at), lineEnd(props, at));
}

/**
 * Calls `visit` for every anchor and alias of a node, in document order, until
 * it returns true. `first` marks the node's own anchor.
 */
function walk(node: Node, visit: (name: string, alias: boolean, first: boolean) => boolean): void {
  const pending: Node[] = [node];
  for (;;) {
    const next = pending.pop();
    if (next === undefined) return;
    const { syn } = next;
    if (next.children !== undefined) {
      const anchor = anchorOfNode(next);
      if (anchor !== null && visit(anchor, false, next === node)) return;
      for (let i = sizeOf(next) - 1; i >= 0; i--) pending.push(peek(next, i));
      continue;
    }
    const stop = after(syn, next.rec);
    for (let rec = next.rec; rec < stop; rec++) {
      const kind = field(syn, rec, S.INFO) & 15;
      if (kind === S.ALIAS) {
        const name = S.anchorName(syn.text, field(syn, rec, S.START));
        if (visit(name, true, false)) return;
      } else {
        const at = field(syn, rec, S.ANCHOR);
        if (at >= 0 && visit(S.anchorName(syn.text, at), false, rec === node.rec)) return;
      }
    }
  }
}

/** The names that the aliases of a stream use. */
function aliasNames(syn: S.Syntax): Set<string> {
  const names = new Set<string>();
  for (let rec = 0; rec < syn.count; rec++) {
    if ((field(syn, rec, S.INFO) & 15) !== S.ALIAS) continue;
    names.add(S.anchorName(syn.text, field(syn, rec, S.START)));
  }
  return names;
}

function lastLeaf(node: Node): Node {
  let at = node;
  while ((at.kind === MAPPING || at.kind === SEQUENCE) && !isFlow(at)) {
    const size = sizeOf(at);
    if (size === 0) break;
    at = peek(at, size - 1);
  }
  return at;
}

function removeFlow(parent: Node, first: number, stride: number): void {
  const size = sizeOf(parent);
  const next = first + stride;
  const before = gapAt(parent, first);
  const after = gapAt(parent, next);
  let gap = after;
  if (before.includes("#") || after.includes("#")) {
    gap = aroundRemoved(before, after, next === size);
  } else if (next < size) {
    // Up to where the next entry starts, its `?` included.
    const mark = /\?[ \t\r\n]*$/;
    const theirs = mark.exec(after)?.[0] ?? "";
    gap = before.replace(mark, "") + theirs;
  }
  if (next === size && endsInQuestion(parent, first) && !/^[ \t\r\n]/.test(gap)) {
    gap = ` ${gap}`;
  }
  removeKids(parent, first, stride, gap);
}

/**
 * Whether the first `size` children of a flow collection end in an entry that is
 * a `?` and nothing more. It needs white space before a `,` or a closing
 * bracket [142, 150].
 */
function endsInQuestion(node: Node, size: number): boolean {
  if (size === 0) return false;
  let map = node;
  let count = size;
  if (node.kind === SEQUENCE) {
    map = peek(node, size - 1);
    if (!isPair(map)) return false;
    count = 2;
  }
  return (
    textOf(peek(map, count - 1)) === "" &&
    gapAt(map, count - 1) === "" &&
    textOf(peek(map, count - 2)) === "" &&
    gapAt(map, count - 2).endsWith("?")
  );
}

/** The children of a collection that was just parsed. */
function childList(node: Node): Node[] {
  return Array.from({ length: sizeOf(node) }, (_, i) => peek(node, i));
}

/** `text` without its last `,` that is not part of a comment. */
function withoutComma(text: string): string {
  let found = -1;
  for (let i = skipSeparation(text, 0); i < text.length; i = skipSeparation(text, i + 1)) {
    if (text.charCodeAt(i) === 0x2c) found = i;
  }
  return found < 0 ? text : text.slice(0, found) + text.slice(found + 1);
}

/**
 * What is left of the text before and after an entry of a flow collection that
 * holds comments, the entry removed. As in a block collection, the comment that
 * ends its line goes with it, and so do the comment lines right above it and the
 * deeper ones right below; the others belong to what stays.
 */
function aroundRemoved(before: string, separated: string, last: boolean): string {
  // The entry's comma may stand below comment lines, which stay.
  let after = separated;
  if (!last) {
    const comma = skipSeparation(after, 0);
    if (after.charCodeAt(comma) === 0x2c && hasBreak(after, 0, comma)) {
      after = after.slice(0, comma) + after.slice(comma + 1);
    }
  }
  const head = before.replace(/\?[ \t\r\n]*$/, (mark) => (mark.startsWith("?") ? "" : mark));
  const tail = /^[ \t]*(?:,[ \t]*)?(?:(?<![^ \t,])#[^\r\n]*)?/.exec(after)?.[0] ?? "";
  const rest = after.slice(tail.length);
  const line = lastBreak(head);
  const own = line >= 0 && isBlankRange(head, line, head.length);
  if (own && /^(?:\r|\n)/.test(rest)) {
    const column = head.length - line;
    let start = line;
    while (start > 0) {
      const above = prevLine(head, start);
      // The first line holds what comes before, so it stays.
      if (above === 0 || commentLine(head, above) < 0) break;
      start = above;
    }
    let stop = nextLine(after, tail.length);
    while (stop < after.length && commentLine(after, stop) > column) stop = nextLine(after, stop);
    const kept = head.slice(0, start);
    return (last ? withoutComma(kept) : kept) + after.slice(stop);
  }
  if (last) {
    // Without a comment, the comma and what follows it go with the entry.
    const kept = withoutComma(head);
    return kept !== head && !kept.includes("#") ? rest : kept + rest;
  }
  if (!rest.includes("#")) return head;
  return (/^[\r\n]/.test(rest) ? head.slice(0, blanksStart(head, head.length)) : head) + rest;
}

/** Whether a tag still describes the value, and reads back as exactly it. */
function tagSurvives(tag: string | null, item: Item): boolean {
  if (tag === null) return false;
  const string = item.kind === SCALAR_ITEM && !item.plain && item.tag !== BINARY;
  // A local or foreign tag stays on a string; on any other value it would
  // change what the value reads back as.
  if (!tag.startsWith(CORE)) return string;
  const plain = item.kind === SCALAR_ITEM && item.plain ? item.text : undefined;
  switch (tag.slice(CORE.length)) {
    case "str":
      return string;
    case "int":
      return plain !== undefined && /^-?[0-9]+$/.test(plain);
    case "float":
      return plain !== undefined && /^-?[0-9]*\.|^\.nan$/.test(plain);
    case "bool":
      return plain === "true" || plain === "false";
    case "null":
      return plain === "null";
    case "binary":
      return item.tag === BINARY;
    case "map":
      return item.kind === MAPPING_ITEM;
    case "seq":
      return item.kind === SEQUENCE_ITEM;
    default:
      return false;
  }
}

function isPlainString(value: string): boolean {
  return typeof resolvePlain(value, 0, value.length, Number.POSITIVE_INFINITY) === "string";
}

function isNullItem(item: Item): boolean {
  return item.kind === SCALAR_ITEM && item.plain && item.text === "null";
}

function isNullNode(node: Node): boolean {
  if (node.kind !== SCALAR) return false;
  const tag = tagOfNode(node);
  if (tag === null ? scalarStyle(node) !== S.PLAIN : tag !== `${CORE}null`) return false;
  const value = S.scalarValue(node.syn, node.rec);
  return value === "" || value === "~" || value === "null" || value === "Null" || value === "NULL";
}

/** Records an added key of a mapping, to be found by its text. */
function indexKey(map: Node, key: Node): void {
  if (key.kind !== SCALAR && key.kind !== ALIAS) return;
  const text = keyText(key.syn, key.rec);
  if (text === null) return;
  map.index ??= new Map();
  map.index.set(text, key);
}
