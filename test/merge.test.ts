import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ParseOptions,
  parse,
  parseAll,
  parseDocument,
  Tagged,
  YAMLDuplicateKeyError,
  type YAMLError,
  YAMLLimitError,
  YAMLSyntaxError,
} from "oneyaml";

const merge: ParseOptions = { merge: true };
const read = (text: string, options: ParseOptions = {}): unknown =>
  parse(text, { ...merge, ...options });
const lines = (count: number, make: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => make(i)).join("");

function refused(
  text: string,
  type: new (...args: never[]) => YAMLError,
  at: [number, number],
  options: ParseOptions = {},
): void {
  assert.throws(
    () => read(text, options),
    (error: YAMLError) => {
      assert.ok(error instanceof type, `${error.name}: ${error.message}`);
      assert.deepEqual([error.line, error.column], at, error.message);
      return true;
    },
  );
}

test("`<<` is an ordinary key unless asked for", () => {
  const text = "a: &a {x: 1}\nb: {<<: *a}";
  assert.deepEqual(parse(text), { a: { x: 1 }, b: { "<<": { x: 1 } } });
  assert.deepEqual(parse(text, { merge: false }), parse(text));
  assert.throws(() => parse("a", { merge: 1 as unknown as boolean }), TypeError);
});

test("entries are added where the `<<` stands, and the mapping's own win", () => {
  const text = "a: &a {x: 1, y: 2}\nb: {w: 0, <<: *a, z: 3}\n";
  assert.deepEqual(read(text), { a: { x: 1, y: 2 }, b: { w: 0, x: 1, y: 2, z: 3 } });
  assert.deepEqual(Object.keys((read(text) as { b: object }).b), ["w", "x", "y", "z"]);
  // Written before the merge and after it.
  const own = "{y: before, <<: {x: 1, y: 2, z: 3}, z: after}";
  assert.deepEqual(read(own), { y: "before", x: 1, z: "after" });
  assert.deepEqual(Object.keys(read(own) as object), ["y", "x", "z"]);
  const map = read(own, { maps: true }) as Map<string, unknown>;
  assert.deepEqual(
    [...map],
    [
      ["y", "before"],
      ["x", 1],
      ["z", "after"],
    ],
  );
});

test("in a sequence the earlier mapping wins", () => {
  const text = "- &a {x: a}\n- &b {x: b, y: b}\n- <<: [*a, *b, {y: c, z: c}]\n";
  assert.deepEqual((read(text) as unknown[])[2], { x: "a", y: "b", z: "c" });
  assert.deepEqual(read("a: &s [{x: 1}]\nb: {<<: *s}"), { a: [{ x: 1 }], b: { x: 1 } });
  assert.deepEqual(read("<<: []"), {});
  assert.deepEqual(read("<<: {}\na: 1"), { a: 1 });
});

test("merges of merges, in block style, and in every document", () => {
  const text = "a: &a\n  x: 1\nb: &b\n  <<: *a\n  y: 2\nc:\n  <<: *b\n";
  assert.deepEqual((read(text) as { c: unknown }).c, { x: 1, y: 2 });
  assert.deepEqual(read("<<: {<<: {x: 1}, y: 2}"), { x: 1, y: 2 });
  assert.deepEqual(parseAll("<<: {a: 1}\n---\n<<: {b: 2}\n", merge), [{ a: 1 }, { b: 2 }]);
});

