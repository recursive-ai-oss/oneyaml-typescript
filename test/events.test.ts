// Parsing to events.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseAll, parseDocument } from "oneyaml";
import type { LimitPreset, Limits } from "../dist/types.js";
import { events as parseEvents } from "./support.ts";

function events(input: string | Uint8Array, limits?: LimitPreset | Limits) {
  return parseEvents(input, { limits });
}

/** The events inside `+STR … -STR` of input that must parse. */
function parsed(input: string | Uint8Array, limits?: LimitPreset | Limits): string[] {
  const { lines, error } = events(input, limits);
  assert.equal(error, undefined, typeof input === "string" ? input : "bytes");
  assert.equal(lines[0], "+STR");
  assert.equal(lines.at(-1), "-STR");
  return lines.slice(1, -1);
}

/** The events of the root of the only document. */
function root(input: string): string[] {
  const lines = parsed(input);
  assert.match(lines[0] as string, /^\+DOC/);
  assert.match(lines.at(-1) as string, /^-DOC/);
  return lines.slice(1, -1);
}

/** Category, line, column and offset of the error in `input`. */
function failure(input: string | Uint8Array, limits?: LimitPreset | Limits): string {
  const { error } = events(input, limits);
  assert.ok(error, typeof input === "string" ? `no error for ${input.slice(0, 80)}` : "no error");
  return `${error.code} ${error.line}:${error.column} @${error.offset}`;
}

test("in a flow collection `?` needs white space or a line break after it", () => {
  // The error is at what follows, since a `?` could go on.
  const refused: [source: string, column: number][] = [
    ["{? a: b, ?}", 11],
    ["{? a: b, ?]", 11],
    ["{?}", 3],
    ["[?]", 3],
    ["{?,}", 3],
    ["[?, a]", 3],
    ["{?[a]: 1}", 3],
    ["{?{}}", 3],
    ["[[?]]", 4],
    ["{a: {?}}", 7],
    ["{a: ?}", 6],
    ["[a, ?]", 6],
    ["{? ?}", 5],
    ["{!t ?}", 6],
    ["{&a ?]", 6],
  ];
  for (const [source, column] of refused) {
    assert.match(failure(source), new RegExp(`^syntax 1:${column} `), source);
  }
  assert.match(failure("[?"), /^syntax 1:3 /);
  for (const source of [
    "{? }",
    "{?\n}",
    "{?\t}",
    "[? ]",
    "{? # c\n}",
    "{? , a}",
    "{?a}",
    "[?#]",
    "[?:]",
  ]) {
    parsed(source);
  }
});

test("a stream of no documents", () => {
  assert.deepEqual(parsed(""), []);
  assert.deepEqual(parsed("# only a comment\n\n"), []);
  assert.deepEqual(parsed("...\n"), []);
});

test("block collections, and a sequence at its key's indentation", () => {
  assert.deepEqual(root("a:\n- 1\n- b: 2\n  c:\n? [x]\n: - y\n"), [
    "+MAP",
    "=VAL :a",
    "+SEQ",
    "=VAL :1",
    "+MAP",
    "=VAL :b",
    "=VAL :2",
    "=VAL :c",
    "=VAL :",
    "-MAP",
    "-SEQ",
    "+SEQ []",
    "=VAL :x",
    "-SEQ",
    "+SEQ",
    "=VAL :y",
    "-SEQ",
    "-MAP",
  ]);
});

test("flow collections, pairs and collections as keys", () => {
  assert.deepEqual(root('{a: [b, c: d, ? e], "f":g, h}'), [
    "+MAP {}",
    "=VAL :a",
    "+SEQ []",
    "=VAL :b",
    "+MAP {}",
    "=VAL :c",
    "=VAL :d",
    "-MAP",
    "+MAP {}",
    "=VAL :e",
    "=VAL :",
    "-MAP",
    "-SEQ",
    '=VAL "f',
    "=VAL :g",
    "=VAL :h",
    "=VAL :",
    "-MAP",
  ]);
  assert.deepEqual(root("[a]: {b: c}\n"), [
    "+MAP",
    "+SEQ []",
    "=VAL :a",
    "-SEQ",
    "+MAP {}",
    "=VAL :b",
    "=VAL :c",
    "-MAP",
    "-MAP",
  ]);
});

