// What `parse` and `parseAll` make of a stream.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import {
  parse,
  parseAll,
  Tagged,
  YAMLDuplicateKeyError,
  type YAMLError,
  YAMLLimitError,
  YAMLSyntaxError,
} from "oneyaml";

function error(
  text: string | Uint8Array,
  type: new (...args: never[]) => YAMLError,
  at?: [number, number],
  options: Parameters<typeof parse>[1] = {},
): void {
  assert.throws(
    () => parse(text, options),
    (thrown) => {
      assert.ok(thrown instanceof type, inspect(thrown));
      if (at) assert.deepEqual([thrown.line, thrown.column], at, thrown.message);
      return true;
    },
    String(text).slice(0, 80),
  );
}

/** Counts the calls of `owner[name]` that `body` makes. */
function calls<T extends object>(owner: T, name: keyof T, body: () => void): number {
  const original = owner[name] as (...args: unknown[]) => unknown;
  let count = 0;
  owner[name] = function (this: unknown, ...args: unknown[]) {
    count++;
    return original.apply(this, args);
  } as T[keyof T];
  try {
    body();
  } finally {
    owner[name] = original as T[keyof T];
  }
  return count;
}

test("scalars resolve by the Core schema", () => {
  const cases: [string, unknown][] = [
    ["", null],
    ["~", null],
    ["null", null],
    ["Null", null],
    ["NULL", null],
    ["true", true],
    ["True", true],
    ["FALSE", false],
    ["false", false],
    ["nil", "nil"],
    ["yes", "yes"],
    ["tRue", "tRue"],
    ["~x", "~x"],
    ["12", 12],
    ["+12", 12],
    ["-12", -12],
    ["012", 12],
    ["0o17", 15],
    ["0x1F", 31],
    ["-0x1F", "-0x1F"],
    ["0b1", "0b1"],
    ["0x", "0x"],
    ["1_000", "1_000"],
    ["1:30", "1:30"],
    ["2001-12-14", "2001-12-14"],
    ["1.5", 1.5],
    ["-.5", -0.5],
    ["5.", 5],
    ["1e3", 1000],
    ["1E+3", 1000],
    ["1e", "1e"],
    ["1.2.3", "1.2.3"],
    [".", "."],
    ["-a", "-a"],
    ["+", "+"],
    [".e1", ".e1"],
    [".inf", Infinity],
    ["+.Inf", Infinity],
    ["-.INF", -Infinity],
    [".nan", NaN],
    [".NaN", NaN],
    ["-.nan", "-.nan"],
    [".iNf", ".iNf"],
    ["'12'", "12"],
    ['"true"', "true"],
    ['"a\\tb"', "a\tb"],
    ["'it''s'", "it's"],
    ["|\n  12\n", "12\n"],
    [">-\n  a\n  b\n", "a b"],
    ["a\n  b", "a b"],
  ];
  for (const [text, value] of cases) {
    // The same inside a collection, where the value is read from a range of the text.
    if (text !== "" && !text.includes("\n"))
      assert.deepStrictEqual(parse(`[${text}]`), [value], text);
    assert.deepStrictEqual(parse(text), value, JSON.stringify(text));
  }
  assert.ok(Object.is(parse("-0.0"), -0));
  assert.ok(Object.is(parse("-0"), 0));
});

test("an integer is a number when that is exact and a bigint when not", () => {
  assert.equal(parse("9007199254740991"), 9007199254740991);
  assert.equal(parse("-9007199254740991"), -9007199254740991);
  assert.equal(parse("9007199254740992"), 9007199254740992n);
  assert.equal(parse("9007199254740993"), 9007199254740993n);
  assert.equal(parse("-9223372036854775809"), -9223372036854775809n);
  assert.equal(parse("+18446744073709551616"), 18446744073709551616n);
  assert.equal(parse("0x20000000000001"), 9007199254740993n);
  assert.equal(parse("0o400000000000000001"), 9007199254740993n);
  assert.equal(parse("0000000000000000000012"), 12);
});

