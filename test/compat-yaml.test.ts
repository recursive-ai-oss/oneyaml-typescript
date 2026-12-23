// The `yaml` compatibility layer, against `yaml` itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import * as ours from "oneyaml/compat/yaml";
import * as theirs from "yaml";

// The two libraries' types are alike but not the same, so calls made on both go
// through this.
const both = [ours, theirs] as unknown as [typeof theirs, typeof theirs];

const show = (value: unknown): string =>
  inspect(value, { depth: 50, breakLength: Infinity, maxStringLength: Infinity });

function outcome(body: () => unknown): string {
  try {
    return show(body());
  } catch (error) {
    // The two parsers do not sort syntax errors into codes alike.
    const { code = "" } = error as { code?: string };
    const syntax = ["UNEXPECTED_TOKEN", "BAD_INDENT", "MISSING_CHAR", "BLOCK_AS_IMPLICIT_KEY"];
    return `throws ${(error as Error).name} ${syntax.includes(code) ? "" : code}`;
  }
}

/** Both libraries give the same result. */
function same(body: (yaml: typeof theirs) => unknown, about?: unknown): void {
  const [a, b] = both;
  assert.equal(
    outcome(() => body(a)),
    outcome(() => body(b)),
    about === undefined ? undefined : JSON.stringify(about),
  );
}

const inputs = [
  "",
  "# only a comment\n",
  "a",
  "a: 1\nb: [x, y]\nc: {d: e}\n",
  "- 1\n- -2.5\n- +3\n- 0x1F\n- 0o17\n- 1e3\n- .inf\n- -.Inf\n- .nan\n- -0\n- 1.10\n",
  "- null\n- ~\n- Null\n-\n- true\n- False\n- yes\n- on\n- '1'\n- \"a\\tb\\u00e9\"\n",
  "literal: |\n  one\n  two\n\nfolded: >-\n  three\n  four\nkeep: |+\n  five\n\n",
  "? [a, b]\n: c\n? {d: e}\n: f\n",
  "1: a\ntrue: b\nnull: c\n__proto__: d\nconstructor: e\n",
  "base: &b {x: 1, y: 2}\nsecond: *b\n",
  "a:\n  - b:\n      - c\n      -\n  - - d\n",
  "plain\n  over\n  lines\n",
  "--- !!str 12\n",
  "- !!int '7'\n- !!float 1.5\n- !!bool 'true'\n- !!null ''\n- !!binary aGVsbG8=\n",
  "!!set\n? a\n? b\n",
  "!!omap\n- a: 1\n- b: 2\n",
  "- !!timestamp 2001-12-14t21:59:43.10-05:00\n",
  "a: 1\na: 2\n",
  "a: 1\n---\nb: 2\n",
  "a: [1\n",
  "a: b: c\n",
  "*nothing\n",
];

const inputs11 = [
  "- yes\n- No\n- on\n- OFF\n- y\n- 0755\n- 0b101\n- 1_000\n- 190:20:30\n- 2001-12-14\n- .5\n",
  "a: &a {x: 1, y: 1}\nb:\n  <<: *a\n  y: 2\nc:\n  <<: [*a, {z: 3}]\n",
];

test("parse reads what yaml reads", () => {
  for (const source of [...inputs, ...inputs11]) {
    for (const options of [
      undefined,
      { version: "1.1" as const },
      { merge: true },
      { intAsBigInt: true },
      { mapAsMap: true },
      { schema: "failsafe" },
      { schema: "json" },
      { uniqueKeys: false },
      { logLevel: "error" as const },
    ]) {
      // Under `failsafe` and `json`, not every standard tag is one they have.
      if (options?.schema && source.includes("!!")) continue;
      same((yaml) => yaml.parse(source, options), [source, options]);
    }
  }
});

test("parse takes a reviver and the alias limit", () => {
  const source = "a: &x [1, 2]\nb: [*x, *x, *x]\n";
  same((yaml) => yaml.parse(source, (_key, value) => (value === 1 ? undefined : value)));
  for (const maxAliasCount of [-1, 0, 2, 100]) {
    same((yaml) => yaml.parse(source, { maxAliasCount }), maxAliasCount);
  }
});

