// The exact text of edits where the layout is easy to get wrong.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDocument, type YAMLDocument, YAMLError } from "oneyaml";

/** The text, after checking that the whole document reads as a fresh parse of it does. */
function text(doc: YAMLDocument): string {
  const source = doc.toString();
  const values = (of: YAMLDocument): unknown[] =>
    Array.from({ length: of.documentCount }, (_, document) => of.get([], { document }));
  assert.deepStrictEqual(values(doc), values(parseDocument(source)), source);
  return source;
}

type Case = [name: string, source: string, edit: (doc: YAMLDocument) => void, expected: string];

const cases: Case[] = [
  [
    "an item inserted first, then the root replaced",
    "- a\n- b\n",
    (doc) =>
      doc.patch([
        { op: "add", path: "/0", value: "z" },
        { op: "replace", path: "", value: { k: 1 } },
      ]),
    "k: 1\n",
  ],
  [
    "an entry removed after a scalar that keeps its breaks",
    "a: |+\n  x\n\nb: 1\nc: 2\n",
    (doc) => doc.delete(["b"]),
    "a: |+\n  x\n\nc: 2\n",
  ],
  [
    "the last entry removed after a scalar that keeps its breaks",
    "a: |+\n  x\n\nb: 1\n",
    (doc) => doc.delete(["b"]),
    "a: |+\n  x\n\n",
  ],
  [
    "a member added above the comment that heads the next document",
    "a: 1\n# head\n---\nb: 2\n",
    (doc) => doc.set(["c"], 3),
    "a: 1\nc: 3\n# head\n---\nb: 2\n",
  ],
  [
    "a member removed above the comment that heads the next document",
    "a: 1\nc: 2\n  # mine\n# head\n---\nb: 2\n",
    (doc) => doc.delete(["c"]),
    "a: 1\n  # mine\n# head\n---\nb: 2\n",
  ],
  [
    "the first entry removed after a byte order mark",
    "\uFEFFa: 1\nb: 2\n",
    (doc) => doc.delete(["a"]),
    "\uFEFFb: 2\n",
  ],
  [
    "a mark that opens a later document has no width",
    "a: 1\n...\n\uFEFF- x\n- y\n",
    (doc) => doc.delete([0], { document: 1 }),
    "a: 1\n...\n\uFEFF- y\n",
  ],
  [
    "values that are already there keep their text",
    'a: 0x1F  # c\nb: "s"\nc: {x: 1,  y: [ 2 ]}\nd: ~\n',
    (doc) => {
      doc.set(["a"], 31);
      doc.set(["b"], "s");
      doc.set(["c"], { y: [2], x: 1 });
      doc.set(["d"], null);
    },
    'a: 0x1F  # c\nb: "s"\nc: {x: 1,  y: [ 2 ]}\nd: ~\n',
  ],
  [
    "a copy writes a number in its usual form",
    "a: 0x1F\n",
    (doc) => doc.patch([{ op: "copy", from: "/a", path: "/b" }]),
    "a: 0x1F\nb: 31\n",
  ],
  [
    "an object merged into an alias of a scalar",
    "a: &x 1\nb: *x\n",
    (doc) => doc.mergePatch({ b: { c: 2 } }),
    "a: &x 1\nb:\n  c: 2\n",
  ],
  [
    "a key that is an alias, found by what it stands for",
    "a: &k name\nm:\n  *k : 1\n",
    (doc) => doc.set(["m", "name"], 2),
    "a: &k name\nm:\n  *k : 2\n",
  ],
  [
    "an explicit key with no value given a collection",
    "? a\nb: 1\n",
    (doc) => doc.set(["a"], { x: 1 }),
    "? a\n:\n  x: 1\nb: 1\n",
  ],
  [
    "the comment of a block scalar's header stays",
    "a: | # note\n  x\nb: 1\n",
    (doc) => doc.set(["a"], "y\n"),
    "a: | # note\n  y\nb: 1\n",
  ],
  [
    "the header's comment follows a value that is no block",
    "a: | # note\n  x\nb: 1\n",
    (doc) => doc.set(["a"], 5),
    "a: 5 # note\nb: 1\n",
  ],
  [
    "a collection replaced by text that ends in blank lines",
    "a:\n  - 1\nb: 2\n",
    (doc) => doc.set(["a"], "a\n\n"),
    "a: |+\n  a\n\nb: 2\n",
  ],
  [
    "a kept block scalar takes the blank line that follows",
    "- 1\n\n- 2\n",
    (doc) => doc.patch([{ op: "add", path: "/1", value: "a\n\n" }]),
    "- 1\n\n- |+\n  a\n\n- 2\n",
  ],
  [
    "a new sequence lines up with its sibling",
    "a:\n  - x\nb:\n  c: 1\n",
    (doc) => doc.set(["b", "d"], [1]),
    "a:\n  - x\nb:\n  c: 1\n  d:\n    - 1\n",
  ],
  [
    "an emptied collection keeps its local tag",
    "a: !t\n  b: 1\nc: 2\n",
    (doc) => doc.delete(["a", "b"]),
    "a: !t {}\nc: 2\n",
  ],
  [
    "an emptied sequence keeps its local tag",
    "a: !t\n- 1\nc: 2\n",
    (doc) => doc.delete(["a", 0]),
    "a: !t []\nc: 2\n",
  ],
  [
    "a new key next to a quoted one is quoted",
    '"80": a\n',
    (doc) => doc.set(["443"], "b"),
    '"80": a\n"443": b\n',
  ],
  [
    "a new string copies the nearest sibling, not a farther quoted one",
    "a: 'x'\nb: y\n",
    (doc) => doc.set(["c"], "z"),
    "a: 'x'\nb: y\nc: z\n",
  ],
  [
    "a new string copies its quoted sibling",
    "a: 'x'\n",
    (doc) => doc.patch([{ op: "add", path: "/c", value: "z" }]),
    "a: 'x'\nc: 'z'\n",
  ],
  [
    "an empty root block scalar drops an indicator it does not need",
    "--- |1-\n",
    (doc) => doc.set([], "a\n"),
    "--- |\n  a\n",
  ],
  [
    "an item removed from a flow sequence takes its own comments only",
    "x: [\n # aa\n a, # ca\n # bb\n b, # cb\n # cc\n c # cc\n # end\n ]\n",
    (doc) => doc.delete(["x", 1]),
    "x: [\n # aa\n a, # ca\n # cc\n c # cc\n # end\n ]\n",
  ],
  [
    "the first item removed from a flow sequence with comments",
    "x: [\n # aa\n a, # ca\n # bb\n b\n ]\n",
    (doc) => doc.delete(["x", 0]),
    "x: [\n # bb\n b\n ]\n",
  ],
  [
    "the last item removed from a flow sequence with comments",
    "x: [\n # aa\n a, # ca\n # bb\n b # cb\n # end\n ]\n",
    (doc) => doc.delete(["x", 1]),
    "x: [\n # aa\n a # ca\n # end\n ]\n",
  ],
  [
    "the only entry of a flow mapping removed leaves the comment after it",
    "{\n # above\n a: 1, # t\n # end\n}\n",
    (doc) => doc.delete(["a"]),
    "{\n # end\n}\n",
  ],
  [
    "a comment after the only item's line stays",
    "[\n # only\n 1\n # after\n]\n",
    (doc) => doc.delete([0]),
    "[\n # after\n]\n",
  ],
  [
    "the only item on the bracket's line takes its comment",
    "[1 # t\n]\n",
    (doc) => doc.delete([0]),
    "[]\n",
  ],
  [
    "a flow item whose comma stands below a comment",
    "[ a\n# c\n, b]\n",
    (doc) => doc.delete([0]),
    "[\n# c\n b]\n",
  ],
  [
    "an empty root string is quoted above a comment, which a block would take in",
    "|\n  a\n\n# c\n",
    (doc) => doc.set([], ""),
    "''\n\n# c\n",
  ],
  [
    "the first item of a nested sequence moved to the root",
    "---\n-\n  - a\n  - 2\n",
    (doc) => doc.patch([{ op: "move", from: "/0/0", path: "" }]),
    "---\na\n",
  ],
  [
    "a merge patch removes members after it has replaced the others",
    "n: &n 1\nk:\n- *n\n",
    (doc) => doc.mergePatch({ n: null, k: { a: 1 } }),
    "k:\n  a: 1\n",
  ],
  [
    "a kept block inserted before an item that shares its line",
    "- x\n- - ~\n",
    (doc) => doc.patch([{ op: "add", path: "/1/0", value: "a\n\n" }]),
    "- x\n- - |+\n    a\n\n  - ~\n",
  ],
  [
    "a tag written with a declared handle stays",
    "%TAG !e! tag:a,2000:\n---\nk: !e!x old\n",
    (doc) => doc.set(["k"], "new"),
    "%TAG !e! tag:a,2000:\n---\nk: !e!x new\n",
  ],
  [
    "a value on the line after its key stays there",
    "a:\n  old\nb: 1\n",
    (doc) => doc.set(["a"], "new"),
    "a:\n  new\nb: 1\n",
  ],
  [
    "the blank line above a removed comment stays",
    "a: 1\n\n# about b\nb: 2\nc: 3\n",
    (doc) => doc.delete(["b"]),
    "a: 1\n\nc: 3\n",
  ],
  [
    "new text uses the nearest line break",
    "a:\n  x: 1\r\nb:\n  y: 2\n",
    (doc) => {
      doc.set(["a", "z"], 4);
      doc.set(["b", "z"], 5);
    },
    "a:\n  x: 1\r\n  z: 4\r\nb:\n  y: 2\n  z: 5\n",
  ],
  [
    "an emptied mapping keeps !!map",
    "a: !!map\n  b: 1\nc: 2\n",
    (doc) => doc.delete(["a", "b"]),
    "a: !!map {}\nc: 2\n",
  ],
  [
    "an empty string keeps a strip block",
    "a: |-\n  x\nb: 1\n",
    (doc) => doc.set(["a"], ""),
    "a: |-\nb: 1\n",
  ],
  [
    "a collection over an empty flow one is flow",
    "a: {}\nb: []\n",
    (doc) => {
      doc.set(["a"], { x: 1 });
      doc.set(["b"], [1]);
    },
    "a: {x: 1}\nb: [1]\n",
  ],
  [
    "an emptied collection stays on its key's line",
    "key:  # c\n  a: 1\nz: 2\n",
    (doc) => doc.delete(["key", "a"]),
    "key: {}  # c\nz: 2\n",
  ],
  [
    "a scalar over a block collection stays on the key's line",
    "key:  # c\n  a: 1\nz: 2\n",
    (doc) => doc.set(["key"], 5),
    "key: 5  # c\nz: 2\n",
  ],
  [
    "a comment after a blank line is not the removed entry's",
    "a: 1\nb:\n- x\n\n  # c\nz: 1\n",
    (doc) => doc.delete(["b"]),
    "a: 1\n\n  # c\nz: 1\n",
  ],
  [
    "a deeper comment goes with the entry above it",
    "a:\n  b: 1\n    # deep\n  # same\n  c: 2\n",
    (doc) => doc.delete(["a", "b"]),
    "a:\n  # same\n  c: 2\n",
  ],
  ["a folded root keeps its style", ">-\n  x\n", (doc) => doc.set([], "a: b"), ">-\n  a: b\n"],
  [
    "a value for an empty explicit flow key",
    "{? a: b, ? }\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? a: b, ? : x }\n",
  ],
  [
    "a value for the only empty explicit flow key",
    "{? }\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x }\n",
  ],
  [
    "a value for an empty key, wider space",
    "{?  }\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x  }\n",
  ],
  [
    "a value for an empty key before a tab",
    "{?\t}\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x\t}\n",
  ],
  [
    "a value for an empty key before a break",
    "{?\n}\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x\n}\n",
  ],
  [
    "a value for an empty key before a comment",
    "{? # c\n}\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x # c\n}\n",
  ],
  [
    "a value for an empty key that comes first",
    "{? , a: 1}\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? : x , a: 1}\n",
  ],
  [
    "a value for an empty key of a mapping with properties",
    "&m !t {? } # c\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "&m !t {? : x } # c\n",
  ],
  [
    "a value for a key that is only an anchor",
    "{? &k }\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? &k : x }\n",
  ],
  [
    "a value for a key that is only a tag",
    "{? !!str }\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{? !!str : x }\n",
  ],
  [
    "a value for an implicit key that is only a tag",
    "{!!str , b: 1}\n",
    (doc) => doc.patch([{ op: "replace", path: "/", value: "x" }]),
    "{!!str : x , b: 1}\n",
  ],
  [
    "a value for an empty explicit key in a flow sequence",
    "[? ]\n",
    (doc) => doc.patch([{ op: "replace", path: "/0/", value: "x" }]),
    "[? : x ]\n",
  ],
  [
    "a value for a key that is an alias",
    "a: &a k\nm: {*a , b: 1}\n",
    (doc) => doc.patch([{ op: "replace", path: "/m/k", value: "x" }]),
    "a: &a k\nm: {*a : x , b: 1}\n",
  ],
  [
    "a value set by path for an empty explicit flow key",
    "{? }\n",
    (doc) => doc.set([""], "x"),
    "{? : x }\n",
  ],
  [
    "a member added after an empty explicit flow key",
    "{? }\n",
    (doc) => doc.patch([{ op: "add", path: "/c", value: "x" }]),
    "{? , c: x }\n",
  ],
  [
    "a member added after an empty key and its comment",
    "{? # c\n}\n",
    (doc) => doc.patch([{ op: "add", path: "/c", value: "x" }]),
    "{? , c: x # c\n}\n",
  ],
  [
    "an item added after an empty explicit key",
    "[? ]\n",
    (doc) => doc.patch([{ op: "add", path: "/-", value: "x" }]),
    "[? , x ]\n",
  ],
  [
    "a member added to the empty pair of a flow sequence",
    "[? ]\n",
    (doc) => doc.patch([{ op: "add", path: "/0/c", value: "x" }]),
    "[{? , c: x } ]\n",
  ],
  [
    "the entry after an empty explicit key removed",
    "{? , a: 1}\n",
    (doc) => doc.patch([{ op: "remove", path: "/a" }]),
    "{? }\n",
  ],
  [
    "the item after an empty explicit key removed",
    "[? , 1]\n",
    (doc) => doc.patch([{ op: "remove", path: "/1" }]),
    "[? ]\n",
  ],
  [
    "a flow sequence replaced by text of two lines",
    "a: [1]\nb: 1\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a: "p\\nq"\nb: 1\n',
  ],
  [
    "a flow mapping replaced by text of two lines",
    "a: {k: 1} # c\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a: "p\\nq" # c\n',
  ],
  [
    "an empty flow sequence with an anchor replaced by text",
    "a: &x []\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a: &x "p\\nq"\n',
  ],
  [
    "an empty flow mapping with a tag replaced by text",
    "a: !t {}\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a: !t "p\\nq"\n',
  ],
  [
    "a flow sequence over two lines replaced by text",
    "a: [1, # c\n  2]\nb: 1\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a: "p\\nq"\nb: 1\n',
  ],
  [
    "a flow sequence below its key replaced by text",
    "a:\n  [1]\n",
    (doc) => doc.patch([{ op: "replace", path: "/a", value: "p\nq" }]),
    'a:\n  "p\\nq"\n',
  ],
  [
    "a flow sequence item replaced by text of two lines",
    "- [1]\n- 2\n",
    (doc) => doc.patch([{ op: "replace", path: "/0", value: "p\nq" }]),
    '- "p\\nq"\n- 2\n',
  ],
  [
    "a flow sequence at the root replaced by text",
    "--- [1] # c\n",
    (doc) => doc.patch([{ op: "replace", path: "", value: "p\nq" }]),
    '--- "p\\nq" # c\n',
  ],
];

