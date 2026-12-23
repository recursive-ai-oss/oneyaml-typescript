// Every call that hands out text keeps what is beyond the input within
// `maxAliasBytes`, or refuses: values, anchor names and tags, each used directly,
// nested and as a key.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Limits,
  parse,
  parseAll,
  parseDocument,
  stringify,
  Tagged,
  YAMLEditError,
  YAMLLimitError,
} from "oneyaml";
import * as jsYaml from "oneyaml/compat/js-yaml";
import * as yaml from "oneyaml/compat/yaml";

/** The length of what is long, the budget, and repeats that pass and do not. */
const LONG = 1000;
const BUDGET = 10_000;
const MANY = 100;
const FEW = 2;
const limits: Limits = { maxAliasBytes: BUDGET };
const long = "h".repeat(LONG);

/** The characters of text in a value, each occurrence counted. */
function size(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (value instanceof Uint8Array) return value.length;
  if (value instanceof Tagged) return value.tag.length + size(value.value);
  if (typeof value !== "object" || value === null) return 0;
  const parts = value instanceof Map || Array.isArray(value) ? [...value] : Object.entries(value);
  return parts.reduce((total: number, part) => total + size(part), 0);
}

// ---- documents ---------------------------------------------------------------

/** A node with something long about it: its directives, name and text. */
interface Long {
  readonly directives: string;
  /** The anchor that the node takes where it is repeated by itself. */
  readonly anchor: string;
  /** The node without that anchor. */
  readonly node: string;
  /** The anchor the node has inside a collection that is repeated. */
  readonly inner: string;
}

const made: Record<string, Long> = {
  value: { directives: "", anchor: "a", node: long, inner: "" },
  anchor: { directives: "", anchor: long, node: "1", inner: `&${long} ` },
  prefix: { directives: `%TAG !e! t:${long}:\n---\n`, anchor: "a", node: "!e!x 1", inner: "" },
  handle: { directives: `%TAG !${long}! t:\n---\n`, anchor: "a", node: `!${long}!x 1`, inner: "" },
  "whole tag": { directives: "", anchor: "a", node: `!<t:${long}> 1`, inner: "" },
  "local tag": { directives: "", anchor: "a", node: `!${long} 1`, inner: "" },
};

const repeats: Record<string, (of: Long, times: number) => string> = {
  directly: ({ anchor, node }, times) => `- &${anchor} ${node}\n${`- *${anchor}\n`.repeat(times)}`,
  nested: ({ node, inner }, times) => `- &b [${inner}${node}]\n${"- *b\n".repeat(times)}`,
  "as a key": ({ anchor, node }, times) =>
    `- &${anchor} ${node}\n${`- {*${anchor} : 1}\n`.repeat(times)}`,
};

const documentOf = (of: Long, repeat: string, times: number): string =>
  `${of.directives}s:\n${repeats[repeat]?.(of, times)}`;

/** A custom type for any scalar or sequence under the tags the rows use. */
const jsSchema = jsYaml.DEFAULT_SCHEMA.extend(
  ["!", "t:"].flatMap((tag) =>
    (["scalar", "sequence"] as const).map(
      (kind) =>
        new jsYaml.Type(tag, {
          kind,
          multi: true,
          construct: (data: unknown, name?: string) => ({ name, data }),
        }),
    ),
  ),
);

