// An edit reads again only the entries around what it changed. What that gives
// has to be, record for record, what reading the whole new text gives. This is
// a matter of the parser alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSyntax as parseSource } from "../src/core/parser.ts";
import { keysOf } from "../src/core/read.ts";
import { reparse as reparseSource } from "../src/core/reparse.ts";
import { FIELDS, INFO, MAPPING_START, type Syntax, TAG_ID } from "../src/core/syntax.ts";
import { cacheOf, entriesOf, isStart } from "../src/core/tree.ts";
import { parseSyntax, reparse, resolveLimits } from "./support.ts";

const limits = resolveLimits();

/** The records, a tag named rather than numbered: the numbering may differ. */
function records(syn: Syntax): (number | string | undefined)[] {
  return Array.from(syn.records.subarray(0, syn.count * FIELDS), (value, i) =>
    i % FIELDS === TAG_ID ? syn.tags[value] : value,
  );
}

/** Reparses `after` from `before` and compares; whether it was done locally. */
function check(before: Syntax, after: string): boolean {
  // Applying a change writes into the table, and `before` is used again.
  const found = reparse({ ...before, records: before.records.slice() }, after, limits);
  if (found === undefined) return false;
  const syn = found.apply(true);
  const full = parseSyntax(after, limits);
  const context = JSON.stringify([before.text, after]);
  assert.equal(full.error, undefined, context);
  assert.deepStrictEqual(records(syn), records(full), context);
  checkCarried(before, after, context);
  return true;
}

/**
 * What was known of the old table and is kept for the new one has to be what
 * would be learnt from the new one.
 */
function checkCarried(before: Syntax, after: string, context: string): void {
  const old = { ...before, records: before.records.slice() };
  entriesOf(old, -1);
  for (let rec = 0; rec < old.count; rec++) {
    if (!isStart(old, rec)) continue;
    entriesOf(old, rec);
    if (((old.records[rec * FIELDS + INFO] as number) & 15) === MAPPING_START) keysOf(old, rec);
  }
  const syn = reparseSource(old, after, limits)?.apply(true);
  assert.ok(syn !== undefined, context);
  const { entries, keys } = cacheOf(syn);
  const full = parseSource(after, limits);
  for (const [holder, list] of entries) {
    assert.deepStrictEqual(Array.from(list), Array.from(entriesOf(full, holder)), context);
  }
  for (const [holder, map] of keys) assert.deepStrictEqual(map, keysOf(full, holder), context);
}

const sources = [
  "a: 1\nb:\n  c: |\n    x\n\n  d: >+\n    y\n\n  e: 2\nf:\n- g: 1\n  h: 2\n- - i\n  - j\n-\n- k:\n  - l\n  - m\n  n: o\np: q\n",
  '# c\r\nversion: 2\r\nservices:\r\n  a:\r\n    b: [1, 2]\r\n    c: "x\r\n      y"\r\n  d:\r\n    e: plain\r\n      more\r\n\r\n    f: |2\r\n        ind\r\n  g: &q\r\n    h:\r\n  i: *q\r\nz: {a: 1,\r\n  b: 2}\r\nw: last',
  "- a\n- b: 1\n  ? c\n  : d\n  e: f\n-\n  - x\n  -\n    y: !t 1\n    z:\n- |\n  t\n- u\n...\n",
  "%YAML 1.2\n---\nk:\n  l: 1\n  m:\n    n: !!int 2\n    o: 3\n  p: 4\n# between\n---\nq:\n  r: 1\n  s: 2\n--- |\n  x\n",
  "top:\n  middle:\n    first: 1\n    last:\n      - x\n      - y: |+\n          z\n\n",
  "a: 1\nb: |\n  x\n\t\n# c\n",
  // Collections large enough for what is known of them to be kept.
  `m:\n${Array.from({ length: 24 }, (_, i) => `  k${i}:\n    - ${i}\n    - x\n`).join("")}s:\n${"- a: 1\n  b: 2\n".repeat(20)}`,
];

const pieces = [
  ...["a", "1", " ", "  ", "\n", "\n  ", "\n    ", ": ", "- ", "? ", "# c", "|", ">", "|+", '"'],
  ...["'", "[", "]", "{", "}", ",", "&x ", "*x", "*q", "!t ", "!!int ", "---", "...", "\t", "\r"],
  ...["\uFEFF", "x: y\n", "- z\n", "  q: r\n", "\n\n", "%TAG ! a\n"],
];

test("reading around a change gives what reading everything gives", () => {
  let seed = 1;
  const below = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  /** A line or two removed or repeated, or a piece of text put somewhere. */
  const change = (text: string): string => {
    const lines = text.split(/(?<=\n)/);
    const way = below(4);
    if (way === 0) {
      lines.splice(below(lines.length), 1 + below(2));
      return lines.join("");
    }
    if (way === 1) {
      const from = below(lines.length);
      lines.splice(below(lines.length + 1), 0, ...lines.slice(from, from + 1 + below(2)));
      return lines.join("");
    }
    const at = below(text.length + 1);
    const piece = below(3) === 0 ? "" : (pieces[below(pieces.length)] as string);
    return text.slice(0, at) + piece + text.slice(at + (below(2) === 0 ? below(5) : 0));
  };
  let local = 0;
  for (const source of sources) {
    const first = parseSyntax(source, limits);
    assert.equal(first.error, undefined, source);
    let current = first;
    for (let round = 0; round < 3000; round++) {
      if (below(8) === 0) current = first;
      const text = change(current.text);
      if (text === current.text) continue;
      if (check(current, text)) local++;
      const next = parseSyntax(text, limits);
      if (next.error === undefined) current = next;
    }
  }
  // The comparison above has to have had something to compare.
  assert.ok(local > 2000, `only ${local} changes were read locally`);
});

const service = (i: number): string =>
  `  svc-${i}: # service ${i}\n    replicas: 3\n    env: &env${i}\n      - LOG: info\n    note: |\n      text\n`;

test("how much is read again does not grow with the document", () => {
  const count = 2000;
  const source = `version: 2\nservices:\n${Array.from({ length: count }, (_, i) => service(i)).join("")}`;
  const syn = parseSyntax(source, limits);
  const changes: [string, string][] = [
    [
      "a value in the middle",
      source.replace(
        "svc-1000: # service 1000\n    replicas: 3",
        "svc-1000: # service 1000\n    replicas: 4",
      ),
    ],
    ["a value in the last entry", source.replace(/replicas: 3(?![\s\S]*replicas)/, "replicas: 4")],
    ["an entry appended", `${source}${service(count)}`],
    ["an entry removed", source.replace(service(1000), "")],
    ["the first entry of a nested mapping removed", source.replace(service(0), "")],
    ["the first key", source.replace("version: 2", "version: 3")],
  ];
  for (const [name, text] of changes) {
    const found = reparse(syn, text, limits);
    assert.ok(found !== undefined && check(syn, text), name);
    assert.ok(found.read.count < 80, `${name}: ${found.read.count} of ${syn.count} records read`);
  }
});
