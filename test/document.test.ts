// The lossless document.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import {
  parseDocument,
  Tagged,
  type YAMLDocument,
  YAMLDuplicateKeyError,
  YAMLEditError,
  YAMLError,
  YAMLLimitError,
  YAMLSyntaxError,
} from "oneyaml";
import type { YAMLErrorCode } from "../dist/errors.js";
import type { PatchOperation, Path } from "../dist/types.js";

/** Every document of a stream, as values. */
function values(doc: YAMLDocument): unknown[] {
  return Array.from({ length: doc.documentCount }, (_, document) => doc.get([], { document }));
}

/** The text, after checking that the whole document reads as a fresh parse of it does. */
function text(doc: YAMLDocument): string {
  const source = doc.toString();
  const fresh = parseDocument(source);
  assert.equal(fresh.toString(), source);
  assert.deepStrictEqual(values(doc), values(fresh), source);
  return source;
}

/** Asserts that `body` is refused with `category`, and changes nothing. */
function refused(doc: YAMLDocument, category: YAMLErrorCode, body: () => unknown): YAMLError {
  const before = doc.toString();
  let caught: YAMLError | undefined;
  assert.throws(body, (error) => {
    assert.ok(error instanceof YAMLError, String(error));
    assert.equal(error.code, category, error.message);
    assert.equal(error instanceof YAMLEditError, category !== "limit" && category !== "encoding");
    caught = error;
    return true;
  });
  assert.equal(text(doc), before);
  return caught as YAMLError;
}

const config = "#hello\na: 10\n\n#abc 123\nb: |\n  this is a test\nc: 13\n";

test("setting a block scalar changes only its text", () => {
  const doc = parseDocument(config);
  doc.set(["b"], "this is a test2\n");
  assert.equal(text(doc), config.replace("a test\n", "a test2\n"));
  assert.equal(doc.get(["b"]), "this is a test2\n");
});

test("a value the block style cannot hold changes its header and no more", () => {
  const doc = parseDocument(config);
  doc.set(["b"], "this is a test2");
  assert.equal(text(doc), config.replace("b: |\n  this is a test\n", "b: |-\n  this is a test2\n"));
  assert.equal(doc.get(["b"]), "this is a test2");
});

const layouts = [
  "",
  "\n",
  "# only a comment",
  "a: 1",
  "\uFEFFa: 1\n",
  "a:  1   # c\r\nb: [ x,y ]\r\n",
  "a: 1\rb: 2\r",
  "%YAML 1.2\n--- !<tag:x>\n? &a [k]\n: *a\n...\n",
  "%TAG !e! tag:example.com,2000:\n---\n- !e!x y\n",
  "a: 1\n--- # two\n- 'b'\n---\n",
  'k: >+\n  folded\n\n\n"q\\u0041": "\\x41\t"\n',
  "key: a long plain scalar\n  over two lines   \n\n\n",
  "- 😀: é\n",
];

test("an unedited document writes back its input", () => {
  for (const source of layouts) {
    const doc = parseDocument(source);
    assert.equal(doc.toString(), source);
    assert.deepStrictEqual(doc.toBytes(), new TextEncoder().encode(source), source);
    const fromBytes = parseDocument(new TextEncoder().encode(source));
    assert.equal(fromBytes.toString(), source);
    assert.deepStrictEqual(fromBytes.toBytes(), new TextEncoder().encode(source), source);
  }
});

test("bytes in other encodings come back in the same encoding", () => {
  const source = "\uFEFFa: é😀 # c\r\n";
  for (const [size, little] of [
    [2, true],
    [2, false],
    [4, true],
    [4, false],
  ] as const) {
    const units =
      size === 4
        ? Array.from(source, (character) => character.codePointAt(0) as number)
        : Array.from({ length: source.length }, (_, index) => source.charCodeAt(index));
    const view = new DataView(new ArrayBuffer(units.length * size));
    units.forEach((unit, index) => {
      if (size === 4) view.setUint32(index * size, unit, little);
      else view.setUint16(index * size, unit, little);
    });
    const bytes = new Uint8Array(view.buffer);
    const doc = parseDocument(bytes);
    assert.equal(doc.toString(), source);
    assert.deepStrictEqual(doc.toBytes(), bytes);
    doc.set(["a"], "z");
    assert.equal(text(doc), "\uFEFFa: z # c\r\n");
    assert.equal(doc.toBytes().length, "\uFEFFa: z # c\r\n".length * size);
  }
});

