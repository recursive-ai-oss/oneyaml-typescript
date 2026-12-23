// Writing into a stream with no document, and into parents that are missing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDocument, Tagged, type YAMLDocument, YAMLError } from "oneyaml";

function values(doc: YAMLDocument): unknown[] {
  return Array.from({ length: doc.documentCount }, (_, document) => doc.get([], { document }));
}

/** The text after `edit`, checked against a fresh parse of the whole of it. */
function edited(source: string, edit: (doc: YAMLDocument) => void): string {
  const doc = parseDocument(source);
  edit(doc);
  const result = doc.toString();
  const fresh = parseDocument(result);
  assert.equal(doc.documentCount, fresh.documentCount, JSON.stringify(result));
  assert.deepStrictEqual(values(doc), values(fresh), JSON.stringify(result));
  return result;
}

function refused(source: string, category: string, edit: (doc: YAMLDocument) => void): string {
  const doc = parseDocument(source);
  const before = values(doc);
  let message = "";
  assert.throws(
    () => edit(doc),
    (error) => {
      assert.ok(error instanceof YAMLError, String(error));
      assert.equal(error.code, category, error.message);
      message = error.message;
      return true;
    },
  );
  assert.equal(doc.toString(), source);
  assert.deepStrictEqual(values(doc), before);
  return message;
}

const set = (path: (string | number)[], value: unknown) => (doc: YAMLDocument) =>
  doc.set(path, value);

/** Streams with no document, and what stands before and after a new `a: 1`. */
const empty: [source: string, expected: string][] = [
  ["", "a: 1\n"],
  ["\n", "\na: 1\n"],
  ["\r\n", "\r\na: 1\r\n"],
  ["# head\n", "# head\na: 1\n"],
  ["# head", "# head\na: 1"],
  ["# head\n\n", "# head\n\na: 1\n"],
  ["# head\r\n# more\r\n", "# head\r\n# more\r\na: 1\r\n"],
  ["# head\r\n# more", "# head\r\n# more\r\na: 1"],
  ["  # indented\n", "  # indented\na: 1\n"],
  ["   ", "   \na: 1"],
  ["\t\n", "\t\na: 1\n"],
  ["\uFEFF", "\uFEFFa: 1\n"],
  ["\uFEFF# head\r\n", "\uFEFF# head\r\na: 1\r\n"],
  ["# head\n\uFEFF", "# head\n\uFEFFa: 1\n"],
  ["...\n", "...\na: 1\n"],
  ["...", "...\na: 1"],
  ["# head\n...\n# tail\n", "# head\n...\n# tail\na: 1\n"],
];

test("the first document of a stream is written after what is there", () => {
  for (const [source, expected] of empty) {
    const edits: ((doc: YAMLDocument) => void)[] = [
      set(["a"], 1),
      set([], { a: 1 }),
      (doc) => doc.patch([{ op: "add", path: "", value: { a: 1 } }]),
      (doc) => doc.patch([{ op: "replace", path: "", value: { a: 1 } }]),
      (doc) => doc.mergePatch({ a: 1, gone: null }),
    ];
    for (const edit of edits) assert.equal(edited(source, edit), expected, JSON.stringify(source));
  }
});

test("any value can be the first document", () => {
  const cases: [unknown, string][] = [
    [1, "1\n"],
    [null, "null\n"],
    ["text", "text\n"],
    ["true", "'true'\n"],
    ["---", "'---'\n"],
    ["two\nlines\n", '"two\\nlines\\n"\n'],
    [{}, "{}\n"],
    [[], "[]\n"],
    [[1, { b: 2 }], "- 1\n- b: 2\n"],
    [{ a: { b: [1] }, c: "x\ny\n" }, "a:\n  b:\n    - 1\nc: |\n  x\n  y\n"],
    [new Tagged("!t", "x"), "!t x\n"],
    [new Tagged("!t", { a: 1 }), "!t\na: 1\n"],
  ];
  for (const [value, expected] of cases) {
    assert.equal(edited("", set([], value)), expected);
    assert.equal(edited("# c\n", set([], value)), `# c\n${expected}`);
  }
  // A file without a last line break stays without one, as after any addition,
  // unless a block scalar at its end needs one for the breaks of its value.
  assert.equal(edited("# c", set(["a"], "x")), "# c\na: x");
  assert.equal(edited("# c", set(["a"], "x\n")), "# c\na: |\n  x\n");
  assert.equal(edited("# c", set(["a"], "x\n\n")), "# c\na: |+\n  x\n\n");
});

