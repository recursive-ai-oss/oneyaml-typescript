// What any input gives, whatever its encoding, buffer, size or depth: parse
// events, or an error at the right place.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { Worker } from "node:worker_threads";
import { YAMLEncodingError, YAMLLimitError, YAMLSyntaxError } from "oneyaml";
import type { LimitPreset, Limits } from "../dist/types.js";
import { events as parseEvents } from "./support.ts";

function events(input: string | Uint8Array, limits?: LimitPreset | Limits) {
  return parseEvents(input, { limits });
}

function lines(input: string | Uint8Array, limits?: LimitPreset | Limits): string[] {
  const result = events(input, limits);
  assert.equal(result.error, undefined, result.error?.message);
  return result.lines;
}

type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "utf-32le" | "utf-32be";

function encode(text: string, encoding: Encoding): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(text);
  const wide = encoding.startsWith("utf-32");
  const little = encoding.endsWith("le");
  const units = wide
    ? [...text].map((character) => character.codePointAt(0) as number)
    : Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
  const size = wide ? 4 : 2;
  const view = new DataView(new ArrayBuffer(units.length * size));
  units.forEach((unit, index) => {
    if (wide) view.setUint32(index * size, unit, little);
    else view.setUint16(index * size, unit, little);
  });
  return new Uint8Array(view.buffer);
}

const encodings: Encoding[] = ["utf-8", "utf-16le", "utf-16be", "utf-32le", "utf-32be"];

test("events are written in the yaml-test-suite notation", () => {
  const source = [
    "%TAG !e! tag:example.com,2000:",
    "--- !e!top",
    "&a k: [ 'b', \"c\\n\\t\\\\\\0\\b\\r\", !!str d ] # comment",
    "l: |",
    "  x",
    "f: >-",
    "  y",
    "m: {n: *a}",
    "...",
  ].join("\n");
  assert.deepEqual(lines(source), [
    "+STR",
    "+DOC ---",
    "+MAP <tag:example.com,2000:top>",
    "=VAL &a :k",
    "+SEQ []",
    "=VAL 'b",
    '=VAL "c\\n\\t\\\\\\0\\b\\r',
    "=VAL <tag:yaml.org,2002:str> :d",
    "-SEQ",
    "=VAL :l",
    "=VAL |x\\n",
    "=VAL :f",
    "=VAL >y",
    "=VAL :m",
    "+MAP {}",
    "=VAL :n",
    "=ALI *a",
    "-MAP",
    "-MAP",
    "-DOC ...",
    "-STR",
  ]);
});

test("bytes in every encoding give the events of the text", () => {
  const source = "\uFEFFk\u00E9: \u{1F600}\n";
  const expected = lines(source);
  assert.deepEqual(expected.slice(3, 5), ["=VAL :k\u00E9", "=VAL :\u{1F600}"]);
  for (const encoding of encodings) {
    assert.deepEqual(lines(encode(source, encoding)), expected, encoding);
  }
});

test("a NUL character in a string does not cut it short", () => {
  // Cut at the NUL, this would be a good document.
  const { error } = events("a: 1\n\u0000");
  assert.equal(error?.line, 2);
});

// Each input has a stray `]`, or a bad character, at the position given.
const positions: [name: string, input: string, line: number, column: number, offset: number][] = [
  ["first line", "a: ]", 1, 4, 3],
  ["after LF", "a: 1\nb: ]", 2, 4, 8],
  ["after CR LF", "a: 1\r\nb: 2\r\nc: ]", 3, 4, 15],
  ["after a lone CR", "a: 1\rb: ]", 2, 4, 8],
  ["after a character outside the BMP", "[\u{1F600}]]", 1, 4, 4],
  ["after two such lines", "k\u{1F600}: \u{1F600}\nk: ]", 2, 4, 11],
  ["after a byte order mark", '\uFEFF"x" y', 1, 5, 5],
  ["on the second line after a byte order mark", "\uFEFFa: 1\nb: ]", 2, 4, 9],
  ["after two byte order marks", "\uFEFF\uFEFFa: ]", 1, 4, 5],
  ["after a mark that opens a later document", "a\n...\n\uFEFF]", 3, 1, 7],
  ["at the end of the input", "a: [b", 1, 6, 5],
];

for (const [name, input, line, column, offset] of positions) {
  test(`an error's position is right ${name}`, () => {
    // The offsets listed are those into the string. Decoding bytes drops one
    // leading byte order mark, so theirs is one less when there is a mark.
    const decodedOffset = input.startsWith("\uFEFF") ? offset - 1 : offset;
    const sources = [input, ...encodings.map((encoding) => encode(input, encoding))];
    for (const source of sources) {
      const { error } = events(source);
      assert.ok(error instanceof YAMLSyntaxError, error?.message);
      const expected = typeof source === "string" ? offset : decodedOffset;
      assert.deepEqual([error.line, error.column, error.offset], [line, column, expected]);
      const text =
        typeof source === "string" ? source : new TextDecoder().decode(encode(input, "utf-8"));
      assert.equal(text.slice(expected), input.slice(offset));
    }
  });
}

