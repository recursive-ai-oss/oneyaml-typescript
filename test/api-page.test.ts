// The API page: every public name of the main module has an entry on it, and its
// limits have the figures of the guide, which are checked against the code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as oneyaml from "oneyaml";

const root = join(import.meta.dirname, "..");
const read = (path: string): string =>
  readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const all = (text: string, pattern: RegExp): string[] =>
  Array.from(text.matchAll(pattern), ([, name = ""]) => name);

const page = read("docs/api.md");
const types = read("src/types.ts");
const errors = read("src/errors.ts");

/** The names with an entry: a heading, or the first cell of a table's row. */
const entriesOf = (text: string): string[] => all(text, /^(?:#+|\|) `(\w[\w-]*)`(?: |$)/gm);

/** The part of the page under the heading of `name`, down to the next like it. */
function sectionOf(name: string): string {
  const [, after] = page.split(`\n### \`${name}\`\n`);
  assert.ok(after !== undefined, `docs/api.md has no heading for ${name}`);
  return after.split(/^#{2,3} /m)[0] ?? "";
}

test("every export has an entry on the API page", () => {
  const listed = all(read("src/index.ts"), /^ {2}type (\w+),$/gm);
  const declared = all(types, /^export (?:interface|type) (\w+)/gm);
  assert.ok(listed.length > 0 && declared.length > 0);
  const entries = entriesOf(page);
  for (const name of [...Object.keys(oneyaml), ...listed, ...declared]) {
    assert.ok(entries.includes(name), `docs/api.md has no entry for ${name}`);
  }
});

test("every option, member and error code is under its type on the API page", () => {
  const interfaces = types.matchAll(/^export interface (\w+).*?\{\n(.*?)^\}/gms);
  const names = Array.from(interfaces, ([, name = "", body = ""]) => {
    return [name, all(body, /^ {2}(?:readonly )?(\w+)\??[:(]/gm)] as const;
  });
  const codes = /^export type YAMLErrorCode =\n(.*?);/ms.exec(errors)?.[1] ?? "";
  names.push(["YAMLErrorCode", all(codes, /"([\w-]+)"/g)]);
  for (const [type, members] of names) {
    assert.ok(members.length > 0, type);
    const entries = entriesOf(sectionOf(type));
    for (const name of members) {
      assert.ok(entries.includes(name), `docs/api.md has no entry for ${name} of ${type}`);
    }
  }
});

test("the limits on the API page have the figures of the guide", () => {
  const figures = (text: string): string[][] =>
    text
      .split("\n")
      .filter((line) => line.startsWith("| `max"))
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .map((cells) => [cells[1] ?? "", ...cells.slice(3, 5)]);
  const expected = figures(read("docs/limits.md"));
  assert.ok(expected.length > 0);
  assert.deepEqual(figures(sectionOf("Limits")), expected);
});
