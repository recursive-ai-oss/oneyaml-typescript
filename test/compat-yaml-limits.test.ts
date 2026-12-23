// The `limits` option of the `yaml` replacement, which `yaml` itself lacks.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as yaml from "oneyaml/compat/yaml";

type Limits = NonNullable<yaml.ParseOptions["limits"]>;

/** The calls that read, each throwing what the input was refused for. */
const readers: Record<string, (text: string, limits?: Limits) => unknown> = {
  parse: (text, limits) => yaml.parse(text, { limits }),
  parseDocument: (text, limits) => {
    const doc = yaml.parseDocument(text, { limits });
    if (doc.errors[0]) throw doc.errors[0];
    return doc.toJS();
  },
  parseAllDocuments: (text, limits) =>
    yaml.parseAllDocuments(text, { limits }).map((doc) => {
      if (doc.errors[0]) throw doc.errors[0];
      return doc.toJS();
    }),
};

const deep = (depth: number): string => `${"[".repeat(depth)}${"]".repeat(depth)}`;

const rows: [name: string, within: Limits, beyond: Limits, text: string][] = [
  ["maxDepth", { maxDepth: 3 }, { maxDepth: 2 }, deep(3)],
  ["maxInputBytes", { maxInputBytes: 6 }, { maxInputBytes: 5 }, "a: bcd"],
  ["maxScalarBytes", { maxScalarBytes: 3 }, { maxScalarBytes: 2 }, "a: bcd"],
  ["maxDocuments", { maxDocuments: 2 }, { maxDocuments: 1 }, "a\n---\nb\n"],
];

for (const [name, within, beyond, text] of rows) {
  test(`${name} holds when reading`, () => {
    for (const [call, read] of Object.entries(readers)) {
      // The other two take one document, and refuse a second as such.
      if (name === "maxDocuments" && call !== "parseAllDocuments") continue;
      read(text, within);
      assert.throws(() => read(text, beyond), { code: "RESOURCE_EXHAUSTION" }, call);
    }
  });
}

test("the untrusted preset is stricter, and a limit can be raised", () => {
  for (const read of Object.values(readers)) {
    read(deep(200));
    assert.throws(() => read(deep(200), "untrusted"), /maxDepth/);
    assert.throws(() => read(deep(2000)), /maxDepth/);
    read(deep(2000), { maxDepth: 2000 });
  }
});

test("a misspelt limit is an error in every call", () => {
  const limits = { maxDept: 1 } as never;
  for (const call of [
    () => yaml.parse("a", { limits }),
    () => yaml.parse("a", (_, value) => value, { limits }),
    () => yaml.parseDocument("a", { limits }),
    () => yaml.parseAllDocuments("a", { limits }),
    () => new yaml.Document(1, { limits }),
    () => yaml.stringify(1, { limits }),
    () => yaml.stringify(undefined, { limits }),
    () => yaml.stringify(yaml.parseDocument("a"), { limits }),
  ]) {
    assert.throws(call, { name: "TypeError", message: "unknown limit: maxDept" });
  }
  assert.throws(() => yaml.parse("a", { limits: "strict" as never }), /unknown limit preset/);
});

test("maxNumberDigits decides which integers are read", () => {
  const digits = "9".repeat(5000);
  const options = { logLevel: "silent" as const };
  assert.equal(yaml.parse(digits, options), digits);
  assert.equal(
    yaml.parse(digits, { ...options, limits: { maxNumberDigits: 5000 } }),
    BigInt(digits),
  );
  for (const text of ["123456", "0x123456", "[123456]"]) {
    const doc = yaml.parseDocument(text, { limits: { maxNumberDigits: 5 } });
    assert.match(doc.warnings[0]?.message ?? "", /a higher maxNumberDigits raises it/, text);
  }
  const time = { version: "1.1" as const, customTags: ["intTime"], limits: { maxNumberDigits: 5 } };
  assert.equal(yaml.parse("1:00:00", time), 3600);
  assert.equal(yaml.parseDocument("100:00:00", time).toJS(), "100:00:00");
  const long = `1${":00".repeat(3000)}`;
  const unlimited = { version: "1.1" as const, customTags: ["intTime"] };
  assert.equal(yaml.parseDocument(long, unlimited).toJS(), long);
});