test("errors have yaml's fields and position", () => {
  for (const source of ["a: 1\na: 2\n", "x: 1\n---\ny: 2\n"]) {
    same((yaml) => {
      const [error] = yaml.parseDocument(source).errors;
      assert.ok(error instanceof yaml.YAMLParseError && error instanceof yaml.YAMLError);
      const { code, pos, linePos, message } = error;
      return { code, pos, linePos, message };
    }, source);
  }
  assert.throws(() => ours.parse("a: [1\n"), ours.YAMLParseError);
  const doc = ours.parseDocument("a: 1\nb: [1\n");
  assert.equal(doc.errors.length, 1);
  assert.equal(doc.errors[0]?.linePos?.[0].line, 3);
  assert.throws(() => doc.toString(), /errors cannot be stringified/);
});

test("a tag no schema knows is not read as a string", () => {
  const source = "a: !secret token\n";
  assert.throws(() => ours.parse(source), { code: "TAG_RESOLVE_FAILED" });
  assert.deepEqual(ours.parse(source, { logLevel: "error" }), { a: "token" });
  // The document opens, keeps the tag and can be edited.
  const doc = ours.parseDocument(source);
  assert.equal(doc.warnings[0]?.code, "TAG_RESOLVE_FAILED");
  assert.throws(() => doc.toJS(), { code: "TAG_RESOLVE_FAILED" });
  doc.set("b", 1);
  assert.equal(doc.toString(), "a: !secret token\nb: 1\n");
});

test("custom tags read and write as yaml's do", () => {
  class Secret {
    name: string;
    constructor(name: string) {
      this.name = name;
    }
  }
  const tag = {
    tag: "!secret",
    identify: (value: unknown) => value instanceof Secret,
    resolve: (name: string) => new Secret(name),
    stringify: (item: { value: unknown }) => (item.value as Secret).name,
  };
  const options = { customTags: [tag] };
  same((yaml) => yaml.parse("a: !secret token\n", options));
  same((yaml) => yaml.stringify({ a: new Secret("token") }, options));
  same((yaml) =>
    yaml.parse("- !list [1]\n", {
      customTags: [{ tag: "!list", collection: "seq", resolve: () => "seen" }],
    }),
  );
});

const long = "a sentence that goes on for long enough to need folding ".repeat(4);
const values: unknown[] = [
  null,
  true,
  0,
  -0,
  1.5,
  1e21,
  Number.NaN,
  12345678901234567890n,
  "",
  "plain",
  "true",
  "12",
  "- a",
  "a: b",
  "a #b",
  "'",
  '"',
  "both ' and \"",
  " lead",
  "trail ",
  "two\nlines",
  "kept\n\n",
  "  indented\nfirst",
  "tab\there",
  "bell\u0007",
  long,
  `${long}\n${long}`,
  "---",
  "%x",
  "<<",
  [],
  {},
  [1, [2, [3]], {}],
  { a: 1, b: { c: [{ d: "e", f: null }] }, g: [] },
  { [long]: long, "": "", "k\nk": 1, "a: b": 2 },
  new Map<unknown, unknown>([
    [{ a: 1 }, "b"],
    [[1, 2], null],
    [null, 1],
  ]),
  new Set(["a", "b"]),
  new Date(0),
  Array.from({ length: 30 }, (_, i) => i),
];

test("stringify writes what yaml writes", () => {
  for (const options of [
    undefined,
    4,
    { lineWidth: 0 },
    { lineWidth: 20, minContentWidth: 5 },
    { indentSeq: false },
    { collectionStyle: "flow" as const },
    { collectionStyle: "flow" as const, flowCollectionPadding: false, trailingComma: true },
    { defaultStringType: "QUOTE_SINGLE" as const },
    { defaultStringType: "BLOCK_FOLDED" as const },
    { defaultStringType: "QUOTE_DOUBLE" as const, defaultKeyType: "PLAIN" as const },
    { singleQuote: true },
    { blockQuote: "folded" as const },
    { nullStr: "~", trueStr: "yes", falseStr: "no" },
    { version: "1.1" as const },
    { schema: "json" },
    { sortMapEntries: true },
  ]) {
    for (const value of values) {
      same((yaml) => yaml.stringify(value, options as never), [show(value), options]);
    }
  }
});

test("stringify handles replacers, shared objects and toJSON", () => {
  const shared = { x: 1 };
  const value = { a: shared, b: [shared], c: { toJSON: () => "json" }, d: undefined };
  same((yaml) => yaml.stringify(value));
  same((yaml) => yaml.stringify(value, { aliasDuplicateObjects: false }));
  same((yaml) => yaml.stringify(value, ["a", "x"]));
  same((yaml) => yaml.stringify(value, (key, item) => (key === "c" ? undefined : item)));
  same((yaml) => yaml.stringify(undefined));
  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  same((yaml) => yaml.stringify(cycle));
});