/** The calls that take a document, each giving the length of what it hands out. */
const calls: Record<string, (text: string) => number> = {
  parse: (text) => size(parse(text, { limits })),
  "parse with maps": (text) => size(parse(text, { limits, maps: true })),
  "parse with merge": (text) => size(parse(text, { limits, merge: true })),
  parseAll: (text) => size(parseAll(text, { limits })),
  get: (text) => size(parseDocument(text, { limits }).get([])),
  "toString after an edit": (text) => {
    const doc = parseDocument(text, { limits });
    doc.set(["t"], 1);
    return doc.toString().length;
  },
  "patch copy": (text) => {
    const doc = parseDocument(text, { limits });
    doc.patch([{ op: "copy", from: "/s", path: "/t" }]);
    return doc.toString().length;
  },
  "patch test": (text) => {
    const doc = parseDocument(text, { limits });
    try {
      doc.patch([{ op: "test", path: "/s", value: null }]);
    } catch (error) {
      if (!(error instanceof YAMLEditError)) throw error;
    }
    return 0;
  },
  mergePatch: (text) => {
    const doc = parseDocument(text, { limits });
    doc.mergePatch({ t: 1 });
    return doc.toString().length;
  },
  "js-yaml load": (text) => size(jsYaml.load(text, { limits, schema: jsSchema })),
  "js-yaml loadAll": (text) => size(jsYaml.loadAll(text, { limits, schema: jsSchema })),
};

function refusal(error: unknown): boolean {
  assert.ok(error instanceof YAMLLimitError || error instanceof jsYaml.YAMLException, `${error}`);
  assert.match(error.message, /maxAliasBytes.*a higher value raises it/);
  return true;
}

/** Runs `call`, which either hands out at most `bound` characters or refuses. */
function bounded(call: () => number, bound: number, name: string): void {
  let length: number;
  try {
    length = call();
  } catch (error) {
    refusal(error);
    return;
  }
  assert.ok(length <= bound, `${name}: ${length} characters, over ${bound}`);
}

for (const [way, of] of Object.entries(made)) {
  for (const repeat of Object.keys(repeats)) {
    test(`a long ${way}, repeated ${repeat}, through every call that reads`, () => {
      for (const [name, call] of Object.entries(calls)) {
        const many = documentOf(of, repeat, MANY);
        bounded(() => call(many), many.length + BUDGET, name);
        // Within the budget, the same document is taken.
        call(documentOf(of, repeat, FEW));
      }
    });
  }
}

test("tags and aliases share one budget", () => {
  const directives = `%TAG !e! t:${long}:\n---\n`;
  // Six tags and six aliases of the same length, each well within the budget.
  const tags = "- !e!x 1\n".repeat(6);
  const aliases = `- &a ${long}\n${"- *a\n".repeat(6)}`;
  parse(`${directives}${tags}`, { limits });
  parse(aliases, { limits });
  const both = `${directives}${tags}${aliases}`;
  assert.throws(() => parse(both, { limits }), refusal);
  assert.throws(() => jsYaml.load(both, { limits, schema: jsSchema }), refusal);
  assert.throws(() => parseDocument(both, { limits }).get([]), refusal);
});

// Only the presets have a budget that grows with the input, so these are large.
test("tags are held against the whole input, wherever the aliases stand", () => {
  const untrusted: Limits = { preset: "untrusted" };
  const part = "h".repeat(100_000);
  const head = `%TAG !e! t:${part}:\n---\n- &a ${part}\n- *a\n`;
  // Together over the floor of 8 MiB, under twice the input.
  const text = `${head}${"- !e!x 1\n".repeat(83)}${`# ${part}\n`.repeat(50)}`;
  const schema = jsSchema;
  assert.equal((parse(text, { limits: untrusted }) as unknown[]).length, 85);
  assert.equal((jsYaml.load(text, { limits: untrusted, schema }) as unknown[]).length, 85);
  // Without what follows, the input is too small for them.
  const short = `${head}${"- !e!x 1\n".repeat(83)}`;
  assert.throws(() => parse(short, { limits: untrusted }), refusal);
  assert.throws(() => jsYaml.load(short, { limits: untrusted, schema }), refusal);
});

test("under `untrusted` the documents of a stream share the budget of their tags", () => {
  const one = `- &a !<t:${long}> 1\n${"- *a\n".repeat(6)}`;
  const untrusted: Limits = { preset: "untrusted", maxAliasBytes: BUDGET };
  parse(one, { limits: untrusted });
  assert.throws(() => parseAll(`${one}---\n${one}`, { limits: untrusted }), refusal);
});

