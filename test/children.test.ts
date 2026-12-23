// The list of a collection's children against a plain array that does the same.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Children } from "../src/core/children.ts";
import type { Node } from "../src/core/tree.ts";

/** A parsed child by its number, or an added node. */
type Entry = number | Node;

test("children are found where an array would have them", () => {
  let seed = 1;
  const below = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  for (const parsed of [0, 1, 5, 2000]) {
    const children = new Children(Int32Array.from({ length: parsed }, (_, i) => i));
    const model: Entry[] = Array.from({ length: parsed }, (_, i) => i);
    const gone: Entry[] = [];
    for (let round = 0; round < 6000; round++) {
      // Long stretches of the same kind of change, at places near each other
      // or far apart.
      const phase = Math.floor(round / 1000) % 3;
      const way = below(10);
      const i = below(3) === 0 ? Math.min(round % 7, model.length) : below(model.length + 1);
      if (way < (phase === 0 ? 7 : 2) || model.length === 0) {
        const node = { rec: round } as Node;
        children.insert(i, node, `${round}`);
        model.splice(i, 0, node);
      } else if (way < 8 && i < model.length) {
        children.remove(i);
        gone.push(...model.splice(i, 1));
      } else if (i < model.length) {
        const piece = children.single(i);
        const node = { rec: -round } as Node;
        const held = model[i] as Entry;
        // An added child that is replaced is found as the new one.
        if (typeof held !== "number") {
          assert.equal(piece.kid, held);
          children.replace(piece, node);
          gone.push(held);
          model[i] = node;
        }
      }
      assert.equal(children.length, model.length);
      if (model.length === 0) continue;
      const at = below(model.length);
      const entry = model[at] as Entry;
      const piece = children.find(at);
      if (typeof entry === "number") {
        assert.equal(piece.orig + children.offset, entry);
        assert.equal(children.indexOfParsed(entry), at);
      } else {
        assert.equal(piece.kid, entry);
        assert.equal(children.indexOfAdded(entry), at);
      }
      const lost = gone[below(gone.length || 1)];
      if (typeof lost === "number") assert.equal(children.indexOfParsed(lost), -1);
      else if (lost !== undefined) assert.equal(children.indexOfAdded(lost), -1);
    }
  }
});