test("every scalar style folds and escapes", () => {
  const cases: [string, string][] = [
    ["a\n  b\n\n  c # d\n", ":a b\\nc"],
    ["'it''s \n\n  here'", "'it's\\nhere"],
    ['"a\\tb\\x41\\u00e9\\U0001F600 \\\n  c\n d"', '"a\\tbAé😀 c d'],
    ['"\\ud83d\\ude00"', '"😀'],
    ["|\n  a\n   b\n\n", "|a\\n b\\n"],
    ["|-\n  a\n\n", "|a"],
    ["|+\n  a\n\n", "|a\\n\\n"],
    [">\n  a\n  b\n\n  c\n    d\n  e\n", ">a b\\nc\\n  d\\ne\\n"],
    ["--- |1\n a\n", "| a\\n"],
    [">\n", ">"],
  ];
  for (const [input, value] of cases) assert.deepEqual(root(input), [`=VAL ${value}`], input);
});

test("anchors, aliases, tags, directives and several documents", () => {
  const input =
    "%TAG !e! tag:example.com,2000:\n--- !e!a%21\n- &x !!str b\n- *x\n- ! c\n...\n!d e\n";
  assert.deepEqual(parsed(input), [
    "+DOC ---",
    "+SEQ <tag:example.com,2000:a!>",
    "=VAL &x <tag:yaml.org,2002:str> :b",
    "=ALI *x",
    "=VAL <!> :c",
    "-SEQ",
    "-DOC ...",
    "+DOC",
    "=VAL <!d> :e",
    "-DOC",
  ]);
  // A `%TAG` handle belongs to its own document.
  assert.equal(failure("%TAG !e! a:\n--- !e!x\n---\n!e!y\n"), "syntax 4:1 @25");
});

test("syntax errors carry line, column and offset", () => {
  const cases: [string, string][] = [
    ["a: b: c\n", "syntax 1:6 @5"],
    ["a: b\r c: d\r", "syntax 2:4 @8"],
    ["a: b\r\n c: d\r\n", "syntax 2:4 @9"],
    ["[😀]]\n", "syntax 1:4 @4"],
    ['\ufeffa: "x"y\n', "syntax 1:7 @7"],
    ["[a, b\n", "syntax 2:1 @6"],
    ["a: 1\nb\nc: 2\n", "syntax 2:2 @6"],
    ["a:\n\tb: 1\n", "syntax 2:2 @4"],
    ["'a\n---\n'", "syntax 2:4 @6"],
    ["a: 1\n&b *a\n", "syntax 2:4 @8"],
    ["# \x07\n", "syntax 1:3 @2"],
    ["a\ufeffb: c\n", "syntax 1:2 @1"],
    ["%YAML 2.0\n---\n", "syntax 1:10 @9"],
    ['"\\ud800"', "syntax 1:8 @7"],
  ];
  for (const [input, expected] of cases) assert.equal(failure(input), expected, input);
});