test("integers longer than maxNumberDigits are refused", () => {
  assert.equal(typeof parse("9".repeat(4300)), "bigint");
  for (const text of ["9".repeat(4301), `-${"9".repeat(4301)}`, `0x${"f".repeat(4301)}`]) {
    error(`a: ${text}`, YAMLLimitError, [1, 4]);
    error(`!!int ${text}`, YAMLLimitError);
  }
  error("123", YAMLLimitError, [1, 1], { limits: { maxNumberDigits: 2 } });
  assert.equal(parse("-12", { limits: { maxNumberDigits: 2 } }), -12);
});

test("collections are arrays and plain objects", () => {
  const value = parse("a: [1, {b: c}]\nd:\n- e: 2\n  f:\n- []\n- {}\n");
  assert.deepStrictEqual(value, { a: [1, { b: "c" }], d: [{ e: 2, f: null }, [], {}] });
  assert.deepStrictEqual(parse("[a: 1, b: 2]"), [{ a: 1 }, { b: 2 }]);
});

test("a scalar key of an object is its canonical text", () => {
  const value = parse("80: a\nTRUE: b\n~: c\n0x10: d\n1.50: e\n-.Inf: f\n.NAN: g\n'h': i\n");
  assert.deepStrictEqual(value, {
    "80": "a",
    true: "b",
    null: "c",
    "16": "d",
    "1.5": "e",
    "-.inf": "f",
    ".nan": "g",
    h: "i",
  });
  assert.deepStrictEqual(parse("9007199254740993: a"), { "9007199254740993": "a" });
});

test("a mapping that an object cannot hold is a Map with typed keys", () => {
  const cases: [string, [unknown, unknown][]][] = [
    [
      "1: a\n'1': b\n",
      [
        [1, "a"],
        ["1", "b"],
      ],
    ],
    [
      "z: 0\n2: a\ntrue: {x: 1}\n'2': [b]\nlast: 3\n",
      [
        ["z", 0],
        [2, "a"],
        [true, { x: 1 }],
        ["2", ["b"]],
        ["last", 3],
      ],
    ],
    [
      "a: 1\n? [b]\n: 2\n",
      [
        ["a", 1],
        [["b"], 2],
      ],
    ],
    [
      "5: 1\n? {b: 1}\n: 2\n",
      [
        [5, 1],
        [{ b: 1 }, 2],
      ],
    ],
    ["{!t a: 1}", [[new Tagged("!t", "a"), 1]]],
    ["{!!binary aGk=: 1}", [[new Uint8Array([104, 105]), 1]]],
    [
      "&n null: 1\nb: &s x\n*s : 2\n'null': 3\n",
      [
        [null, 1],
        ["b", "x"],
        ["x", 2],
        ["null", 3],
      ],
    ],
    // An alias key means what its anchor meant where it was written.
    [
      "k: &a 7\n*a : 1\nm: &a 8\n'7': 2\n",
      [
        ["k", 7],
        [7, 1],
        ["m", 8],
        ["7", 2],
      ],
    ],
  ];
  for (const [text, entries] of cases) {
    const value = parse(text);
    assert.ok(value instanceof Map, text);
    assert.deepStrictEqual([...value], entries, text);
  }
});

test("with maps every mapping is a Map in document order", () => {
  const value = parse("b: {2: x, 1: y}\n'2': 0\n1: []\n", { maps: true }) as Map<unknown, unknown>;
  assert.ok(value instanceof Map);
  assert.deepStrictEqual([...value.keys()], ["b", "2", 1]);
  assert.deepStrictEqual(
    [...(value.get("b") as Map<unknown, unknown>)],
    [
      [2, "x"],
      [1, "y"],
    ],
  );
  const [first] = parseAll("{}", { maps: true });
  assert.ok(first instanceof Map);
  assert.throws(() => parse("a: 1", { maps: 1 as never }), TypeError);
});

