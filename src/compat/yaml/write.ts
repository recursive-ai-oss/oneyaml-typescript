// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// Node trees as YAML text, laid out as `yaml` lays it out.
import { textCost } from "../../core/cost.ts";
import type { Directives } from "./compose.ts";
import { createNode, REPEATED } from "./create.ts";
import type { Document } from "./document.ts";
import {
  type Alias,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  type Pair,
} from "./nodes.ts";
import { run, type Task } from "./run.ts";
import { CORE_TAG, type CustomTag } from "./schema.ts";
import {
  commentString,
  type Handles,
  type Place,
  type Prefix,
  type Report,
  type StringOptions,
  stringText,
} from "./string.ts";
import type { ToStringOptions } from "./types.ts";

/** Marks empty lines empty, a lone space `#`, and prefixes the rest with `#`. */
const hashed = (comment: string): string => comment.replace(/^(?!$)(?: $)?/gm, "#");

export function placeOf(doc: Document<any, boolean>, options: ToStringOptions): Place {
  const opt: StringOptions = Object.assign(
    {
      blockQuote: true,
      commentString: hashed,
      defaultKeyType: null,
      defaultStringType: "PLAIN",
      directives: null,
      doubleQuotedAsJSON: false,
      doubleQuotedMinMultiLineLength: 40,
      falseStr: "false",
      flowCollectionPadding: true,
      indent: 2,
      indentSeq: true,
      lineWidth: 80,
      minContentWidth: 20,
      nullStr: "null",
      simpleKeys: false,
      singleQuote: null,
      trailingComma: false,
      trueStr: "true",
      verifyAliasOrder: true,
    } satisfies StringOptions,
    doc.schema.toStringOptions,
    options,
  ) as StringOptions;
  const style = opt.collectionStyle;
  return {
    options: opt,
    schema: doc.schema,
    indent: "",
    indentStep: typeof opt.indent === "number" ? " ".repeat(opt.indent) : "  ",
    inFlow: style === "block" ? false : style === "flow" ? true : null,
    implicitKey: false,
    anchors: new Set(),
    handles: {},
  };
}

export function indentComment(comment: string, indent: string): string {
  if (/^\n+$/.test(comment)) return comment.substring(1);
  return indent ? comment.replace(/^(?! *$)/gm, indent) : comment;
}

export const lineComment = (text: string, indent: string, comment: string): string =>
  text.endsWith("\n")
    ? indentComment(comment, indent)
    : comment.includes("\n")
      ? `\n${indentComment(comment, indent)}`
      : (text.endsWith(" ") ? "" : " ") + comment;

export function checkAnchor(anchor: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: none may be in an anchor.
  if (/[\x00-\x19\s,[\]{}]/.test(anchor)) {
    throw new Error(
      `Anchor must not contain whitespace or control characters: ${JSON.stringify(anchor)}`,
    );
  }
}

// Looking a tag up takes time in proportion to its length, however many
// handles the document declares.
function prefixTree(directives: Directives | undefined): Prefix {
  const root: Prefix = { label: "", next: new Map() };
  const entries = Object.entries(directives?.tags ?? { "!!": CORE_TAG });
  for (let order = 0; order < entries.length; order++) {
    const [handle, prefix] = entries[order] as [string, string];
    let node = root;
    for (let at = 0; at < prefix.length; at += node.label.length) {
      const code = prefix.charCodeAt(at);
      let child = node.next.get(code);
      if (!child) {
        child = { label: prefix.slice(at), next: new Map() };
        node.next.set(code, child);
      } else {
        let same = 1;
        while (same < child.label.length && child.label[same] === prefix[at + same]) same++;
        if (same < child.label.length) {
          const rest = child;
          child = { label: rest.label.slice(0, same), next: new Map() };
          rest.label = rest.label.slice(same);
          child.next.set(rest.label.charCodeAt(0), rest);
          node.next.set(code, child);
        }
      }
      node = child;
    }
    if (node.handle === undefined) {
      node.handle = handle;
      node.order = order;
    }
  }
  return root;
}

