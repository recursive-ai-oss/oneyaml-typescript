// Writing values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  type StringifyOptions,
  stringify,
  Tagged,
  YAMLEncodingError,
  YAMLLimitError,
} from "oneyaml";
import { events } from "./support.ts";

function writes(value: unknown, text: string, options?: StringifyOptions): void {
  assert.equal(stringify(value, options), text);
}

test("null and booleans", () => {
  writes(null, "null\n");
  writes([null, true, false], "- null\n- true\n- false\n");
});

test("collections are block style, in insertion order", () => {
  writes(
    { b: [1, [2, 3], { c: 4, d: [] }], a: { e: {} } },
    "b:\n  - 1\n  - - 2\n    - 3\n  - c: 4\n    d: []\na:\n  e: {}\n",
  );
  writes([], "[]\n");
  writes({}, "{}\n");
  writes([[[1]], {}], "- - - 1\n- {}\n");
  writes(Object.assign(Object.create(null), { a: 1 }), "a: 1\n");
});

test("a string is plain unless some reader would take it for something else", () => {
  const plain = ["a", "hello world", "-a", "?a", "a:b", "a#b", "1.2.3", "e1x", "12%", "a,b[c]"];
  plain.push("é 日本語 😀", "http://example.com/a?b=1#c", "yesterday", "2001-12-14 meeting");
  for (const text of plain) writes(text, `${text}\n`);
});

test("a string that looks like another type is quoted", () => {
  const quoted = ["", "null", "~", "true", "False", "yes", "n", "ON", "off", "<<", "=", "."];
  quoted.push("123", "-5", "+5", "1.5", ".5", "1e3", "0x1F", "0o17", "0.", "-.inf", ".NaN", "08");
  quoted.push("0755", "0b101", "0X-F", "0b+1", "0o+7", "+-1", "--1", "1_000", "+_1", "1e3_");
  quoted.push("0_x123", "_1", "1:30", "190:20:30.5", "e1", "-E+9", "2001-12-14", "2001-1-1");
  quoted.push("2001-12-14t21:59:43.10-05:00", "2001-12-14 21:59:43.10 -5");
  for (const text of quoted) writes(text, `'${text}'\n`);
});

test("a string that is not plain syntax is quoted", () => {
  const quoted = [
    "- a",
    "? a",
    ": a",
    ":a",
    "a: b",
    "a:",
    "a #b",
    "#a",
    "&a",
    "*a",
    "!a",
    "|",
    ">",
  ];
  quoted.push(
    "%a",
    "@a",
    "`a",
    '"a',
    "[a",
    "]",
    "{a",
    "}",
    ",",
    "---",
    "... a",
    "-",
    "?",
    " a",
    "a ",
  );
  for (const text of quoted) writes(text, `'${text}'\n`);
  writes("'a", "'''a'\n");
});

test("double quotes only where an escape is needed", () => {
  writes("a\tb", '"a\\tb"\n');
  writes("x\ry", '"x\\ry"\n');
  writes("a\r\nb", '"a\\r\\nb"\n');
  writes(
    '\0\x01\x1b\x7f\x85\x9f\u2028\u2029\ufeff\ufffe\uffff"\\',
    '"\\0\\x01\\e\\x7F\\N\\x9F\\L\\P\\uFEFF\\uFFFE\\uFFFF\\"\\\\"\n',
  );
  writes("\xa0", "\xa0\n");
});

test("several lines are a literal block with the chomping that keeps them", () => {
  writes("a\nb", "|-\n  a\n  b\n");
  writes("a\n\nb\n", "|\n  a\n\n  b\n");
  writes("x\n\n", "|+\n  x\n\n");
  writes("\nx", "|-\n\n  x\n");
  writes({ a: "x\ny\n", b: ["z\n\n", 1] }, "a: |\n  x\n  y\nb:\n  - |+\n    z\n\n  - 1\n");
  writes([{ a: "make:\n\tcc" }], "- a: |-\n    make:\n    \tcc\n");
});

test("a block that begins with white space states its indentation", () => {
  writes({ a: "  b\nc" }, "a: |2-\n    b\n  c\n");
  writes([["\n\tb\n"]], "- - |2\n\n    \tb\n");
  writes({ a: { b: " x\n" } }, "a:\n    b: |4\n         x\n", { indent: 4 });
  // At the root, and with a step of more than one digit, readers disagree.
  writes("  b\nc", '"  b\\nc"\n');
  writes({ a: " x\n" }, 'a: " x\\n"\n', { indent: 12 });
});