test("maxKeyCollisions holds for keys as written, and as aliases make them", () => {
  const limits = { maxKeyCollisions: 0 };
  const long = (fill: string): string => fill.repeat(20_000);
  const numbers = Array.from({ length: 3000 }, (_, i) => `${i}: 0\n`).join("");
  const written = `? ${long("a")}\n: 1\n? ${long("b")}\n: 2\n`;
  const aliased = `- &a ${long("a")}\n- &b ${long("b")}\n`;
  for (const read of Object.values(readers)) {
    for (const text of [
      numbers,
      written,
      `${aliased}- { *a : 1, *b : 2 }\n`,
      `${aliased}- !!set { *a , *b }\n`,
    ]) {
      read(text);
      assert.throws(() => read(text, limits), /maxKeyCollisions.*a higher value raises it/);
    }
  }
  const doc = yaml.parseDocument(numbers, { limits });
  assert.equal(doc.errors[0]?.code, "RESOURCE_EXHAUSTION");
  // Reading stops there, so that no table holds the rest.
  assert.ok((doc.contents as yaml.YAMLMap).items.length < 3000);
});

test("maxDepth holds for a value that is written, where limits are given", () => {
  const value = [[[1]]];
  const limits = { maxDepth: 2 };
  for (const write of [
    () => yaml.stringify(value, { limits }),
    () => new yaml.Document(value, { limits }),
    () => new yaml.Document(null, { limits }).createNode(value),
    () => {
      const doc = yaml.parseDocument("a: 1\n", { limits });
      doc.set("b", value);
      return doc.toString();
    },
  ]) {
    assert.throws(write, /maxDepth; a higher value raises it/);
  }
  yaml.stringify(value, { limits: { maxDepth: 3 } });
  let nested: unknown = 1;
  for (let i = 0; i < 2000; i++) nested = [nested];
  yaml.stringify(nested);
});

/** `times` aliases of a sequence of `size` items. */
const bomb = (size: number, times: number): string =>
  `- &a [${"1,".repeat(size)}]\n${"- *a\n".repeat(times)}`;

test("the node budget holds when maxAliasCount is off", () => {
  const options = { maxAliasCount: -1 };
  const refusal = /nodes than maxAliasNodes allows; a higher value raises it/;
  assert.throws(() => yaml.parse(bomb(20_000, 100), options), refusal);
  yaml.parse(bomb(20_000, 100), { ...options, limits: { maxAliasNodes: 3_000_000 } });
  const limits = { maxAliasNodes: 44 };
  yaml.parse(bomb(10, 4), { ...options, limits });
  assert.throws(() => yaml.parse(bomb(10, 5), { ...options, limits }), refusal);
  // Aliases inside what an alias brings in count too, merged entries included.
  const nested = `- &a [1, 2]\n- &b [*a, *a]\n- [*b, *b]\n`;
  yaml.parse(nested, { limits: { maxAliasNodes: 20 } });
  assert.throws(() => yaml.parse(nested, { limits: { maxAliasNodes: 19 } }), refusal);
  const merged = `- &m {a: 1}\n${"- {<<: *m}\n".repeat(5)}`;
  assert.throws(() => yaml.parse(merged, { merge: true, limits: { maxAliasNodes: 9 } }), refusal);
});

test("maxAliasCount keeps its meaning and its error", () => {
  const limits = "untrusted";
  const excessive = /^Excessive alias count indicates a resource exhaustion attack$/;
  assert.throws(() => yaml.parse(bomb(1, 100), { limits }), { message: excessive });
  assert.throws(() => yaml.parse(bomb(1, 3), { maxAliasCount: 2 }), { message: excessive });
  assert.throws(() => yaml.parse(bomb(1, 1), { maxAliasCount: 0 }), { message: excessive });
});

