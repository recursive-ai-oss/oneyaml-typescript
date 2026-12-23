// What `set` says when the path goes on below something that holds nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Path, parseDocument } from "oneyaml";

const cases: [string, Path, string][] = [
  [
    "server:\n",
    ["server", "port"],
    '["server"] is null, not a mapping; set ["server"] to a mapping first',
  ],
  ["a: text\n", ["a", "b"], '["a"] is a string, not a mapping; set ["a"] to a mapping first'],
  ["a: '1'\n", ["a", "b", "c"], '["a"] is a string, not a mapping; set ["a"] to a mapping first'],
  [
    "a: [true]\n",
    ["a", 0, "b"],
    '["a",0] is a boolean, not a mapping; set ["a",0] to a mapping first',
  ],
  ["a: 1.5\n", ["a", 0], '["a"] is a number, not a mapping or a sequence; set ["a"] to one first'],
  [
    "a: !x 1\n",
    ["a", "b"],
    '["a"] is a tagged scalar, not a mapping; set ["a"] to a mapping first',
  ],
  ["---\n", ["a"], "[] is null, not a mapping; set [] to a mapping first"],
];

for (const [source, path, reason] of cases) {
  test(`set ${JSON.stringify(path)} on ${JSON.stringify(source)}`, () => {
    const doc = parseDocument(source);
    assert.throws(() => doc.set(path, 1), {
      code: "patch-path",
      message: `cannot set ${JSON.stringify(path)}: ${reason}`,
    });
    assert.equal(doc.toString(), source);
  });
}

test("setting what the message names makes the path work", () => {
  const doc = parseDocument("---\n");
  doc.set([], {});
  doc.set(["a"], 1);
  assert.deepEqual(doc.get([]), { a: 1 });
});

test("patch keeps its own words and names the pointer", () => {
  const doc = parseDocument("a: null\n");
  assert.throws(
    () => doc.patch([{ op: "add", path: "/a/b", value: 1 }]),
    /cannot add below the scalar at "\/a"/,
  );
});