/** A tag written with the first handle whose prefix it has. */
export function tagText(
  tag: string,
  directives: Directives | undefined,
  handles: Handles = {},
): string {
  handles.tree ??= prefixTree(directives);
  let node: Prefix | undefined = handles.tree;
  let found: Prefix | undefined;
  let length = 0;
  // A handle stands for a part of a tag only, never for all of it.
  for (let at = 0; node && at < tag.length; ) {
    if (node.handle !== undefined && (!found || (node.order as number) < (found.order as number))) {
      found = node;
      length = at;
    }
    node = node.next.get(tag.charCodeAt(at));
    if (node && !tag.startsWith(node.label, at)) break;
    at += node?.label.length ?? 0;
  }
  if (found) return found.handle + escapeTag(tag.substring(length));
  return tag[0] === "!" ? tag : `!<${tag}>`;
}

const escapeTag = (suffix: string): string =>
  suffix.replace(/[!,[\]{}]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);

/** Whether a number-like value is one an integer tag writes. */
const isInteger = (value: unknown): boolean => typeof value === "bigint" || Number.isInteger(value);

export function numberText(value: number | bigint, node: any): string {
  const { format, minFractionDigits, tag } = node;
  if (typeof value === "bigint" || isInteger(value)) {
    const radix = format === "HEX" ? 16 : format === "OCT" ? 8 : format === "BIN" ? 2 : 0;
    if (radix) {
      const legacy = node.legacy === true;
      const prefix = radix === 16 ? "0x" : radix === 2 ? "0b" : legacy ? "0" : "0o";
      if (value >= 0) return prefix + value.toString(radix);
      if (legacy) return `-${prefix}${value.toString(radix).substring(1)}`;
    }
    if (typeof value === "bigint") return String(value);
  }
  if (format === "TIME" && Number.isFinite(value)) return sexagesimal(value);
  const near = value as number;
  if (!Number.isFinite(near)) {
    return Number.isNaN(near) ? ".nan" : near < 0 ? "-.inf" : ".inf";
  }
  if (format === "EXP") return near.toExponential();
  let out = Object.is(near, -0) ? "-0" : JSON.stringify(near);
  if (
    !format &&
    minFractionDigits &&
    (!tag || tag === `${CORE_TAG}float`) &&
    /^-?\d/.test(out) &&
    !out.includes("e")
  ) {
    let dot = out.indexOf(".");
    if (dot < 0) {
      dot = out.length;
      out += ".";
    }
    out += "0".repeat(Math.max(0, minFractionDigits - (out.length - dot - 1)));
  }
  return out;
}

function sexagesimal(value: number | bigint): string {
  const big = typeof value === "bigint";
  let rest: any = value;
  let sign = "";
  if (rest < 0) {
    sign = "-";
    rest = -rest;
  }
  const sixty: any = big ? 60n : 60;
  const parts: any[] = [rest % sixty];
  if (rest < 60) parts.unshift(0);
  else {
    rest = (rest - parts[0]) / sixty;
    parts.unshift(rest % sixty);
    if (rest >= 60) {
      rest = (rest - parts[0]) / sixty;
      parts.unshift(rest);
    }
  }
  return (
    sign +
    parts
      .map((part) => String(part).padStart(2, "0"))
      .join(":")
      .replace(/000000\d*$/, "")
  );
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

const unresolved = (value: any): never => {
  const name = value?.constructor?.name ?? (value === null ? "null" : typeof value);
  throw new Error(`Tag not resolved for ${name} value`);
};

/** The caller's tag that writes this node, if one does. */
function customTag(node: any, place: Place): CustomTag | undefined {
  const { custom } = place.schema;
  if (custom.length === 0) return undefined;
  if (node.tag) return custom.find((tag) => tag.tag === node.tag);
  if (!isScalar(node)) return undefined;
  const value = node.value;
  if (value === null || typeof value !== "object") return undefined;
  return custom.find((tag) => !tag.collection && tag.identify?.(value));
}

/** The text of a scalar, without its anchor and tag. */
export function scalarText(node: any, place: Place, report: Report): string {
  const value: unknown = node.value;
  const { schema, options } = place;
  const custom = customTag(node, place);
  if (custom?.stringify) {
    const text = custom.stringify(
      node,
      place,
      () => {
        report.commented = true;
      },
      () => {
        report.kept = true;
      },
    );
    node[REPEATED]?.(textCost(text));
    return text;
  }
  const name = schema.name;
  if (name === "json") {
    if (typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value))) {
      return value.toString();
    }
    return JSON.stringify(value ?? null);
  }
  // Written bare wherever it merges, as `yaml` writes it.
  if (value === "<<" && schema.merge && !node.tag && (node.type ?? "PLAIN") === "PLAIN") {
    return value;
  }
  if (typeof value === "string") {
    // Under a tag of its own, any reading of the text is a string.
    return stringText(node, place, report, !custom);
  }
  if (name === "failsafe") return unresolved(value);
  switch (typeof value) {
    case "number":
    case "bigint":
      return numberText(value, name === "yaml-1.1" ? legacyNumber(node) : node);
    case "boolean": {
      const source: unknown = node.source;
      if (typeof source === "string") {
        const resolver = schema.match(source);
        if (resolver?.name === "bool" && resolver.resolve(source, false).value === value) {
          return source;
        }
      }
      return value ? options.trueStr : options.falseStr;
    }
  }
  if (value === null || value === undefined) {
    const source: unknown = node.source;
    return typeof source === "string" && /^(?:~|[Nn]ull|NULL)?$/.test(source)
      ? source
      : options.nullStr;
  }
  if (value instanceof Date && (schema.timestamps || node.tag === `${CORE_TAG}timestamp`)) {
    return value.toISOString().replace(/(T00:00:00)?\.000Z$/, "");
  }
  if (value instanceof Uint8Array && (schema.binary || node.tag === `${CORE_TAG}binary`)) {
    let text = base64(value);
    const type = node.type ?? "BLOCK_LITERAL";
    if (type !== "QUOTE_DOUBLE") {
      const width = Math.max(options.lineWidth - place.indent.length, options.minContentWidth);
      const lines: string[] = [];
      for (let i = 0; i < text.length; i += width) lines.push(text.substr(i, width));
      text = lines.join(type === "BLOCK_LITERAL" ? "\n" : " ");
    }
    return stringText({ value: text, type, comment: node.comment }, place, report, false);
  }
  if (typeof value === "symbol" && value.description === "<<") return "<<";
  return unresolved(value);
}

