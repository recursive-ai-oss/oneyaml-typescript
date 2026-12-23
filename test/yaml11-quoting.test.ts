// An edit quotes a string that a YAML 1.1 reader would take for something else,
// unless it replaces a plain string that is already such text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseDocument, Tagged, type YAMLDocument } from "oneyaml";

type Edit = (doc: YAMLDocument) => void;
type Case = [source: string, edit: Edit, expected: string];

function check(cases: Case[], options: { quoteYaml11?: boolean } = {}): void {
  for (const [source, edit, expected] of cases) {
    const doc = parseDocument(source, options);
    edit(doc);
    assert.equal(doc.toString(), expected, JSON.stringify(source));
  }
}

const set =
  (path: (string | number)[], value: unknown): Edit =>
  (doc) =>
    doc.set(path, value);
const op =
  (name: "copy" | "move", from: string, path: string): Edit =>
  (doc) =>
    doc.patch([{ op: name, from, path }]);
const add =
  (path: string, value: unknown): Edit =>
  (doc) =>
    doc.patch([{ op: "add", path, value }]);

const cases: Case[] = [
  ["country: se\n", set(["country"], "no"), "country: 'no'\n"],
  ["on_call: yes\n", set(["on_call"], "no"), "on_call: no\n"],
  ["a: &x yes\nb: *x\n", set(["a"], "no"), "a: &x no\nb: *x\n"],
  ['a: "yes"\n', set(["a"], "no"), 'a: "no"\n'],
  ["a: :x\n", set(["a"], "::1"), "a: ::1\n"],
  ["a: x\n", set(["a"], "::1"), "a: '::1'\n"],
  ["a: 5\n", set(["a"], "12:30"), "a: '12:30'\n"],
  ["a: true\n", set(["a"], "no"), "a: 'no'\n"],
  ["a: !t yes\n", set(["a"], "no"), "a: !t 'no'\n"],
  ["a: !!str yes\n", set(["a"], "no"), "a: !!str 'no'\n"],
  ["b: &x yes\na: *x\n", set(["a"], "no"), "b: &x yes\na: 'no'\n"],
  ["a: |-\n  yes\n", set(["a"], "no"), "a: |-\n  no\n"],
  ["a: [yes]\n", set(["a"], ["no"]), "a: ['no']\n"],
  ["a: yes\n", set(["a"], ["no"]), "a:\n  - 'no'\n"],
  ["a: yes\n", set(["a"], new Tagged("!t", "no")), "a: !t no\n"],
  ["a: 1\n", set(["no"], 2), "a: 1\n'no': 2\n"],
  ["a: yes\n", (doc) => doc.mergePatch({ a: "on", off: "y" }), "a: on\n'off': 'y'\n"],
  ["a: no\n", op("copy", "/a", "/b"), "a: no\nb: no\n"],
  ["a: no\n", op("move", "/a", "/b"), "b: no\n"],
  ["a: no\n", op("move", "/a", "/on"), "'on': no\n"],
  ["a: [no, 'yes']\n", op("copy", "/a", "/b"), "a: [no, 'yes']\nb:\n  - no\n  - 'yes'\n"],
  ["a:\n  - !t no\n", op("copy", "/a", "/b"), "a:\n  - !t no\nb:\n  - !t no\n"],
  ["a: 'no'\n", op("copy", "/a", "/b"), "a: 'no'\nb: 'no'\n"],
  ["%YAML 1.1\n---\na: x\n", set(["a"], "no"), "%YAML 1.1\n---\na: 'no'\n"],
  ["", set(["on"], "1_000"), "'on': '1_000'\n"],
  ["- a\n", add("/-", "2024-05-01"), "- a\n- '2024-05-01'\n"],
  ["a: 1\n", set(["window"], "12:30"), "a: 1\nwindow: '12:30'\n"],
  ["a: 1\n", set(["yes", "off"], 1), "a: 1\n'yes':\n  'off': 1\n"],
  ["- a\n", set([1], "y"), "- a\n- 'y'\n"],
  ["[a]\n", set([1], "on"), "[a, 'on']\n"],
  ["{a: b}\n", set(["no"], "off"), "{a: b, 'no': 'off'}\n"],
  ["a: 1\n", add("/b", ["2024-05-01", "plain"]), "a: 1\nb:\n  - '2024-05-01'\n  - plain\n"],
  ["a: x\n", (doc) => doc.mergePatch({ a: "no", b: "1_000" }), "a: 'no'\nb: '1_000'\n"],
  ["a: x\n", set(["a"], true), "a: true\n"],
];

