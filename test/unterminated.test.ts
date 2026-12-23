// A block scalar on a last line that has no line break has no final break to
// keep, and an edit keeps it that way.
import assert from "node:assert/strict";
import { test } from "node:test";
import jsyaml from "js-yaml";
import { type PatchOperation, parse, parseAll, parseDocument, YAMLLimitError } from "oneyaml";
import ours from "oneyaml/compat/js-yaml";
import * as ourYaml from "oneyaml/compat/yaml";
import * as theirYaml from "yaml";
import { events } from "./support.ts";

const headers = ["|", "|+", ">", ">+", "|-", ">-"];

test("the last line of a block scalar has no break when the input gives it none", () => {
  for (const header of headers) {
    for (const lineBreak of ["\n", "\r\n", "\r"]) {
      const source = `a: ${header}${lineBreak}  x`;
      assert.deepStrictEqual(parse(source), { a: "x" }, source);
      assert.deepStrictEqual(parseAll(source), [{ a: "x" }], source);
      assert.deepStrictEqual(parseDocument(source).get(["a"]), "x", source);
      assert.ok(events(source).lines.includes(`=VAL ${header[0]}x`), source);
    }
  }
  assert.equal(parse("|\n x\n\n y"), "x\n\ny");
  assert.equal(parse("|\n  x", { limits: { maxScalarBytes: 1 } }), "x");
  assert.throws(() => parse("|\n  x\n", { limits: { maxScalarBytes: 1 } }), YAMLLimitError);
});

test("a last line of spaces only still ends like a line with a break", () => {
  assert.deepStrictEqual(parse("foo: |\n  x\n   "), { foo: "x\n \n" });
  assert.deepStrictEqual(parse("- |+\n   "), ["\n"]);
  assert.deepStrictEqual(parse("- |\n  x\n  "), ["x\n"]);
  // A tab is content.
  assert.deepStrictEqual(parse("- |\n  \t"), ["\t"]);
});

type Case = [source: string, edit: PatchOperation[], expected: string];

const add = (path: string, value: unknown): PatchOperation => ({ op: "add", path, value });

const cases: Case[] = [
  // The value needs a break that the text did not have.
  ["a: |\n  x", [{ op: "replace", path: "/a", value: "y\n" }], "a: |\n  y\n"],
  ["b: 1", [add("/a", "p\nq\n")], "b: 1\na: |\n  p\n  q\n"],
  ["a: |\n  x", [add("/b", "p\nq\n")], "a: |-\n  x\nb: |\n  p\n  q\n"],
  ["- |\n  x", [add("/-", "p\n\n")], "- |-\n  x\n- |+\n  p\n\n"],
  ["a: |\r\n  x\r\nb: 1", [{ op: "remove", path: "/b" }], "a: |\r\n  x\r\n"],
  ["a: |\n  x\n\nb: 1", [{ op: "remove", path: "/b" }], "a: |\n  x\n"],
  ["a: |+\n  x\nb: 1", [{ op: "remove", path: "/b" }], "a: |+\n  x\n"],
  // Text comes to follow the scalar: the header changes to strip.
  ["a: |\n  x", [add("/b", 1)], "a: |-\n  x\nb: 1"],
  ["a: |+\n  x", [add("/b", 1)], "a: |-\n  x\nb: 1"],
  ["a: >+\n  x", [add("/b", 1)], "a: >-\n  x\nb: 1"],
  ["a: |2 # c\n    x", [add("/b", 1)], "a: |2- # c\n    x\nb: 1"],
  ["a: |+2\n    x", [add("/b", 1)], "a: |-2\n    x\nb: 1"],
  ["a: &n !!str |\r\n  x", [add("/b", 1)], "a: &n !!str |-\r\n  x\r\nb: 1"],
  ["k:\n  - |\n    x", [add("/z", 1)], "k:\n  - |-\n    x\nz: 1"],
  ["? |\n  x", [add("/b", 1)], "? |-\n  x\nb: 1"],
  ["- a\n- >\n  x", [add("/-", "b")], "- a\n- >-\n  x\n- b"],
  ["- a\n- >\n  x", [{ op: "copy", from: "/1", path: "/-" }], "- a\n- >-\n  x\n- x"],
  ["b: 1\na: |\n  x", [{ op: "move", from: "/b", path: "/c" }], "a: |-\n  x\nc: 1"],
  // A moved block scalar keeps its text, so it changes its header too.
  ["- a\n- >\n  x", [{ op: "move", from: "/1", path: "/0" }], "- >-\n  x\n- a"],
  // It stays last, so its header does too.
  ["a: 1\nb: |\n  x", [{ op: "replace", path: "/a", value: 2 }], "a: 2\nb: |\n  x"],
  ["- |\n  x", [add("/0", "w")], "- w\n- |\n  x"],
  ["a: |\n  x", [add("/b", 2), { op: "remove", path: "/b" }], "a: |\n  x"],
];

test("an edit keeps the value of a block scalar that ends the file, or comes to", () => {
  for (const [source, edit, expected] of cases) {
    const told = JSON.stringify([source, edit]);
    const document = parseDocument(source);
    document.patch(edit);
    assert.equal(document.toString(), expected, told);
    assert.deepStrictEqual(document.get([]), parse(expected), told);
  }
});

test("a merge patch and several documents keep it too", () => {
  const merged = parseDocument("a: |\n  x");
  merged.mergePatch({ b: 2 });
  assert.equal(merged.toString(), "a: |-\n  x\nb: 2");

  const stream = parseDocument("a: 1\n--- |\n  x");
  stream.set(["a"], 2);
  stream.set([], "y", { document: 1 });
  assert.equal(stream.toString(), "a: 2\n--- |-\n  y");
  stream.set([], "z\n", { document: 1 });
  assert.equal(stream.toString(), "a: 2\n--- |\n  z\n");
});

const unterminated = [
  ...headers.map((header) => `a: ${header}\n  x`),
  ...headers.map((header) => `- ${header}\n  x\n\n  y`),
  "|\n x",
  "a: |\n  x\n   ",
  "a: |2\n    x",
  "a: |\n  x\n--- >\n  y",
];

test("the drop-in modules read it as js-yaml and yaml do", () => {
  for (const source of unterminated) {
    assert.deepStrictEqual(ours.loadAll(source), jsyaml.loadAll(source), source);
    const [mine, theirs] = [ourYaml, theirYaml as unknown as typeof ourYaml].map((library) => {
      const documents = [library.parseAllDocuments(source)].flat() as ourYaml.Document[];
      return documents.map((document) => {
        const values: unknown[] = [];
        library.visit(document, {
          Scalar: (_, node) => {
            values.push(node.value);
          },
        });
        return [document.toJS(), values];
      });
    });
    assert.deepStrictEqual(mine, theirs, source);
    if (!source.includes("---")) {
      assert.deepStrictEqual(ourYaml.parse(source), theirYaml.parse(source), source);
    }
  }
});