// ---- values ------------------------------------------------------------------

// A value has no anchors, handles or `%TAG` prefixes. A string has no identity, so it is only
// seen to repeat as part of an object that does.
const shared: Record<string, () => unknown> = {
  value: () => [long],
  bytes: () => new Uint8Array(LONG),
  "whole tag": () => new Tagged(`t:${long}`, "1"),
  "local tag": () => new Tagged(`!${long}`, ["1"]),
};

const holders: Record<string, (item: unknown, times: number) => unknown> = {
  directly: (item, times) => Array(times).fill(item),
  nested: (item, times) => Array(times).fill([item]),
  "as a key": (item, times) => Array.from({ length: times }, () => new Map([[item, 1]])),
};

const writers: Record<string, (value: unknown) => number> = {
  stringify: (value) => stringify(value, { limits }).length,
  "stringify in flow style": (value) => stringify(value, { limits, flow: true }).length,
  set: (value) => {
    const doc = parseDocument("a: 1\n", { limits });
    doc.set(["t"], value);
    return doc.toString().length;
  },
  patch: (value) => {
    const doc = parseDocument("a: 1\n", { limits });
    doc.patch([{ op: "add", path: "/t", value }]);
    return doc.toString().length;
  },
  // The keys of a merge patch are strings.
  mergePatch: (value) => {
    const doc = parseDocument("a: 1\n", { limits });
    doc.mergePatch({ t: value });
    return doc.toString().length;
  },
};

for (const [way, item] of Object.entries(shared)) {
  for (const [repeat, holder] of Object.entries(holders)) {
    test(`a long ${way}, repeated ${repeat}, through every call that writes`, () => {
      for (const [name, write] of Object.entries(writers)) {
        if (name === "mergePatch" && repeat === "as a key") continue;
        const bound = BUDGET + 4 * LONG + 20 * MANY;
        bounded(() => write(holder(item(), MANY)), bound, name);
        write(holder(item(), FEW));
      }
    });
  }
}

