// The js-yaml 4 compatibility layer, against js-yaml 4 itself.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { inspect } from "node:util";
import jsyaml from "js-yaml";
import yaml, {
  CORE_SCHEMA,
  DEFAULT_SCHEMA,
  type DumpOptions,
  dump,
  FAILSAFE_SCHEMA,
  JSON_SCHEMA,
  type LoadOptions,
  load,
  loadAll,
  Schema,
  Type,
  YAMLException,
} from "oneyaml/compat/js-yaml";

/** A value as text: types, key order and sharing included. */
function canon(value: unknown): string {
  const ids = new Map<object, number>();
  const write = (item: unknown): string => {
    if (typeof item === "number") return Object.is(item, -0) ? "-0" : `${item}`;
    if (item === null || typeof item !== "object") return `${typeof item}:${JSON.stringify(item)}`;
    const known = ids.get(item);
    if (known !== undefined) return `*${known}`;
    ids.set(item, ids.size);
    if (item instanceof Date) return `date:${item.getTime()}`;
    if (item instanceof Uint8Array) return `bytes:${item.join()}`;
    if (Array.isArray(item)) return `[${item.map(write).join()}]`;
    assert.equal(Object.getPrototypeOf(item), Object.prototype);
    const entries = Object.keys(item).map(
      (key) => `${JSON.stringify(key)}:${write((item as Record<string, unknown>)[key])}`,
    );
    return `{${entries.join()}}`;
  };
  return write(value);
}

type Outcome = { value: string } | { line: number | undefined; column: number | undefined };

function outcome(body: () => unknown, exception: new (...args: never[]) => Error): Outcome {
  try {
    return { value: canon(body()) };
  } catch (thrown) {
    assert.ok(thrown instanceof exception, inspect(thrown));
    const { mark } = thrown as unknown as YAMLException;
    return { line: mark?.line, column: mark?.column };
  }
}

/** Both load `text` alike: the same value, or an error at the same place. */
function same(text: string, options: LoadOptions = {}): void {
  const theirs = options as jsyaml.LoadOptions;
  assert.deepEqual(
    outcome(() => loadAll(text, options), YAMLException),
    outcome(() => jsyaml.loadAll(text, null, theirs), jsyaml.YAMLException),
    JSON.stringify(text),
  );
}

