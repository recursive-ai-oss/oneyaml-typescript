// Long runs of edits on one open document. A document keeps what it has learnt
// from one edit to the next, so each edit has to come out as it does on a
// document opened from the same text just before it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Path, parseDocument, type YAMLDocument, YAMLError } from "oneyaml";
import { Editor } from "../src/core/edit.ts";
import { parseSyntax } from "../src/core/parser.ts";
import { set } from "../src/core/patch.ts";
import { toItem } from "../src/core/prepare.ts";
import { reparse } from "../src/core/reparse.ts";
import { entriesOf } from "../src/core/tree.ts";
import { resolveLimits } from "../src/limits.ts";

const source = [
  "# head\nservices:\n",
  ...Array.from(
    // More than the few that are read again each time.
    { length: 40 },
    (_, i) =>
      `  s${i}: # ${i}\n    replicas: 3\n    ports: [80, 443]\n    env:\n      - name: A\n        value: "x"\n    note: |\n      text\n\n`,
  ),
  "defaults: &d\n  a: 1\nuses: *d\nlist:\n- one\n- two:\n    three: 3\n  four: >-\n    folded\n",
  "---\nsecond: {a: [1, {b: 2}], c: d}\nlast: 1\n",
].join("");

function values(doc: YAMLDocument): unknown[] {
  return Array.from({ length: doc.documentCount }, (_, document) => doc.get([], { document }));
}

/** The paths of everything in `value`. */
function paths(value: unknown, at: (string | number)[] = []): (string | number)[][] {
  if (value === null || typeof value !== "object") return [at];
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((item, i) => [i, item])
    : Object.entries(value);
  return [at, ...entries.flatMap(([key, item]) => paths(item, [...at, key]))];
}

/** What an edit came to: the text, or why it was refused. */
function outcome(doc: YAMLDocument, edit: (doc: YAMLDocument) => void): string {
  try {
    edit(doc);
  } catch (error) {
    if (!(error instanceof YAMLError)) throw error;
    return `${error.code}: ${error.message}`;
  }
  return doc.toString();
}

test("a run of edits gives what each edit gives on a freshly opened document", () => {
  let seed = 1;
  const below = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const replacements = [1, 12345, "x", "a longer string", "two\nlines", true, null, [], {}];
  const value = (): unknown =>
    below(8) === 0 ? { k: [1, { l: "m" }] } : replacements[below(replacements.length)];
  let changed = 0;
  for (let run = 0; run < 6; run++) {
    const doc = parseDocument(source);
    for (let round = 0; round < 250; round++) {
      const before = doc.toString();
      const document = below(5) === 0 ? 1 : 0;
      const all = paths(doc.get([], { document }));
      const path = all[below(all.length)] as Path;
      const way = below(12);
      let edit: (doc: YAMLDocument) => void;
      if (way < 7) {
        const to = value();
        edit = (of) => of.set(path, to, { document });
      } else if (way === 7) {
        const added = [...path, `n${below(4)}`];
        const to = value();
        edit = (of) => of.set(added, to, { document });
      } else if (way === 8 && path.length > 1) {
        edit = (of) => of.delete(path, { document });
      } else {
        const pointer = `/${path.join("/")}`;
        const other = `/${(all[below(all.length)] as Path).join("/")}`;
        const to = value();
        edit = (of) =>
          of.patch(
            [
              { op: "replace", path: pointer, value: to },
              way === 9
                ? { op: "copy", from: other, path: pointer }
                : way === 10
                  ? { op: "add", path: other, value: 2 }
                  : { op: "test", path: pointer, value: to },
            ],
            { document },
          );
      }
      const fresh = parseDocument(before);
      const expected = outcome(fresh, edit);
      const got = outcome(doc, edit);
      const context = `run ${run}, edit ${round}: ${JSON.stringify([before, path, way])}`;
      assert.equal(got, expected, context);
      const after = doc.toString();
      if (after !== before) changed++;
      // A refused edit changes nothing.
      else assert.deepStrictEqual(values(doc), values(fresh), context);
      const reread = parseDocument(after);
      assert.deepStrictEqual(values(doc), values(reread), context);
      const probe = all[below(all.length)] as Path;
      assert.equal(doc.has(probe, { document }), reread.has(probe, { document }), context);
      assert.deepStrictEqual(doc.get(probe, { document }), reread.get(probe, { document }));
    }
  }
  assert.ok(changed > 500, `only ${changed} edits changed the text`);
});

test("replacing a value looks only at the way to it, and keeps what is known", () => {
  const limits = resolveLimits();
  const count = 2000;
  const many = Array.from({ length: count }, (_, i) => `  s${i}:\n    a: 1\n    b: 2\n`);
  let syn = parseSyntax(`services:\n${many.join("")}`, limits);
  const services = entriesOf(syn, 1)[1] as number;
  let known: ReturnType<typeof entriesOf> | undefined;
  for (const [at, to] of [
    [1000, 5],
    [7, 12345],
    [1999, 3],
  ] as const) {
    const editor = new Editor(syn, limits);
    const path = ["services", `s${at}`, "a"];
    set(editor, 0, path, 0, toItem(to, limits, limits.maxDepth));
    // Of the large mapping, the tree holds the one entry on the way.
    const large = editor.stream.children?.find(0).kid?.children?.find(1).kid;
    const pieces = large?.children?.blocks.flatMap((block) => block.pieces) ?? [];
    // The entries before the one on the way, that one, and those after it.
    assert.ok(pieces.length <= 3, `${pieces.length} pieces`);
    const held = pieces.filter((piece) => piece.kid !== undefined);
    assert.equal(held.length, 1);
    assert.equal(held[0]?.kid?.children?.blocks.length, 1);
    const found = reparse(syn, editor.text(), limits);
    assert.ok(found !== undefined);
    syn = found.apply(true);
    // The entries of the large mapping are not walked again.
    const entries = entriesOf(syn, services);
    assert.equal(entries.length, count * 2);
    if (known !== undefined) assert.equal(entries, known);
    known = entries;
  }
});
