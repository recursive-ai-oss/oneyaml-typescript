// `copy` and `move` carry a value as it is written: its comments, the style of
// each scalar and collection, its tags, and its aliases where they can stay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type PatchOperation, parse, parseDocument, YAMLEditError, YAMLLimitError } from "oneyaml";

const copy = (from: string, path: string): PatchOperation => ({ op: "copy", from, path });
const move = (from: string, path: string): PatchOperation => ({ op: "move", from, path });

type Case = [name: string, source: string, edit: PatchOperation, expected: string];

const cases: Case[] = [
  [
    "comments inside are indented with the lines they stand beside",
    "a:\n  - x # c\n  # d\n  - y: 1\n    z: 2 # e\nm:\n  n:\n    k: 1\n",
    copy("/a", "/m/n/w"),
    "a:\n  - x # c\n  # d\n  - y: 1\n    z: 2 # e\nm:\n  n:\n    k: 1\n    w:\n      - x # c\n      # d\n      - y: 1\n        z: 2 # e\n",
  ],
  [
    "the comments of the entry stay behind",
    "# above\na: # key\n  # first\n  b: 1 # inside\n    # deeper\n# after\nz: 1\n",
    copy("/a", "/w"),
    "# above\na: # key\n  # first\n  b: 1 # inside\n    # deeper\n# after\nz: 1\nw:\n  # first\n  b: 1 # inside\n    # deeper\n",
  ],
  [
    "scalars, flow collections and tags stay as written",
    "a:\n  - 0x1F\n  - 'yes'\n  - [ 1,  \"2\" ]\n  - !!str 3\n  - ~\n",
    move("/a", "/b"),
    "b:\n  - 0x1F\n  - 'yes'\n  - [ 1,  \"2\" ]\n  - !!str 3\n  - ~\n",
  ],
  [
    "a tagged collection keeps its tag",
    "a: !t\n  k: 1.50\n",
    copy("/a", "/b"),
    "a: !t\n  k: 1.50\nb: !t\n  k: 1.50\n",
  ],
  [
    "a flow collection with a comment keeps its lines",
    "a: [1, # c\n  2]\nm:\n  k: 1\n",
    move("/a", "/m/a"),
    "m:\n  k: 1\n  a: [1, # c\n    2]\n",
  ],
  [
    "a block collection goes into a flow one with its scalars as written",
    "a:\n  k: 0x1F\n  l: 'q'\nf: []\n",
    move("/a", "/f/-"),
    "f: [{k: 0x1F, l: 'q'}]\n",
  ],
  [
    "an alias stays when its one anchor comes first, and anchors stay behind",
    "x: &a k\ny:\n  *a : 1\n  v: &b [ *a ]\n",
    copy("/y", "/w"),
    "x: &a k\ny:\n  *a : 1\n  v: &b [ *a ]\nw:\n  *a : 1\n  v: [ *a ]\n",
  ],
  [
    "an alias is written out where its anchor comes later",
    "x: &a\n  k: 1 # c\ny:\n  - *a\n",
    move("/y", "/0"),
    "x: &a\n  k: 1 # c\n'0':\n  - *a\n",
  ],
  [
    "an alias of a block collection is written out in full",
    "k1:\n  k2: &n\n    - a\n  k3: *n\n",
    copy("/k1", "/k1/k2/-"),
    "k1:\n  k2: &n\n    - a\n    - k2:\n        - a\n      k3:\n        - a\n  k3: *n\n",
  ],
  [
    "a comment after an alias does not end up in a block scalar",
    "a: &n |-\n  x\nb:\n  - *n # c\nz: 1\n",
    move("/b", "/b2"),
    "a: &n |-\n  x\nz: 1\nb2:\n  - *n # c\n",
  ],
  [
    "a block scalar that keeps its breaks, before a comment",
    "a:\n  k: |+\n    x\n\n  # c\nz: 1\n",
    copy("/a", "/b"),
    "a:\n  k: |+\n    x\n\n  # c\nz: 1\nb:\n  k: |+\n    x\n\n  # c\n",
  ],
  [
    "a block scalar that ended the input without a break",
    "a:\n  k: |\n    x",
    copy("/a", "/b"),
    "a:\n  k: |-\n    x\nb:\n  k: |-\n    x",
  ],
  [
    "a copied block scalar keeps its header",
    "a: >\n  x\n  y\n",
    copy("/a", "/b"),
    "a: >\n  x\n  y\nb: >\n  x\n  y\n",
  ],
  [
    "line breaks are the document's",
    "a:\r\n  # c\r\n  k: 1\r\n",
    copy("/a", "/b"),
    "a:\r\n  # c\r\n  k: 1\r\nb:\r\n  # c\r\n  k: 1\r\n",
  ],
  [
    "an item after a dash, with a comment above its first entry",
    "a:\n  # c\n  k: 1\ns:\n- 1\n",
    copy("/a", "/s/-"),
    "a:\n  # c\n  k: 1\ns:\n- 1\n-\n  # c\n  k: 1\n",
  ],
];

for (const [name, source, edit, expected] of cases) {
  test(name, () => {
    const document = parseDocument(source);
    document.patch([edit]);
    assert.equal(document.toString(), expected);
    assert.deepStrictEqual(document.get([]), parse(expected));
  });
}

test("a comment inside the value has no place in a flow collection", () => {
  for (const source of ["a:\n  b: 1 # c\nz: [1]\n", "a: [ # c\n  1]\nz: [1]\n"]) {
    for (const edit of [copy("/a", "/z/-"), move("/a", "/z/0")]) {
      const document = parseDocument(source);
      assert.throws(
        () => document.patch([edit]),
        (error: unknown) => error instanceof YAMLEditError && error.code === "patch-invalid",
      );
      assert.equal(document.toString(), source);
    }
  }
});

test("copied comments count against the budget of a patch", () => {
  const source = `a:\n  # ${"c".repeat(10_000)}\n  k: 1\n`;
  const limits = { maxAliasBytes: 25_000 };
  const document = parseDocument(source, { limits });
  document.patch([copy("/a", "/b")]);
  const many = [copy("/a", "/c"), copy("/a", "/d"), copy("/a", "/e")];
  assert.throws(() => document.patch(many), YAMLLimitError);
});

test("a value of great depth and length is carried without running out", () => {
  const deep = `${"[".repeat(400)}${"]".repeat(400)}`;
  const long = "x, ".repeat(50_000);
  const source = `a:\n  d: ${deep}\n  l: [${long}x] # c\n  q: "${"y ".repeat(100_000)}"\n`;
  const document = parseDocument(source);
  document.patch([move("/a", "/b"), copy("/b", "/c")]);
  assert.equal(document.toString(), `${source.replace("a:", "b:")}${source.replace("a:", "c:")}`);
});

test("a block collection replaces a root scalar that a tab leads", () => {
  for (const [value, expected] of [
    [{ a: 1 }, "a: 1\n"],
    [[1], "- 1\n"],
  ]) {
    const document = parseDocument("\t1\n");
    document.set([], value);
    assert.equal(document.toString(), expected);
  }
});

test("a key too long when written gets the explicit form", () => {
  const key = "\n".repeat(600);
  const document = parseDocument("a: 1\n");
  document.patch([{ op: "add", path: `/${key}`, value: 1 }]);
  assert.equal(document.toString(), `a: 1\n? "${"\\n".repeat(600)}"\n: 1\n`);
});