test("a tab-only line after a block scalar ends the document or is an error", () => {
  // Only comments and blank lines are left of the document.
  for (const input of [
    "a: |\n  x\n\t\n",
    "a: |\n  x\n\t",
    "a: |\n  x\n\t\n# c\n\n\t# d\n",
    "a: >\n  x\n \t\n...\n",
    "a: |\n  x\n\t\n# c\n---\nb\n",
    "a: |\n  x\n\t\n\ufeff---\nb\n",
    "a: |\n\t\n",
    // After a comment, a tab is white space like any other.
    "a: |\n  x\n# c\n\t\nb: 1\n",
    // At the content's indentation it is content.
    "a: |\n  x\n  \t\nb: 1\n",
  ]) {
    parsed(input);
    assert.doesNotThrow(() => parseAll(input), input);
  }
  const cases: [string, string][] = [
    ["a: |\n  x\n\t\nb: 1\n", "3:1 @9"],
    ["a: |\n  x\n\t\n# c\nb: 1\n", "3:1 @9"],
    ["a: |\n  x\n\t\n\n  # c\n\t# d\n\nb: 1\n", "3:1 @9"],
    ["a: >\n  x\n\t\n# c\nb: 1\n", "3:1 @9"],
    ["a: |\n  x\n\n\t\nb: 1\n", "4:1 @10"],
    ["- |\n  x\n\t\n# c\n- y\n", "3:1 @8"],
    ["a:\n  b: |\n    x\n \t\n# c\n  c: 1\n", "4:2 @17"],
    ["a:\n  b: |\n    x\n\t\nc: 1\n", "4:1 @16"],
    ["a: |\n\t\n# c\nb: 1\n", "2:1 @5"],
    ["|\n x\n\t\ny\n", "3:1 @5"],
    ["a: |\r\n  x\r\n\t\r\n# c\r\nb: 1\r\n", "3:1 @11"],
    // A marker starts its line; after white space the dashes are text.
    ["a: |\n  x\n\t\n  ---\n", "3:1 @9"],
  ];
  for (const [input, position] of cases) {
    assert.equal(failure(input), `syntax ${position}`, input);
    const expected = { code: "syntax", offset: Number(position.split("@")[1]) };
    assert.throws(() => parseAll(input), expected, input);
    assert.throws(() => parseDocument(input), expected, input);
  }
  // A character that is not allowed comes first where it stands.
  assert.equal(failure("a: |\n  x\n\t\n# \u0001\nb: 1\n"), "syntax 4:3 @13");
});

test("a byte order mark cannot follow a directive", () => {
  assert.equal(failure("%YAML 1.2\n\ufeff---\na\n"), "syntax 2:1 @10");
  assert.equal(failure("%TAG ! x\n# c\n\ufeff---\na\n"), "syntax 3:1 @13");
  parsed("\ufeff%YAML 1.2\n---\na\n");
  parsed("a\n...\n\ufeff%YAML 1.2\n---\nb\n");
});

test("the events before an error come with it", () => {
  assert.deepEqual(events("a: 1\nb: ]\n").lines, [
    "+STR",
    "+DOC",
    "+MAP",
    "=VAL :a",
    "=VAL :1",
    "=VAL :b",
  ]);
});

/** `text` in UTF-16 or UTF-32, with a byte order mark unless told otherwise. */
function encode(text: string, width: 2 | 4, little: boolean, mark = true): Uint8Array {
  const marked = mark ? `\ufeff${text}` : text;
  const units =
    width === 2
      ? Array.from({ length: marked.length }, (_, i) => marked.charCodeAt(i))
      : Array.from(marked, (character) => character.codePointAt(0) as number);
  const bytes = new Uint8Array(units.length * width);
  const view = new DataView(bytes.buffer);
  for (const [i, unit] of units.entries()) {
    if (width === 2) view.setUint16(i * 2, unit, little);
    else view.setUint32(i * 4, unit, little);
  }
  return bytes;
}

test("bytes in every encoding, with and without a byte order mark", () => {
  const text = "a: é😀\n";
  const expected = root(text);
  const utf8 = new TextEncoder().encode(text);
  assert.deepEqual(parsed(utf8), parsed(text));
  for (const width of [2, 4] as const) {
    for (const little of [true, false]) {
      for (const mark of [true, false]) {
        const lines = parsed(encode(text, width, little, mark));
        assert.deepEqual(lines.slice(1, -1), expected, `${width} ${little} ${mark}`);
      }
    }
  }
  const foreign = runInNewContext("new Uint8Array([97, 58, 32, 98])") as Uint8Array;
  assert.deepEqual(parsed(foreign), parsed("a: b"));
});

