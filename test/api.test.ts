// Behaviour of the public layer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parse, parseAll, parseDocument, YAMLEditError, YAMLError, YAMLLimitError } from "oneyaml";
import { resolveLimits } from "./support.ts";

test("input that is neither text nor bytes is refused", () => {
  const others = [new Uint16Array(1), new DataView(new ArrayBuffer(1)), new ArrayBuffer(1)];
  const pretender = { [Symbol.toStringTag]: "Uint8Array" };
  for (const input of [undefined, null, 1, {}, pretender, ...others]) {
    assert.throws(() => parse(input as string), TypeError);
    assert.throws(() => parseAll(input as string), TypeError);
    assert.throws(() => parseDocument(input as string), TypeError);
  }
});

test("bytes made in another realm are accepted", () => {
  const bytes = runInNewContext("new Uint8Array([97])") as Uint8Array;
  assert.ok(!(bytes instanceof Uint8Array));
  for (const read of [parse, parseAll, parseDocument]) {
    read(bytes);
  }
});

test("the error builder is not part of the API", async () => {
  assert.ok(!("yamlError" in (await import("oneyaml"))));
});

test("errors carry a category and a position", () => {
  assert.throws(
    () => parse("a:\n  b: [c]", { limits: { maxDepth: 2 } }),
    (error) => {
      assert.ok(error instanceof YAMLLimitError);
      assert.ok(error instanceof YAMLError);
      assert.ok(error instanceof Error);
      assert.deepEqual(
        [error.name, error.code, error.line, error.column, error.offset],
        ["YAMLLimitError", "limit", 2, 6, 8],
      );
      return true;
    },
  );
  const doc = parseDocument("a: &x {}\nb: *x\n");
  assert.throws(
    () => doc.set(["b", "c"], 1),
    (error) => {
      assert.ok(error instanceof YAMLEditError);
      assert.equal(error.code, "refused-alias");
      assert.equal(error.line, undefined);
      return true;
    },
  );
});

test("limits start from a preset and take overrides", () => {
  assert.equal(resolveLimits().maxDepth, 1024);
  assert.equal(resolveLimits("untrusted").maxDepth, 128);
  assert.equal(resolveLimits("none").maxInputBytes, Infinity);
  const mixed = resolveLimits({ preset: "untrusted", maxDepth: 5, maxAliasNodes: 9 });
  assert.equal(mixed.maxDepth, 5);
  assert.equal(mixed.maxDocuments, 1000);
  assert.deepEqual(mixed.aliasNodes, { factor: 0, floor: 9 });
  assert.deepEqual(mixed.aliasBytes, resolveLimits("untrusted").aliasBytes);
});

test("a misspelt or impossible limit is refused, not ignored", () => {
  const bad: unknown[] = [
    "strict",
    "toString",
    null,
    { maxDepht: 5 },
    { maxDepth: -1 },
    { maxDepth: 1.5 },
    { maxDepth: Number.NaN },
    { maxDepth: "5" },
    { preset: "__proto__" },
  ];
  for (const limits of bad) {
    assert.throws(() => parse("a: 1", { limits: limits as never }), TypeError, String(limits));
  }
});
