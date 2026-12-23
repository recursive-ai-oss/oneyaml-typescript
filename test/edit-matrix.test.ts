// Every edit at every position of small documents, built from each collection
// style around each kind of item in each quoting. What an edit leaves has to read
// as a fresh parse of it does, and as the value the edit asked for. A refusal of
// ours changes nothing; any other error is a fault. Every document also runs
// without its final line break, where an edit that is made with one has to be
// made too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, parseDocument, Tagged, type YAMLDocument, YAMLError } from "oneyaml";

/** Items that can stand in any collection. */
const inline = [
  "a",
  "'b'",
  '"c"',
  '"d e"',
  "''",
  "1",
  "1.5",
  "null",
  "&n x",
  '!t "x"',
  "[]",
  "[x]",
  '["x"]',
  "['x', y]",
  "{}",
  "{k: v}",
  '{k: "v"}',
  "{? }",
  "[? ]",
  "[k: v]",
  '["k": "v"]',
];

/** Items of block collections only, written after the `-` or the `:`. */
const block = [
  "|\n    text",
  ">-\n    text",
  "|+\n    text",
  ">\n    text",
  "|2\n    text",
  '\n    - x\n    - "y"',
  '\n    k: v\n    l: "w"',
  "",
];

function entry(lead: string, item: string): string {
  if (item === "") return `${lead}\n`;
  return item.startsWith("\n") ? `${lead}${item}\n` : `${lead} ${item}\n`;
}

const styles: [items: string[], write: (items: string[]) => string][] = [
  [[...inline, ...block], (items) => items.map((item) => entry("-", item)).join("")],
  [[...inline, ...block], (items) => items.map((item, i) => entry(`k${i}:`, item)).join("")],
  [[...inline, "k: v", '"k": "v"'], (items) => `[${items.join(", ")}]\n`],
  [inline, (items) => `{${items.map((item, i) => `k${i}: ${item}`).join(", ")}}\n`],
];

/** Each item alone, last and first, and once more below a key. */
function documents(): string[] {
  const out: string[] = [];
  for (const [items, write] of styles) {
    for (const item of items) {
      out.push(write([item]), write([item, '"z"']), write(["a", item]));
      const below = write(['"a b"', item]).replace(/^(?=.)/gm, "  ");
      out.push(`r:\n${below}s: 1\n`);
    }
  }
  return out;
}

type Step = string | number;
type Node = unknown;

const isList = Array.isArray;
const isMap = (value: Node): value is Record<string, Node> =>
  typeof value === "object" && value !== null && !isList(value) && !(value instanceof Tagged);