test("lines that a block would not keep are escaped instead", () => {
  writes("\n", '"\\n"\n');
  writes("a\n  \nb", '"a\\n  \\nb"\n');
  writes("  \nfoo\n", '"  \\nfoo\\n"\n');
  writes("a\rb\nc", '"a\\rb\\nc"\n');
  writes({ "a\nb": 1 }, '"a\\nb": 1\n');
});

test("numbers", () => {
  writes([0, 1, -1, 1.0, 1.5, -0], "- 0\n- 1\n- -1\n- 1\n- 1.5\n- -0.0\n");
  writes([NaN, Infinity, -Infinity], "- .nan\n- .inf\n- -.inf\n");
  writes(
    [Number.MAX_SAFE_INTEGER, 2 ** 53, -1e20, 1e21, 1e-7, 1.5e-7, 5e-324],
    "- 9007199254740991\n- 9007199254740992.0\n- -100000000000000000000.0\n" +
      "- 1.0e+21\n- 1.0e-7\n- 1.5e-7\n- 5.0e-324\n",
  );
});

test("a bigint is an integer, exactly", () => {
  writes(
    [2n ** 64n, -(2n ** 63n) - 1n, 0n],
    "- 18446744073709551616\n- -9223372036854775809\n- 0\n",
  );
});

test("a Map is a mapping with keys of any type", () => {
  writes(
    new Map<unknown, unknown>([
      [1, "one"],
      [true, "yes"],
      [null, 2],
      ["1", 3],
    ]),
    "1: one\ntrue: 'yes'\nnull: 2\n'1': 3\n",
  );
  writes(new Map(), "{}\n");
});

test("a collection key takes the explicit form", () => {
  const map = new Map<unknown, unknown>([
    [[1, 2], { a: 1, b: 2 }],
    [{ c: 3 }, [4]],
    [[], "x\ny"],
  ]);
  writes(
    { m: map },
    "m:\n  ? - 1\n    - 2\n  : a: 1\n    b: 2\n  ? c: 3\n  : - 4\n  ? []\n  : |-\n    x\n    y\n",
  );
  writes(map, '{? [1, 2]: {a: 1, b: 2}, ? {c: 3}: [4], ? []: "x\\ny"}\n', { flow: true });
});

test("a key longer than an implicit key may be takes the explicit form", () => {
  const long = "a".repeat(1025);
  writes({ [long]: 1 }, `? ${long}\n: 1\n`);
  writes({ [long.slice(1)]: 1 }, `${long.slice(1)}: 1\n`);
  // The quotes count, and so does each half of a surrogate pair.
  const spaced = ` ${"a".repeat(1022)}`;
  writes({ [spaced]: 1 }, `? '${spaced}'\n: 1\n`);
  writes({ ["😀".repeat(513)]: [1] }, `? ${"😀".repeat(513)}\n: - 1\n`);
  writes({ [long]: 1 }, `{? ${long}: 1}\n`, { flow: true });
});

test("two keys that would be written the same are refused", () => {
  const map = new Map<unknown, unknown>([
    [1, "a"],
    [1n, "b"],
  ]);
  assert.throws(() => stringify(map), { name: "TypeError", message: /written the same/ });
});

test("a Set is a sequence", () => {
  writes(new Set([1, "a"]), "- 1\n- a\n");
  writes({ s: new Set() }, "s: []\n");
  writes(runInNewContext("new Map([['a', new Set([1])]])"), "a:\n  - 1\n");
});

test("bytes are !!binary, from any realm", () => {
  const bytes: Uint8Array[] = [new Uint8Array([0, 255]), Buffer.from([0, 255])];
  bytes.push(runInNewContext("new Uint8Array([0, 255])") as Uint8Array);
  for (const value of bytes) writes(value, "!!binary AP8=\n");
  writes({ a: new Uint8Array() }, "a: !!binary ''\n");
  writes(new Map([[new Uint8Array([1]), 2]]), "!!binary AQ==: 2\n");
  const large = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
  writes(large, `!!binary ${Buffer.from(large).toString("base64")}\n`);
});