test("keys such as __proto__ are own properties and touch no prototype", () => {
  const names = ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty"];
  for (const name of names) {
    const value = parse(`${name}: {polluted: 1}\nz: 2\n`) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(value), Object.prototype);
    assert.deepEqual(Object.keys(value), [name, "z"]);
    assert.deepEqual(Object.getOwnPropertyDescriptor(value, name), {
      value: { polluted: 1 },
      writable: true,
      enumerable: true,
      configurable: true,
    });
    error(`${name}: 1\n${name}: 2\n`, YAMLDuplicateKeyError, [2, 1]);
  }
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
  const mixed = parse("__proto__: 1\n1: 2\n'1': 3\n") as Map<unknown, unknown>;
  assert.deepStrictEqual(
    [...mixed],
    [
      ["__proto__", 1],
      [1, 2],
      ["1", 3],
    ],
  );
});

test("<< is an ordinary key", () => {
  assert.deepStrictEqual(parse("a: &a {x: 1}\nb: {<<: *a}\n"), {
    a: { x: 1 },
    b: { "<<": { x: 1 } },
  });
});

test("two equal keys are an error, judged after resolution", () => {
  for (const maps of [false, true]) {
    for (const text of [
      "a: 1\na: 2\n",
      "a: 1\n'a': 2\n",
      "1: a\n0x1: b\n",
      "~: a\nnull: b\n",
      ".nan: a\n.NaN: b\n",
      "1: a\n'1': b\n1: c\n",
      "? [a, 1]\n: x\n? [a, 0x1]\n: y\n",
      "? {a: 1, b: 2}\n: x\n? {b: 2, a: 1}\n: y\n",
      "? !t [a]\n: x\n? !t [a]\n: y\n",
      "{!t a: 1, !t a: 2}",
      "&k [a]: 1\n*k : 2\n",
      // JavaScript holds these two as one key, so one entry would be lost.
      "1: a\n1.0: b\n",
      "1e400: a\n.inf: b\n",
    ]) {
      error(text, YAMLDuplicateKeyError, undefined, { maps });
    }
    error("a: 1\nb: 2\na: 3\n", YAMLDuplicateKeyError, [3, 1], { maps });
  }
  // Keys that differ only in the type of a scalar inside them are not equal.
  for (const text of [
    "? [1]\n: x\n? ['1']\n: y\n",
    "? {1: a}\n: x\n? {'1': a}\n: y\n",
    "? &m {2: a}\n: x\n? {'2': a}\n: y\n",
    "a: &m {2: a}\nb:\n  ? *m\n  : x\n  ? {'2': a}\n  : y\n",
    "? [{true: 1}]\n: x\n? [{'true': 1}]\n: y\n",
    "{!t a: 1, !u a: 2, a: 3}",
  ]) {
    assert.doesNotThrow(() => parse(text), text);
  }
});

test("tags of the Core schema decide the type, others are kept", () => {
  assert.deepStrictEqual(
    parse(
      "[!!str 1, !!int '3', !!int 0x10, !!float 1, !!float .inf, !!null '', !!bool 'True', ! 12]",
    ),
    ["1", 3, 16, 1, Infinity, null, true, "12"],
  );
  assert.equal(parse("!!int 9007199254740993"), 9007199254740993n);
  assert.deepStrictEqual(parse("!!map {a: !!seq [1]}"), { a: [1] });
  assert.deepStrictEqual(parse("! {a: ! [1]}"), { a: [1] });
  assert.deepStrictEqual(parse("!color 12"), new Tagged("!color", "12"));
  assert.deepStrictEqual(
    parse("!<tag:example.com,2000:p> {x: 1}"),
    new Tagged("tag:example.com,2000:p", { x: 1 }),
  );
  assert.deepStrictEqual(parse("!!set {a: }"), new Tagged("tag:yaml.org,2002:set", { a: null }));
  for (const text of [
    "!!int a",
    "!!int 1.0",
    "!!float 0x1",
    "!!float a",
    "!!bool 1",
    "!!null 0",
    "!!str [a]",
    "!!map [a]",
    "!!seq {a: 1}",
    "!!seq a",
    "!!binary [a]",
  ]) {
    error(text, YAMLSyntaxError);
  }
});