test("ill-formed input is an encoding error, never replaced", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  assert.equal(failure(bytes(0x61, 0x3a, 0x20, 0xff)), "encoding 1:4 @3");
  assert.equal(failure(bytes(0x0a, 0xc3, 0xa9, 0xed, 0xa0, 0x80)), "encoding 2:2 @2");
  assert.equal(failure(bytes(0xc3)), "encoding 1:1 @0");
  assert.equal(failure(bytes(0xff, 0xfe, 0x61, 0, 0, 0xd8, 0x62, 0)), "encoding 1:2 @1");
  assert.equal(failure(bytes(0xff, 0xfe, 0x61, 0, 0x62)), "encoding 1:2 @1");
  assert.equal(failure(bytes(0, 0, 0, 0x61, 0, 0x11, 0, 0)), "encoding 1:2 @1");
  assert.equal(failure("a: \ud800"), "encoding 1:4 @3");
});

test("depth, input, scalar and document limits", () => {
  // Block and flow collections count together, and so does a `key: value` pair.
  parsed("- a: [b]\n", { maxDepth: 3 });
  assert.match(failure("- a: [b]\n", { maxDepth: 2 }), /^limit 1:6 /);
  assert.match(failure("[a: 1]\n", { maxDepth: 1 }), /^limit 1:3 /);
  assert.match(failure("[[a]]: 1\n", { maxDepth: 2 }), /^limit /);

  // Sizes are bytes of UTF-8: this is six of them in four UTF-16 units.
  parsed("é: é", { maxInputBytes: 6 });
  assert.match(failure("é: é", { maxInputBytes: 5 }), /^limit 1:1 /);
  assert.match(failure(new TextEncoder().encode("é: é"), { maxInputBytes: 5 }), /^limit /);

  for (const input of ["abcé", "'abcé'", '"abc\\u00e9"', "|-\n abcé\n", "[abcé]"]) {
    parsed(input, { maxScalarBytes: 5 });
    assert.match(failure(input, { maxScalarBytes: 4 }), /^limit /, input);
  }
  assert.match(failure("!<tag:x,1:long> a", { maxScalarBytes: 8 }), /^limit /);

  parsed("a\n--- b\n", { maxDocuments: 2 });
  assert.match(failure("a\n--- b\n", { maxDocuments: 1 }), /^limit 2:1 /);
  assert.match(failure("[".repeat(129), "untrusted"), /^limit 1:129 /);
});

const deep: [string, (n: number) => string, number][] = [
  ["flow sequences", (n) => "[".repeat(n) + "]".repeat(n), 1],
  ["flow mappings", (n) => "{a: ".repeat(n) + "}".repeat(n), 1],
  ["compact block sequences", (n) => `${"- ".repeat(n)}x`, 1],
  ["explicit keys", (n) => `${"? ".repeat(n)}x`, 1],
  ["pairs", (n) => `${"[a: ".repeat(n)}${"]".repeat(n)}`, 2],
];

test("nesting a hundred thousand deep does not overflow the stack", () => {
  for (const [name, make, per] of deep) {
    const lines = parsed(make(100_000), "none");
    const opened = lines.filter((line) => /^\+(SEQ|MAP)/.test(line)).length;
    assert.equal(opened, 100_000 * per, name);
  }
});

