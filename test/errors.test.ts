// What an error tells whoever sees only its message, and the names of the public
// API around errors and documents.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspect } from "node:util";
import {
  parse,
  parseAll,
  parseDocument,
  stringify,
  type YAMLDocument,
  YAMLEditError,
  YAMLError,
  YAMLSyntaxError,
} from "oneyaml";
import yamlFour from "oneyaml/compat/js-yaml";
import * as yamlTwo from "oneyaml/compat/yaml";

function thrown(body: () => unknown): YAMLError {
  try {
    body();
  } catch (error) {
    assert.ok(error instanceof YAMLError, String(error));
    return error;
  }
  assert.fail("expected an error");
}

const message = (input: string | Uint8Array): string => thrown(() => parse(input)).message;

const messages: [input: string, expected: string][] = [
  ["name: api\nport: 1\nname: web\n", 'the mapping has the key "name" twice (line 3, column 1)'],
  ["1: a\n1.0: b\n", "the mapping has the key 1 twice (line 2, column 1)"],
  ["[a]: 1\n[a]: 2\n", "the mapping has the same key twice (line 2, column 1)"],
  [
    "a: {}\nb:\n  <<: {x: 1}\n  <<: {y: 2}\n",
    'the mapping has the key "<<" twice (line 4, column 3)',
  ],
  [
    'title: "abc\nnext: 1\n',
    'this line is not indented enough to continue the quoted text opened at line 1, column 8; is its closing " missing? (line 2, column 1)',
  ],
  [
    'title: "abc\n',
    'the quoted text opened at line 1, column 8 has no closing "; the input ends (line 2, column 1)',
  ],
  [
    "'abc",
    "the quoted text opened at line 1, column 1 has no closing '; the input ends (line 1, column 5)",
  ],
  [
    "a: [1, 2\n",
    'the "[" opened at line 1, column 4 is never closed; the input ends (line 2, column 1)',
  ],
  [
    "a: {x: 1\nb: 2\n",
    'this line is not indented enough to continue the "{" opened at line 1, column 4; is its "}" missing? (line 2, column 1)',
  ],
  [
    "[a,\n---\n",
    'a document marker cannot appear inside the "[" opened at line 1, column 1; is its "]" missing? (line 2, column 1)',
  ],
  [
    "[a {b}]",
    'expected "," or "]" (the "[" opened at line 1, column 1 is still open) (line 1, column 4)',
  ],
  ["a:\n\tb: 1\n", "a tab cannot be used for indentation; use spaces (line 2, column 2)"],
  ["a:\n  \tb: 1\n", "a tab cannot be used for indentation; use spaces (line 2, column 4)"],
  ["a: 1\n\tb: 2\n", "a tab cannot be used for indentation; use spaces (line 2, column 2)"],
  ["a: [1,\n\t2]\n", "a tab cannot be used for indentation; use spaces (line 2, column 2)"],
  [
    "user: @bob\n",
    '"@" is reserved and cannot start a value; put the value in quotes (line 1, column 7)',
  ],
  ["a: %x\n", '"%" cannot start a value; put the value in quotes (line 1, column 4)'],
  [
    "[- a]",
    'expected a value: "-" cannot start a value; put the value in quotes (line 1, column 2)',
  ],
  [
    "a: b: c\n",
    'a mapping cannot start on the same line as its key; a value that holds ": " needs quotes (line 1, column 6)',
  ],
  ["a: - b\n", "a sequence cannot start on the same line as its key (line 1, column 4)"],
  ["--- a: 1\n", "a mapping cannot start on the --- line (line 1, column 5)"],
  [
    "a: 1\n b: 2\n",
    'a key must be on one line; check this line and the one before for a missing ":" or extra spaces (line 2, column 4)',
  ],
  [
    'a: "\\q"\n',
    "unknown escape \\q in double-quoted text; a backslash is written \\\\ (line 1, column 6)",
  ],
  [
    "a: *.js\n",
    'the alias *.js has no anchor; quote the value if the "*" is part of it (line 1, column 4)',
  ],
  ["a: b\u0007\n", "the character U+0007 is not allowed here (line 1, column 5)"],
  [
    'a: "b\u0007"\n',
    "the control character U+0007 must be written as an escape, in double quotes (line 1, column 4)",
  ],
  [
    "a\n---\nb\n",
    "the stream holds more than one document; parseAll reads them all (line 2, column 1)",
  ],
];