test("!!binary is bytes", () => {
  assert.deepStrictEqual(parse("!!binary |\n  aGVs\n  bG8=\n"), new TextEncoder().encode("hello"));
  assert.deepStrictEqual(parse("!!binary ''"), new Uint8Array());
  for (const text of ["!!binary a", "!!binary ====", "!!binary a=bc", "!!binary ab!d"]) {
    error(text, YAMLSyntaxError);
  }
});

test("aliases give the same object", () => {
  const value = parse("a: &x [1]\nb: *x\nc: [*x]\nd: &t !t {e: 1}\nf: *t\n") as Record<
    string,
    unknown
  >;
  assert.equal(value.b, value.a);
  assert.equal((value.c as unknown[])[0], value.a);
  assert.equal(value.f, value.d);
  assert.ok(value.d instanceof Tagged);
  assert.deepStrictEqual(parse("[&a 1, *a, &a 2, *a]"), [1, 1, 2, 2]);
  assert.deepStrictEqual(parse("[&a [&a 1, *a], *a]"), [[1, 1], 1]);
});

test("an alias needs a finished anchor before it in its document", () => {
  error("a: *x", YAMLSyntaxError, [1, 4]);
  error("a: *x\nb: &x 1", YAMLSyntaxError, [1, 4]);
  error("a: &a [*a]", YAMLSyntaxError, [1, 8]);
  error("a: &a {b: {c: *a}}", YAMLSyntaxError);
  error("a: &b 1\nc: &b [ *b ]", YAMLSyntaxError);
  assert.throws(() => parseAll("&a 1\n---\n*a\n"), YAMLSyntaxError);
});

function bomb(levels: number): string {
  let text = "a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n";
  for (let i = 1; i < levels; i++) {
    text += `a${i}: &a${i} [${new Array(10).fill(`*a${i - 1}`).join()}]\n`;
  }
  return text;
}

test("what aliases expand to is bounded in nodes", () => {
  assert.doesNotThrow(() => parse(bomb(5)));
  error(bomb(9), YAMLLimitError);
  // A list of three strings is four nodes.
  const text = "a: &a [x, y, z]\nb: *a\nc: *a\n";
  assert.doesNotThrow(() => parse(text, { limits: { maxAliasNodes: 8 } }));
  error(text, YAMLLimitError, [3, 4], { limits: { maxAliasNodes: 7 } });
  // An anchored node that holds aliases counts them expanded.
  const nested = "a: &a [x, y, z]\nb: &b [*a, *a]\nc: *b\n";
  assert.doesNotThrow(() => parse(nested, { limits: { maxAliasNodes: 17 } }));
  error(nested, YAMLLimitError, [3, 4], { limits: { maxAliasNodes: 16 } });
});

test("what aliases expand to is bounded in bytes", () => {
  // Each alias stands for two bytes of "é", three of "abc", one each of "k"
  // and "l", and one for the anchor's name.
  const text = "a: &a {k: é, l: abc}\nb: *a\nc: *a\n";
  assert.doesNotThrow(() => parse(text, { limits: { maxAliasBytes: 16 } }));
  error(text, YAMLLimitError, [3, 4], { limits: { maxAliasBytes: 15 } });
  const scalar = `a: &a ${"y".repeat(1000)}\nb: [${new Array(200).fill("*a").join()}]\n`;
  assert.doesNotThrow(() => parse(scalar));
  error(scalar, YAMLLimitError, undefined, { limits: { maxAliasBytes: 199_999 } });
});