test("the document does not follow later changes to the input bytes", () => {
  const bytes = new TextEncoder().encode("a: 1\n");
  const doc = parseDocument(bytes);
  bytes.fill(0x23);
  assert.equal(doc.toString(), "a: 1\n");
});

test("get gives the values parse would", () => {
  const doc = parseDocument(
    [
      "null: [~, true, 1, -0, -0.0, 1.5, .nan, -.inf]",
      "big: [9007199254740991, 9007199254740993, 123456789012345678901234567890, 0x1F]",
      "text: ['12', !!str 3, ! 4]",
      "tags: [!color red, !<tag:x> [1], !!set {x: }]",
      "bytes: !!binary aGk=",
      "__proto__: {constructor: 1}",
      "alias: [&a {x: 1}, *a]",
    ].join("\n"),
  );
  const got = doc.get([]) as Record<string, unknown>;
  assert.deepStrictEqual(Object.getPrototypeOf(got), Object.prototype);
  assert.deepStrictEqual(Object.keys(got), [
    "null",
    "big",
    "text",
    "tags",
    "bytes",
    "__proto__",
    "alias",
  ]);
  assert.deepStrictEqual(got.null, [null, true, 1, 0, -0, 1.5, Number.NaN, -Infinity]);
  assert.deepStrictEqual(got.big, [
    9007199254740991,
    9007199254740993n,
    123456789012345678901234567890n,
    31,
  ]);
  assert.deepStrictEqual(got.text, ["12", "3", "4"]);
  assert.deepStrictEqual(got.tags, [
    new Tagged("!color", "red"),
    new Tagged("tag:x", [1]),
    new Tagged("tag:yaml.org,2002:set", { x: null }),
  ]);
  assert.deepStrictEqual(got.bytes, new TextEncoder().encode("hi"));
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(got, "__proto__")?.value, {
    constructor: 1,
  });
  assert.equal(({} as { constructor: unknown }).constructor, Object);
  assert.deepStrictEqual(got.alias, [{ x: 1 }, { x: 1 }]);
});

test("a mapping an object cannot hold is a Map", () => {
  const doc = parseDocument("a: {1: x, '1': y}\nb: {[k]: 1, z: 2}\nc: {1: x, null: y, true: z}\n");
  assert.deepStrictEqual(
    doc.get(["a"]),
    new Map<unknown, unknown>([
      [1, "x"],
      ["1", "y"],
    ]),
  );
  assert.deepStrictEqual(
    doc.get(["b"]),
    new Map<unknown, unknown>([
      [["k"], 1],
      ["z", 2],
    ]),
  );
  assert.deepStrictEqual(doc.get(["c"]), { 1: "x", null: "y", true: "z" });
});

test("get refuses keys that are one value in JavaScript, and loses no entry", () => {
  const mappings = [
    "1: a\n  1.0: b",
    "0: a\n  -0.0: b",
    "1e2: a\n  100: b",
    "? [1]\n  : a\n  ? [1.0]\n  : b",
    "'1': a\n  1: b\n  1.0: c",
    "? {1: x, y: [0]}\n  : a\n  ? {y: [-0.0], 1.0: x}\n  : b",
    "? !!binary aGk=\n  : a\n  ? !!binary 'aG k='\n  : b",
  ];
  for (const mapping of mappings) {
    const source = `bad:\n  ${mapping}\nfine: 1\n`;
    const doc = parseDocument(source);
    assert.equal(doc.toString(), source);
    for (const path of [[], ["bad"]]) {
      assert.throws(
        () => doc.get(path),
        (error) => error instanceof YAMLError && error.code === "duplicate-key",
        source,
      );
    }
    assert.equal(doc.has(["bad"]), true);
    assert.equal(doc.get(["fine"]), 1);
    doc.set(["fine"], 2);
    assert.equal(doc.toString(), source.replace("fine: 1", "fine: 2"));
  }
});

test("collection keys that differ only in the type of a key within them stay apart", () => {
  const doc = parseDocument("? {1: x}\n: a\n? {'1': x}\n: b\n? [1]\n: c\n? ['1']\n: d\n");
  assert.deepStrictEqual(
    [...(doc.get([]) as Map<unknown, unknown>).values()],
    ["a", "b", "c", "d"],
  );
});