test("under untrusted the documents of a stream share the alias budgets", () => {
  const part = `- &a ${"h".repeat(100)}\n${"- *a\n".repeat(6)}`;
  const stream = `${part}---\n${part}`;
  const budgets: [Limits, Limits, RegExp][] = [
    [
      { preset: "untrusted", maxAliasBytes: 1000 },
      { maxAliasBytes: 1000 },
      /maxAliasBytes allows for all documents of the stream together/,
    ],
    [
      { preset: "untrusted", maxAliasNodes: 10 },
      { maxAliasNodes: 10 },
      /maxAliasNodes allows for all documents of the stream together/,
    ],
  ];
  for (const [shared, own, refusal] of budgets) {
    const [first, second] = yaml.parseAllDocuments(stream, { limits: shared });
    first?.toJS();
    assert.throws(() => second?.toJS(), refusal);
    // A document counts once, however often it is read, and so does its copy.
    first?.toJS();
    first?.clone().toJS();
    first?.toJSON();
    for (const doc of yaml.parseAllDocuments(stream, { limits: own })) doc.toJS();
  }
});

test("writing a tag does not try every handle the document declares", () => {
  const handles = 2000;
  const tags = 2000;
  const directives = Array.from({ length: handles }, (_, i) => `%TAG !h${i}! x${i}:\n`).join("");
  const source = `${directives}---\n${`- !h${handles - 1}!t x\n`.repeat(tags)}`;
  const doc = yaml.parseDocument(source, { logLevel: "silent" });
  // Written whole, not spliced into the source.
  doc.comment = " end";
  const startsWith = String.prototype.startsWith;
  let calls = 0;
  String.prototype.startsWith = function (search, position) {
    calls++;
    return startsWith.call(this, search, position);
  };
  let text: string;
  try {
    text = doc.toString();
  } finally {
    String.prototype.startsWith = startsWith;
  }
  assert.equal(text.split(`- !h${handles - 1}!t x`).length - 1, tags);
  assert.ok(calls < 10 * (handles + tags), `${calls} calls`);
});

test("a tag is written with the first handle whose prefix it has", () => {
  const doc = new yaml.Document([1]);
  const item = (doc.contents as yaml.YAMLSeq).items[0] as yaml.Scalar;
  const written = (tag: string, tags: Record<string, string>): string => {
    item.tag = tag;
    (doc.directives as yaml.Directives).tags = tags;
    return doc.toString().split("- ")[1] as string;
  };
  const tags = { "!a!": "t:ab", "!b!": "t:a", "!c!": "t:abcd", "!d!": "t:b", "!e!": "t:a" };
  assert.equal(written("t:abcde", tags), "!a!cde 1\n");
  assert.equal(written("t:abx", tags), "!a!x 1\n");
  // A handle stands for part of a tag, never for all of it.
  assert.equal(written("t:ab", tags), "!b!b 1\n");
  assert.equal(written("t:acd", tags), "!b!cd 1\n");
  assert.equal(written("t:bz", tags), "!d!z 1\n");
  assert.equal(written("t:c", tags), "!<t:c> 1\n");
});

test("a bare ? in a flow collection keeps a space after it", () => {
  const cases: [string, (doc: yaml.Document) => void, string][] = [
    ["{? }\n", (doc) => doc.set("c", 1), "{? , c: 1 }\n"],
    ["{? , a: 1}\n", (doc) => doc.set("a", 2), "{? , a: 2}\n"],
    ["{a: 1, ? }\n", (doc) => doc.delete("a"), "{? }\n"],
  ];
  for (const [source, change, result] of cases) {
    const doc = yaml.parseDocument(source);
    change(doc);
    assert.equal(doc.toString(), result, source);
  }
  // Written whole, with no padding before the closing bracket.
  for (const source of ["{? }\n", "{a: 1, ? }\n", "{? , a: 1}\n"]) {
    const doc = yaml.parseDocument(source);
    doc.comment = " end";
    for (const flowCollectionPadding of [true, false]) {
      const text = doc.toString({ flowCollectionPadding });
      assert.doesNotMatch(text, /\?[,\]}]/, text);
    }
  }
});
