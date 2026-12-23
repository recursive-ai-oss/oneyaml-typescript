// The alias budgets of a stream: one for each document by default, and one for
// all of them under `untrusted`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Limits, parse, parseAll, parseDocument, YAMLLimitError } from "oneyaml";
import { loadAll, YAMLException } from "oneyaml/compat/js-yaml";

/** Six aliases of eleven nodes each: 66 nodes, and 6 times 30 bytes of text. */
const one = `a: &a [${"xxx,".repeat(10)}]\nb: [*a,*a,*a,*a,*a,*a]\n`;
const three = [one, one, one].join("---\n");
const inputs = (text: string): (string | Uint8Array)[] => [text, new TextEncoder().encode(text)];

const cases: [string, Limits, number][] = [
  ["maxAliasNodes", { maxAliasNodes: 100 }, 66],
  ["maxAliasBytes", { maxAliasBytes: 250 }, 180],
];

for (const [name, cap] of cases) {
  const untrusted: Limits = { preset: "untrusted", ...cap };
  // The second document is the first that does not fit; its `*a` in line 5.
  const message = new RegExp(`${name} allows for all documents of the stream together; a higher`);

  test(`${name} covers the whole stream under untrusted`, () => {
    for (const input of inputs(three)) {
      assert.throws(
        () => parseAll(input, { limits: untrusted }),
        (error: YAMLLimitError) =>
          error instanceof YAMLLimitError && message.test(error.message) && error.line === 5,
      );
    }
    assert.throws(
      () => loadAll(three, { limits: untrusted }),
      (error: YAMLException) =>
        error instanceof YAMLException && message.test(error.message) && error.mark?.line === 4,
    );
  });

  test(`${name} covers each document by itself otherwise, and one as before`, () => {
    for (const input of inputs(three)) {
      assert.equal(parseAll(input, { limits: cap }).length, 3);
      assert.equal(parseAll(input, { limits: { preset: "default", ...cap } }).length, 3);
      assert.equal(parseAll(input, { limits: "none" }).length, 3);
    }
    assert.equal(loadAll(three, { limits: cap }).length, 3);
    for (const input of inputs(one)) assert.equal(parseAll(input, { limits: untrusted }).length, 1);
    assert.equal(loadAll(one, { limits: untrusted }).length, 1);
    // One document that does not fit says nothing about a stream it shares with.
    assert.throws(
      () => parse(one, { limits: { ...cap, [name]: 50 } }),
      (error: Error) => error.message.includes(`${name} allows; a higher value raises it (line `),
    );
  });
}

test("merge keys share the budget of the stream", () => {
  const merged = "a: &a {p: 1, q: 2, r: 3, s: 4}\nb: {<<: *a}\n";
  const text = [merged, merged, merged].join("---\n");
  const limits: Limits = { preset: "untrusted", maxAliasNodes: 30 };
  // Each document adds 9 nodes by its alias and 4 by its merge.
  assert.equal(parseAll([merged, merged].join("---\n"), { merge: true, limits }).length, 2);
  assert.throws(() => parseAll(text, { merge: true, limits }), /maxAliasNodes .*stream/);
  assert.equal(parseAll(text, { merge: true, limits: { maxAliasNodes: 30 } }).length, 3);
});

test("a budget that grows with the input grows with the stream read so far", () => {
  // Over the floor of 100,000 nodes, aliases may add twice what is written.
  const written = `- [${"x,".repeat(80_000)}]\n- &a [${"x,".repeat(1000)}]\n`;
  const used = `b: &b [${"x,".repeat(1000)}]\nc: [${"*b,".repeat(150)}]\n`;
  const limits = "untrusted";
  assert.throws(() => parseAll(used, { limits }), YAMLLimitError);
  assert.equal(parseAll(`${written}---\n${used}`, { limits }).length, 2);
  assert.throws(() => parseAll(`${used}---\n${written}`, { limits }), YAMLLimitError);
});

test("each get of a document has the budgets to itself", () => {
  const doc = parseDocument(three, { limits: { preset: "untrusted", maxAliasNodes: 100 } });
  for (const document of [0, 1, 2]) assert.ok(doc.get(["b"], { document }));
});