test("a path finds keys by their text", () => {
  const source = "80: a\n'true': b\nm: &m {0: c, -1: d}\nn: *m\nl: [e, {f: g}]\n";
  const doc = parseDocument(source);
  assert.equal(doc.get([80]), "a");
  assert.equal(doc.get(["80"]), "a");
  assert.equal(doc.get(["true"]), "b");
  assert.equal(doc.get(["m", 0]), "c");
  assert.equal(doc.get(["m", -1]), "d");
  assert.equal(doc.get(["n", "0"]), "c");
  assert.equal(doc.get(["l", 0]), "e");
  assert.equal(doc.get(["l", "1", "f"]), "g");
  assert.deepStrictEqual(doc.get([]), doc.get([]));
  const absent: Path[] = [["x"], ["l", 2], ["l", -1], ["l", "-"], ["l", "01"], [80, "x"]];
  for (const path of absent) {
    assert.equal(doc.get(path), undefined, String(path));
    assert.equal(doc.has(path), false, String(path));
  }
  assert.equal(doc.has([]), true);
  assert.equal(doc.has(["l", 1, "f"]), true);
});

test("two keys with one text are ambiguous", () => {
  const doc = parseDocument("80: a\n'80': b\n");
  refused(doc, "refused-ambiguous", () => doc.get([80]));
  refused(doc, "refused-ambiguous", () => doc.has(["80"]));
  refused(doc, "refused-ambiguous", () => doc.set([80], 1));
  refused(doc, "refused-ambiguous", () => doc.delete([80]));
});

test("set replaces, adds a last step and appends", () => {
  const doc = parseDocument("a: 1  # one\nl:\n  - x\n");
  doc.set(["a"], 2);
  doc.set(["b"], "new");
  doc.set(["l", 1], "y");
  doc.set(["l", 0], "w");
  assert.equal(text(doc), "a: 2  # one\nl:\n  - w\n  - 'y'\nb: new\n");
  doc.set([], { z: [] });
  assert.equal(text(doc), "z: []\n");
});

test("set refuses a place it cannot make, and delete finds nothing there", () => {
  const doc = parseDocument("a: {b: 1}\nl: [x]\n");
  const paths: Path[] = [
    ["x", 0],
    ["a", "b", "c"],
    ["l", 2],
    ["l", "-"],
    ["l", "k"],
  ];
  for (const path of paths) {
    refused(doc, "patch-path", () => doc.set(path, 1));
    assert.equal(doc.delete(path), false);
  }
  assert.equal(doc.delete(["z"]), false);
  const error = refused(doc, "patch-path", () => doc.set(["a", "b", "z"], 1));
  assert.match(error.message, /\["a","b","z"\]/);
  refused(doc, "patch-invalid", () => doc.delete([]));
  // `-` is an ordinary key of a mapping.
  doc.set(["a", "-"], 2);
  assert.equal(doc.get(["a", "-"]), 2);
});

test("writing below an alias is refused, and replacing the alias is not", () => {
  const doc = parseDocument("a: &a {x: 1}\nb: *a\n");
  refused(doc, "refused-alias", () => doc.set(["b", "x"], 2));
  refused(doc, "refused-alias", () => doc.set(["b", "y"], 2));
  refused(doc, "refused-alias", () => doc.delete(["b", "x"]));
  refused(doc, "refused-alias", () => doc.delete(["a"]));
  doc.set(["b"], 3);
  assert.equal(text(doc), "a: &a {x: 1}\nb: 3\n");
});