// Characters read and records moved, counted rather than timed.
test("work grows with the input, not with its square", () => {
  const charCodeAt = String.prototype.charCodeAt;
  const copyWithin = Int32Array.prototype.copyWithin;
  let work = 0;
  const count = (input: string): number => {
    String.prototype.charCodeAt = function (index) {
      work++;
      return charCodeAt.call(this, index);
    };
    Int32Array.prototype.copyWithin = function (target, start, end) {
      work += (end ?? this.length) - start;
      return copyWithin.call(this, target, start, end);
    };
    work = 0;
    try {
      events(input, "none");
    } finally {
      String.prototype.charCodeAt = charCodeAt;
      Int32Array.prototype.copyWithin = copyWithin;
    }
    return work;
  };
  const shapes: [string, (n: number) => string][] = [
    ...deep.map(([name, make]): [string, (n: number) => string] => [name, make]),
    ["unclosed, then many lines", (n) => "{".repeat(n) + "\n".repeat(n)],
    ["keys that are collections", (n) => "[a]: 1\n".repeat(n)],
    ["nested pair keys", (n) => `- ${"[".repeat(8)}x${"]: 1".repeat(8)}\n`.repeat(n / 8)],
    ["blank lines inside scalars", (n) => `a: |\n${"\n".repeat(n)}  b\nc: d${"\n".repeat(n)}e\n`],
    ["quoted byte order marks", (n) => '- "\ufeff"\n'.repeat(n)],
    ["one tag prefix", (n) => `%TAG !e! ${"p".repeat(n)}:\n---\n${"- !e!x y\n".repeat(n / 8)}`],
  ];
  for (const [name, make] of shapes) {
    const small = count(make(2_000));
    const large = count(make(16_000));
    assert.ok(large < small * 10, `${name}: ${small} units of work grew to ${large}`);
  }
});

test("offsets count a byte order mark in a string, not the first one in bytes", () => {
  const cases: [string, number][] = [
    ["\ufeffa: ]", 4],
    ["\ufeff\ufeffa: ]", 5],
  ];
  for (const [input, offset] of cases) {
    assert.equal(failure(input), `syntax 1:4 @${offset}`);
    for (const bytes of [new TextEncoder().encode(input), encode(input, 2, true, false)]) {
      assert.equal(failure(bytes), `syntax 1:4 @${offset - 1}`);
    }
  }
  assert.equal(failure("\ufeff\ud800"), "encoding 1:1 @1");
});

test("a detached or out-of-bounds view is empty input", () => {
  const detached = new TextEncoder().encode("a: 1");
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  assert.deepEqual(parsed(detached), []);
  // Resizable buffers are newer than the language level checked against.
  const Resizable = ArrayBuffer as unknown as new (
    length: number,
    options: { maxByteLength: number },
  ) => ArrayBuffer & { resize(length: number): void };
  const buffer = new Resizable(4, { maxByteLength: 8 });
  const fixed = new Uint8Array(buffer, 0, 4);
  buffer.resize(2);
  assert.deepEqual(parsed(fixed), []);
});

test("an alias to an anchor that is not there is still an event", () => {
  assert.deepEqual(root("*nowhere"), ["=ALI *nowhere"]);
});

test("repeating a %TAG prefix is bounded like alias expansion", () => {
  const prefix = `tag:x,2000:${"a".repeat(40)}`; // 51 bytes
  const input = `%TAG !e! ${prefix}\n%TAG !! ${prefix}\n---\n- !e!a x\n- !e!a y\n- !!b z\n`;
  // Each use is the whole tag written out: `!<`, 51 bytes, one more and `>`.
  parsed(input, { maxAliasBytes: 3 * 55 });
  const { lines, error } = events(input, { maxAliasBytes: 3 * 55 - 1 });
  assert.equal(`${error?.code} ${error?.line}:${error?.column}`, "limit 6:3");
  assert.equal(lines.filter((line) => line.startsWith("=VAL")).length, 2);

  // The count runs over the whole stream; the built-in handles cost nothing.
  const stream = "%TAG !e! tag:x:\n--- !e!a x\n...\n%TAG !e! tag:x:\n--- !e!a y\n";
  assert.match(failure(stream, { maxAliasBytes: 19 }), /^limit 5:5 /);
  parsed("[!!str a, !local b, !<tag:x,1:y> c, ! d]", { maxAliasBytes: 0 });

  // An escape that needs none when written out again counts as one character.
  const escaped = "%TAG !e! tag:x:%41\n---\n!e!a x\n";
  parsed(escaped, { maxAliasBytes: 11 });
  assert.match(failure(escaped, { maxAliasBytes: 10 }), /^limit 3:1 /);
});