test("a tagged value keeps its tag", () => {
  writes(new Tagged("!color", "red"), "!color red\n");
  writes([new Tagged("!n", 1), new Tagged("!s", "1")], "- !n 1\n- !s '1'\n");
  writes(new Tagged("!m", { a: 1 }), "!m\na: 1\n");
  writes({ k: new Tagged("!m", [1]), e: new Tagged("!e", {}) }, "k: !m\n  - 1\ne: !e {}\n");
  writes([new Tagged("!m", [1])], "- !m\n  - 1\n");
  writes(new Tagged("!t", "a\nb"), "!t |-\n  a\n  b\n");
  writes(new Tagged("tag:example.com,2000:x", null), "!<tag:example.com,2000:x> null\n");
  writes(new Tagged("tag:yaml.org,2002:set", []), "!!set []\n");
  writes(new Tagged("!a b!,é", 1), "!a%20b%21%2C%C3%A9 1\n");
  writes(new Map([[new Tagged("!k", "a"), 1]]), "!k a: 1\n");
  writes(new Map([[new Tagged("!k", [1]), 2]]), "? !k\n  - 1\n: 2\n");
  writes([new Tagged("!m", [1])], "[!m [1]]\n", { flow: true });
  for (const tag of ["", "!"]) assert.throws(() => stringify(new Tagged(tag, 1)), TypeError);
  for (const inner of [new Tagged("!b", 1), new Uint8Array(1)]) {
    assert.throws(() => stringify(new Tagged("!a", inner)), TypeError);
  }
});

test("toJSON decides what is written, and boxed values are unwrapped", () => {
  writes(new Date(0), "'1970-01-01T00:00:00.000Z'\n");
  writes({ a: { toJSON: (key: string) => [key] } }, "a:\n  - a\n");
  writes([{ toJSON: (key: string) => key }], "- '0'\n");
  writes([new Number(1), new String("a"), new Boolean(false)], "- 1\n- a\n- false\n");
  class Point {
    x = 1;
  }
  writes(new Point(), "x: 1\n");
});

test("undefined, functions and symbols are treated as JSON treats them", () => {
  const nothing = [undefined, () => 1, Symbol("s"), { toJSON: () => undefined }];
  for (const value of nothing) {
    assert.throws(() => stringify(value), TypeError);
    writes({ a: value, b: 1, c: value }, "b: 1\n");
    writes({ a: value }, "{}\n");
    writes([value, new Set([value])], "- null\n- - null\n");
    writes(new Map([["a", value]]), "{}\n");
    writes(new Map([[value, 1]]), "{}\n", { flow: true });
    writes(new Tagged("!t", value), "!t null\n");
  }
  // biome-ignore lint/suspicious/noSparseArray: a hole is what is under test.
  writes([, 1], "- null\n- 1\n");
});

test("keys such as __proto__ are ordinary keys", () => {
  const value = JSON.parse('{"__proto__": {"a": 1}, "constructor": 2}');
  writes(value, "__proto__:\n  a: 1\nconstructor: 2\n");
});

test("a lone surrogate is an encoding error", () => {
  const values = ["\ud800", "a\udc00", "\udc00\ud800", "\n\ud800", "\x01\ud800"];
  for (const value of values) {
    for (const at of [value, { [value]: 1 }, [value], new Tagged(`!${value}`, 1)]) {
      assert.throws(() => stringify(at), YAMLEncodingError);
    }
  }
});

test("indent sets the step of block style", () => {
  const value = { a: { b: [{ c: "x\ny", d: [1] }] } };
  writes(
    value,
    "a:\n    b:\n        - c: |-\n              x\n              y\n          d:\n              - 1\n",
    { indent: 4 },
  );
  writes(value, "a:\n b:\n  - c: |-\n     x\n     y\n    d:\n     - 1\n", { indent: 1 });
});

test("flow writes every collection on one line", () => {
  writes(
    { a: [1, "x,y", "a:b", "?q", "[", "p q"], b: {}, "c,d": "e\nf" },
    "{a: [1, 'x,y', 'a:b', '?q', '[', p q], b: {}, 'c,d': \"e\\nf\"}\n",
    { flow: true },
  );
  // A document that is one scalar is in no flow collection.
  writes("a,b", "a,b\n", { flow: true });
});

test("sortKeys orders the keys of objects and maps", () => {
  const value = { b: { d: 1, c: 2 }, a: [3, 1] };
  writes(value, "a:\n  - 3\n  - 1\nb:\n  c: 2\n  d: 1\n", { sortKeys: true });
  const map = new Map<unknown, number>([
    ["b", 1],
    [10, 2],
    ["a", 3],
    [9n, 4],
  ]);
  writes(map, "9: 4\n10: 2\na: 3\nb: 1\n", { sortKeys: true });
});

test("options that cannot be honoured are refused", () => {
  const bad = [{ indent: 0 }, { indent: 17 }, { indent: 1.5 }, { indent: "2" }, { flow: 1 }];
  for (const options of [...bad, { sortKeys: "yes" }]) {
    assert.throws(() => stringify(1, options as StringifyOptions), TypeError);
  }
});

test("an object that appears twice is written twice", () => {
  const shared = { a: [1] };
  writes([shared, shared], "- a:\n    - 1\n- a:\n    - 1\n");
  writes([shared, shared], "[{a: [1]}, {a: [1]}]\n", { flow: true });
});

