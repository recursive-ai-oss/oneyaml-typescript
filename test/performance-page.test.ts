// The performance page: its tables and charts hold what the result files give,
// and what the README says about speed holds for every row.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

interface Row {
  name: string;
  why: string | null;
  rounds: number;
  figures: Map<string, { median: number; faster: number }>;
}
interface Chart {
  LEVEL: number;
  measured(files: unknown[]): { label: string; rows: Row[] }[];
  memoryRows(file: unknown): { name: string; ratio: number }[];
  outputs(directory: string, page: string): Record<string, string>;
}
interface Figures {
  readMemory(directory: string, runtime: string): unknown;
  readResults(directory: string): { files: { name: string }[] };
}

const root = join(import.meta.dirname, "..");
const read = (path: string): string =>
  readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
// Paths the compiler does not follow: the benchmark is plain JavaScript.
const load = (name: string) => import(pathToFileURL(join(root, "bench", name)).href);
const { LEVEL, measured, memoryRows, outputs } = (await load("chart.mjs")) as Chart;
const { readMemory, readResults } = (await load("figures.mjs")) as Figures;

const results = join(root, "bench/results");
const some = existsSync(results) && readdirSync(results).some((name) => name.endsWith(".json"));
const skip = some ? false : "there are no result files";

test("the charts and the tables are those of the result files", { skip }, () => {
  for (const [path, content] of Object.entries(outputs(results, read("docs/performance.md")))) {
    assert.ok(read(path) === content, `${path} is out of date: run node bench/chart.mjs`);
  }
});

test("the README's claim about speed holds for every row", { skip }, () => {
  assert.match(
    read("README.md").replaceAll("\n", " "),
    /On every file and task of our benchmark, .* is as fast as the fastest of .*, or faster\./,
  );
  for (const { label, rows } of measured(readResults(results).files)) {
    assert.ok(rows.length > 0, `no finished run on ${label}`);
    for (const { name, why, rounds, figures } of rows) {
      assert.ok(figures.size > 0, `${label}, ${name}: ${why}`);
      for (const [library, { median, faster }] of figures) {
        // A row without a steady figure has only its count of rounds.
        const holds = why === null ? median >= 1 - LEVEL : faster >= rounds / 2;
        assert.ok(holds, `${label}, ${name}: ${library} is faster`);
      }
    }
  }
});

test("the memory files are not read as timing runs", { skip }, () => {
  const names = readResults(results).files.map((file) => file.name);
  assert.deepEqual(
    names.filter((name) => name.startsWith("memory-")),
    [],
  );
});

test("the page names every row where oneyaml uses more memory", { skip }, () => {
  const page = read("docs/performance.md");
  const named = page.split("<!-- generated:memory-more -->")[1]?.split("<!-- end")[0] ?? "";
  for (const [runtime, label] of [
    ["node", "Node"],
    ["bun", "Bun"],
  ] as const) {
    const file = readMemory(results, runtime);
    assert.ok(file, `no memory file for ${label}`);
    const list = named.split(`**${label}:**`)[1]?.split("\n- ")[0] ?? "";
    for (const { name, ratio } of memoryRows(file)) {
      assert.equal(list.includes(`\`${name}\``), ratio > 1, `${label}, ${name}: ${ratio}`);
    }
  }
});

// The comparison page says so in words.
test("oneyaml takes more memory than Bun.YAML to load and dump", { skip }, () => {
  const rows = memoryRows(readMemory(results, "bun"));
  for (const name of ["load records-1m", "dump records-1m"]) {
    assert.ok((rows.find((row) => row.name === name)?.ratio ?? 0) > 1, name);
  }
});

test("the pages show charts that exist", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  const raw = `https://raw.githubusercontent.com/recursive-ai-oss/oneyaml-typescript/v${version}/`;
  for (const [page, base] of [
    ["README.md", raw],
    ["docs/performance.md", ""],
  ] as const) {
    const images = Array.from(read(page).matchAll(/ src(?:set)?="([^"]+)"/g), ([, to = ""]) => to);
    assert.equal(images.length, 2, page);
    for (const image of images) {
      assert.ok(image.startsWith(base), image);
      const path = base === "" ? `docs/${image}` : image.slice(base.length);
      assert.ok(existsSync(join(root, path)), `${page}: no ${path}`);
    }
  }
});