const legacyNumber = (node: any): any => ({
  format: node.format,
  minFractionDigits: node.minFractionDigits,
  tag: node.tag,
  legacy: true,
});

/** The tag a node is written with, if it needs one. */
function tagFor(node: any, place: Place): string | null {
  if (node.tag) return node.tag;
  if (!isScalar(node)) return null;
  if (node.value instanceof Uint8Array && place.schema.binary) return `${CORE_TAG}binary`;
  const custom = customTag(node, place);
  return custom && !custom.default ? custom.tag : null;
}

/** A value that is not a node, as one. */
function asNode(value: unknown, doc: Document<any, boolean>): any {
  return isNode(value) || isPair(value) ? value : createNode(value, doc.schema, undefined, {});
}

/** Writes a node or pair. */
export function* writeItem(
  doc: Document<any, boolean>,
  input: unknown,
  place: Place,
  report: Report,
): Task<string> {
  if (isPair(input))
    return (yield writePair(doc, input as Pair<any, any>, place, report)) as string;
  if (isAlias(input)) {
    const alias = input as Alias;
    checkAnchor(alias.source);
    if (place.options.verifyAliasOrder && !place.anchors.has(alias.source)) {
      throw new Error(
        `Unresolved alias (the anchor must be set before the alias): ${alias.source}`,
      );
    }
    return place.implicitKey ? `*${alias.source} ` : `*${alias.source}`;
  }
  const node = asNode(input, doc);
  if (isAlias(node) || isPair(node)) {
    return (yield writeItem(doc, node, place, report)) as string;
  }

  const props: string[] = [];
  const { anchor } = node as { anchor?: string };
  if (anchor) {
    checkAnchor(anchor);
    place.anchors.add(anchor);
    props.push(`&${anchor}`);
  }
  const tag = tagFor(node, place);
  if (tag) props.push(tagText(tag, doc.directives, place.handles));
  const head = props.join(" ");
  if (head) place.indentAtStart = (place.indentAtStart ?? 0) + head.length + 1;

  let text: string;
  if (isScalar(node)) text = scalarText(node, place, report);
  else {
    const custom = customTag(node, place);
    text = custom?.stringify
      ? custom.stringify(node as never, place)
      : ((yield writeCollection(doc, node, place, report)) as string);
  }
  if (!head) return text;
  return isScalar(node) || text[0] === "{" || text[0] === "["
    ? `${head} ${text}`
    : `${head}\n${place.indent}${text}`;
}

const allNull = (items: unknown[], scalars: boolean): boolean =>
  items.every((item) => {
    if (!isPair(item)) return false;
    const value = item.value as any;
    return (
      value == null ||
      (scalars &&
        isScalar(value) &&
        value.value == null &&
        !value.commentBefore &&
        !value.comment &&
        !value.tag)
    );
  });

