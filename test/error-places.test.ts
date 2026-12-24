// An error points at the first character that cannot belong to any valid
// document. The drop-in modules mostly point where the libraries they replace
// do, which is often the start of the refused token.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseAll, YAMLError } from "oneyaml";
import yamlFour from "oneyaml/compat/js-yaml";
import * as yamlTwo from "oneyaml/compat/yaml";

function refused(body: () => unknown): YAMLError {
  try {
    body();
  } catch (error) {
    assert.ok(error instanceof YAMLError, String(error));
    return error;
  }
  assert.fail("expected an error");
}

function places(cases: [input: string, line: number, column: number][]): void {
  for (const [input, line, column] of cases) {
    const error = refused(() => parseAll(input));
    assert.equal(error.code, "syntax", JSON.stringify(input));
    assert.equal(`${error.line}:${error.column}`, `${line}:${column}`, JSON.stringify(input));
  }
}

test("an anchor or alias without a name is refused after its indicator", () => {
  places([
    ["*\n", 1, 2],
    ["&\n", 1, 2],
    ["[*]", 1, 3],
  ]);
});

test("a `:` that plain text would take is not the character at fault", () => {
  places([
    ["--- a: 1\n", 1, 7],
    ["--- &x a: 1\n", 1, 10],
    ["\ta: 1\n", 1, 4],
    ["- \ta: 1\n", 1, 6],
    ["a\n:\n", 2, 2],
    ["a\n :", 2, 3],
    ["a: b\n : c\n", 2, 3],
    ["- a\n : c\n", 2, 3],
    ["{a: b: c}", 1, 7],
    ["{a: b\n: c}", 2, 2],
    ["[a\n:]", 2, 2],
    ["[a\n b: c]", 2, 4],
    ["[x: a\n b: c]", 2, 4],
    ["{a: b\n c: d}", 2, 4],
  ]);
  // After a comment, or after other than plain text, the `:` is at fault.
  places([
    ["a # c\n:", 2, 1],
    ['"a"\n:', 2, 1],
    ['--- "a": 1\n', 1, 8],
    ["--- [a]: 1\n", 1, 8],
    ["--- *a : 1\n", 1, 8],
  ]);
});

test("a `:` after a quoted or flow key needs white space", () => {
  places([
    ['"a":b\n', 1, 5],
    ["'a' :b\n", 1, 6],
    ["[a]:b\n", 1, 5],
    ["- &a 1\n- *a :b\n", 2, 7],
    ['a: 1\n"b":c\n', 2, 5],
    ["[&a 1, {*a :b}]", 1, 13],
    ["[&a 1, *a :b]", 1, 12],
    // No key may start here.
    ['a: "x":y\n', 1, 7],
  ]);
});

test("`-`, `?` and `:` may begin plain text, so what follows them is at fault", () => {
  places([
    ["-\ufeff a\n", 1, 2],
    ["?\ufeff a\n", 1, 2],
    [":\ufeff a\n", 1, 2],
    ["a: -\u0001", 1, 5],
    ["a:\u0001", 1, 3],
    ["[-]", 1, 3],
    ["[- a]", 1, 3],
    ["{a: :}", 1, 6],
    ["[?]", 1, 3],
    ["--- - a\n", 1, 6],
    ["--- ? a\n", 1, 6],
    ["--- : a\n", 1, 6],
    ["a: - b\n", 1, 5],
    ["a: ? b\n", 1, 5],
    ["a: : b\n", 1, 5],
    ["&x - a\n", 1, 5],
    ["a: 1\n&x - b\n", 2, 5],
    ["\t- a\n", 1, 3],
  ]);
});

test("what starts no value is pointed at, not the properties before it", () => {
  places([
    ["&x @", 1, 4],
    ["a: !t %", 1, 7],
    ["&x *y", 1, 4],
    ["a: 1\n&x |\n", 2, 4],
  ]);
});

test("a document marker in open text is refused once it is one", () => {
  places([
    ['"\n...\n"', 2, 4],
    ["'\n---\n'", 2, 4],
    ['"\n...', 2, 4],
    ["[\n--- ]", 2, 4],
    // Here the line is indented too little for `---x` to be text.
    ['a: "x\n---\n"', 2, 1],
  ]);
});

test("a line that had to be a marker is refused where it stops being one", () => {
  places([
    ['"a"\n--x\n', 2, 3],
    ['"a"\n---x\n', 2, 4],
    ['"a"\n- b\n', 2, 2],
    ["- a\n-b\n", 2, 2],
    ["- a\n..b\n", 2, 3],
    ["k:\n  - a\n  -b\n", 3, 4],
    ["%YAML 1.2\n---x\n", 2, 4],
    ["%YAML 1.2\n- a\n", 2, 2],
    ['"a"\n\ufeff- b\n', 2, 2],
  ]);
});

test("a key of an open mapping cannot run over its line", () => {
  places([
    ['k: 1\n"a\nb": 1\n', 2, 3],
    ['k: 1\n"a\n b": 1\n', 2, 3],
    ["k: 1\n[a,\n b]: 1\n", 2, 4],
    ["k: 1\nb\n c: d\n", 2, 2],
    ['k: 1\n"x\n', 2, 3],
    ["k: 1\nb   \nc: 1\n", 2, 5],
    ["k: 1\nb  # c\n", 2, 4],
  ]);
  assert.match(
    refused(() => parse('k: 1\n"a\nb": 1\n')).message,
    /^a key must be on one line; is a closing quote or bracket missing\?/,
  );
});

test("a flow or quoted key elsewhere is a value until its `:`", () => {
  places([
    ['"a\nb": 1\n', 2, 3],
    ['- "a\n b": 1\n', 2, 4],
    ["[a,\n b]: 1\n", 2, 4],
  ]);
});

test("a tab or control character is pointed at where it stands", () => {
  places([
    [': "\r\t', 2, 1],
    [': "\n\tx"', 2, 1],
    ['a: "b\u0007"', 1, 6],
    ["%TAG \ufeff! a\n---\n", 1, 6],
  ]);
});

test("the drop-in modules point at the token, as the libraries they replace do", () => {
  const cases: [input: string, offset: number][] = [
    ["*\n", 0],
    ["a\n:\n", 2],
    ["--- a: 1\n", 4],
    ["[-]\n", 1],
    ["a: - b\n", 3],
    ['"\n...\n"\n', 2],
    ["- a\n- b\n..- c\n", 8],
  ];
  for (const [input, offset] of cases) {
    const [found] = yamlTwo.parseDocument(input).errors;
    assert.equal(found?.pos[0], offset, JSON.stringify(input));
    assert.throws(
      () => yamlFour.load(input),
      (error: { mark: { position: number } }) => error.mark.position === offset,
      JSON.stringify(input),
    );
  }
});
