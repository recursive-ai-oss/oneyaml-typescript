// A move leaves a block scalar written as it was, so that renaming a key does
// not change how its value looks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type PatchOperation, parse, parseDocument } from "oneyaml";

const move = (from: string, path: string): PatchOperation => ({ op: "move", from, path });

type Case = [source: string, edit: PatchOperation[], expected: string];

const kept: Case[] = [
  ["a: >\n  x\n  y\n", [move("/a", "/c")], "c: >\n  x\n  y\n"],
  ["k: |2\n   a\n   \n", [move("/k", "/new")], "new: |2\n   a\n   \n"],
  ["a: | # n\r\n  x\r\nb: 1\r\n", [move("/a", "/c")], "b: 1\r\nc: | # n\r\n  x\r\n"],
  ["a: |+\n  x\n\nb: 1\n", [move("/a", "/c")], "b: 1\nc: |+\n  x\n\n"],
  ["- a\n- |\n  x\n", [move("/1", "/0")], "- |\n  x\n- a\n"],
  // The content follows the depth of its new place.
  [
    "a: |\n  x\n\n  y\nm:\n    k: 1\n",
    [move("/a", "/m/a")],
    "m:\n    k: 1\n    a: |\n      x\n\n      y\n",
  ],
  ["m:\n    k: |1\n      x\n    z: 1\n", [move("/m/k", "/a")], "m:\n    z: 1\na: |1\n  x\n"],
  ["a: |\n  x\ns:\n- - 1\n", [move("/a", "/s/0/0")], "s:\n- - |\n    x\n  - 1\n"],
  // Onto a member that is there.
  ["a: >\n  x\nc: q\n", [move("/a", "/c")], "c: >\n  x\n"],
  ["c: |\n  x\na: >\n  x\n", [move("/a", "/c")], "c: >\n  x\n"],
  // Without a final line break, as for other edits.
  ["- a\n- >\n  x", [move("/1", "/0")], "- >-\n  x\n- a"],
  ["a: |\n  x", [move("/a", "/c")], "c: |\n  x"],
  ["b: 1\na: |+\n  x", [move("/a", "/c")], "b: 1\nc: |+\n  x"],
  [
    "b: 1\na: |\n  x",
    [move("/a", "/c"), { op: "add", path: "/d", value: 2 }],
    "b: 1\nc: |-\n  x\nd: 2",
  ],
  ["a: |\n  x\nb: 1", [move("/a", "/c")], "b: 1\nc: |\n  x\n"],
];

// Where the text can't be kept, the value is written as a new one.
const rewritten: Case[] = [
  ["a: |\n  x\nf: [1]\n", [move("/a", "/f/-")], 'f: [1, "x\\n"]\n'],
  ["a: |\n  x\nc: q\n    # deeper\n", [move("/a", "/c")], 'c: "x\\n"\n    # deeper\n'],
  ["a: |\n  x\nc: q # note\n", [move("/a", "/c")], 'c: "x\\n" # note\n'],
  ["- |+\n  x\n- 1\n\n", [move("/0", "/-")], "- 1\n- |\n  x\n\n"],
  ["a: &n |\n  x\nb: 1\n", [move("/a", "/c")], "b: 1\nc: |\n  x\n"],
  ["a: !t >\n  x\nb: 1\n", [move("/a", "/c")], 'b: 1\nc: !t "x\\n"\n'],
];

function check(cases: Case[]): void {
  for (const [source, edit, expected] of cases) {
    const told = JSON.stringify([source, edit]);
    const document = parseDocument(source);
    document.patch(edit);
    assert.equal(document.toString(), expected, told);
    assert.deepStrictEqual(document.get([]), parse(expected), told);
  }
}

test("a move keeps the text of a block scalar", () => check(kept));

test("a move writes a block scalar anew where its text would not read the same", () => {
  check(rewritten);
});