test("the lines read before an error come with it", () => {
  const { lines, error } = events("- a\n- ]");
  assert.deepEqual(lines, ["+STR", "+DOC", "+SEQ", "=VAL :a"]);
  assert.equal(error?.code, "syntax");
});

test("an undeclared tag handle is an error", () => {
  assert.equal(events("!e!x a").error?.code, "syntax");
});

test("a lone surrogate is an encoding error where it stands", () => {
  const cases: [string, number, number, number][] = [
    ["\uD800", 1, 1, 0],
    ["a: \uDC00", 1, 4, 3],
    ["a: \uD800x", 1, 4, 3],
    ["\u{1F600}\r\n\u{1F600}\r\u{1F600}\uDBFF", 3, 2, 9],
    ["\uFEFFa\n\uDFFF", 2, 1, 3],
    ["\uFEFF\uD800", 1, 1, 1],
    ["\uFEFF\uFEFF\uD800", 1, 1, 2],
    // Reversed halves are two lone surrogates.
    ["\uDE00\uD83D", 1, 1, 0],
  ];
  for (const [input, line, column, offset] of cases) {
    const { lines, error } = events(input);
    assert.ok(error instanceof YAMLEncodingError, JSON.stringify(input));
    assert.deepEqual(lines, []);
    assert.deepEqual([error.line, error.column, error.offset], [line, column, offset]);
  }
  // Inside a comment too: the text as a whole is not text.
  assert.ok(events("a # \uD800").error instanceof YAMLEncodingError);
});

test("malformed bytes are an encoding error where they stand", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const lineTwo = [...new TextEncoder().encode("\u{1F600}: 1\r\nb: ")];
  const cases: [Uint8Array, number, number, number][] = [
    [bytes(0xff), 1, 1, 0],
    // Two byte order marks: the second one counts.
    [bytes(0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0xff), 1, 1, 1],
    [bytes(...lineTwo, 0xc3, 0x28), 2, 4, 10],
    // A byte order mark, "a", and half a UTF-16 code unit.
    [bytes(0xff, 0xfe, 0x61, 0, 0x62), 1, 2, 1],
    // UTF-32BE "a", then a value beyond the last code point.
    [bytes(0, 0, 0, 0x61, 0, 0x11, 0, 0), 1, 2, 1],
  ];
  for (const [input, line, column, offset] of cases) {
    const { lines, error } = events(input);
    assert.ok(error instanceof YAMLEncodingError, String(input));
    assert.deepEqual(lines, []);
    assert.deepEqual([error.line, error.column, error.offset], [line, column, offset]);
  }
});

test("empty input is an empty stream", () => {
  for (const input of ["", new Uint8Array(), Buffer.alloc(0), "\uFEFF"]) {
    assert.deepEqual(lines(input), ["+STR", "-STR"]);
  }
});

test("only the bytes of the view are read, from any kind of buffer", () => {
  const text = new TextEncoder().encode("]]a: 1]]");
  const expected = lines("a: 1");
  const shared = new Uint8Array(new SharedArrayBuffer(text.length));
  shared.set(text);
  const otherRealm = runInNewContext("new Uint8Array(bytes)", {
    bytes: [...text],
  }) as Uint8Array;
  for (const input of [text, shared, Buffer.from(text), otherRealm]) {
    assert.deepEqual(lines(input.subarray(2, 6)), expected);
  }
  assert.deepEqual([...shared], [...text]);
});

test("detached and resized buffers are safe", () => {
  const empty = ["+STR", "-STR"];
  const detached = new TextEncoder().encode("a: 1");
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  assert.deepEqual(lines(detached), empty);

  // `resize` is newer than the language level this package is checked against.
  const Resizable = ArrayBuffer as unknown as new (
    length: number,
    options: { maxByteLength: number },
  ) => ArrayBuffer & { resize(length: number): void };
  const buffer = new Resizable(4, { maxByteLength: 16 });
  const tracking = new Uint8Array(buffer);
  const fixed = new Uint8Array(buffer, 0, 4);
  fixed.set(new TextEncoder().encode("a: 1"));
  buffer.resize(2);
  assert.deepEqual(lines(tracking), lines("a:"));
  assert.deepEqual(lines(fixed), empty);
  buffer.resize(0);
  assert.deepEqual(lines(tracking), empty);
});

test("each limit on reading is enforced, and Infinity lifts it", () => {
  const cases: [keyof Limits, number, string, string][] = [
    ["maxDepth", 2, "[[1]]", "[[[1]]]"],
    ["maxInputBytes", 4, "\u00E9: 1".slice(0, 3), "\u00E9: 1"],
    ["maxScalarBytes", 2, "a: \u00E9", "a: \u00E9e"],
    ["maxDocuments", 2, "a\n--- b", "a\n--- b\n--- c"],
  ];
  for (const [name, limit, within, beyond] of cases) {
    lines(within, { [name]: limit });
    const { error } = events(beyond, { [name]: limit });
    assert.ok(error instanceof YAMLLimitError, `${name}: ${error?.message}`);
    assert.equal(typeof error.line, "number");
    lines(beyond, { [name]: Infinity });
    lines(beyond, "none");
  }
});