for (const [name, source, edit, expected] of cases) {
  test(name, () => {
    const doc = parseDocument(source);
    edit(doc);
    assert.equal(text(doc), expected);
  });
}

test("get holds what aliases expand to to the budget, after an open that did not", () => {
  const source = "a: &a [x, x, x]\nb: [*a, *a]\n";
  const doc = parseDocument(source, { limits: { maxAliasNodes: 3 } });
  assert.throws(
    () => doc.get(["b"]),
    (error) => error instanceof YAMLError && error.code === "limit",
  );
  assert.equal(doc.toString(), source);
});

test("many edits of one document each change their own value only", () => {
  const entry = (i: number, replicas: number): string =>
    `  svc-${i}: # ${i}\n    <<: *d\n    kind: !k x\n    replicas: ${replicas}\n    note: |\n      text\n`;
  const source = (of: number[]): string =>
    `x-d: &d\n  a: 1\nservices:\n${of.map((replicas, i) => entry(i, replicas)).join("")}`;
  const replicas = Array.from({ length: 20 }, () => 1);
  const doc = parseDocument(source(replicas));
  for (let i = 0; i < 60; i++) {
    // Lengths change, and the first and last entries are among those set.
    const at = (i * 7) % replicas.length;
    replicas[at] = 10 ** (i % 4) + i;
    doc.set(["services", `svc-${at}`, "replicas"], replicas[at]);
    assert.equal(doc.toString(), source(replicas));
  }
  doc.set(["services", "svc-19", "added"], true);
  assert.equal(text(doc), `${source(replicas)}    added: true\n`);
});

test("an edit that would make two keys equal is refused wherever it is", () => {
  const source = "a: 1\nb:\n  c: 2\n  d: 3\ne: 4\n";
  const doc = parseDocument(source);
  const twice = new Map([
    [[1], 1],
    [[1], 2],
  ]);
  for (const path of [["b", "c"], ["b", "d"], ["e"]]) {
    assert.throws(
      () => doc.set(path, twice),
      (error) => error instanceof YAMLError && error.code === "patch-invalid",
    );
    assert.equal(doc.toString(), source);
  }
});