test("a JSON Patch builds on the document that its first add made", () => {
  const operations = [
    { op: "add", path: "", value: { a: { b: 1 } } },
    { op: "add", path: "/a/c", value: [] },
    { op: "copy", from: "/a/b", path: "/a/c/-" },
    { op: "test", path: "/a/c/0", value: 1 },
    { op: "move", from: "/a/b", path: "/d" },
  ] as const;
  const result = edited("# h\n", (doc) => doc.patch(operations));
  // The list was written empty, and takes its item as such a list does.
  assert.equal(result, "# h\na:\n  c: [1]\nd: 1\n");
  const replaced = edited("# h\n", (doc) =>
    doc.patch([
      { op: "add", path: "", value: { a: 1 } },
      { op: "remove", path: "/a" },
    ]),
  );
  // A comment right above the only entry goes with it, as anywhere at the root.
  assert.equal(replaced, "{}\n");
  const again = edited("", (doc) =>
    doc.patch([
      { op: "add", path: "", value: "x" },
      { op: "add", path: "", value: [1] },
    ]),
  );
  assert.equal(again, "- 1\n");
});

test("what does not make a document leaves the stream without one", () => {
  const source = "# h\n";
  for (const operations of [
    [{ op: "add", path: "/a/b", value: 1 }],
    [{ op: "add", path: "/0", value: 1 }],
    [{ op: "copy", from: "", path: "/a" }],
  ] as const) {
    refused(source, "patch-path", (doc) => doc.patch(operations));
  }
  refused(source, "patch-test", (doc) =>
    doc.patch([
      { op: "add", path: "", value: { a: 1 } },
      { op: "test", path: "/a", value: 2 },
    ]),
  );
  refused(source, "patch-path", set([0], 1));
  refused(source, "patch-path", set(["a", 0], 1));
  assert.equal(parseDocument(source).delete(["a"]), false);
  refused(source, "patch-path", (doc) => doc.set(["a"], 1, { document: 1 }));
  for (const nothing of [{}, { a: null }]) {
    assert.equal(
      edited(source, (doc) => doc.mergePatch(nothing)),
      source,
    );
  }
  assert.equal(
    edited(source, (doc) => doc.patch([])),
    source,
  );
  assert.equal(
    edited(source, (doc) => doc.mergePatch({ a: { b: null } })),
    "# h\na: {}\n",
  );
});

test("bytes keep their encoding and mark when the first document is written", () => {
  const units = (text: string) => new Uint8Array(Buffer.from(text, "utf16le"));
  const doc = parseDocument(units("\uFEFF# h\r\n"));
  doc.set(["a"], 1);
  assert.deepStrictEqual(doc.toBytes(), units("\uFEFF# h\r\na: 1\r\n"));
});

test("later edits of a new document are edits like any other", () => {
  const doc = parseDocument("# h\n");
  doc.set(["a", "b"], 1);
  doc.set(["a", "b"], 2);
  doc.set(["c"], 3);
  doc.delete(["c"]);
  assert.equal(doc.documentCount, 1);
  assert.equal(doc.toString(), "# h\na:\n  b: 2\n");
});

