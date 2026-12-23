// Changes of one scalar are noted and written into the text only when something
// reads it. No caller may be able to tell: every call succeeds or fails as it
// would have, and every read sees all the changes made before it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Path, parseDocument, type YAMLDocument, YAMLError } from "oneyaml";
import { parseSyntax } from "../src/core/parser.ts";
import { Swaps } from "../src/core/swap.ts";
import { FIELDS, type Syntax } from "../src/core/syntax.ts";
import { resolveLimits } from "../src/limits.ts";

const source = [
  "# head\nversion: 2 # trailing\nservices:\n",
  ...Array.from(
    { length: 20 },
    (_, i) =>
      `  s${i}: # ${i}\n    replicas: 3\n    image: 'app:1.${i}'\n    tag: "v1"\n    ports: [80, 443]\n    on: {"a":"x", b: y, c: ~}\n    env:\n      - name: A\n        value: info\n    note: |\n      text\n\n    last: z\n`,
  ),
  "list:\n- 1\n- two\n- [three, 'four']\n---\nsecond: 1\nlast: end",
].join("");

/** Values that are noted, and ones that are left to the editor. */
const values: unknown[] = [
  0,
  7,
  -1,
  12345678,
  1.5,
  -0,
  Number.POSITIVE_INFINITY,
  Number.NaN,
  9007199254740993n,
  true,
  false,
  null,
  "word",
  "several plain words",
  "v1.2/x-y_z",
  "registry.example.com/app:12",
  "user@host:8080/path",
  "1.2.3",
  "12:30",
  "trailing:",
  "true",
  "null",
  "12",
  "",
  " padded ",
  "a: b",
  "a # b",
  "it's",
  'say "hi"',
  "back\\slash",
  "- item",
  "[x]",
  "two\nlines",
  "é",
  "*alias",
  "---",
  { k: [1] },
  [],
];

function random(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
}

/** The paths of everything in `value`. */
function paths(value: unknown, at: (string | number)[] = []): (string | number)[][] {
  if (value === null || typeof value !== "object") return [at];
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((item, i) => [i, item])
    : Object.entries(value);
  return [at, ...entries.flatMap(([key, item]) => paths(item, [...at, key]))];
}

/** What a call came to: what it returned, or why it was refused. */
function outcome(call: () => unknown): unknown {
  try {
    return { returned: call() };
  } catch (error) {
    if (!(error instanceof YAMLError)) return { thrown: String(error) };
    return { code: error.code, message: error.message };
  }
}

function everything(doc: YAMLDocument): unknown[] {
  return Array.from({ length: doc.documentCount }, (_, document) => doc.get([], { document }));
}

test("reads and edits mixed in any order see every edit before them", () => {
  const below = random(1);
  for (let run = 0; run < 8; run++) {
    const doc = parseDocument(source);
    // The text as it is after each call when something reads it every time.
    let text = source;
    for (let round = 0; round < 300; round++) {
      // A document that has just been opened has nothing noted.
      const fresh = parseDocument(text);
      const document = below(8) === 0 ? 1 : 0;
      const all = paths(fresh.get([], { document }));
      const leaves = all.filter((path) => path.length > 0);
      // Often one of a few paths, so that changes meet changes.
      const count = below(3) === 0 ? Math.min(leaves.length, 12) : leaves.length;
      const path: Path = leaves[below(count)] ?? ["version"];
      const value = values[below(values.length)];
      const context = `run ${run}, call ${round}: ${JSON.stringify([path, String(value), text])}`;
      const way = below(24);
      const call = (of: YAMLDocument): unknown => {
        if (way === 0) return of.delete(path, { document });
        if (way === 1) return of.set([...path, "added"], value, { document });
        if (way === 2) return of.set(["nothing", "here"], value, { document });
        if (way === 3) {
          const pointer = `/${path.join("/")}`;
          return of.patch([{ op: "replace", path: pointer, value: 4 }], { document });
        }
        if (way === 4) return of.mergePatch({ version: value });
        return of.set(path, value, { document });
      };
      assert.deepStrictEqual(
        outcome(() => call(doc)),
        outcome(() => call(fresh)),
        context,
      );
      text = fresh.toString();
      const read = below(16);
      if (read === 0) assert.equal(doc.toString(), text, context);
      if (read === 1) assert.deepStrictEqual(doc.toBytes(), fresh.toBytes(), context);
      if (read === 2) {
        assert.deepStrictEqual(
          outcome(() => doc.get(path, { document })),
          outcome(() => fresh.get(path, { document })),
          context,
        );
      }
      if (read === 3) assert.equal(doc.has(path, { document }), fresh.has(path, { document }));
    }
    assert.equal(doc.toString(), text);
    assert.deepStrictEqual(everything(doc), everything(parseDocument(text)));
  }
});