function* writeCollection(
  doc: Document<any, boolean>,
  node: any,
  given: Place,
  report: Report,
): Task<string> {
  let place = given;
  if (isMap(node)) {
    for (const item of node.items) {
      if (!isPair(item)) {
        throw new Error(`Map items must all be pairs; found ${JSON.stringify(item)} instead`);
      }
    }
    const set = node.tag === `${CORE_TAG}set`;
    if (!place.allNullValues && allNull(node.items, set)) {
      place = { ...place, allNullValues: true };
    }
  }
  const map = isMap(node);
  const itemIndent = map ? place.indent : `${place.indent}  `;
  const flow = place.inFlow ?? node.flow;
  return (yield flow
    ? writeFlow(doc, node, place, itemIndent)
    : writeBlock(doc, node, place, itemIndent, report)) as string;
}

/** The comments and blank line that come before an item. */
function before(item: any): { node: any; spaced: boolean; comment: string | null | undefined } {
  const node = isNode(item) ? item : isPair(item) && isNode(item.key) ? item.key : null;
  const own = node as any;
  return { node, spaced: !!own?.spaceBefore, comment: own?.commentBefore };
}

function addCommentBefore(
  place: Place,
  indent: string,
  lines: string[],
  comment: string | null | undefined,
  kept: boolean,
): void {
  let text = comment;
  if (text && kept) text = text.replace(/^\n+/, "");
  if (text) lines.push(indentComment(commentString(place, text), indent).trimStart());
}

function* writeBlock(
  doc: Document<any, boolean>,
  node: any,
  place: Place,
  itemIndent: string,
  report: Report,
): Task<string> {
  const { indent } = place;
  const map = isMap(node);
  let kept = false;
  const lines: string[] = [];
  for (const item of node.items as any[]) {
    const lead = before(item);
    if (!kept && lead.spaced) lines.push("");
    addCommentBefore(place, indent, lines, lead.comment, kept);
    let comment: string | null = isNode(item) ? ((item as any).comment ?? null) : null;
    kept = false;
    const child: Report = {};
    let text = (yield writeItem(doc, item, { ...place, indent: itemIndent }, child)) as string;
    if (child.commented) comment = null;
    if (child.kept) kept = true;
    if (comment) text += lineComment(text, itemIndent, commentString(place, comment));
    if (kept && comment) kept = false;
    lines.push(map ? text : `- ${text}`);
  }
  let out: string;
  if (lines.length === 0) {
    out = map ? "{}" : "[]";
  } else {
    out = lines[0] as string;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i] as string;
      out += line ? `\n${indent}${line}` : "\n";
    }
  }
  if (node.comment) {
    out += `\n${indentComment(commentString(place, node.comment), indent)}`;
    report.commented = true;
  } else if (kept) report.kept = true;
  return out;
}

function* writeFlow(
  doc: Document<any, boolean>,
  node: any,
  place: Place,
  indentOfItems: string,
): Task<string> {
  const { indent, indentStep, options } = place;
  const map = isMap(node);
  const itemIndent = indentOfItems + indentStep;
  let breaks = false;
  let atValue = 0;
  const lines: string[] = [];
  const items = node.items as any[];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let comment: string | null = null;
    const lead = before(item);
    if (lead.spaced) lines.push("");
    addCommentBefore(place, indent, lines, lead.comment, false);
    if (isNode(item)) comment = (item as any).comment ?? null;
    else if (isPair(item)) {
      const key = lead.node as any;
      if (key?.comment) breaks = true;
      const value = item.value as any;
      if (isNode(value)) {
        if ((value as any).comment) comment = (value as any).comment;
        if ((value as any).commentBefore) breaks = true;
      } else if (value == null && key?.comment) comment = key.comment;
    }
    if (comment) breaks = true;
    const child: Report = {};
    let text = (yield writeItem(
      doc,
      item,
      { ...place, indent: itemIndent, inFlow: true },
      child,
    )) as string;
    if (child.commented) comment = null;
    breaks ||= lines.length > atValue || text.includes("\n");
    // A `?` with nothing after it needs its space before a `,`.
    if (i < items.length - 1) text += text === "?" ? " ," : ",";
    else if (options.trailingComma) {
      if (options.lineWidth > 0) {
        breaks ||=
          lines.reduce((sum, line) => sum + line.length + 2, 2) + text.length + 2 >
          options.lineWidth;
      }
      if (breaks) text += text === "?" ? " ," : ",";
    }
    if (comment) text += lineComment(text, itemIndent, commentString(place, comment));
    lines.push(text);
    atValue = lines.length;
  }
  const open = map ? "{" : "[";
  const close = map ? "}" : "]";
  if (lines.length === 0) return open + close;
  if (!breaks) {
    const length = lines.reduce((sum, line) => sum + line.length + 2, 2);
    breaks = options.lineWidth > 0 && length > options.lineWidth;
  }
  if (breaks) {
    let out = open;
    for (const line of lines) out += line ? `\n${indentStep}${indent}${line}` : "\n";
    return `${out}\n${indent}${close}`;
  }
  const padding = options.flowCollectionPadding ? " " : "";
  // Likewise before the closing bracket.
  if (!padding && lines[lines.length - 1] === "?") lines[lines.length - 1] = "? ";
  return `${open}${padding}${lines.join(" ")}${padding}${close}`;
}