test("set creates the mappings that are missing", () => {
  const port = set(["server", "tls", "port"], 443);
  const cases: [source: string, expected: string][] = [
    ["a: 1\n", "a: 1\nserver:\n  tls:\n    port: 443\n"],
    ["a: 1", "a: 1\nserver:\n  tls:\n    port: 443"],
    [
      "\uFEFF# h\r\na:\r\n    b: 1 # c\r\n# f\r\n...\r\n",
      "\uFEFF# h\r\na:\r\n    b: 1 # c\r\nserver:\r\n    tls:\r\n        port: 443\r\n# f\r\n...\r\n",
    ],
    [
      "%TAG !e! tag:e,2000:\n---\na: !e!x 1\n",
      "%TAG !e! tag:e,2000:\n---\na: !e!x 1\nserver:\n  tls:\n    port: 443\n",
    ],
    ["server: {}\n", "server: {tls: {port: 443}}\n"],
    ["{a: 1}\n", "{a: 1, server: {tls: {port: 443}}}\n"],
    ["server:\n  host: x\n", "server:\n  host: x\n  tls:\n    port: 443\n"],
  ];
  for (const [source, expected] of cases) {
    assert.equal(edited(source, port), expected, JSON.stringify(source));
  }
  assert.equal(edited("- a: 1\n", set([0, "b", "c"], 2)), "- a: 1\n  b:\n    c: 2\n");
  assert.equal(edited("[x: 1]\n", set([0, "b", "c"], 2)), "[{x: 1, b: {c: 2}}]\n");
  assert.equal(
    edited("a: 1\n---\nb: 2\n", (doc) => doc.set(["c", "d"], 3, { document: 1 })),
    "a: 1\n---\nb: 2\nc:\n  d: 3\n",
  );
  // A number as the last step is a key of a mapping that is there.
  assert.equal(edited("a: {}\n", set(["a", 0], 1)), "a: {'0': 1}\n");
  // The item after the last one is added, as before.
  assert.equal(edited("- 1\n", set([1], 2)), "- 1\n- 2\n");
});

test("set refuses a parent it cannot create, and changes nothing", () => {
  const source = "n: null\ns: text\ne:\nl: [1]\nm: {}\nd: &d {}\nu: *d\n";
  const paths: (string | number)[][] = [
    ["n", "x"],
    ["n", "x", "y"],
    ["s", "x", "y"],
    ["e", "x"],
    ["l", 1, "x"],
    ["l", "x", "y"],
    ["l", 5],
    ["x", 0],
    ["x", "y", 0, "z"],
    ["m", 0, "z"],
    [0, "z"],
  ];
  for (const path of paths) refused(source, "patch-path", set(path, 1));
  refused(source, "refused-alias", set(["u", "x", "y"], 1));
  // The patches keep the error of RFC 6902 for a missing parent.
  refused(source, "patch-path", (doc) => doc.patch([{ op: "add", path: "/x/y", value: 1 }]));
  assert.equal(parseDocument(source).delete(["x", "y"]), false);
  // A tag that the value cannot have stops the edit after it has begun.
  refused(source, "patch-invalid", set(["x", "y"], new Tagged("tag:yaml.org,2002:int", "z")));
});

test("the limits hold what set creates", () => {
  const doc = parseDocument("a: 1\n", { limits: { maxDepth: 3 } });
  for (const path of [["x", "y", "z", "w"], Array.from({ length: 100_000 }, () => "k")]) {
    assert.throws(
      () => doc.set(path, 1),
      (error) => error instanceof YAMLError && error.code === "limit",
    );
  }
  assert.equal(doc.toString(), "a: 1\n");
  doc.set(["x", "y", "z"], 1);
  assert.equal(doc.get(["x", "y", "z"]), 1);
  refused("", "limit", (of) =>
    of.set(
      Array.from({ length: 2000 }, () => "k"),
      1,
    ),
  );
});

test("the limit errors of get and patch say how to raise the limit", () => {
  const source = "a: &a [1, 2, 3, 4]\nb: [*a, *a, *a]\n";
  // Reading names the place in the text; an edit has none to name.
  const raise =
    /than maxAlias(Nodes|Bytes) allows; a higher value raises it( \(line 1, column \d+\))?$/;
  for (const limits of [{ maxAliasNodes: 5 }, { maxAliasBytes: 5 }]) {
    for (const preset of ["default", "untrusted"] as const) {
      const open = () => parseDocument(source, { limits: { preset, ...limits } });
      let doc: YAMLDocument;
      try {
        doc = open();
      } catch {
        // The preset that budgets a whole stream refuses it on opening.
        continue;
      }
      for (const call of [
        () => doc.get(["b"]),
        () => doc.patch([{ op: "copy", from: "/b", path: "/c" }]),
      ]) {
        assert.throws(call, (error) => {
          assert.ok(error instanceof YAMLError && error.code === "limit");
          assert.match(error.message, raise);
          return true;
        });
      }
    }
  }
});