test("a new document writes what yaml's writes", () => {
  same((yaml) => {
    const doc = new yaml.Document({ list: [1], map: {} });
    doc.commentBefore = " head";
    doc.comment = " foot";
    const list = doc.get("list") as theirs.YAMLSeq;
    list.commentBefore = " items";
    list.add(doc.createNode({ deep: "x" }, { flow: true }));
    const key = (doc.contents as theirs.YAMLMap).items[1]?.key as theirs.Scalar;
    key.spaceBefore = true;
    key.commentBefore = " the map\n second line";
    const value = doc.createNode("v");
    value.comment = " trailing";
    value.type = "QUOTE_SINGLE";
    doc.addIn(["map", "new", "path"], value);
    const anchored = doc.createNode([2]);
    doc.set("a", anchored);
    doc.set("b", doc.createAlias(anchored, "two"));
    doc.add(doc.createPair("c", null));
    return doc.toString();
  });
});

const commented = `# Settings.
name:   demo   # the name
version: '1.0'

# What it needs.
deps:
    - alpha    # first
    - beta

    - { gamma: [1,2] }
run: |
    make
    make test
`;

test("an untouched document is its source", () => {
  for (const source of [commented, "a : 1", "\uFEFFa:  1\r\nb:  2\r\n", "a: 1\n...\n# end\n"]) {
    assert.equal(ours.parseDocument(source).toString(), source);
  }
  const stream = "# one\na: 1\n---\nb:   2 # two\n...\n%YAML 1.2\n---\nc: 3\n";
  assert.equal(ours.parseAllDocuments(stream).map(String).join(""), stream);
});

/** Edits `source` and expects `result`, which reads as yaml's edit reads. */
function edit(source: string, change: (doc: theirs.Document) => void, result: string): void {
  const [mine, other] = both.map((yaml) => {
    const doc = yaml.parseDocument(source);
    change(doc);
    return doc.toString();
  }) as [string, string];
  assert.equal(mine, result);
  assert.deepEqual(theirs.parse(mine), theirs.parse(other));
}

test("an edit changes only the text it must", () => {
  edit(commented, (doc) => doc.set("name", "other"), commented.replace("demo   #", "other   #"));
  edit(commented, (doc) => doc.set("version", "2.0"), commented.replace("'1.0'", "'2.0'"));
  edit(
    commented,
    (doc) => doc.addIn(["deps"], "delta"),
    commented.replace("[1,2] }\n", "[1,2] }\n    - delta\n"),
  );
  edit(
    commented,
    (doc) => doc.deleteIn(["deps", 0]),
    commented.replace("    - alpha    # first\n", ""),
  );
  edit(
    commented,
    (doc) => doc.setIn(["deps", 2, "gamma", 1], 3),
    commented.replace("[1,2]", "[1,3]"),
  );
  edit(
    commented,
    (doc) => doc.set("run", "make all\n"),
    commented.replace(/make\n[\s\S]*/, "make all\n"),
  );
  edit(commented, (doc) => doc.set("new", [1]), `${commented}new:\n    - 1\n`);
  edit(
    commented,
    (doc) => {
      (doc.contents as theirs.YAMLMap).items.reverse();
    },
    `run: |
    make
    make test

# What it needs.
deps:
    - alpha    # first
    - beta

    - { gamma: [1,2] }
version: '1.0'
# Settings.
name:   demo   # the name
`,
  );
  edit("a: 1\r\nb: 2\r\n", (doc) => doc.set("c", 3), "a: 1\r\nb: 2\r\nc: 3\r\n");
  edit("a: 1", (doc) => doc.set("b", 2), "a: 1\nb: 2");
  edit("- a: 1\n  b: 2\n", (doc) => doc.deleteIn([0, "a"]), "- b: 2\n");
  edit("[a,  b]  # c\n", (doc) => doc.add("d"), "[a,  b,  d]  # c\n");
  edit("x: |+\n  kept\n\ny: 1\n", (doc) => doc.set("y", 2), "x: |+\n  kept\n\ny: 2\n");
  edit("a:\n  b: 1\nc: 2\n", (doc) => doc.deleteIn(["a", "b"]), "a: {}\nc: 2\n");
});

test("visit finds and changes nodes", () => {
  same((yaml) => {
    const doc = yaml.parseDocument("a: [1, {b: 2}]\nc: &d 3\ne: *d\n");
    const seen: unknown[] = [];
    yaml.visit(doc, (key, node, path) => {
      seen.push([key, (node as object).constructor.name, path.length]);
    });
    yaml.visit(doc, {
      Scalar(_, node) {
        if (node.value === 2) return yaml.visit.REMOVE;
        if (typeof node.value === "number") node.value++;
        return undefined;
      },
    });
    return [seen, doc.toJS(), yaml.isMap(doc.contents), yaml.isSeq(doc.get("a"))];
  });
});

