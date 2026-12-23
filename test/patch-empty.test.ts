// A JSON Patch treats a stream with no document as one that holds an empty one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type PatchOperation, parseDocument, YAMLEditError } from "oneyaml";

/** Streams with no document, each with the same stream holding an empty one. */
const sources = ["", "# c\n", "# c"];

function outcome(source: string, operations: PatchOperation[]): string {
  const doc = parseDocument(source);
  try {
    doc.patch(operations);
  } catch (error) {
    assert.ok(error instanceof YAMLEditError, String(error));
    assert.equal(doc.toString(), source);
    assert.equal(doc.documentCount, parseDocument(source).documentCount);
    return `${error.code}: ${error.message}`;
  }
  return doc.toString() === source ? "unchanged" : JSON.stringify(doc.get([]));
}

const add = (path: string, value: unknown): PatchOperation => ({ op: "add", path, value });

const operations: PatchOperation[][] = [
  [add("", { a: 1 })],
  [add("", null)],
  [add("/a", 1)],
  [add("/a/b", 1)],
  [add("/0", 1)],
  [add("/-", 1)],
  [{ op: "replace", path: "", value: [1] }],
  [{ op: "replace", path: "", value: null }],
  [{ op: "replace", path: "/a", value: 1 }],
  [{ op: "remove", path: "" }],
  [{ op: "remove", path: "/a" }],
  [{ op: "test", path: "", value: null }],
  [{ op: "test", path: "", value: 1 }],
  [{ op: "test", path: "/a", value: null }],
  [{ op: "copy", from: "", path: "" }],
  [{ op: "copy", from: "", path: "/a" }],
  [{ op: "copy", from: "/a", path: "/b" }],
  [{ op: "move", from: "", path: "" }],
  [{ op: "move", from: "", path: "/a" }],
  [{ op: "move", from: "/a", path: "/a" }],
  [{ op: "move", from: "/a", path: "/b" }],
  [add("", { a: 1 }), add("/b", 2), { op: "move", from: "/a", path: "/c" }],
  [add("", {}), add("/a", 1)],
  [add("", null), add("/a", 1)],
  [{ op: "test", path: "", value: null }, add("", { a: 1 })],
];

test("each operation does on a stream with no document what it does on an empty one", () => {
  for (const patch of operations) {
    const expected = outcome("---\n", patch);
    for (const source of sources) {
      assert.equal(outcome(source, patch), expected, JSON.stringify([source, patch]));
    }
  }
});

test("the root is written after the comments, and nothing below it before that", () => {
  for (const op of ["add", "replace"] as const) {
    const doc = parseDocument("# c\n");
    doc.patch([{ op, path: "", value: { a: 1 } }]);
    assert.equal(doc.toString(), "# c\na: 1\n");
  }
  for (const source of [...sources, "---\n"]) {
    assert.equal(
      outcome(source, [add("/a", 1)]),
      'patch-path: operation 0: the document is empty; add a mapping at "" first, or use mergePatch, or set([], value)',
    );
  }
});

test("only the first document can be written into a stream with none", () => {
  const doc = parseDocument("");
  assert.throws(() => doc.patch([add("", 1)], { document: 1 }), /no document 1/);
  assert.equal(doc.toString(), "");
});
