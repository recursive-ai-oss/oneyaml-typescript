// What `delete` returns, how `test` compares numbers, how edits quote for readers
// of YAML 1.1, and edits beside a double-quoted item.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseDocument, type YAMLDocument, YAMLEditError, YAMLError } from "oneyaml";

function edited(source: string, edit: (doc: YAMLDocument) => void, quoteYaml11?: boolean): string {
  const doc = parseDocument(source, quoteYaml11 === undefined ? {} : { quoteYaml11 });
  edit(doc);
  const text = doc.toString();
  assert.deepStrictEqual(doc.get([]), parse(text), text);
  return text;
}

test("a flow collection that ends in a double-quoted item takes another", () => {
  const source = 'branches: ["main"]\n';
  const expected = 'branches: ["main", "dev"]\n';
  assert.equal(
    edited(source, (doc) => doc.set(["branches", 1], "dev")),
    expected,
  );
  const add = [{ op: "add", path: "/branches/-", value: "dev" }] as const;
  assert.equal(
    edited(source, (doc) => doc.patch(add)),
    expected,
  );
  assert.equal(
    edited('["d e","b"]\n', (doc) => doc.delete([1])),
    '["d e"]\n',
  );
  assert.equal(
    edited('{a: "x", b: 1}\n', (doc) => doc.delete(["b"])),
    '{a: "x"}\n',
  );
});

test("delete tells whether an entry went", () => {
  const source = "a: {b: 1}\nc: [2]\nd: null\ne: &e {f: 3}\ng: *e\n";
  const doc = parseDocument(source);
  const nothing = [["x"], ["x", "y"], ["a", "x"], ["c", 1], ["c", "k"], ["d", "k"], ["g", "x"]];
  for (const path of nothing) {
    assert.equal(doc.has(path), false);
    assert.equal(doc.delete(path), false, JSON.stringify(path));
  }
  assert.equal(doc.delete(["a"], { document: 1 }), false);
  assert.equal(parseDocument("# nothing\n").delete([]), false);
  assert.equal(doc.toString(), source);
  // What is there and cannot go.
  for (const path of [[], ["e"], ["g", "f"]]) {
    assert.throws(() => doc.delete(path), YAMLError, JSON.stringify(path));
  }
  assert.throws(() => doc.delete("a" as never), TypeError);
  assert.throws(() => doc.patch([{ op: "remove", path: "/x" }]), YAMLEditError);
  assert.equal(doc.delete(["a", "b"]), true);
  assert.equal(doc.delete(["a", "b"]), false);
  assert.equal(doc.toString(), source.replace("{b: 1}", "{}"));
});

test("`test` compares numbers by their value", () => {
  const passes = (source: string, value: unknown): boolean => {
    try {
      parseDocument(source).patch([{ op: "test", path: "/v", value }]);
      return true;
    } catch (error) {
      assert.ok(error instanceof YAMLEditError && error.code === "patch-test", `${error}`);
      return false;
    }
  };
  const equal: [string, unknown][] = [
    ["1.0", 1],
    ["1e0", 1],
    ["0x1", 1],
    ["!!float 1", 1],
    ["1e3", 1000],
    ["1.0", 1.0],
    ["1", 1n],
    ["0x1", 1n],
    ["-0", 0],
    ["0", -0],
    ["-0.0", 0],
    ["0", 0n],
    [".nan", Number.NaN],
    [".inf", Number.POSITIVE_INFINITY],
    ["1152921504606846976", 2 ** 60],
    ["12345678901234567890", 12345678901234567890n],
    ["[2.0, {a: 1e1}]", [2, { a: 10 }]],
    ["{a: 1.0, b: [0x10]}", { b: [16], a: 1 }],
    [
      "{1.0: x, 2: y}",
      new Map([
        [2, "y"],
        [1, "x"],
      ]),
    ],
  ];
  for (const [source, value] of equal) {
    assert.ok(passes(`v: ${source}\n`, value), `${source} against ${String(value)}`);
  }
  const unequal: [string, unknown][] = [
    ["1", "1"],
    ['"1"', 1],
    ["1.5", 1],
    ["1.0", 1n],
    ["true", 1],
    ["null", 0],
    [".nan", ".nan"],
    ["1152921504606846977", 2 ** 60],
    ["[1.0]", [1n]],
    ["[1]", ["1"]],
    ["{a: 1}", { a: 1, b: 2 }],
    ["{a: 1}", { b: 1 }],
    ["{1: x}", { 1: "x" }],
  ];
  for (const [source, value] of unequal) {
    assert.ok(!passes(`v: ${source}\n`, value), `${source} against ${String(value)}`);
  }
  // What a document hands out passes, and replacing still keeps the two apart.
  const doc = parseDocument("v: 1.0\n");
  doc.patch([{ op: "test", path: "/v", value: doc.get(["v"]) }]);
  assert.equal(doc.toString(), "v: 1.0\n");
});