function copy(value: Node): Node {
  if (isList(value)) return value.map(copy);
  if (!isMap(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
}

/** Every node, by the path to it. A key that is null has no path of its own text. */
function paths(value: Node, path: Step[] = []): Step[][] {
  const inner = isList(value)
    ? value.map((item, i): [Step, Node] => [i, item])
    : isMap(value) && !Object.hasOwn(value, "null")
      ? Object.entries(value)
      : [];
  return [path, ...inner.flatMap(([step, item]) => paths(item, [...path, step]))];
}

const at = (value: Node, path: Step[]): Node =>
  path.reduce((node, step) => (node as Record<Step, Node>)[step], value);

const pointer = (path: Step[]): string => path.map((step) => `/${step}`).join("");

/** `model` with what is at `path` changed, or removed where `change` says `undefined`. */
function changed(model: Node, path: Step[], change: (old: Node) => Node, insert = false): Node {
  const last = path.at(-1);
  if (last === undefined) return change(model);
  const out = copy(model);
  const holder = at(out, path.slice(0, -1)) as Record<Step, Node>;
  const next = change(holder[last]);
  if (isList(holder)) {
    const gone = insert ? 0 : 1;
    if (next === undefined) holder.splice(last as number, 1);
    else holder.splice(last as number, gone, next);
  } else if (next === undefined) delete holder[last];
  else holder[last] = next;
  return out;
}

function merged(target: Node, patch: Node): Node {
  if (!isMap(patch)) return patch;
  const out: Record<string, Node> = isMap(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = merged(out[key], value);
  }
  return out;
}

const values: Node[] = [
  "n",
  "two words",
  "p\nq",
  "p\nq\n",
  "r\n\n",
  "no",
  5,
  null,
  ["q"],
  { z: 1 },
  [],
  {},
];

interface Edit {
  name: string;
  run: (doc: YAMLDocument) => void;
  expected: () => Node;
}

/** The edits at one position. `pick` gives the values in turn, from a fixed seed. */
function editsAt(model: Node, path: Step[], pick: () => Node): Edit[] {
  const node = at(model, path);
  const edits: Edit[] = [];
  const add = (name: string, run: Edit["run"], expected: Edit["expected"]): void => {
    edits.push({ name: `${name} at ${JSON.stringify(path)}`, run, expected });
  };
  const value = pick();
  const set = () => changed(model, path, () => value);
  add(`set ${JSON.stringify(value)}`, (doc) => doc.set(path, value), set);
  const other = pick();
  add(
    `replace with ${JSON.stringify(other)}`,
    (doc) => doc.patch([{ op: "replace", path: pointer(path), value: other }]),
    () => changed(model, path, () => other),
  );
  if (path.length > 0) {
    const gone = () => changed(model, path, () => undefined);
    add("delete", (doc) => doc.delete(path), gone);
    add("remove", (doc) => doc.patch([{ op: "remove", path: pointer(path) }]), gone);
    const to: Step[] = isList(model) ? [0] : ["moved"];
    for (const op of ["copy", "move"] as const) {
      add(
        op,
        (doc) => doc.patch([{ op, from: pointer(path), path: pointer(to) }]),
        () => changed(op === "move" ? gone() : model, to, () => copy(node), true),
      );
    }
  }
  if (isList(node)) {
    const end = [...path, node.length];
    const appended = () => changed(model, end, () => value, true);
    add("set past the end", (doc) => doc.set(end, value), appended);
    for (const [token, index] of [
      ["-", node.length],
      [0, 0],
    ] as const) {
      add(
        `add ${token}`,
        (doc) => doc.patch([{ op: "add", path: `${pointer(path)}/${token}`, value }]),
        () => changed(model, [...path, index], () => value, true),
      );
    }
  } else if (isMap(node)) {
    const added = () => changed(model, [...path, "new"], () => value);
    add("set a new key", (doc) => doc.set([...path, "new"], value), added);
  }
  // A merge patch reaches only through mappings.
  if (path.every((step) => typeof step === "string")) {
    const patch = [...path].reverse().reduce((inner: Node, step) => ({ [step]: inner }), other);
    add(
      `merge ${JSON.stringify(other)}`,
      (doc) => doc.mergePatch(patch),
      () => merged(model, patch),
    );
  }
  return edits;
}

/** A tag stays on what replaces its node, where it can. */
function tagged(value: Node): boolean {
  if (value instanceof Tagged) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(tagged);
}

/** Makes every edit of `source`, and returns the names of those refused. */
function editAll(source: string): { done: number; refused: string[] } {
  let seed = source.trimEnd().length;
  const pick = (): Node => {
    seed = (seed * 48_271) % 2_147_483_647;
    return values[seed % values.length];
  };
  let done = 0;
  const refused: string[] = [];
  const model = parse(source);
  for (const path of paths(model)) {
    for (const { name, run, expected } of editsAt(model, path, pick)) {
      const told = `${name} of ${JSON.stringify(source)}`;
      const doc = parseDocument(source);
      try {
        run(doc);
      } catch (error) {
        if (!(error instanceof YAMLError)) throw new Error(told, { cause: error });
        assert.equal(doc.toString(), source, told);
        refused.push(name);
        continue;
      }
      done++;
      const text = doc.toString();
      let read: Node;
      try {
        read = parse(text);
      } catch (error) {
        throw new Error(`${told} wrote ${JSON.stringify(text)}`, { cause: error });
      }
      assert.deepStrictEqual(doc.get([]), read, `${told} wrote ${JSON.stringify(text)}`);
      // A tag decides what a value under it reads as.
      if (!tagged(model)) {
        assert.deepStrictEqual(read, expected(), `${told} wrote ${JSON.stringify(text)}`);
      }
    }
  }
  return { done, refused };
}

test("every edit at every position of small documents reads back as asked", () => {
  let done = 0;
  for (const source of documents()) {
    const whole = editAll(source);
    const cut = editAll(source.slice(0, -1));
    // Edits are named by value and position, so these compare where the two
    // documents hold the same values.
    const names = new Set(whole.refused);
    const more = cut.refused.filter((name) => !names.has(name));
    assert.deepStrictEqual(more, [], `refused only without the line break: ${source}`);
    done += whole.done + cut.done;
  }
  // Refusals are few: most of these are edits that can be made.
  assert.ok(done > 12_000, `${done} edits were made`);
});

/** Every place that `path` can be moved to, with a new key or index. */
function destinations(model: Node, path: Step[]): Step[][] {
  return paths(model).flatMap((to) => {
    const node = at(model, to);
    // Below the root's own path, a place inside what moves is none.
    if (to.length >= path.length && path.every((step, i) => step === to[i])) return [];
    if (isMap(node)) return [[...to, "moved"]];
    if (!isList(node)) return [];
    // Places are counted after the value has left.
    const left = node.length - (pointer(path.slice(0, -1)) === pointer(to) ? 1 : 0);
    return [...new Set([0, left])].map((index) => [...to, index]);
  });
}

test("a moved block scalar keeps its header and lines wherever a block collection takes it", () => {
  let done = 0;
  for (const whole of documents()) {
    const header = /[|>][-+]?2?(?=\n)/.exec(whole)?.[0];
    if (header === undefined) continue;
    for (const source of [whole, whole.slice(0, -1)]) {
      const model = parse(source);
      for (const path of paths(model)) {
        const value = at(model, path);
        if (typeof value !== "string" || !value.includes("text")) continue;
        for (const to of destinations(model, path)) {
          const told = `${pointer(path)} to ${pointer(to)} of ${JSON.stringify(source)}`;
          const doc = parseDocument(source);
          doc.patch([{ op: "move", from: pointer(path), path: pointer(to) }]);
          const text = doc.toString();
          assert.deepStrictEqual(doc.get([]), parse(text), told);
          assert.equal(at(parse(text), to), value, told);
          // The header may have been made to strip.
          const mark = header[0] === "|" ? "\\|" : ">";
          const kept = header.slice(1).replace("+", "\\+");
          const stripped = header.includes("2") ? "2-" : "-";
          assert.match(text, new RegExp(`${mark}(${kept}|${stripped})\n +text`), told);
          done++;
        }
      }
    }
  }
  assert.ok(done > 100, `${done} moves were made`);
});
