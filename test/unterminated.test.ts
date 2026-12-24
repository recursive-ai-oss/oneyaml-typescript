// A block scalar on a last line that has no line break has no final break to
// keep, and an edit keeps it that way, under the same header where it can.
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
  assert.equal(stream.toString(), "a: 2\n--- |\n  y");
  stream.set([], "z\n", { document: 1 });
  assert.equal(stream.toString(), "a: 2\n--- |\n  z\n");
});

type Path = (string | number)[];

/** The same change by `set`, `patch` and `mergePatch`, where each can make it. */
function replaced(source: string, path: Path, value: string): string[] {
  const set = parseDocument(source);
  set.set(path, value);
  const documents = [set];
  const patched = parseDocument(source);
  patched.patch([{ op: "replace", path: path.map((step) => `/${step}`).join(""), value }]);
  documents.push(patched);
  // A merge patch replaces a list whole.
  if (path.every((step) => typeof step === "string")) {
    const merged = parseDocument(source);
    merged.mergePatch(path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value));
    documents.push(merged);
  }
  return documents.map((document) => {
    const text = document.toString();
    assert.deepStrictEqual(document.get(path), value, JSON.stringify([source, value]));
    assert.deepStrictEqual(
      parseAll(text)[0],
      document.get([]),
      JSON.stringify([source, value, text]),
    );
    return text;
  });
}

function assertReplaced(source: string, path: Path, value: string, expected: string): void {
  for (const text of replaced(source, path, value)) {
    assert.equal(text, expected, JSON.stringify([source, value]));
  }
}

test("a value without a final break keeps the header of the last block scalar", () => {
  const kept = ["|", "|+", ">", ">+", "|2", "|+2", ">2+", "| # c", "&n !!str |+", "|-", ">-"];
  for (const header of kept) {
    for (const lineBreak of ["\n", "\r\n"]) {
      for (const old of [["x"], ["x", "", "w"]]) {
        const lines = (parts: string[]) => parts.map((line) => line && `  ${line}`).join(lineBreak);
        const at = `${header}${lineBreak}`;
        assertReplaced(`a: ${at}${lines(old)}`, ["a"], "y", `a: ${at}  y`);
        const nested = `k:${lineBreak}  a: ${at}    `;
        assertReplaced(`${nested}x`, ["k", "a"], "y", `${nested}y`);
        assertReplaced(`- ${at}${lines(old)}`, [0], "y", `- ${at}  y`);
        // At the root an indicator counts from before the first column.
        const pad = header.includes("2") ? " " : "  ";
        assertReplaced(`${at}${pad}x`, [], "y", `${at}${pad}y`);
      }
    }
  }
  assertReplaced("a: |\n  x", ["a"], "x", "a: |\n  x");
  assertReplaced("a: |\n  x", ["a"], "y\n\nz", "a: |\n  y\n\n  z");
  assertReplaced("a: >+\n  x", ["a"], "y\nz", "a: >+\n  y\n\n  z");
  // The value needs an indentation indicator that the header did not have.
  assertReplaced("a: |+\n  x", ["a"], " y", "a: |2+\n   y");
  // The header alone ends the input: there is no content line yet.
  assertReplaced("a: |", ["a"], "y", "a: |\n  y");
  assertReplaced("a: >+", ["a"], "y", "a: >+\n  y");
});

test("the other block scalars are written as before", () => {
  // Text follows, or the file ends the last line.
  assertReplaced("a: |\n  x\nb: 1", ["a"], "y", "a: |-\n  y\nb: 1");
  assertReplaced("a: |\n  x\n", ["a"], "y", "a: |-\n  y\n");
  assertReplaced("a: |\n  x\n# c", ["a"], "y", "a: |-\n  y\n# c");
  assertReplaced("--- |\n  x\n--- 1", [], "y", "--- |-\n  y\n--- 1");
  // A last line of spaces only.
  assertReplaced("a: |\n  x\n   ", ["a"], "y", "a: |-\n  y");
  // The new value cannot be read without a break, or cannot be in a block.
  assertReplaced("a: |\n  x", ["a"], "p\n  ", "a: |-\n  p\n    ");
  assertReplaced("a: |\n  x", ["a"], "", "a: |-");
  assertReplaced("a: >\n  x", ["a"], " y", "a: ' y'");
  assertReplaced("a: |\n  x", ["a"], "y\u0001", 'a: "y\\x01"');
});

test("a header that was kept still changes when text comes to follow", () => {
  for (const header of ["|", "|+", ">", ">+"]) {
    const source = `a: ${header}\n  x`;
    const expected = `a: ${header[0]}-\n  y\nb: 1`;
    const once = parseDocument(source);
    once.patch([{ op: "replace", path: "/a", value: "y" }, add("/b", 1)]);
    assert.equal(once.toString(), expected, header);
    const twice = parseDocument(source);
    twice.set(["a"], "y");
    twice.set(["b"], 1);
    assert.equal(twice.toString(), expected, header);
    // What followed for a while leaves no mark. (Under `+` the removed entry
    // leaves its line break behind, and the file then ends the last line.)
    if (header.endsWith("+")) continue;
    const back = parseDocument(source);
    back.patch([add("/b", 1), { op: "remove", path: "/b" }, add("/a", "y")]);
    assert.equal(back.toString(), `a: ${header}\n  y`, header);
    // Set twice in one call, the second time over the first.
    const again = parseDocument(source);
    again.patch([add("/a", "y"), add("/a", "z"), add("/b", 1)]);
    assert.equal(again.toString(), `a: ${header[0]}-\n  z\nb: 1`, header);
  }
  const twice = parseDocument("a: |+\n  x");
  twice.patch([add("/a", "y"), add("/a", "z")]);
  assert.equal(twice.toString(), "a: |+\n  z");
  // Once a value has ended the line, the next one finds it ended.
  const ended = parseDocument("a: |\n  x");
  ended.patch([add("/a", "y\n"), add("/a", "z")]);
  assert.deepStrictEqual(ended.get([]), { a: "z" });
  assert.deepStrictEqual(parse(ended.toString()), { a: "z" });
});

test("the drop-in modules edit such a scalar as before", () => {
  for (const source of ["a: |\n  x", "a: >+\n  x"]) {
    const mine = ourYaml.parseDocument(source);
    const theirs = theirYaml.parseDocument(source);
    mine.set("a", "y");
    theirs.set("a", "y");
    assert.equal(mine.toString(), theirs.toString(), source);
  }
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

test("a comment on the header stays whole when the value changes", () => {
  for (const separator of ["\u2028", "\u2029"]) {
    const document = parseDocument(`a: | # x${separator}y # z\n  old\n`);
    document.set(["a"], "new\n");
    assert.equal(document.toString(), `a: | # x${separator}y # z\n  new\n`);
  }
});