test("documents, nodes and streams answer as yaml's do", () => {
  same((yaml) => {
    const doc = yaml.parseDocument("a: {b: [1, 2]}\nc: null\n");
    return [
      doc.has("a"),
      doc.hasIn(["a", "b", 1]),
      doc.getIn(["a", "b", 0]),
      (doc.getIn(["a", "b", 0], true) as theirs.Scalar).value,
      doc.get("c"),
      doc.get("missing"),
      doc.toJS(),
      JSON.stringify(doc),
      String(doc.get("a")),
      doc.delete("c"),
      doc.delete("c"),
      doc.clone().toJS(),
    ];
  });
  same((yaml) => {
    const stream = yaml.parseAllDocuments("# nothing\n");
    return ["empty" in stream, stream.length];
  });
  same((yaml) => yaml.parseAllDocuments("a: 1\n---\n- 2\n").map((doc) => doc.toJS()));
});

test("what is not supported says so", () => {
  assert.throws(() => new ours.Parser(), /`Parser` is not supported/);
  assert.throws(() => ours.CST.visit, /`CST` is not supported/);
  assert.throws(() => ours.parseDocument("a", { keepSourceTokens: true }), /keepSourceTokens/);
  assert.throws(() => ours.parseDocument("a", { stringKeys: true }), /stringKeys/);
  assert.throws(() => ours.stringify(1, { customTags: ["sexagesimal"] }), /sexagesimal/);
});

test("deep values do not overflow the stack", () => {
  let value: unknown = 0;
  for (let i = 0; i < 5000; i++) value = [value];
  const doc = new ours.Document(value);
  let count = 0;
  ours.visit(doc, () => {
    count++;
  });
  assert.equal(count, 5001);
  assert.ok(Array.isArray(doc.clone().toJS()));
  assert.ok(ours.stringify(value, { collectionStyle: "flow", lineWidth: 0 }).startsWith("[ [ "));
  assert.throws(() => ours.parse("[".repeat(100_000)), { code: "RESOURCE_EXHAUSTION" });
});

// Writing a changed document lets go of each entry it is done with, so what an
// entry's neighbours hold must not depend on which of them was touched.
test("a change anywhere in a long collection leaves the rest as it was", () => {
  const entry = (i: number, count = 3) =>
    `  # about ${i}\n  e${i}: # ${i}\n    count: ${count}\n    tags: [a, b]\n    note: |\n      text\n      # deeper than the next key\n`;
  const document = (entries: string[]) => `list:\n${entries.join("")}# end\nlast: 1\n`;
  const entries = Array.from({ length: 6 }, (_, i) => entry(i));
  const source = document(entries);
  for (let i = 0; i < 6; i++) {
    edit(
      source,
      (doc) => doc.setIn(["list", `e${i}`, "count"], 4),
      document(entries.with(i, entry(i, 4))),
    );
  }
  edit(source, (doc) => doc.deleteIn(["list", "e2"]), document(entries.toSpliced(2, 1)));
  edit(
    source,
    (doc) => {
      // An entry that says the same, but is not the one that was parsed.
      const list = doc.get("list") as theirs.YAMLMap;
      list.items[1] = list.items[1]?.clone() as theirs.Pair;
      doc.set("last", 2);
    },
    // It is written anew, as `yaml` would write it.
    source
      .replace("e1: # 1", "e1:\n    # 1")
      .replace(/(e1:[\s\S]*?)\[a, b\]/, "$1[ a, b ]")
      .replace("last: 1", "last: 2"),
  );
});

test("a custom tag sees every entry of what it reads, also when writing", () => {
  const seen: number[] = [];
  const tag = {
    tag: "!count",
    collection: "seq" as const,
    resolve: (seq: unknown) => {
      seen.push((seq as ours.YAMLSeq).items.filter((item) => ours.isMap(item)).length);
      return seq as never;
    },
  };
  const source = "a: !count\n  - k: 1\n  - k: 2\n  - k: 3\nb: 1\n";
  const doc = ours.parseDocument(source, { customTags: [tag] });
  doc.set("b", 2);
  assert.equal(doc.toString(), source.replace("b: 1", "b: 2"));
  assert.deepEqual([...new Set(seen)], [3]);
  assert.equal(seen.length, 3);
});