test("only a plain `<<` in the place of a key merges", () => {
  for (const key of ['"<<"', "'<<'", "!!str <<", "! <<", "!x <<"]) {
    const value = read(`{${key}: {x: 1}}`);
    assert.doesNotMatch(JSON.stringify(value), /^\{"x"/, key);
  }
  assert.deepEqual(read("{!!merge <<: {x: 1}}"), { x: 1 });
  assert.deepEqual(read("{a: <<, b: [<<]}"), { a: "<<", b: ["<<"] });
  assert.equal(read("<<"), "<<");
  assert.deepEqual(read("{&k <<: {x: 1}, y: *k}"), { x: 1, y: "<<" });
  assert.deepEqual(read("{a: &k <<, *k : 1}"), { a: "<<", "<<": 1 });
  assert.deepEqual(read('{<<: {x: 1}, "<<": 2}'), { x: 1, "<<": 2 });
  assert.deepEqual(read('{<<: {"<<": {y: 1}}}'), { "<<": { y: 1 } });
});

test("any other value is refused at its place", () => {
  const values: [string, number][] = [
    ["1", 5],
    ["text", 5],
    ["", 4],
    ["!x a", 8],
    ["!x {a: 1}", 8],
    ["!x [{a: 1}]", 8],
    ["!!binary aGk=", 14],
  ];
  for (const [value, column] of values) refused(`<<: ${value}`, YAMLSyntaxError, [1, column]);
  refused("<<: [{a: 1}, 2]", YAMLSyntaxError, [1, 14]);
  refused("<<: [{a: [1, 2]}, [{b: 2}]]", YAMLSyntaxError, [1, 19]);
  refused("a: &a 1\n<<: *a", YAMLSyntaxError, [2, 5]);
  refused("a: &a [{}, 1]\n<<: *a", YAMLSyntaxError, [2, 5]);
  refused("&a {<<: *a}", YAMLSyntaxError, [1, 9]);
});

test("two `<<` in one mapping are a duplicate key, as are two own keys", () => {
  refused("<<: {a: 1}\n<<: {b: 2}", YAMLDuplicateKeyError, [2, 1]);
  refused("{<<: {a: 1}, a: 2, a: 3}", YAMLDuplicateKeyError, [1, 20]);
  refused("{<<: {a: 1}, a: 2, a: 3}", YAMLDuplicateKeyError, [1, 20], { maps: true });
  refused("{<<: {? [1] : x}, ? [1] : y, ? [1] : z}", YAMLDuplicateKeyError, [1, 32]);
});

test("keys keep their types", () => {
  const entries = (text: string, options: ParseOptions = {}): unknown[] => [
    ...(read(text, options) as Map<unknown, unknown>),
  ];
  assert.deepEqual(entries("<<: {1: a, null: b}", { maps: true }), [
    [1, "a"],
    [null, "b"],
  ]);
  // The same key, merged and written: the written one wins.
  assert.deepEqual(read("{<<: {1: merged}, 1: own}"), { "1": "own" });
  assert.deepEqual(read("{1: own, <<: {1: merged}}"), { "1": "own" });
  assert.deepEqual(read("{<<: [{.nan: a}, {.nan: b}]}"), { ".nan": "a" });
  // Keys that an object cannot keep apart make the mapping a `Map`.
  const both: [unknown, unknown][] = [
    ["first", 0],
    [1, "number"],
    ["1", "string"],
    ["last", 9],
  ];
  for (const text of [
    '{first: 0, <<: {1: number}, "1": string, last: 9}',
    '{first: 0, 1: number, <<: {"1": string}, last: 9}',
    '{first: 0, <<: [{1: number}, {"1": string}], last: 9}',
  ]) {
    assert.deepEqual(entries(text), both, text);
  }
  assert.deepEqual(entries('{<<: {1: a, b: 2}, "1": c, 1: d}'), [
    [1, "d"],
    ["b", 2],
    ["1", "c"],
  ]);
  assert.deepEqual(entries("{<<: {a: 1}, ? [k] : 2}"), [
    ["a", 1],
    [["k"], 2],
  ]);
  assert.deepEqual(entries("{x: 0, <<: {? [k] : 1, !t y: 2}, ? [k] : 3}"), [
    ["x", 0],
    [["k"], 3],
    [new Tagged("!t", "y"), 2],
  ]);
});

test("a mapping with merged entries compares by all of them", () => {
  const same = "? {<<: {1: a}}\n: x\n? {1: a}\n: y\n";
  refused(same, YAMLDuplicateKeyError, [3, 3]);
  const apart = '? {<<: {1: a}}\n: x\n? {"1": a}\n: y\n';
  assert.equal((read(apart) as Map<unknown, unknown>).size, 2);
});

test("`__proto__` in a merged mapping is an entry and nothing more", () => {
  const text = "{<<: {__proto__: {polluted: 1}, constructor: 2}, a: 1}";
  const value = read(text) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(Object.keys(value), ["__proto__", "constructor", "a"]);
  assert.equal(value.polluted, undefined);
  assert.equal(value.constructor, 2);
  const own = read("{<<: {__proto__: 1}, __proto__: {polluted: 2}}") as object;
  assert.equal(Object.getPrototypeOf(own), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(own, "__proto__")?.value, { polluted: 2 });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("merged entries count against maxAliasNodes", () => {
  // Written once and copied at every level.
  const nested = (depth: number): string =>
    `${"{<<: ".repeat(depth)}{${lines(2000, (i) => `k${i}: 1, `)}}${"}".repeat(depth)}`;
  assert.equal(Object.keys(read(nested(20), { limits: "untrusted" }) as object).length, 2000);
  assert.throws(() => read(nested(100), { limits: "untrusted" }), YAMLLimitError);
  assert.throws(() => read(nested(1000), { limits: "default" }), /maxAliasNodes/);
  refused("<<: {a: 1, b: 2}", YAMLLimitError, [1, 5], { limits: { maxAliasNodes: 1 } });
  // A small mapping merged into very many is charged by its entries.
  const many = `a: &a {${lines(100, (i) => `k${i}: 1, `)}}\nb: [${"{<<: *a},".repeat(400)}]`;
  assert.throws(() => read(many, { limits: "untrusted" }), YAMLLimitError);
  parse(many, { limits: "untrusted" });
  read(many);
});

test("maxKeyCollisions covers a mapping that merges filled", () => {
  // Integers that share a bucket of V8's `Map`: see key-collisions.test.ts.
  const hash = (key: number): number => {
    let k = (~key + (key << 15)) | 0;
    k ^= k >>> 12;
    k = (k + (k << 2)) | 0;
    k ^= k >>> 4;
    k = Math.imul(k, 2057);
    return (k ^ (k >>> 16)) & 0x3fffffff;
  };
  const keys: number[] = [];
  for (let i = 0; keys.length < 1100; i++) if ((hash(i) & 1023) === 7) keys.push(i);
  // Two sources too small to be checked, and a mapping that is not.
  const source = (from: number): string => `{${keys.slice(from, from + 550).join(": 1, ")}: 1}`;
  const text = `<<: [${source(0)}, ${source(550)}]`;
  for (const maps of [false, true]) {
    assert.throws(() => read(text, { maps, limits: "untrusted" }), /maxKeyCollisions/);
    read(text, { maps });
  }
  // One long name merged into many mappings is one name, not a collision.
  const long = `a: &a {? ${"x".repeat(20_000)} : 1}\nb: [${"{<<: *a},".repeat(200)}]`;
  read(long, { limits: { preset: "untrusted", maxAliasBytes: Infinity } });
});

test("a document shows what is written", () => {
  assert.throws(() => parseDocument("<<: {a: 1}", { merge: true } as ParseOptions), TypeError);
  const doc = parseDocument("<<: {a: 1}");
  assert.deepEqual(doc.get([]), { "<<": { a: 1 } });
  assert.equal(doc.get(["a"]), undefined);
});