test("what shared objects repeat is held to the alias budgets", () => {
  const list = [1, 2, 3];
  // The second copy is four nodes: the sequence and its three entries.
  stringify([list, list], { limits: { maxAliasNodes: 4 } });
  assert.throws(() => stringify([list, list], { limits: { maxAliasNodes: 3 } }), YAMLLimitError);
  const text = ["é".repeat(100)];
  stringify([text, text], { limits: { maxAliasBytes: 210 } });
  for (const maxAliasBytes of [150, 0]) {
    assert.throws(() => stringify([text, text], { limits: { maxAliasBytes } }), YAMLLimitError);
  }
  const bytes = new Uint8Array(300);
  assert.throws(
    () => stringify([bytes, bytes], { limits: { maxAliasBytes: 100 } }),
    YAMLLimitError,
  );
  // Nothing shared, so nothing is charged.
  stringify([[1], [2], text], { limits: { maxAliasNodes: 0, maxAliasBytes: 0 } });
});

test("shared structure cannot explode", () => {
  let value: unknown = ["lol"];
  for (let i = 0; i < 60; i++) value = [value, value];
  assert.throws(() => stringify(value), YAMLLimitError);
  assert.throws(() => stringify(value, { flow: true, limits: "untrusted" }), YAMLLimitError);
});

test("a cycle is a TypeError that names the path to it", () => {
  const value: { a: unknown[] } = { a: [1] };
  value.a.push({ "b c": value });
  for (const options of [{}, { flow: true }, { limits: "none" as const }]) {
    assert.throws(() => stringify(value, options), {
      name: "TypeError",
      message: 'the value contains a cycle at a[1]["b c"]',
    });
  }
  const self: unknown[] = [];
  self.push(self);
  assert.throws(() => stringify(self), { name: "TypeError", message: /cycle at \[0\]/ });
  const map = new Map<string, unknown>();
  map.set("m", new Tagged("!t", [map]));
  assert.throws(() => stringify(map), { name: "TypeError", message: /cycle/ });
});

function nested(depth: number): unknown {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = [value];
  return value;
}

test("maxDepth applies, and depth does not use the call stack", () => {
  stringify(nested(1024));
  assert.throws(() => stringify(nested(1025)), YAMLLimitError);
  assert.throws(() => stringify(nested(3), { limits: { maxDepth: 2 } }), YAMLLimitError);
  stringify(nested(2), { limits: { maxDepth: 2 } });
  writes(1, "1\n", { limits: { maxDepth: 0 } });
  assert.throws(() => stringify([], { limits: { maxDepth: 0 } }), YAMLLimitError);
  const deep = 200_000;
  writes(nested(deep), `${"[".repeat(deep)}1${"]".repeat(deep)}\n`, {
    flow: true,
    limits: "none",
  });
  writes(nested(3000), `${"- ".repeat(3000)}1\n`, { limits: "none" });
});

// Work is counted, not timed: a property is read once, or twice when the value
// is walked again to track its objects.
for (const [name, depth, width] of [
  ["wide", 1, 20_000],
  ["deep", 900, 1],
  ["deeper than the first walk goes", 1500, 1],
] as const) {
  test(`each property of a ${name} value is read at most twice`, () => {
    let reads = 0;
    let properties = 0;
    const counted = (next: unknown): object => {
      properties++;
      return Object.defineProperty({}, "a", {
        enumerable: true,
        get: () => {
          reads++;
          return next;
        },
      });
    };
    let value: unknown = 1;
    for (let i = 0; i < depth; i++) value = counted(value);
    const list = Array.from({ length: width }, () => counted(value));
    stringify(list, { flow: true, limits: "none" });
    // A shared chain is read once for every time it is written.
    const written = width + width * depth;
    assert.ok(reads <= 2 * written, `${reads} reads for ${properties} properties`);
  });
}