function* writePair(
  doc: Document<any, boolean>,
  pair: Pair<any, any>,
  outer: Place,
  report: Report,
): Task<string> {
  const { indent, indentStep, allNullValues } = outer;
  const { indentSeq, simpleKeys } = outer.options;
  const key: any = pair.key;
  let value: any = pair.value;
  let keyComment: string | null = (isNode(key) && (key as any).comment) || null;
  if (simpleKeys) {
    if (keyComment) throw new Error("With simple keys, key nodes cannot have comments");
    if (isCollection(key) || (!isNode(key) && typeof key === "object")) {
      throw new Error("With simple keys, collection cannot be used as a key value");
    }
  }
  let explicit =
    !simpleKeys &&
    (!key ||
      (keyComment && value == null && !outer.inFlow) ||
      isCollection(key) ||
      (isScalar(key)
        ? key.type === "BLOCK_FOLDED" || key.type === "BLOCK_LITERAL"
        : typeof key === "object"));
  const place: Place = {
    ...outer,
    allNullValues: false,
    implicitKey: !explicit && (simpleKeys || !allNullValues),
    indent: indent + indentStep,
  };
  const keyReport: Report = {};
  let out = (yield writeItem(doc, key, place, keyReport)) as string;
  if (!explicit && !place.inFlow && out.length > 1024) {
    if (simpleKeys) {
      throw new Error(
        "With simple keys, single line scalar must not span more than 1024 characters",
      );
    }
    explicit = true;
  }
  if (place.inFlow) {
    if (allNullValues || value == null) {
      if (keyReport.commented) report.commented = true;
      return out === "" ? "?" : explicit ? `? ${out}` : out;
    }
  } else if ((allNullValues && !simpleKeys) || (value == null && explicit)) {
    out = `? ${out}`;
    if (keyComment && !keyReport.commented) {
      out += lineComment(out, place.indent, commentString(place, keyComment));
    } else if (keyReport.kept) report.kept = true;
    return out;
  }
  if (keyReport.commented) keyComment = null;
  if (explicit) {
    if (keyComment) out += lineComment(out, place.indent, commentString(place, keyComment));
    out = `? ${out}\n${indent}:`;
  } else {
    out = `${out}:`;
    if (keyComment) out += lineComment(out, place.indent, commentString(place, keyComment));
  }

  let spaced = false;
  let commentBefore: string | null | undefined = null;
  let valueComment: string | null | undefined = null;
  if (isNode(value)) {
    spaced = !!(value as any).spaceBefore;
    commentBefore = (value as any).commentBefore;
    valueComment = (value as any).comment;
  } else if (value && typeof value === "object") {
    value = asNode(value, doc);
  }
  place.implicitKey = false;
  if (!explicit && !keyComment && isScalar(value)) place.indentAtStart = out.length + 1;
  if (
    !indentSeq &&
    indentStep.length >= 2 &&
    !place.inFlow &&
    !explicit &&
    isSeq(value) &&
    !value.flow &&
    !value.tag &&
    !value.anchor
  ) {
    // The `- ` counts as indentation.
    place.indent = place.indent.substring(2);
  }
  const valueReport: Report = {};
  const text = (yield writeItem(doc, value, place, valueReport)) as string;
  let space = " ";
  if (keyComment || spaced || commentBefore) {
    space = spaced ? "\n" : "";
    if (commentBefore) {
      space += `\n${indentComment(commentString(place, commentBefore), place.indent)}`;
    }
    if (text === "" && !place.inFlow) {
      if (space === "\n" && valueComment) space = "\n\n";
    } else {
      space += `\n${place.indent}`;
    }
  } else if (!explicit && isCollection(value)) {
    const first = text[0];
    const newline = text.indexOf("\n");
    const broken = newline !== -1;
    const flow = place.inFlow ?? (value as any).flow ?? (value as any).items.length === 0;
    if (broken || !flow) {
      let propsLine = false;
      if (broken && (first === "&" || first === "!")) {
        let sp = text.indexOf(" ");
        if (first === "&" && sp !== -1 && sp < newline && text[sp + 1] === "!") {
          sp = text.indexOf(" ", sp + 1);
        }
        if (sp === -1 || newline < sp) propsLine = true;
      }
      if (!propsLine) space = `\n${place.indent}`;
    }
  } else if (text === "" || text[0] === "\n") {
    space = "";
  }
  out += space + text;
  if (place.inFlow) {
    if (valueReport.commented) report.commented = true;
  } else if (valueComment && !valueReport.commented) {
    out += lineComment(out, place.indent, commentString(place, valueComment));
  } else if (valueReport.kept) report.kept = true;
  return out;
}