test("reading back gives exactly the value set", () => {
  const strings = [
    "",
    " ",
    "a",
    " a ",
    "1",
    "1.5",
    "true",
    "null",
    "~",
    "- a",
    "a: b",
    "a #b",
    "#",
    "*a",
    "&a",
    "!x",
    "{",
    "[",
    "'",
    '"',
    "\n",
    "a\n",
    "a\nb",
    "a\n\n",
    "\n a",
    "a \n",
    "\ta",
    "a\r\nb",
    "\u0000\u0007\u001b\u0085\u2028\uFEFF",
    "---",
    "...",
    "0x1F",
    ".inf",
    "😀",
    "__proto__",
  ];
  const others = [
    null,
    true,
    false,
    0,
    -0,
    1,
    -1,
    2147483648,
    Number.MAX_SAFE_INTEGER,
    2 ** 60,
    1e300,
    1.5,
    -3e-7,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    2n ** 64n,
    -(2n ** 200n),
    [],
    {},
    [[1, [2]], { a: { b: [] } }],
    { "": 1, "a b": "c\nd", "1": 2, __proto: 3 },
    new Map<unknown, unknown>([
      [1, "a"],
      ["1", "b"],
    ]),
    new Map<unknown, unknown>([[[1, 2], { x: 1 }]]),
    new Uint8Array([0, 1, 255]),
    new Uint8Array(),
    new Tagged("!color", "red"),
    new Tagged("!point", { x: 1 }),
    new Tagged("tag:example.com,2000:list", ["a"]),
    JSON.parse('{"__proto__": {"a": 1}}'),
  ];
  for (const value of [...strings, ...others]) {
    for (const [source, path] of [
      ["k: v # c\nz: 0\n", ["k"]],
      ["- v\n- z\n", [0]],
      ["{k: v, z: 0}\n", ["k"]],
      ["k: |\n  v\nz: 0\n", ["k"]],
      ['k: "v"\nz: 0\n', ["new"]],
    ] as const) {
      const doc = parseDocument(source);
      doc.set(path, value);
      const written = text(doc);
      assert.deepStrictEqual(doc.get(path), value, `${source} ${written}`);
      assert.deepStrictEqual(parseDocument(written).get(path), value, `${source} ${written}`);
    }
  }
});

test("values with no YAML form are treated as JSON.stringify treats them", () => {
  const doc = parseDocument("a: 1\n");
  const nothing = () => 0;
  doc.set(["a"], {
    u: undefined,
    f: nothing,
    s: Symbol("s"),
    list: [undefined, nothing, Symbol("s")],
    date: new Date(0),
    custom: { toJSON: (key: string) => `from ${key}` },
    boxed: [new Number(1), new String("s"), new Boolean(false)],
    set: new Set([1]),
    map: new Map([["k", undefined]]),
  });
  assert.deepStrictEqual(doc.get(["a"]), {
    list: [null, null, null],
    date: "1970-01-01T00:00:00.000Z",
    custom: "from custom",
    boxed: [1, "s", false],
    set: [1],
    map: {},
  });
  text(doc);
  for (const value of [undefined, nothing, Symbol("s")]) {
    assert.throws(() => doc.set(["a"], value), TypeError);
  }
});

test("a value that cannot be written is refused", () => {
  const doc = parseDocument("a: 1\n");
  const cycle: unknown[] = [];
  cycle.push({ cycle });
  assert.throws(() => doc.set(["a"], cycle), TypeError);
  assert.throws(() => doc.mergePatch({ a: cycle }), TypeError);
  assert.throws(() => doc.set(["a"], new Tagged("", 1)), TypeError);
  assert.throws(() => doc.set(["a"], new Tagged("!a", new Tagged("!b", 1))), TypeError);
  for (const value of ["\uD800", { "\uDC00": 1 }, ["x\uD800"], new Tagged("!\uD800", 1)]) {
    refused(doc, "encoding", () => doc.set(["a"], value));
  }
  refused(doc, "encoding", () => doc.set(["\uD800"], 1));
  refused(doc, "encoding", () => doc.get(["\uD800"]));
  // Shared objects are written out in full, within the alias budgets.
  const shared = { s: 1 };
  doc.set(["a"], [shared, shared]);
  assert.equal(text(doc), "a:\n  - s: 1\n  - s: 1\n");
  let wide: unknown = ["x"];
  for (let i = 0; i < 40; i++) wide = [wide, wide];
  refused(doc, "limit", () => doc.set(["a"], wide));
  let deep: unknown = 1;
  for (let i = 0; i < 200_000; i++) deep = [deep];
  refused(doc, "limit", () => doc.set(["a"], deep));
  refused(doc, "limit", () => doc.mergePatch({ a: deep }));
});

test("the document's limits hold for values put into it", () => {
  const doc = parseDocument("a: 1\n", { limits: { maxDepth: 3, maxNumberDigits: 30 } });
  refused(doc, "limit", () => doc.set(["a"], [[[1]]]));
  refused(doc, "limit", () => doc.set(["a"], 10n ** 30n));
  doc.set(["a"], [[1]]);
  text(doc);
});