// Reads written text back through the event parser, resolving plain scalars as
// the YAML 1.2 core schema does for the values generated here.
function readBack(text: string): unknown {
  const { lines, error } = events(text, { limits: "none" });
  assert.ifError(error);
  const escaped: Record<string, string> = { "0": "\0", b: "\b", n: "\n", r: "\r", t: "\t" };
  const stack: { out: unknown[]; mapping: boolean }[] = [{ out: [], mapping: false }];
  for (const line of lines) {
    const kind = line.slice(0, 4);
    let value: unknown;
    if (kind === "+MAP" || kind === "+SEQ") {
      stack.push({ out: [], mapping: kind === "+MAP" });
      continue;
    }
    if (kind === "-MAP" || kind === "-SEQ") {
      const { out, mapping } = stack.pop() as (typeof stack)[number];
      const pairs = Array.from({ length: out.length / 2 }, (_, i) => [out[2 * i], out[2 * i + 1]]);
      value = mapping ? Object.fromEntries(pairs) : out;
    } else if (kind === "=VAL") {
      const style = line[5];
      const body = line.slice(6).replace(/\\(.)/g, (_, c: string) => escaped[c] ?? c);
      value = body;
      if (style === ":") {
        if (body === "null") value = null;
        else if (body === "true" || body === "false") value = body === "true";
        else if (/^-?[0-9]/.test(body) && !Number.isNaN(Number(body))) value = Number(body);
        else if (body === "[]") value = [];
      }
    } else continue;
    (stack.at(-1) as (typeof stack)[number]).out.push(value);
  }
  return stack[0]?.out[0];
}

const fragments = ["a", "word", " ", "  ", "\n", "\n\n", "\t", "\n  ", ": ", " #", "- ", "'", '"'];
fragments.push(
  "\\",
  "---",
  "...",
  "|",
  ">",
  "\r\n",
  "\x1b",
  "\x85",
  "\u2028",
  "\ufeff",
  "😀",
  "{",
  "]",
);
fragments.push(",", "%", "&a", "*a", "?", "yes", "null", "1", "0x", "_", ".", "e+", ":");

test("generated values read back equal", () => {
  let seed = 1;
  const random = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const string = (): string => {
    let text = "";
    for (let i = random(6); i > 0; i--) text += fragments[random(fragments.length)];
    return text;
  };
  const value = (depth: number): unknown => {
    const choice = random(depth > 3 ? 4 : 8);
    if (choice < 3) return string();
    if (choice === 3) return [null, true, false, 0, -7, 1.5, 2 ** 60][random(7)];
    if (choice < 6) return Array.from({ length: random(4) }, () => value(depth + 1));
    const entries = Array.from({ length: random(4) }, () => [string(), value(depth + 1)]);
    return Object.fromEntries(entries);
  };
  for (let i = 0; i < 3000; i++) {
    const original = value(0);
    const options = { indent: 1 + random(4), flow: random(4) === 0 };
    const text = stringify(original, options);
    assert.deepStrictEqual(readBack(text), original, JSON.stringify(text));
  }
});

// Long strings are scanned differently from short ones, to the same effect.
test("what needs quotes, escapes or a block is found anywhere in a long string", () => {
  const before = "abcdefghij klmnopqrst ";
  const after = " uvwxyz abcdefghij";
  const long = (middle: string): string => `${before}${middle}${after}`;
  for (const middle of ["a#b", "a:b", "[,]", "\xe9 \u65e5 \ud83d\ude00"]) {
    writes(long(middle), `${long(middle)}\n`);
  }
  for (const middle of ["a: b", "a #b"]) writes(long(middle), `'${long(middle)}'\n`);
  for (const [middle, escaped] of [
    ["\t", "\\t"],
    ["\r", "\\r"],
    ["\x7f", "\\x7F"],
    ["\x85", "\\N"],
    ["\u2028", "\\L"],
    ["\ufeff", "\\uFEFF"],
    ["\uffff", "\\uFFFF"],
  ] as const) {
    writes(long(middle), `"${long(escaped)}"\n`);
    writes(
      `${long(middle)}\nx`,
      middle === "\t" ? `|-\n  ${long(middle)}\n  x\n` : `"${long(escaped)}\\nx"\n`,
    );
  }
  writes(`${before}\n# a: b\n${after}`, `|-\n  ${before}\n  # a: b\n  ${after}\n`);
  writes(`${before}\n\ud83d\ude00`, `|-\n  ${before}\n  \ud83d\ude00\n`);
  writes(`${before}\n \t\n${after}`, `"${before}\\n \\t\\n${after}"\n`);
  for (const value of [long("\ud800"), `${long("\udc00")}\n`]) {
    assert.throws(() => stringify(value), YAMLEncodingError);
  }
  writes(`${before}${after} `, `'${before}${after} '\n`);
  writes("1".repeat(30), `'${"1".repeat(30)}'\n`);
});

test("keys are written the same way however many there are", () => {
  const keys = Array.from({ length: 1500 }, (_, i) => `${i}: ${"k".repeat(i % 100)}`);
  const item = Object.fromEntries(keys.map((key) => [key, 0]));
  const one = stringify(item).replace(/\n$/, "").replaceAll("\n", "\n  ");
  writes([item, item], `- ${one}\n- ${one}\n`);
});
