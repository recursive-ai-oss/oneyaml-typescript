// Input long enough to exhaust the room a regular expression or a function call
// has, if either grew with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseDocument, stringify, Tagged } from "oneyaml";
import * as jsyaml from "oneyaml/compat/js-yaml";
import * as yaml from "oneyaml/compat/yaml";

const LINES = 2_000_000;
const comments = "  #\n".repeat(LINES);

test("an item is added above millions of comment lines", () => {
  const document = parseDocument(`a:\n${comments}  - 1\n`);
  document.patch([{ op: "add", path: "/a/0", value: 2 }]);
  assert.ok(document.toString() === `a:\n  - 2\n${comments}  - 1\n`);
});

test("an item is appended above millions of deeper comment lines", () => {
  const deeper = "   #\n".repeat(2 * LINES);
  const document = parseDocument(`a:\n  - 1\n  - 2\n${deeper}b: 3\n`);
  document.patch([{ op: "add", path: "/a/-", value: 4 }]);
  assert.deepStrictEqual(parse(document.toString()), { a: [1, 2, 4], b: 3 });
});

test("the js-yaml replacement warns about a directive above millions of comment lines", () => {
  const warnings: string[] = [];
  const value = jsyaml.load(`%FOO\n${comments}---\nx\n`, {
    onWarning: (warning) => warnings.push(warning.message),
  });
  assert.equal(value, "x");
  assert.equal(warnings.length, 1);
});

test("the yaml replacement reads a block scalar with millions of empty lines after it", () => {
  const source = `- |-\n  x\n${"  \n".repeat(2 * LINES)}`;
  assert.deepStrictEqual(yaml.parseDocument(source).toJS(), ["x"]);
});

test("a long string of numbers and colons is written and read back", () => {
  const value = [`1${":1".repeat(2 * LINES)}`];
  assert.deepStrictEqual(jsyaml.load(jsyaml.dump(value)), value);
  assert.deepStrictEqual(parse(stringify(value)), value);
});

test("a long tag with characters to escape is written", () => {
  const tag = `!${" ".repeat(16_000_000)}`;
  assert.ok(stringify(new Tagged(tag, "x")) === `!${"%20".repeat(16_000_000)} x\n`);
});

test("the yaml replacement makes more edits in one entry than a call takes arguments", () => {
  const count = 150_000;
  const document = yaml.parseDocument(`a:\n- - 0\n${"  - 0\n".repeat(count - 1)}`);
  for (const item of (document.getIn(["a", 0]) as yaml.YAMLSeq<yaml.Scalar>).items) item.value = 1;
  assert.ok(document.toString() === `a:\n- - 1\n${"  - 1\n".repeat(count - 1)}`);
});