test("the presets limit reading", () => {
  const deep = (depth: number) => "[".repeat(depth) + "]".repeat(depth);
  lines(deep(128), "untrusted");
  assert.equal(events(deep(129), "untrusted").error?.code, "limit");
  lines(deep(1024));
  assert.equal(events(deep(1025)).error?.code, "limit");
  lines(deep(1025), "none");
});

test("the bytes that %TAG prefixes add are bounded, to the byte", () => {
  const tagged = (count: number) => "- !e!x\n".repeat(count);
  // Written out, `!<tag:abc:x>` is 12 bytes, so three uses cost 36.
  const source = (count: number) => `%TAG !e! tag:abc:\n---\n${tagged(count)}`;
  lines(source(3), { maxAliasBytes: 36 });
  const { lines: read, error } = events(source(4), { maxAliasBytes: 36 });
  assert.ok(error instanceof YAMLLimitError, error?.message);
  assert.deepEqual([error.line, error.column], [6, 3]);
  assert.equal(read.length, 6);
  assert.equal(events(source(3), { maxAliasBytes: 35 }).error?.code, "limit");
  lines(source(4), { maxAliasBytes: Infinity });
  lines(source(4), "none");

  // The total runs over the whole stream, and a handle is its document's own.
  const two = `${source(2)}...\n${source(2)}`;
  assert.equal(events(two, { maxAliasBytes: 47 }).error?.code, "limit");
  lines(two, { maxAliasBytes: 48 });
  lines(`${source(1)}...\n%TAG !f! x:\n---\n!f!a\n`, { maxAliasBytes: 18 });

  // The tag counts as it is written out again, not as the prefix was.
  const escaped = "%TAG !e! tag:%21\n--- !e!x\n";
  lines(escaped, { maxAliasBytes: 9 });
  assert.equal(events(escaped, { maxAliasBytes: 8 }).error?.code, "limit");

  // Built-in handles and verbatim tags add nothing, unless redefined.
  const builtIn = "[!!str a, !local b, !<tag:example.com:c> c, ! d]";
  lines(builtIn, { maxAliasBytes: 0 });
  lines(`%TAG ! tag:abc:\n--- [!<x:y> a, ! b]`, { maxAliasBytes: 0 });
  for (const redefined of ["%TAG ! tag:abc:\n--- !a b", "%TAG !! tag:abc:\n--- !!a b"]) {
    lines(redefined, { maxAliasBytes: 12 });
    assert.equal(events(redefined, { maxAliasBytes: 11 }).error?.code, "limit");
  }
});

test("a tag bomb stops at the untrusted budget", () => {
  const prefix = "a".repeat(100_000);
  const source = `%TAG !e! tag:${prefix}\n---\n${"- !e!x\n".repeat(100_000)}`;
  const { lines, error } = events(source, "untrusted");
  assert.ok(error instanceof YAMLLimitError, error?.message);
  // 8 MiB holds 83 prefixes of 100,004 bytes, after three opening lines.
  assert.equal(lines.length, 3 + 83);
});

// Reads, in a thread with a small stack, documents nested far deeper than any
// stack could follow, and reports what came back.
const workerScript = `
  const { parentPort, workerData } = require("node:worker_threads");
  (async () => {
    const { events } = await import(workerData.library);
    const options = { limits: "none" };
    const depth = 100_000;
    const inputs = [
      "[".repeat(depth) + "]".repeat(depth),
      "- ".repeat(depth) + "x",
      "{a: ".repeat(depth) + "}".repeat(depth),
      "[".repeat(depth),
    ];
    const results = [];
    for (let round = 0; round < workerData.rounds; round++) {
      for (const input of inputs) {
        const { lines, error } = events(input, options);
        results.push([lines.length, error?.code ?? null]);
      }
    }
    parentPort.postMessage(results);
  })();
`;

function inWorker(rounds: number, stackSizeMb: number): Promise<[number, string | null][]> {
  const dist = (path: string) => pathToFileURL(join(import.meta.dirname, "../dist", path)).href;
  const worker = new Worker(workerScript, {
    eval: true,
    workerData: { rounds, library: dist("../internal/internals.js") },
    resourceLimits: { stackSizeMb },
  });
  return new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`the worker exited with ${code}`)));
  });
}

test("very deep nesting is safe on a worker's small stack, in several workers", async () => {
  const workers = await Promise.all(Array.from({ length: 4 }, () => inWorker(2, 1)));
  const [first] = workers;
  assert.ok(first);
  assert.equal(first.length, 8);
  // Stream and document lines, two for each collection, and the scalars.
  assert.deepEqual(first.slice(0, 3), [
    [200_004, null],
    [200_005, null],
    [300_005, null],
  ]);
  assert.equal(first[3]?.[1], "syntax");
  for (const results of workers) assert.deepEqual(results, first);
});