test("loads what js-yaml loads", () => {
  for (const text of [
    "",
    "\n",
    "  \n",
    "\n\n",
    "# only a comment",
    "---",
    "...",
    "a: 1\n---\n- b\n...\n# end\n",
    "a:\n  - b\n  - c: d\n    e: [f, {g: h}]\n",
    "- true\n- True\n- yes\n- null\n- ~\n- Null\n-\n",
    "[1, -2, +3, 012, 0x1F, -0x1F, 0o17, 0b101, -0b1, 1_000, 08, -0, 0.0, -0.0]",
    "[.5, 1., 1e3, 1.5E-3, .inf, -.Inf, +.INF, .NaN, +.nan, 1e400, '1', \"true\"]",
    "[2001-12-14, 2001-12-14t21:59:43.10-05:00, 2001-12-14 21:59:43.10 -5, 2001-12-15 2:59:43.10]",
    "- 2001-12-14\n  21:59:43\n- a\n  b\n- tr\n  ue\n",
    "a: |\n  x\n  y\nb: >\n  x\n  y\n\n  z\nc: |+\n  x\n\nd: |-\n  x\n",
    "? [a, b]\n: 1\n? {c: d}\n: 2\n? 2001-12-14\n: 3\n? null\n: 4\n? !!binary aGk=\n: 5\n",
    "- &a [1]\n- *a\n- &b {x: *a}\n- *b\n- &c s\n- *c\n",
    "&a [*a]",
    "&a {self: *a, list: &b [*a, *b]}",
    "a: &x 1\nb: &x 2\nc: *x\n",
    "- !!str\n- !!seq\n- !!map\n- !!null\n- !!str 12\n- ! 12\n- !!int '0x10'\n- !!float 1\n",
    "- !!binary aGVsbG8=\n- !!binary |\n    aGVs\n    bG8=\n- !!timestamp 2001-01-01\n",
    "!!set {a, b}",
    "!!omap [a: 1, b: 2]",
    "!!pairs [a: 1, a: 2]",
    "!!set\n? a\n? b\n",
    "a: &d {x: 1, y: 2}\nb:\n  <<: *d\n  y: 3\n",
    "a: &d {x: 1}\nb: &e {x: 2, z: 3}\nc:\n  z: 0\n  <<: [*d, *e]\n  w: 1\n",
    "{<<: {a: 1}, <<: {b: 2}}",
    "<<: {a: 1}\na: 2\n",
    "[<<: {a: 1}]",
    "- &m <<\n- {*m : 1}\n- '<<'\n- {'<<': {a: 1}}\n",
    "__proto__: {polluted: 1}\nconstructor: 2\ntoString: 3\n",
    "{<<: {__proto__: {polluted: 1}}}",
    "1: a\ntrue: b\n",
    "a: \"\\x41\\u00e9\\U0001F600\\n\"\nb: 'it''s'\n",
    "\ufeffa: 1\n",
    "a: 1\r\nb: 2\r\n",
  ]) {
    same(text);
    // A tag the schema lacks is an error, which js-yaml places elsewhere.
    if (!text.includes("!!")) same(text, { schema: jsyaml.JSON_SCHEMA as never });
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(load(""), undefined);
  assert.equal(load("# c"), null);
});

test("its schemas and the json option behave as js-yaml's", () => {
  const text = "[null, true, 1, 1.5, 2001-01-01, '<<', ! 1]";
  for (const [ours, theirs] of [
    [FAILSAFE_SCHEMA, jsyaml.FAILSAFE_SCHEMA],
    [JSON_SCHEMA, jsyaml.JSON_SCHEMA],
    [CORE_SCHEMA, jsyaml.CORE_SCHEMA],
    [DEFAULT_SCHEMA, jsyaml.DEFAULT_SCHEMA],
  ] as const) {
    assert.equal(canon(load(text, { schema: ours })), canon(jsyaml.load(text, { schema: theirs })));
    // A schema of js-yaml's own works too.
    assert.equal(
      canon(load(text, { schema: theirs as never })),
      canon(jsyaml.load(text, { schema: theirs })),
    );
  }
  same("a: 1\nb: 2\na: 3\n", { json: true });
  same("{<<: {a: 1}, a: 2, a: 3}", { json: true });
});

test("errors are YAMLExceptions with js-yaml's reason, mark and message", () => {
  for (const [text, options] of [
    ["a: 1\nb: 2\na: 3\n", {}],
    ["x:\n  a: 1\n  'a': 2\n", { filename: "f.yml" }],
    ["- 1\n- 2\n- 3\n- 4\n- 5\n- [a, [b]]: 1\n- 7\n- 8\n- 9\n", {}],
    [`${"# a long line ".repeat(20)}\n{ab: 1, ab: 2}${" ".repeat(200)}# end\n`, {}],
    ["a:\r\n\t- b\r\n", {}],
    ["a: 1\0", {}],
  ] as [string, LoadOptions][]) {
    let theirs: jsyaml.YAMLException | undefined;
    try {
      jsyaml.load(text, options as jsyaml.LoadOptions);
    } catch (error) {
      theirs = error as jsyaml.YAMLException;
    }
    assert.ok(theirs, text);
    assert.throws(
      () => load(text, options),
      (error) => {
        assert.ok(error instanceof YAMLException && error instanceof Error);
        assert.equal(error.name, "YAMLException");
        // Syntax errors are worded and placed by this library.
        if (/duplicated|null byte/.test(theirs.reason)) {
          assert.equal(error.reason, theirs.reason);
          assert.deepEqual(error.mark, theirs.mark);
          assert.equal(error.message, theirs.message);
          assert.equal(error.toString(true), theirs.toString(true));
          assert.equal(String(error), String(theirs));
        } else {
          assert.ok(error.mark.snippet.includes("^"), error.message);
        }
        return true;
      },
    );
  }
  assert.throws(() => load("a: 1\n---\nb: 2\n"), {
    reason: "expected a single document in the stream, but found more",
  });
  assert.equal(new YAMLException("why").message, "why");
  assert.throws(() => load("\ud800"), YAMLException);
  assert.throws(() => load(new Uint8Array([0x61, 0xff]) as never), YAMLException);
  assert.equal(load(new TextEncoder().encode("é: 1") as never) !== undefined, true);
});

test("loadAll calls an iterator, with or without options", () => {
  const seen: unknown[] = [];
  const add = (document: unknown) => seen.push(document);
  assert.equal(loadAll("1\n---\n2\n", add), undefined);
  loadAll("a: 1\na: 2\n", add, { json: true });
  assert.deepEqual(seen, [1, 2, { a: 2 }]);
  assert.deepEqual(loadAll("a: 1\na: 2\n", { json: true }), [{ a: 2 }]);
  assert.deepEqual(yaml.loadAll("1", null, { json: true }), [1]);
});

test("warnings reach onWarning", () => {
  const text = "%YAML 1.3\n%FOO bar\n%TAG !x! tag:x,2000:\n---\na\n...\n%BAR\n---\nb\n";
  const collect = (run: (onWarning: (e: { reason: string; mark: object }) => void) => void) => {
    const found: [string, object][] = [];
    run((e) => found.push([e.reason, e.mark]));
    return found;
  };
  const ours = collect((onWarning) => loadAll(text, { onWarning }));
  assert.deepEqual(
    ours.map(([reason]) => reason),
    [
      "unsupported YAML version of the document",
      'unknown document directive "FOO"',
      'unknown document directive "BAR"',
    ],
  );
  assert.deepEqual(
    ours,
    collect((onWarning) => jsyaml.loadAll(text, null, { onWarning })),
  );
});

test("accepts lines of flow and quoted nodes indented too little, as js-yaml does", () => {
  for (const text of [
    "a:\n  b: {\n    c: 1\n  }\nd: 2\n",
    "a: [1,\n2]\n",
    'a: [\n1\n]\n---\nk:\n  b: "x\n  y"\n',
    "a:\n  - [1,\n  2\n  ]\n",
  ]) {
    const warned = (run: (onWarning: (e: { reason: string; mark: object }) => void) => unknown) => {
      const found: unknown[] = [];
      const value = run((e) => found.push([e.reason, e.mark]));
      return { value, found };
    };
    assert.deepEqual(
      warned((onWarning) => loadAll(text, { onWarning })),
      warned((onWarning) => jsyaml.loadAll(text, null, { onWarning })),
      text,
    );
  }
  // Plain and block scalars are not so forgiven.
  same("a: [x\ny]");
  same("a:\n  b: c\n d");
});

class Point {
  x: number;
  y: number;
  constructor([x, y]: [number, number]) {
    this.x = x;
    this.y = y;
  }
}

/** The same custom types, for either library. */
function custom(Kind: typeof Type): Type[] {
  return [
    new Kind("!point", {
      kind: "sequence",
      resolve: (data) => data !== null && data.length === 2,
      construct: (data) => new Point(data),
      instanceOf: Point,
      represent: (point) => [(point as Point).x, (point as Point).y],
    }),
    new Kind("!upper", {
      kind: "scalar",
      construct: (data) => String(data ?? "").toUpperCase(),
    }),
    new Kind("!env:", {
      kind: "scalar",
      multi: true,
      construct: (data, tag) => `${tag}=${data}`,
    }),
  ];
}

test("custom types load and dump", () => {
  const ours = DEFAULT_SCHEMA.extend(custom(Type));
  const theirs = jsyaml.DEFAULT_SCHEMA.extend(custom(jsyaml.Type as never) as never);
  const text = "p: !point [1, 2]\nu: !upper abc\ne: !env:home x\nn: !upper\n";
  assert.deepEqual(load(text, { schema: ours }), jsyaml.load(text, { schema: theirs }));
  assert.ok((load(text, { schema: ours }) as { p: unknown }).p instanceof Point);
  for (const bad of ["!point [1]", "!upper [1]", "!other x"]) {
    assert.throws(() => load(bad, { schema: ours }), YAMLException, bad);
    assert.throws(() => jsyaml.load(bad, { schema: theirs }), jsyaml.YAMLException, bad);
  }
  const point = new Point([1, 2]);
  const value = { a: point, b: [new Point([3, 4])], c: "!point" };
  for (const options of [{}, { flowLevel: 1 }, { indent: 4 }]) {
    assert.equal(
      dump(value, { ...options, schema: ours }),
      jsyaml.dump(value, { ...options, schema: theirs }),
    );
  }
  // js-yaml writes the tag before the alias as well, which nothing can read.
  const twice = dump([point, point], { schema: ours });
  assert.equal(twice, "- !point &ref_0\n  - 1\n  - 2\n- *ref_0\n");
  const [first, second] = load(twice, { schema: ours }) as Point[];
  assert.equal(first, second);

  // `new Schema`, a single type, and an implicit type.
  const percent = new Type("!percent", {
    kind: "scalar",
    resolve: (data) => /^\d+%$/.test(data),
    construct: (data) => Number.parseInt(data, 10) / 100,
  });
  const implicit = new Schema({ implicit: [percent] });
  assert.deepEqual(load("[50%, 5]", { schema: implicit }), [0.5, "5"]);
  assert.equal(dump(["50%", "x"], { schema: implicit }), "- '50%'\n- x\n");
  assert.throws(() => new Type("!x", {}), YAMLException);
  assert.throws(() => new Type("!x", { kind: "scalar", other: 1 } as never), YAMLException);
  assert.throws(() => DEFAULT_SCHEMA.extend(1 as never), YAMLException);
});

/** Values from a seed, made of the characters that decide how a string is written. */
function generator(seed: number): () => unknown {
  let state = seed;
  const random = (n: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % n;
  };
  const atoms = ["a", "b", " ", "  ", ": ", " #", "#", ":", "-", "- ", "?", ",", "[", "]", "{"];
  atoms.push("}", "&", "*", "!", "|", ">", "'", '"', "%", "@", "`", "=", "<<", "~", "null");
  atoms.push("true", "yes", "0", "1", "9", "_", "+", "e", "x", ".", "\n", "\n\n", "\t", "\r");
  atoms.push("\\", "é", "😀", "\x00", "\x1b", "\x7f", "\x85", "\xa0", "\u2028", "\ufeff");
  atoms.push("2001-12-14", "12:34", ".inf", "long word ", "word ".repeat(20), "x".repeat(90));
  const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;
  const string = (): string => Array.from({ length: random(8) }, () => pick(atoms)).join("");
  const shared: object[] = [];
  const value = (depth: number): unknown => {
    switch (depth > 3 ? random(4) : random(8)) {
      case 0:
      case 1:
        return string();
      case 2:
        return pick([0, -0, -1, 12345, 1.5, -2.5e-9, 1e100, Infinity, NaN, null, true, false]);
      case 3:
        return pick([new Date(Date.UTC(2001, 2, 3, 4, 5, 6, 7)), new Uint8Array([1, 2, 3]), "k"]);
      case 4:
      case 5: {
        const list = Array.from({ length: random(4) }, () => value(depth + 1));
        shared.push(list);
        return list;
      }
      case 6:
        if (shared.length > 0) return pick(shared);
        return string();
      default:
        return Object.fromEntries(
          Array.from({ length: random(4) }, () => [
            random(30) ? string() : "k".repeat(1030),
            value(depth + 1),
          ]),
        );
    }
  };
  // Inside a mapping, so that no string starts the document: those differ.
  return () => ({ k: value(0) });
}

const dumpOptions: DumpOptions[] = [
  {},
  { indent: 4 },
  { indent: 1, lineWidth: 10 },
  { indent: 11 },
  { flowLevel: 0 },
  { flowLevel: 2 },
  { noArrayIndent: true },
  { lineWidth: 1 },
  { lineWidth: -1 },
  { forceQuotes: true },
  { quotingType: '"', forceQuotes: true, flowLevel: 2 },
  { noCompatMode: true },
  { noRefs: true },
  { sortKeys: true },
  { sortKeys: (a: string, b: string) => (a < b ? 1 : -1) },
  { styles: { "!!null": "canonical", "!!bool": "uppercase", "!!float": "camelcase" } },
  { replacer: (_key, value) => (typeof value === "number" ? [value] : value) },
  { schema: CORE_SCHEMA },
];

test("dumps the text js-yaml dumps, which reads back", () => {
  const next = generator(7);
  for (let round = 0; round < 3000; round++) {
    const value = next();
    const options = dumpOptions[round % dumpOptions.length] as DumpOptions;
    // js-yaml cannot write a sequence below a `?` key this way.
    if (options.noArrayIndent && inspect(value, { depth: 9 }).includes("kkkkkkkkkk")) continue;
    const theirs = { ...options } as jsyaml.DumpOptions;
    if (options.schema) theirs.schema = jsyaml.CORE_SCHEMA;
    let expected: string;
    try {
      expected = jsyaml.dump(value, theirs);
    } catch {
      assert.throws(() => dump(value, options), YAMLException, inspect(value));
      continue;
    }
    const text = dump(value, options);
    if (text !== expected) {
      let at = 0;
      while (text[at] === expected[at]) at++;
      const near = (all: string) => JSON.stringify(all.slice(Math.max(0, at - 60), at + 40));
      assert.fail(`${JSON.stringify(options)}: ${near(text)} for ${near(expected)}`);
    }
    if (!options.replacer && !options.schema) {
      const back = dump(load(text), options);
      assert.equal(back, text, JSON.stringify(options));
    }
  }
});

test("the other dump options behave as js-yaml's", () => {
  const value = {
    a: [1, 2, { b: null, c: true }],
    "d e": "f",
    g: {},
    h: [],
    skip: undefined,
  };
  for (const options of [
    { condenseFlow: true, flowLevel: 0, noCompatMode: true },
    { styles: { "!!int": "hex", "!!null": "empty" } },
    { styles: { "tag:yaml.org,2002:int": 2 } },
  ] as DumpOptions[]) {
    assert.equal(dump({ k: value.a }, options), jsyaml.dump({ k: value.a }, options as never));
  }
  assert.equal(dump(value, {}), jsyaml.dump(value, {}));
  const bad = { a: () => 1, b: Symbol("s"), c: [/x/, 1], d: new Map() };
  assert.equal(dump(bad, { skipInvalid: true }), jsyaml.dump(bad, { skipInvalid: true }));
  assert.equal(dump(undefined), "");
  assert.throws(() => dump(bad), YAMLException);
  assert.throws(() => dump({ a: 1 }, { styles: { "!!int": "roman" } }), YAMLException);
  assert.throws(() => dump({ a: 1 }, { sortKeys: 1 as never }), YAMLException);
  assert.throws(() => dump(new Date(Number.NaN)), YAMLException);
});

test("dumps what js-yaml would write as another value", () => {
  const cases: [unknown, DumpOptions, string][] = [
    ["...", {}, "'...'\n"],
    [{ "... a": 1 }, {}, "'... a': 1\n"],
    [" a\nb", {}, '" a\\nb"\n'],
    ["-.5", {}, "'-.5'\n"],
    [9007199254740992, {}, "9007199254740992.0\n"],
    [-(2 ** 60), { styles: { "!!int": "hex" } }, "-1152921504606847000.0\n"],
    [1e21, {}, "1e+21\n"],
    [123456789012345678901234567890n, {}, "123456789012345678901234567890\n"],
    [new Uint8Array(0), {}, "!!binary ''\n"],
    [null, { styles: { "!!null": "empty" } }, "null\n"],
    [[null], { styles: { "!!null": "empty" }, flowLevel: 0 }, "[null]\n"],
    [["a:]"], { flowLevel: 0 }, "['a:]']\n"],
    [
      { a: 1, "'b'": 2, 'c"': 3, "d e": 4, "1": 5 },
      { condenseFlow: true, flowLevel: 0 },
      `{'1':5, "a":1, '''b''':2, "c\\"":3, "d e":4}\n`,
    ],
  ];
  for (const [value, options, expected] of cases) {
    const text = dump(value, options);
    assert.equal(text, expected);
    assert.deepEqual(load(text), value);
  }
  // As the value of a `?` key, a sequence cannot be moved left.
  const long = { ["k".repeat(1030)]: [1, 2] };
  assert.deepEqual(load(dump(long, { noArrayIndent: true })), long);
});

test("reads what js-yaml misreads or changes", () => {
  assert.deepEqual(load("[-.5, +.5]"), [-0.5, 0.5]);
  assert.deepEqual(load("[9007199254740993, -0x20000000000001]"), [
    9007199254740993n,
    -9007199254740993n,
  ]);
  assert.equal(load("2001-02-30"), "2001-02-30");
  assert.equal(load("2001-01-01 25:00:00"), "2001-01-01 25:00:00");
  assert.equal((load("0099-01-01") as Date).getUTCFullYear(), 99);
  assert.throws(() => load("<<: [[1]]"), YAMLException);
});

test("this library's limits stay on, and can be raised", () => {
  const nested = (depth: number) => "[".repeat(depth) + "]".repeat(depth);
  // Collections are counted; js-yaml refuses one or two levels sooner.
  load(nested(100));
  assert.throws(() => load(nested(101)), YAMLException);
  // No call depth follows the input.
  load(nested(100_000), { maxDepth: 100_000 });
  load(nested(2000), { limits: { maxDepth: 2000 } });

  const bomb = ["a0: &a0 [x, x, x, x, x, x, x, x, x, x]"];
  for (let i = 1; i < 8; i++) bomb.push(`a${i}: &a${i} [${`*a${i - 1}, `.repeat(9)}*a${i - 1}]`);
  assert.throws(() => load(bomb.join("\n")), /maxAliasNodes/);
  load(bomb.join("\n"), { limits: { maxAliasNodes: 1e9, maxAliasBytes: 1e9 } });
  assert.throws(() => load("[&a x, *a]", { limits: { maxAliasNodes: 0 } }), YAMLException);
  assert.throws(() => load("9".repeat(5000)), /maxNumberDigits/);
  assert.equal(load("a".repeat(5000)), "a".repeat(5000));
  assert.throws(() => load("abc", { limits: { maxInputBytes: 2 } }), YAMLException);

  const merge = "a: &a {x: 1, y: 2}\nb: {<<: *a}\n";
  assert.throws(() => load(merge, { maxTotalMergeKeys: 2 }), /maxTotalMergeKeys \(2\)/);
  load(merge, { maxTotalMergeKeys: 3 });
  load(merge, { maxTotalMergeKeys: -1 });
  assert.throws(() => load(`{<<: [${"{}, ".repeat(101)}]}`), /merge sequence/);
  assert.throws(() => load("a", { listener: () => {} }), /listener option is not supported/);

  let deep: unknown = 1;
  for (let i = 0; i < 100_000; i++) deep = [deep];
  assert.throws(() => dump(deep), /maxDepth/);
  dump(deep, { flowLevel: 0, limits: { maxDepth: 100_000 } });
  const cycle: unknown[] = [];
  cycle.push(cycle);
  assert.equal(dump(cycle), "&ref_0\n- *ref_0\n");
  assert.throws(() => dump(cycle, { noRefs: true }), YAMLException);
  let shared: unknown[] = ["x"];
  for (let i = 0; i < 9; i++) shared = Array(10).fill(shared);
  assert.throws(() => dump(shared, { noRefs: true }), /maxAliasNodes/);
});

test("require() and the removed functions work as in js-yaml", () => {
  const required = createRequire(import.meta.url)("oneyaml/compat/js-yaml");
  assert.equal(required, yaml);
  assert.equal(required.load, load);
  assert.equal("default" in required, false);
  assert.deepEqual(Object.keys(yaml).sort(), Object.keys(jsyaml).sort());
  assert.deepEqual(
    Object.keys(yaml.types).sort(),
    Object.keys((jsyaml as never as typeof yaml).types).sort(),
  );
  for (const name of ["safeLoad", "safeLoadAll", "safeDump"] as const) {
    assert.throws(
      () => yaml[name](""),
      (error: Error) => {
        assert.throws(() => (jsyaml as never as typeof yaml)[name](""), { message: error.message });
        return true;
      },
    );
  }
});

// Code written against `@types/js-yaml`, which the type check reads.
test("the declarations accept code written against @types/js-yaml", () => {
  const options: yaml.LoadOptions = {
    filename: "f",
    onWarning(warning: yaml.YAMLException) {
      assert.ok(warning.mark.line >= 0);
    },
    schema: yaml.DEFAULT_SCHEMA,
    json: false,
  };
  const all: LoadOptions = { ...options };
  const written: yaml.DumpOptions = {
    indent: 2,
    noArrayIndent: true,
    skipInvalid: true,
    flowLevel: -1,
    styles: { "!!null": "canonical" },
    schema: yaml.JSON_SCHEMA,
    sortKeys: (a: string, b: string) => a.localeCompare(b),
    lineWidth: 80,
    noRefs: true,
    noCompatMode: true,
    condenseFlow: true,
    quotingType: '"',
    forceQuotes: true,
    replacer: (key: string, value: unknown) => (key ? value : value),
  };
  const named: DumpOptions = written;
  const type: yaml.Type = new yaml.Type("!a", {
    kind: "mapping",
    construct: (data: { x: number }) => data.x,
    predicate: (data: object) => "x" in data,
    represent: { plain: (data: object) => data },
    defaultStyle: "plain",
  });
  const schema: yaml.Schema = new yaml.Schema([type]);
  const definition: yaml.SchemaDefinition = { explicit: [type] };
  const results: unknown[] = loadAll("a: 1", null, all);
  loadAll("a: 1", (document: unknown) => document, all);
  const text: string = dump(schema.extend(definition) && results, named);
  assert.ok(text);
});