test("a patch applies every operation, or none", () => {
  const source = "a: [1, 2]  # list\nb: {c: d}\n";
  const doc = parseDocument(source);
  doc.patch([
    { op: "test", path: "/a", value: [1, 2] },
    { op: "add", path: "/a/-", value: 3 },
    { op: "replace", path: "/a/0", value: 0 },
    { op: "copy", from: "/b/c", path: "/e" },
    { op: "move", from: "/b/c", path: "/f" },
    { op: "remove", path: "/e" },
  ]);
  assert.equal(text(doc), "a: [0, 2, 3]  # list\nb: {}\nf: d\n");

  const failures: [YAMLErrorCode, PatchOperation | object][] = [
    ["patch-path", { op: "remove", path: "/zz" }],
    ["patch-test", { op: "test", path: "/f", value: "x" }],
    ["patch-invalid", { op: "frobnicate", path: "/f" }],
    ["patch-invalid", { op: "add", path: "/f" }],
    ["patch-invalid", { op: "add", path: "/f", value: undefined }],
    ["patch-invalid", { op: "remove", path: "no-slash" }],
    ["patch-invalid", "not an operation" as unknown as object],
  ];
  for (const [category, operation] of failures) {
    const error = refused(doc, category, () =>
      doc.patch([{ op: "add", path: "/g", value: 1 }, operation as PatchOperation]),
    );
    assert.match(error.message, /^operation 1\b/);
  }
  refused(doc, "patch-invalid", () => doc.patch({} as never));
});

test("a merge patch follows RFC 7396", () => {
  const doc = parseDocument("# top\na: b\nc: {d: e, f: g} # c\n");
  doc.mergePatch({ a: "z", c: { f: null }, h: { i: null, j: 1 }, k: undefined });
  assert.equal(text(doc), "# top\na: z\nc: {d: e} # c\nh:\n  j: 1\n");
  refused(doc, "patch-invalid", () => doc.mergePatch(new Map([[1, 2]])));
  doc.mergePatch(["whole"]);
  assert.deepStrictEqual(doc.get([]), ["whole"]);
  text(doc);
});

test("the documents of a stream are edited one at a time", () => {
  const doc = parseDocument("a: 1\n--- # two\na: 2\n");
  assert.equal(doc.documentCount, 2);
  doc.set(["a"], 3, { document: 1 });
  doc.patch([{ op: "add", path: "/b", value: 4 }], { document: 0 });
  doc.mergePatch({ c: 5 }, { document: 1 });
  doc.delete(["a"]);
  assert.equal(text(doc), "b: 4\n--- # two\na: 3\nc: 5\n");
  assert.equal(doc.get([], { document: 2 }), undefined);
  assert.equal(doc.has([], { document: 2 ** 40 }), false);
  refused(doc, "patch-path", () => doc.set([], 1, { document: 2 }));
  refused(doc, "patch-path", () => doc.mergePatch({}, { document: 2 }));
});

test("a stream with no document has nothing to read until something is written", () => {
  const doc = parseDocument("# nothing\n");
  assert.equal(doc.documentCount, 0);
  assert.equal(doc.get([]), undefined);
  assert.equal(doc.has([]), false);
  assert.equal(doc.delete(["a"]), false);
  refused(doc, "patch-path", () => doc.set([], 1, { document: 1 }));
  const empty = parseDocument("---\n");
  assert.equal(empty.get([]), null);
  refused(empty, "patch-path", () => empty.set(["a"], 1));
  refused(empty, "patch-path", () => empty.patch([{ op: "add", path: "/a", value: 1 }]));
  empty.set([], { a: 1 });
  assert.equal(text(empty), "---\na: 1\n");
});

