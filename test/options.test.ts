// An option the call does not take is an error, not something left unread.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseAll, parseDocument, stringify } from "oneyaml";

type Call = (options: unknown) => unknown;

const calls: [string, Call, string[]][] = [
  ["parse", (options) => parse("a: 1", options as object), ["indent", "limit"]],
  ["parseAll", (options) => parseAll("a: 1", options as object), ["document", "Maps"]],
  ["parseDocument", (options) => parseDocument("a: 1", options as object), ["maps", "merge"]],
  ["stringify", (options) => stringify({ a: 1 }, options as object), ["maps", "sortkeys"]],
];

for (const [name, call, unknown] of calls) {
  test(`${name} refuses an option it does not take`, () => {
    for (const option of unknown) {
      assert.throws(() => call({ [option]: true }), {
        name: "TypeError",
        message: `unknown option of ${name}: ${option}`,
      });
      call({ [option]: undefined });
    }
    for (const options of [null, 1, "untrusted", true, [], () => {}]) {
      assert.throws(() => call(options), {
        name: "TypeError",
        message: `the options of ${name} must be an object`,
      });
    }
    call(undefined);
    call({});
    call(Object.create(null));
  });
}

test("a document's methods refuse a misspelt target and do nothing", () => {
  const source = "a: 1\n---\na: 2\n";
  const doc = parseDocument(source);
  const uses: [string, (target: never) => unknown][] = [
    ["has", (target) => doc.has(["a"], target)],
    ["get", (target) => doc.get(["a"], target)],
    ["set", (target) => doc.set(["a"], 3, target)],
    ["delete", (target) => doc.delete(["a"], target)],
    ["patch", (target) => doc.patch([{ op: "remove", path: "/a" }], target)],
    ["mergePatch", (target) => doc.mergePatch({ a: 3 }, target)],
  ];
  for (const [name, use] of uses) {
    assert.throws(() => use({ documnet: 1 } as never), {
      name: "TypeError",
      message: `unknown option of ${name}: documnet`,
    });
    for (const target of [null, 1]) {
      assert.throws(() => use(target as never), {
        name: "TypeError",
        message: `the options of ${name} must be an object`,
      });
    }
    assert.equal(doc.toString(), source);
  }
  doc.set(["a"], 3, { document: undefined } as never);
  assert.equal(doc.toString(), "a: 3\n---\na: 2\n");
});