class Box {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

test("js-yaml dump charges an object that a custom type writes again", () => {
  for (const [tag, text] of [
    ["!box", long],
    [`!${long}`, "1"],
  ] as const) {
    const schema = jsYaml.DEFAULT_SCHEMA.extend(
      new jsYaml.Type(tag, {
        kind: "scalar",
        instanceOf: Box,
        represent: (box) => (box as Box).text,
      }),
    );
    for (const [repeat, holder] of Object.entries(holders)) {
      // A `Map` is not a mapping to js-yaml.
      if (repeat === "as a key") continue;
      for (const noRefs of [false, true]) {
        const dump = (times: number) =>
          jsYaml.dump(holder(new Box(text), times), { schema, noRefs, limits }).length;
        // With references a collection is written once; a scalar never is.
        bounded(() => dump(MANY), BUDGET + 4 * LONG + 20 * MANY, `noRefs ${noRefs}`);
        dump(FEW);
      }
    }
    // A key can only be a scalar here.
    const box = new Box(text);
    const keys = Array.from({ length: MANY }, () => ({ box: { [String(box)]: box } }));
    bounded(
      () => jsYaml.dump(keys, { schema, limits }).length,
      BUDGET + 4 * LONG + 40 * MANY,
      "keys",
    );
  }
});

// ---- the `yaml` replacement ----------------------------------------------------

const tagsOf: Record<string, string> = {
  prefix: `t:${long}:x`,
  handle: "t:x",
  "whole tag": `t:${long}`,
  "local tag": `!${long}`,
};

function yamlRefusal(error: unknown): boolean {
  assert.ok(error instanceof Error);
  assert.match(error.message, /than maxAliasBytes allows.*a higher value raises it/);
  return true;
}

for (const [way, of] of Object.entries(made)) {
  test(`a long ${way}, repeated, through the \`yaml\` replacement`, () => {
    const tag = tagsOf[way];
    const customTags = tag === undefined ? [] : [{ tag, resolve: (text: string) => ({ text }) }];
    const options = { customTags, limits, maxAliasCount: -1, logLevel: "error" as const };
    for (const repeat of Object.keys(repeats)) {
      // An anchor repeated by itself is written out in the input every time.
      if (way === "anchor" && repeat !== "nested") continue;
      const text = documentOf(of, repeat, MANY);
      assert.throws(() => yaml.parse(text, options), yamlRefusal, repeat);
      const doc = yaml.parseDocument(text, options);
      assert.deepEqual(doc.errors, []);
      assert.throws(() => doc.toJS(options), yamlRefusal);
      assert.throws(() => doc.clone().toJS(options), yamlRefusal);
      // Writing the document back repeats nothing.
      assert.ok(String(doc).length <= text.length + 4 * LONG);
      yaml.parse(documentOf(of, repeat, FEW), options);
    }
  });
}

test("the `yaml` replacement charges a merge of an alias", () => {
  const text = `s:\n- &a {k: ${long}}\n${"- {<<: *a}\n".repeat(MANY)}`;
  assert.throws(() => yaml.parse(text, { limits, merge: true, maxAliasCount: -1 }), yamlRefusal);
});

test("the `yaml` replacement charges objects it writes again without aliases", () => {
  const customTags = [
    {
      tag: "!box",
      identify: (value: unknown) => value instanceof Box,
      resolve: (text: string) => new Box(text),
      stringify: (node: { value: unknown }) => (node.value as Box).text,
    },
  ];
  const keyed = new Map([[new Box(long), 1]]);
  for (const item of [new Box(long), [long], { [long]: 1 }, keyed]) {
    const value = Array(MANY).fill(item);
    const options = { customTags, limits, aliasDuplicateObjects: false, lineWidth: 0 };
    assert.throws(() => yaml.stringify(value, options), yamlRefusal);
    // With aliases, the object is written once.
    assert.ok(
      yaml.stringify(value, { customTags, limits, lineWidth: 0 }).length < LONG + 20 * MANY,
    );
    yaml.stringify([item, item], options);
  }
});

test("the `yaml` replacement charges a long tag it writes again without aliases", () => {
  const tag = `!${long}`;
  const customTags = [
    {
      tag,
      identify: (value: unknown) => value instanceof Box,
      resolve: (text: string) => new Box(text),
      stringify: (node: { value: unknown }) => (node.value as Box).text,
    },
  ];
  const box = new Box("1");
  const options = { customTags, limits, aliasDuplicateObjects: false };
  for (const item of [box, [box], new Map([[box, 1]])]) {
    assert.throws(() => yaml.stringify(Array(MANY).fill(item), options), yamlRefusal);
    yaml.stringify([item, item], options);
  }
});

test("the `yaml` replacement counts a small cost after a very large one", () => {
  // Each level holds the one before twice: past 2^100 in all.
  let levels = "- &b0 [x, x]\n";
  for (let i = 1; i <= 100; i++) levels += `- &b${i} [*b${i - 1}, *b${i - 1}]\n`;
  const uses = `- &a [${long}]\n- [${"*a, ".repeat(MANY)}1]\n`;
  const options = { maxAliasCount: -1 };
  const second = yaml.parseAllDocuments(`${levels}---\n${uses}`, { limits })[1];
  assert.throws(() => second?.toJS(options), yamlRefusal);
  // The same within one document, converting only what comes after.
  const doc = yaml.parseDocument(`${levels}${uses}`, { limits });
  const last = (doc.contents as yaml.YAMLSeq).items.at(-1) as yaml.YAMLSeq;
  assert.throws(() => last.toJS(doc, options), yamlRefusal);
});