test("an edit quotes what YAML 1.1 readers misread", () => {
  check(cases);
  check(cases, { quoteYaml11: true });
});

test("the old value is the one there now, noted or in the text", () => {
  for (const look of [false, true]) {
    const doc = parseDocument("a: yes\nb: x\n");
    for (const value of ["se", "no"]) {
      doc.set(["a"], value);
      if (look) doc.toString();
    }
    assert.equal(doc.toString(), "a: 'no'\nb: x\n");
    for (const value of ["yes", "se"]) doc.set(["a"], value);
    assert.equal(doc.toString(), "a: 'se'\nb: x\n");
    for (const value of ["on", "off"]) doc.set(["b"], value);
    assert.equal(doc.toString(), "a: 'se'\nb: 'off'\n");
  }
  // A plain string that replaces misread text may be replaced plain in turn.
  const doc = parseDocument("a: yes\n");
  doc.set(["a"], "no");
  doc.set(["a"], "on");
  assert.equal(doc.toString(), "a: on\n");
  const patched = parseDocument("a: yes\n");
  patched.patch([
    { op: "replace", path: "/a", value: "se" },
    { op: "replace", path: "/a", value: "no" },
  ]);
  assert.equal(patched.toString(), "a: 'no'\n");
});

test("`quoteYaml11: false` judges by YAML 1.2 alone", () => {
  check(
    [
      ["country: se\n", set(["country"], "no"), "country: no\n"],
      ["a: 1\n", set(["on"], "12:30"), "a: 1\non: 12:30\n"],
      ["a: 'no'\nc: 1\n", op("copy", "/a", "/c"), "a: 'no'\nc: no\n"],
      ["a: x\n", add("/b", "no"), "a: x\nb: no\n"],
      ["%YAML 1.1\n---\na: x\n", set(["a"], "no"), "%YAML 1.1\n---\na: no\n"],
    ],
    { quoteYaml11: false },
  );
  assert.throws(() => parseDocument("", { quoteYaml11: 1 as never }), TypeError);
  assert.throws(() => parse("", { quoteYaml11: true } as never), TypeError);
});

test("a tag keeps the escapes it was read with", () => {
  for (const tag of ["!a%b2", "!a%25b"]) {
    const doc = parseDocument(`k: ${tag} x\nz: 1\n`);
    doc.patch([{ op: "move", from: "/k", path: "/m" }]);
    assert.equal(doc.toString(), `z: 1\nm: ${tag} x\n`);
  }
});

test("a new block scalar never takes in a line of spaces that follows", () => {
  const replace =
    (path: string, value: string): Edit =>
    (doc) =>
      doc.patch([{ op: "replace", path, value }]);
  check([
    ["a:\n  k: 1\n      \nb: 1\n", replace("/a", "p\nq"), 'a: "p\\nq"\n      \nb: 1\n'],
    ["m:\n  a: 1\n      \nb: 1\n", add("/m/c", "p\nq"), 'm:\n  a: 1\n  c: "p\\nq"\n      \nb: 1\n'],
    ["- - 1\n      \n- 2\n", replace("/0", "p\nq"), '- "p\\nq"\n      \n- 2\n'],
    ["k: 1\n      \n", add("/c", "p\nq"), 'k: 1\nc: "p\\nq"\n      \n'],
    // A line of spaces no deeper than the content is an empty line.
    ["a:\n  k: 1\n  \nb: 1\n", replace("/a", "p\nq"), "a: |-\n  p\n  q\n  \nb: 1\n"],
  ]);
});