test("input that cannot be read is refused with its place", () => {
  const cases: [string, typeof YAMLError, number, number, number][] = [
    ["a: [", YAMLSyntaxError as never, 1, 5, 4],
    ["a: 1\na: 2\n", YAMLDuplicateKeyError as never, 2, 1, 5],
    ["a: *x\n", YAMLSyntaxError as never, 1, 4, 3],
    ["a: &a [*a]\n", YAMLSyntaxError as never, 1, 8, 7],
    ["\uFEFF😀: !!int x\n", YAMLSyntaxError as never, 1, 10, 11],
  ];
  for (const [source, type, line, column, offset] of cases) {
    assert.throws(
      () => parseDocument(source),
      (error) => {
        assert.ok(error instanceof (type as never), String(error));
        const at = error as YAMLError;
        assert.deepEqual([at.line, at.column, at.offset], [line, column, offset], source);
        return true;
      },
    );
  }
  const prefixes = `%TAG !e! tag:${"x".repeat(100)}:\n---\n${"- !e!a b\n".repeat(20)}`;
  assert.throws(() => parseDocument(prefixes, { limits: { maxAliasBytes: 500 } }), YAMLLimitError);
  assert.throws(
    () => parseDocument("a: 1\n---\n", { limits: { maxDocuments: 1 } }),
    YAMLLimitError,
  );
});

test("limits on what reading builds hold at get", () => {
  const digits = parseDocument(`a: ${"9".repeat(5000)}\n`);
  assert.throws(() => digits.get(["a"]), YAMLLimitError);
  assert.equal(digits.has(["a"]), true);
  const bad = parseDocument("a: !!binary '!'\n");
  assert.throws(() => bad.get(["a"]), YAMLSyntaxError);
});

test("arguments of the wrong type are a TypeError", () => {
  const doc = parseDocument("a: 1\n");
  for (const path of ["a", undefined, [null], [{}]]) {
    assert.throws(() => doc.get(path as never), TypeError, String(path));
    assert.throws(() => doc.set(path as never, 1), TypeError);
  }
  for (const document of [-1, 0.5, Number.NaN, "0"]) {
    assert.throws(() => doc.get([], { document: document as number }), TypeError);
  }
});

test("a getter or toJSON may use the document it is being put into", () => {
  const doc = parseDocument("a: 1\n");
  const value = {
    get x(): unknown {
      doc.set(["during"], "get");
      return doc.get(["a"]);
    },
    toJSON() {
      doc.set(["also"], { toJSON: () => doc.get(["a"]) });
      return { x: this.x };
    },
  };
  doc.set(["b"], value);
  assert.equal(text(doc), "a: 1\nalso: 1\nduring: get\nb:\n  x: 1\n");

  // The same from a patch, a path and an option.
  const operations = [
    {
      op: "add" as const,
      path: "/c",
      get value() {
        doc.delete(["also"]);
        return 2;
      },
    },
  ];
  doc.patch(operations);
  doc.get([], {
    get document() {
      doc.set(["a"], 9);
      return 0;
    },
  });
  assert.equal(text(doc), "a: 9\nduring: get\nb:\n  x: 1\nc: 2\n");
});

test("a document has nothing to dispose of", () => {
  const doc = parseDocument("a: 1\n");
  // @ts-expect-error -- the garbage collector frees a document.
  assert.equal(doc.dispose, undefined);
  assert.deepEqual(Object.getOwnPropertySymbols(Object.getPrototypeOf(doc)), []);
});

