// Large patches of large collections. The work has to grow with the size of the
// patch and of the document, not with their product. It is counted here, since
// time says little.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Children } from "../src/core/children.ts";
import { openDocument } from "../src/core/document.ts";
import { Editor } from "../src/core/edit.ts";
import { parseSyntax } from "../src/core/parser.ts";
import { mergePatch, patch, removeAt } from "../src/core/patch.ts";
import { toItem } from "../src/core/prepare.ts";
import { reparse } from "../src/core/reparse.ts";
import { FIELDS } from "../src/core/syntax.ts";
import { peek, sizeOf } from "../src/core/tree.ts";
import { resolveLimits } from "../src/limits.ts";

const limits = resolveLimits();
const item = (value: unknown) => toItem(value, limits, limits.maxDepth + 2);
const lines = (names: readonly string[]) => names.map((name) => `${name}: value\n`).join("");
const names = (count: number) => Array.from({ length: count }, (_, i) => `k${i}`);

/** How many blocks the searches of `body` passed over, one after the other. */
function walked(body: () => void): number {
  type Seeking = { at: number };
  const prototype = Children.prototype as unknown as Record<string, (i: number) => unknown>;
  const originals = ["go", "seek"].map((name) => [name, prototype[name]] as const);
  let passed = 0;
  for (const [name, original] of originals) {
    prototype[name] = function (this: Seeking, i: number) {
      const from = this.at;
      const result = original?.call(this, i);
      passed += Math.abs(this.at - from);
      return result;
    };
  }
  try {
    body();
  } finally {
    for (const [name, original] of originals) prototype[name] = original as (i: number) => unknown;
  }
  return passed;
}

for (const count of [4000, 16000]) {
  test(`a merge patch that removes a tenth of ${count} keys touches only those`, () => {
    const all = names(count);
    const gone = all.filter((_, i) => i % 10 === 5);
    const editor = new Editor(parseSyntax(lines(all), limits), limits);
    const removals = item(Object.fromEntries(gone.map((name) => [name, null])));
    const passed = walked(() => mergePatch(editor, 0, removals));
    // The mapping the patch worked on, which the tree holds.
    const map = editor.stream.children?.find(0).kid as ReturnType<typeof peek>;
    assert.equal(sizeOf(map), 2 * (count - gone.length));
    const blocks = map.children?.blocks ?? [];
    const pieces = blocks.flatMap((block) => block.pieces);
    // A run between two removals, and the key after each, whose gap changed.
    assert.ok(pieces.length <= 3 * gone.length, `${pieces.length} pieces`);
    assert.ok(blocks.every((block) => block.pieces.length <= 128));
    // The kept entries are never made into nodes.
    assert.equal(pieces.filter((piece) => piece.kid !== undefined).length, 0);
    assert.ok(passed <= 2 * gone.length, `${passed} blocks passed for ${gone.length}`);
    const kept = all.filter((name) => !gone.includes(name));
    assert.equal(editor.text(), lines(kept));
  });
}

test("many removals and additions in one patch give the expected text", () => {
  const all = names(3000);
  const doc = openDocument(lines(all), limits);
  const merge: Record<string, string | null> = {};
  for (const [i, name] of all.entries()) if (i % 3 !== 0) merge[name] = null;
  for (let i = 0; i < 500; i++) merge[`n${i}`] = "value";
  doc.mergePatch(merge);
  const kept = [...all.filter((_, i) => i % 3 === 0), ...names(500).map((n) => `n${n.slice(1)}`)];
  assert.equal(doc.toString(), lines(kept));
});

test("items added and removed at the front of a long sequence", () => {
  const count = 3000;
  const editor = new Editor(parseSyntax("- z\n".repeat(count), limits), limits);
  const operations = [
    ...Array.from({ length: count }, (_, i) => ({ op: "add", path: "/0", value: i })),
    ...Array.from({ length: count / 2 }, () => ({ op: "remove", path: "/0" })),
  ];
  const list = item(operations);
  const passed = walked(() => patch(editor, 0, list));
  assert.ok(passed <= operations.length, `${passed} blocks passed`);
  const rest = Array.from({ length: count / 2 }, (_, i) => `- ${count / 2 - 1 - i}\n`);
  assert.equal(editor.text(), rest.join("") + "- z\n".repeat(count));
});

test("what is added keeps a table of its own records only", () => {
  const editor = new Editor(parseSyntax("v: text\nf: []\n", limits), limits);
  const copy = { op: "copy", from: "/v", path: "/f/-" };
  patch(editor, 0, item(Array.from({ length: 50 }, () => copy)));
  const list = peek(peek(editor.stream, 0), 3);
  assert.equal(sizeOf(list), 50);
  for (let i = 0; i < 50; i++) {
    const { syn } = peek(list, i);
    assert.equal(syn.records.length, syn.count * FIELDS);
  }
});

// Only the entries around a removal are read again, also when it is the first of
// a collection that is not the root.
test("removing first entries one by one reads little of the document", () => {
  const count = 500;
  const service = (i: number) => `  s${i}:\n    a: 1\n    l:\n    - x\n    - y\n`;
  let syn = parseSyntax(
    `head: 1\nservices:\n${Array.from({ length: count }, (_, i) => service(i)).join("")}`,
    limits,
  );
  for (let i = 0; i < 20; i++) {
    for (const path of [
      ["services", `s${i}`, "l", "0"],
      ["services", `s${i}`, "a"],
      ["services", `s${i}`],
    ]) {
      const editor = new Editor(syn, limits);
      removeAt(editor, 0, path);
      const text = editor.text();
      const found = reparse(syn, text, limits);
      assert.ok(found !== undefined, `${path}`);
      assert.ok(found.read.text.length < 200, `${path}: ${found.read.text.length} read`);
      const full = parseSyntax(text, limits);
      syn = found.apply(true);
      assert.deepStrictEqual(
        syn.records.subarray(0, syn.count * FIELDS),
        full.records.subarray(0, full.count * FIELDS),
      );
    }
  }
});