test("a message says what is wrong, and ends with the place", () => {
  for (const [input, expected] of messages) {
    assert.equal(message(input), expected, JSON.stringify(input));
  }
});

test("the drop-in modules add no second position", () => {
  for (const [input] of messages) {
    for (const read of [() => yamlFour.load(input), () => yamlTwo.parse(input)]) {
      try {
        read();
      } catch (error) {
        const [first = ""] = (error as Error).message.split("\n\n");
        // The place is the module's own to add.
        assert.doesNotMatch(first, /\(line \d/, first);
      }
    }
    for (const found of yamlTwo.parseDocument(input, { prettyErrors: false }).errors) {
      assert.doesNotMatch(found.message, /\(line \d+, column \d+\)/);
    }
  }
});

test("a message holds little of the input, and nothing unprintable", () => {
  const secret = `${"s".repeat(39)}\u{1F511}${"e".repeat(100)}`;
  for (const input of [
    `${secret}: 1\n${secret}: 2\n`,
    `a: *${secret}\n`,
    `a: !${"s".repeat(50)}${"e".repeat(100)}!x b\n`,
  ]) {
    const text = message(input);
    assert.ok(text.includes(`${"s".repeat(30)}`), text);
    assert.ok(!text.includes("eee") && text.includes("..."), text);
    assert.ok(text.isWellFormed(), text);
  }
  const odd = message('? "a\\n\\x1b\\x9b\\u202e\\"b"\n: 1\n? "a\\n\\x1b\\x9b\\u202e\\"b"\n: 2\n');
  assert.equal(
    odd,
    'the mapping has the key "a\\n\\u001b\\u009b\\u202e"b" twice (line 3, column 3)',
  );
});

test("an error from an edit has no place in the input, and names none", () => {
  const doc = parseDocument("a: 1\n");
  const error = thrown(() => doc.patch([{ op: "remove", path: "/b" }]));
  assert.ok(error instanceof YAMLEditError);
  assert.equal(error.name, "YAMLEditError");
  assert.equal(error.line, undefined);
  assert.doesNotMatch(error.message, /\(line /);
});

test("an error has a code, and each class its own codes", () => {
  const error = thrown(() => parse("["));
  assert.equal(error.code, "syntax");
  assert.ok(!("category" in error));
  if (error instanceof YAMLSyntaxError) {
    const code: "syntax" = error.code;
    assert.equal(code, "syntax");
  }
  if (error instanceof YAMLEditError) {
    switch (error.code) {
      case "patch-path":
      case "patch-test":
      case "patch-invalid":
      case "refused-alias":
      case "refused-ambiguous":
        break;
      default: {
        const none: never = error.code;
        assert.fail(none);
      }
    }
  }
  // Never called: the type checker alone refuses it.
  // @ts-expect-error callers do not build the errors of the library.
  const build = () => new YAMLSyntaxError("limit", "x");
  assert.equal(typeof build, "function");
});

test("a document turns into its content in JSON, and prints by its name", () => {
  const doc: YAMLDocument = parseDocument("a: 1\ntags: [x]\n");
  assert.equal(JSON.stringify(doc), '{"a":1,"tags":["x"]}');
  assert.deepEqual(doc.toJSON(), doc.get([]));
  assert.equal(JSON.stringify({ doc }), '{"doc":{"a":1,"tags":["x"]}}');
  assert.match(inspect(doc), /^YAMLDocument /);
  assert.equal(stringify(parseDocument("[1]")), "- 1\n");
});

test("toJSON of a stream of several documents holds each of them", () => {
  const source = "a: 1\n---\n- 2\n";
  assert.deepEqual(parseDocument(source).toJSON(), parseAll(source));
  assert.equal(parseDocument("# nothing\n").toJSON(), undefined);
  assert.equal(JSON.stringify(parseDocument("")), undefined);
  assert.equal(JSON.stringify(parseDocument("---\n")), "null");
});

test("the declarations say what each call takes, returns and throws", () => {
  const read = (name: string) => readFileSync(join(import.meta.dirname, "../dist", name), "utf8");
  const commented = (text: string, declared: RegExp): string => {
    const at = text.search(declared);
    assert.ok(at >= 0, String(declared));
    return text.slice(text.lastIndexOf("/**", at), at);
  };
  const functions = ["parse", "parseAll", "stringify", "parseDocument"].map((name) =>
    commented(read("index.d.ts"), new RegExp(`function ${name}\\(`)),
  );
  const methods = ["has", "get", "set", "delete", "patch", "mergePatch"].map((name) =>
    commented(read("types.d.ts"), new RegExp(`^    ${name}\\(`, "m")),
  );
  for (const comment of [...functions, ...methods]) {
    for (const tag of ["@param", "@throws", "@example"]) assert.ok(comment.includes(tag), comment);
  }
  for (const comment of functions) assert.ok(comment.includes("@returns"), comment);
  assert.match(methods[1] ?? "", /returns a copy/);
});

test("the pages name the versions that the drop-in modules follow", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");
  assert.match(read("README.md"), /Drop-in modules for js-yaml 4 and yaml 2\..*\n.*\n?.*js-yaml 5/);
  assert.match(read("docs/migrate-js-yaml.md").slice(0, 200), /js-yaml 5\?/);
  assert.match(read("docs/migrate-yaml.md"), /^# Migrating from yaml 2$/m);
});

test("toJSON holds the documents of a stream to the budgets parseAll has", () => {
  // Each document adds 4 nodes by its alias, so two go past a cap of 6 together.
  const one = "a: &x [1, 2, 3]\nb: *x\n";
  const two = `${one}---\n${one}`;
  const separate = { preset: "default", maxAliasNodes: 6 } as const;
  const shared = { preset: "untrusted", maxAliasNodes: 6 } as const;
  assert.deepEqual(
    parseDocument(two, { limits: separate }).toJSON(),
    parseAll(two, { limits: separate }),
  );
  assert.equal(parseAll(one, { limits: shared }).length, 1);
  const doc = parseDocument(two, { limits: shared });
  const refused = thrown(() => parseAll(two, { limits: shared }));
  assert.equal(refused.code, "limit");
  assert.throws(() => doc.toJSON(), { code: "limit", message: refused.message });
  // Reading one document is a call of its own.
  assert.deepEqual(doc.get([], { document: 1 }), parse(one));
});

test("a message from an edit cuts each step short and escapes it", () => {
  const key = `a\u0007${"k".repeat(100)}`;
  const short = `a\\u0007${"k".repeat(38)}...`;
  const source = `${JSON.stringify(key)}: {b: &x 1}\nc: *x\n`;
  const pointer = `/${key}/missing/z`;
  const edits: [(doc: YAMLDocument) => unknown, string][] = [
    [
      (doc) => doc.set([key, "b", "z"], 1),
      `cannot set ["${short}","b","z"]: ["${short}","b"] is a number, not a mapping; set ["${short}","b"] to a mapping first`,
    ],
    [(doc) => doc.patch([{ op: "remove", path: pointer }]), 'operation 0: no key "missing"'],
    [
      (doc) => doc.patch([{ op: "remove", path: `/${key}/${key}` }]),
      `operation 0: no key "${short}"`,
    ],
    [
      (doc) => doc.patch([{ op: "remove", path: key }]),
      `operation 0: the pointer "${short}" does not start with "/"`,
    ],
  ];
  for (const [edit, expected] of edits) {
    const doc = parseDocument(source);
    assert.equal(thrown(() => edit(doc)).message, expected);
  }
  const anchored = parseDocument(`a: &${"n".repeat(100)} 1\nb: *${"n".repeat(100)}\n`);
  assert.match(
    thrown(() => anchored.delete(["a"])).message,
    /the anchor &n{40}\.\.\. is used by an alias$/,
  );
});