/** A collection key as the property name it becomes. */
export function keyString(
  key: unknown,
  doc: Document<any, boolean>,
  anchors: Set<string>,
  handles: Handles,
): string {
  const place = placeOf(doc, {});
  place.anchors = anchors;
  place.handles = handles;
  place.inFlow = true;
  return run(writeItem(doc, key, place, {}));
}

/** `%YAML` and `%TAG` lines a new document needs. */
function directiveLines(doc: Document<any, boolean>): string {
  const directives = doc.directives;
  if (!directives) return "";
  const lines: string[] = [];
  if (directives.yaml.explicit) lines.push(`%YAML ${directives.yaml.version}`);
  for (const [handle, prefix] of Object.entries(directives.tags)) {
    if (handle !== "!!" || prefix !== CORE_TAG) lines.push(`%TAG ${handle} ${prefix}`);
  }
  return lines.join("\n");
}

export function writeDocument(doc: Document<any, boolean>, options: ToStringOptions): string {
  const lines: string[] = [];
  let hasDirectives = options.directives === true;
  if (options.directives !== false && doc.directives) {
    const head = directiveLines(doc);
    if (head) {
      lines.push(head);
      hasDirectives = true;
    } else if (doc.directives.docStart) hasDirectives = true;
  }
  if (hasDirectives) lines.push("---");
  const place = placeOf(doc, options);
  if (doc.commentBefore) {
    if (lines.length !== 1) lines.unshift("");
    lines.unshift(indentComment(commentString(place, doc.commentBefore), ""));
  }
  let kept = false;
  let contentComment: string | null | undefined = null;
  const contents: any = doc.contents;
  if (contents) {
    if (isNode(contents)) {
      const node = contents as any;
      if (node.spaceBefore && hasDirectives) lines.push("");
      if (node.commentBefore) {
        lines.push(indentComment(commentString(place, node.commentBefore), ""));
      }
      // A block scalar followed by a comment has to be indented.
      place.forceBlockIndent = !!doc.comment;
      contentComment = node.comment;
    }
    const report: Report = {};
    let body = run(writeItem(doc, contents, place, report));
    if (report.commented) contentComment = null;
    else if (!contentComment && report.kept) kept = true;
    if (contentComment) body += lineComment(body, "", commentString(place, contentComment));
    if ((body[0] === "|" || body[0] === ">") && lines[lines.length - 1] === "---") {
      lines[lines.length - 1] = `--- ${body}`;
    } else lines.push(body);
  } else {
    lines.push(run(writeItem(doc, contents, place, {})));
  }
  if (doc.directives?.docEnd) {
    if (doc.comment) {
      const comment = commentString(place, doc.comment);
      if (comment.includes("\n")) lines.push("...", indentComment(comment, ""));
      else lines.push(`... ${comment}`);
    } else lines.push("...");
  } else {
    let comment = doc.comment;
    if (comment && kept) comment = comment.replace(/^\n+/, "");
    if (comment) {
      if ((!kept || contentComment) && lines[lines.length - 1] !== "") lines.push("");
      lines.push(indentComment(commentString(place, comment), ""));
    }
  }
  return `${lines.join("\n")}\n`;
}
