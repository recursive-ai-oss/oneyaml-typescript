// A new entry copies its neighbours' quoting where that was a choice, not where
// the neighbour could not be written plain.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDocument, type YAMLDocument } from "oneyaml";

type Case = [source: string, edit: (doc: YAMLDocument) => void, expected: string];

function check(cases: Case[], options: { quoteYaml11?: boolean } = {}): void {
  for (const [source, edit, expected] of cases) {
    const doc = parseDocument(source, options);
    edit(doc);
    assert.equal(doc.toString(), expected, JSON.stringify(source));
  }
}

const append =
  (...values: string[]) =>
  (doc: YAMLDocument): void => {
    for (const value of values) doc.patch([{ op: "add", path: "/-", value }]);
  };
const city = (doc: YAMLDocument): void => doc.set(["city"], "Oslo");

test("quotes that a sibling needs are not copied", () => {
  check([
    [
      "country: se\n",
      (doc) => {
        doc.set(["country"], "no");
        city(doc);
      },
      "country: 'no'\ncity: Oslo\n",
    ],
    ["- a\n", append("no", "c", "d"), "- a\n- 'no'\n- c\n- d\n"],
    [
      "a: 1\n",
      (doc) => {
        doc.set(["no"], 2);
        city(doc);
      },
      "a: 1\n'no': 2\ncity: Oslo\n",
    ],
    ["name: \"Kari\"\ncountry: 'no'\n", city, 'name: "Kari"\ncountry: \'no\'\ncity: "Oslo"\n'],
    ['- "3.8"\n', append("x"), '- "3.8"\n- x\n'],
    ["['no']\n", append("x"), "['no', x]\n"],
    ["{'on': 'a b'}\n", city, "{'on': 'a b', city: 'Oslo'}\n"],
    ["{a: 'x, y'}\n", city, "{a: 'x, y', city: Oslo}\n"],
    // A comma needs no quotes outside `[]` and `{}`.
    ["a: 'x, y'\n", city, "a: 'x, y'\ncity: 'Oslo'\n"],
    [
      "- 'no'\n- z\n",
      (doc) => doc.patch([{ op: "add", path: "/0", value: "c" }]),
      "- c\n- 'no'\n- z\n",
    ],
  ]);
});

test("quotes that were a choice are copied, and so are they for a string that needs them", () => {
  check([
    ["name: 'Kari'\n", city, "name: 'Kari'\ncity: 'Oslo'\n"],
    ['- "3.8"\n', append("3.9"), '- "3.8"\n- "3.9"\n'],
    ["- 'no'\n", append("yes"), "- 'no'\n- 'yes'\n"],
    ['"no": 1\n', (doc) => doc.set(["on"], 2), '"no": 1\n"on": 2\n'],
  ]);
  // Without the YAML 1.1 test, `no` needs no quotes, so its quotes are a choice.
  check([["country: 'no'\n", city, "country: 'no'\ncity: 'Oslo'\n"]], { quoteYaml11: false });
});

test("16 siblings are asked, the skipped ones among them", () => {
  // A chosen style behind quotes that were needed: the 16th sibling is the last.
  const source = `- 'Kari'\n${"- 'no'\n".repeat(15)}`;
  const further = `${source}- 'no'\n`;
  check([
    [source, append("x"), `${source}- 'x'\n`],
    [further, append("x"), `${further}- x\n`],
  ]);
  // The same for a string that needs quotes, past siblings that are no scalars.
  const near = `- "a"\n${"- []\n".repeat(15)}`;
  const far = `${near}- []\n`;
  check([
    [near, append("no"), `${near}- "no"\n`],
    [far, append("no"), `${far}- 'no'\n`],
  ]);
});

test("only an untagged string shows how to quote", () => {
  const add = (doc: YAMLDocument): void => doc.set(["c"], "Oslo");
  const beside = (value: string): Case => [
    `n: 'Kari'\nk: ${value}\n`,
    add,
    `n: 'Kari'\nk: ${value}\nc: 'Oslo'\n`,
  ];
  // Numbers, booleans, nulls, tags, block scalars, collections and empty values.
  const passed = [
    ...["5", "1.5", "true", "null", "~", "", '!t "q"', '!!str "q"', "!t q", '! "q"'],
    ...["|\n  x", ">\n  x", "[]", "{}", "\n  - x"],
  ];
  check(passed.map(beside));
  check([
    ["m: &m 1\nn: 'Kari'\nk: *m\n", add, "m: &m 1\nn: 'Kari'\nk: *m\nc: 'Oslo'\n"],
    // An anchor is no tag, and `yes` is a string as `parse` reads it.
    ["n: 'Kari'\nk: &a \"q\"\n", add, 'n: \'Kari\'\nk: &a "q"\nc: "Oslo"\n'],
    ["n: 'Kari'\nk: yes\n", add, "n: 'Kari'\nk: yes\nc: Oslo\n"],
    ['n: 1\nk: !t "q"\n', add, 'n: 1\nk: !t "q"\nc: Oslo\n'],
    ["'a b': 1\n5: 2\n", (doc) => doc.set(["c"], 3), "'a b': 1\n5: 2\n'c': 3\n"],
    ['n: "Kari"\nk: 5\n', (doc) => doc.set(["c"], "no"), 'n: "Kari"\nk: 5\nc: "no"\n'],
  ]);
});