test("documents that are dropped do not pile up", async () => {
  const source = Array.from(
    { length: 4000 },
    (_, index) => `key${index}: {name: item-${index}, on: true} # c\n`,
  ).join("");
  const open = (index: number): YAMLDocument => {
    const doc = parseDocument(source);
    doc.set(["key1", "name"], index);
    return doc;
  };
  const rounds = 300;
  const growth = async (round: (index: number) => void | Promise<void>): Promise<number> => {
    // The first rounds set the allocators' working size.
    for (let index = 0; index < 30; index++) await round(index);
    const before = process.memoryUsage().rss;
    for (let index = 0; index < rounds; index++) await round(index);
    return (process.memoryUsage().rss - before) / 2 ** 20;
  };
  // Kept, these would be well over a gigabyte.
  const dropped = await growth(async (index) => {
    open(index);
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.ok(dropped < 300, `dropped documents grew the process by ${dropped.toFixed()} MB`);
});

test("an edit keeps what it does not name", () => {
  const doc = parseDocument(config);
  doc.set(["a"], 11);
  doc.delete(["c"]);
  doc.set(["d"], [1, 2]);
  const expected = config.replace("10", "11").replace("c: 13\n", "d:\n  - 1\n  - 2\n");
  assert.equal(text(doc), expected);
  assert.ok(isDeepStrictEqual(Object.keys(doc.get([]) as object), ["a", "b", "d"]));
});

/** Runs `script` in a thread with a small stack and returns what it posts. */
function inWorker(script: string, stackSizeMb = 1): Promise<unknown> {
  const library = pathToFileURL(join(import.meta.dirname, "../dist/index.js")).href;
  const worker = new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
     import(workerData.library).then(({ parseDocument }) => { ${script} });`,
    { eval: true, workerData: { library }, resourceLimits: { stackSizeMb } },
  );
  return new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`the worker exited with ${code}`)));
  });
}

const deep = `
  const limits = "none";
  const depth = 50_000;
  const options = { limits };
  const results = [];
  for (const source of ["[".repeat(depth) + "]".repeat(depth), "- ".repeat(depth) + "x\\n"]) {
    const doc = parseDocument(source, options);
    let value = doc.get([]);
    let levels = 0;
    while (Array.isArray(value) && value.length === 1) {
      value = value[0];
      levels++;
    }
    results.push(levels);
    results.push(doc.has(Array(100).fill(0)));
  }
  let value = "x";
  for (let level = 0; level < 2000; level++) value = [value];
  const doc = parseDocument("a: 1\\n", options);
  doc.set(["a"], value);
  doc.patch([{ op: "add", path: "/b", value }]);
  doc.mergePatch({ c: value });
  results.push(parseDocument(doc.toString(), options).has(["c", ...Array(2000).fill(0)]));
  parentPort.postMessage(results);
`;

test("documents and values of any depth are safe on a small stack", async () => {
  assert.deepEqual(await inWorker(deep), [49_999, true, 50_000, true, true]);
});

test("threads have documents of their own, and may end while holding them", async () => {
  const script = `
    const docs = Array.from({ length: 200 }, (_, index) => {
      const doc = parseDocument("a: 1\\n");
      doc.set(["a"], index);
      return doc;
    });
    parentPort.postMessage(docs.map((doc) => doc.get(["a"])).reduce((sum, n) => sum + n));
  `;
  const sums = await Promise.all(Array.from({ length: 4 }, () => inWorker(script, 4)));
  assert.deepEqual(sums, [19_900, 19_900, 19_900, 19_900]);
});

test("a document cannot be sent to another thread", () => {
  const doc = parseDocument("a: 1\n");
  // What arrives has no contents and no methods, only what an empty object has.
  const copy = structuredClone(doc) as object;
  assert.deepEqual(copy, {});
  assert.equal(doc.get(["a"]), 1);
});

test("a wide negative integer is written digit for digit", () => {
  const doc = parseDocument("a: 1\n");
  doc.set(["a"], BigInt(`-${"9".repeat(60)}`));
  assert.equal(doc.toString(), `a: -${"9".repeat(60)}\n`);
});

test("a refused edit says which limit it met", () => {
  const long = "x".repeat(100);
  const copies = Array.from({ length: 5 }, (_, index) => ({
    op: "copy" as const,
    from: "/a",
    path: `/c${index}`,
  }));
  const cases: [string, object, (doc: ReturnType<typeof parseDocument>) => void][] = [
    ["maxInputBytes", { maxInputBytes: 40 }, (doc) => doc.set(["a"], long)],
    ["maxInputBytes", { maxInputBytes: 40 }, (doc) => doc.mergePatch({ b: long })],
    ["maxScalarBytes", { maxScalarBytes: 20 }, (doc) => doc.set(["a"], long)],
    ["maxDepth", { maxDepth: 3 }, (doc) => doc.set(["m", "n", "o"], [[1]])],
    [
      "maxAliasBytes allows; a higher value raises it",
      { maxAliasBytes: 10 },
      (doc) => doc.patch(copies),
    ],
  ];
  for (const [named, limits, edit] of cases) {
    const doc = parseDocument("a: abcdefgh\nm: {n: {o: 1}}\n", { limits });
    const before = doc.toString();
    assert.throws(
      () => edit(doc),
      (error) => {
        assert.ok(error instanceof YAMLError);
        assert.equal(error.code, "limit", error.message);
        assert.match(error.message, new RegExp(named));
        return true;
      },
    );
    assert.equal(doc.toString(), before);
    assert.equal(doc.get(["a"]), "abcdefgh");
  }
});
