// Measures the peak memory of one task on the runtime that runs this file, and
// writes one result file. See README.md.
//   node bench/memory.mjs [--out <file>]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { libraries, RECORD_FILES, records, shuffled, versions } from "./rows.mjs";

const REPEATS = 7;
const FILE = "records-1m";
const TASKS = ["load", "dump", "edit"];

const here = import.meta.dirname;
const root = resolve(here, "..");
const cache = join(here, ".cache");
const runtime = process.versions.bun ? "bun" : "node";

const at = process.argv.indexOf("--out");
const out = resolve(
  at < 0 ? join(here, "results", `memory-${runtime}.json`) : process.argv[at + 1],
);

function prepare() {
  mkdirSync(cache, { recursive: true });
  const put = (name, text) => writeFileSync(join(cache, name), text);
  const made = records(RECORD_FILES[FILE]);
  const { changes, editedText: text, edited: value } = made;
  put(`${FILE}.yaml`, made.text);
  put(`${FILE}.json`, JSON.stringify(made.value));
  put(`${FILE}.edit.json`, JSON.stringify({ changes, text, value }));
  put(`${FILE}.changes.json`, JSON.stringify({ changes }));
}

function cell(mode, task, library) {
  const args = [join(here, "cell.mjs"), mode, task, FILE, library];
  const printed = execFileSync(process.execPath, args, { encoding: "utf8", timeout: 60_000 });
  return JSON.parse(printed.trim().split("\n").at(-1));
}

prepare();
const git = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
const result = {
  revision: (process.env.GITHUB_SHA ?? git()).trim(),
  runtime: { name: runtime, version: process.versions.bun ?? process.versions.node },
  libraries: versions(runtime),
  machine: { cpu: cpus()[0]?.model ?? "unknown", cores: cpus().length },
  started: new Date().toISOString(),
  rows: TASKS.flatMap((task) =>
    libraries(task, runtime).map((library) => ({ row: `${task} ${FILE}`, task, library })),
  ),
};

// A library that gets a task wrong fails the whole measurement.
for (const { task, library } of result.rows) cell("check", task, library);

const order = {};
for (let repeat = 0; repeat < REPEATS; repeat++) {
  for (const task of TASKS) {
    order[task] = shuffled(libraries(task, runtime), order[task]);
    for (const library of order[task]) {
      const row = result.rows.find((r) => r.task === task && r.library === library);
      // Two processes: one that only gets ready, one that also does the task.
      const sample = { idle: cell("idle", task, library).kb, peak: cell("peak", task, library).kb };
      row.samples = [...(row.samples ?? []), sample];
    }
  }
}

for (const row of result.rows) {
  const sorted = row.samples.map(({ idle, peak }) => peak - idle).sort((a, b) => a - b);
  row.low = sorted[0];
  row.median = sorted[sorted.length >> 1];
  row.high = sorted.at(-1);
  const mb = (kb) => (kb / 1024).toFixed(1);
  console.log(
    `${row.row}, ${row.library}: ${mb(row.median)} MB (${mb(row.low)} to ${mb(row.high)})`,
  );
}

mkdirSync(resolve(out, ".."), { recursive: true });
writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
console.log(`wrote ${out}`);