test("an alias counts against maxDepth as deep as what it names", () => {
  const text = "a: &a [[[1]]]\nb: [[*a]]\n";
  assert.doesNotThrow(() => parse(text, { limits: { maxDepth: 6 } }));
  error(text, YAMLLimitError, [2, 6], { limits: { maxDepth: 5 } });
  const through = "a: &a [[1]]\nb: &b [*a]\nc: [[*b]]\n";
  assert.doesNotThrow(() => parse(through, { limits: { maxDepth: 6 } }));
  error(through, YAMLLimitError, [3, 6], { limits: { maxDepth: 5 } });
});

test("parse reads one document and parseAll every one", () => {
  assert.equal(parse(""), null);
  assert.equal(parse("# nothing\n"), null);
  assert.equal(parse("---\n"), null);
  assert.equal(parse("--- a\n...\n"), "a");
  assert.deepStrictEqual(parseAll(""), []);
  assert.deepStrictEqual(parseAll("a\n---\n---\n[b]\n"), ["a", null, ["b"]]);
  error("a\n---\nb\n", YAMLSyntaxError, [2, 1]);
});

test("the first fault in reading order is the one reported", () => {
  error("a: 1\na: 2\nb: [", YAMLDuplicateKeyError, [2, 1]);
  error("a: *no\nb: [", YAMLSyntaxError, [1, 4]);
  error("a: 1\nb: [", YAMLSyntaxError, [2, 5]);
});

test("bytes read as their text does, and positions skip the mark", () => {
  const bytes = new TextEncoder().encode("\ufeffa: 1\na: 2\n");
  assert.throws(() => parse(bytes), { code: "duplicate-key", line: 2, column: 1, offset: 5 });
  assert.throws(() => parse("\ufeffa: 1\na: 2\n"), { line: 2, column: 1, offset: 6 });
});

test("no call depth follows the input", () => {
  const depth = 100_000;
  const limits = "none";
  let value = parse(`${"[".repeat(depth)}${"]".repeat(depth)}`, { limits });
  for (let i = 1; i < depth; i++) value = (value as unknown[])[0];
  assert.deepStrictEqual(value, []);
  // Collection keys, compared with one another.
  const key = `${"[".repeat(depth)}${"]".repeat(depth)}`;
  error(`? ${key}\n: 1\n? ${key}\n: 2\n`, YAMLDuplicateKeyError, undefined, { limits });
  const anchored = `a: &a ${key}\nb: [*a]\n`;
  assert.doesNotThrow(() => parse(anchored, { limits }));
});

// Work is counted rather than timed: twice the input may read about twice as
// many characters, never four times.
test("reading takes work in proportion to the input", () => {
  const lines = (count: number, line: (i: number) => string): string =>
    Array.from({ length: count }, (_, i) => line(i)).join("");
  const shapes: [string, (size: number) => string][] = [
    ["many keys", (n) => lines(n, (i) => `k${i}: ${i}\n`)],
    ["keys that turn into a Map", (n) => `${lines(n, (i) => `${i}: ${i}\n`)}'1': x\n`],
    [
      "a chain of aliases",
      (n) => `a0: &a0 1\n${lines(n, (i) => `a${i + 1}: &a${i + 1} [*a${i}]\n`)}`,
    ],
    ["many anchors of one name", (n) => `[${"&a 0, *a, ".repeat(n)}0]`],
  ];
  for (const [name, shape] of shapes) {
    const work = (size: number): number => {
      const text = shape(size);
      return calls(String.prototype, "charCodeAt", () => parse(text, { limits: "none" }));
    };
    const ratio = work(2000) / work(1000);
    assert.ok(ratio < 2.5, `${name}: ${ratio}`);
  }
});

test("a shared node in many collection keys is examined once", () => {
  const text = (keys: number): string =>
    `- &big [${"[x], ".repeat(500)}x]\n- ${Array.from({ length: keys }, (_, i) => `? [*big, ${i}]\n  : 0\n  `).join("")}`;
  const work = (keys: number): number =>
    calls(Map.prototype, "get", () => parse(text(keys), { limits: "none" }));
  // Looking into the shared list again for each key would take 500 more each.
  assert.ok(work(20) - work(10) < 500, `${work(20) - work(10)}`);
});