const limits = resolveLimits();

function records(syn: Syntax): number[] {
  return Array.from(syn.records.subarray(0, syn.count * FIELDS));
}

test("noted changes are written as a fresh parse of the new text reads", () => {
  const below = random(2);
  let syn = parseSyntax(source, limits);
  const swaps = new Swaps(syn);
  const targets: string[][] = [
    ["version"],
    ["list", "0"],
    ["list", "2", "1"],
    ...Array.from({ length: 20 }, (_, i) =>
      ["replicas", "image", "tag", "last"].map((key) => ["services", `s${i}`, key]),
    ).flat(),
    ...["ports/0", "ports/1", "on/a", "on/b", "env/0/value", "on/c"].map((end) => [
      "services",
      "s3",
      ...end.split("/"),
    ]),
  ];
  let noted = 0;
  for (let round = 0; round < 3000; round++) {
    const path = targets[below(targets.length)] as string[];
    if (swaps.set(0, path, values[below(values.length)], limits)) noted++;
    if (below(50) === 0 && swaps.pending) {
      syn = swaps.write();
      const full = parseSyntax(syn.text, limits);
      assert.equal(full.error, undefined, syn.text);
      assert.deepStrictEqual(records(syn), records(full), syn.text);
    }
  }
  // Many changes to one table, and none of them needed the editor.
  assert.ok(noted > 1500, `only ${noted} changes were noted`);
});

test("a change that could fail or reads differently is left to the editor", () => {
  const cases: [string, string[], unknown][] = [
    ["a: 1\n", ["b"], 2],
    ["a: 1\n", [], 2],
    ["a: 1\n", ["a"], { b: 2 }],
    ["a: 1\n", ["a"], "two\nlines"],
    ["a:\n", ["a"], 2],
    ["a: &x 1\n", ["a"], 2],
    ["a: !t 1\n", ["a"], 2],
    ["a: x\n  y\n", ["a"], 2],
    ["a: |\n  x\n", ["a"], 2],
    ["a: [1]\n", ["a"], 2],
    ["a: &x 1\nb: *x\n", ["b"], 2],
    ["a: &x {c: 1}\nb: *x\n", ["b", "c"], 2],
  ];
  for (const [text, path, value] of cases) {
    const swaps = new Swaps(parseSyntax(text, limits));
    assert.equal(swaps.set(0, path, value, limits), false, text);
    assert.equal(swaps.pending, false, text);
  }
});

test("documents that are not plain are edited as before", () => {
  for (const text of ["1.5: a\nb: 1\n", "? [k]\n: 1\nb: 1\n", "a: !!str x\nb: 1\n"]) {
    const doc = parseDocument(text);
    doc.set(["b"], 2);
    doc.set(["b"], 3);
    assert.equal(doc.toString(), text.replace("b: 1", "b: 3"));
  }
});

test("limits hold for noted changes", () => {
  const doc = parseDocument("a: 1\nb: 2\n", { limits: { maxInputBytes: 16 } });
  doc.set(["a"], 1000);
  doc.set(["b"], 2000);
  assert.throws(() => doc.set(["a"], 1000000), { code: "limit" });
  assert.equal(doc.toString(), "a: 1000\nb: 2000\n");
  const long = parseDocument("a: x\n", { limits: { maxScalarBytes: 3, maxNumberDigits: 3 } });
  assert.throws(() => long.set(["a"], "word"), { code: "limit" });
  assert.throws(() => long.set(["a"], 1234), { code: "limit" });
  long.set(["a"], 123);
  assert.equal(long.toString(), "a: 123\n");
});
