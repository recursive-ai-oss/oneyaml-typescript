// Runs the benchmark on the runtime that runs this file, and writes one result
// file. See README.md for the rules.
//   node bench/run.mjs [--dry] [--minutes 26] [--out <file>]
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { libraries, OURS, REAL_FILES, RECORD_FILES, ROWS, records } from "./rows.mjs";

const here = import.meta.dirname;
const root = resolve(here, "..");
const cache = join(here, ".cache");
const runtime = process.versions.bun ? "bun" : "node";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : args[at + 1];
};
const dry = args.includes("--dry");
const minutes = Number(option("--minutes", 26));
// A workflow counts from the start of its job, so that setting up is included.
const since = Number(process.env.BENCH_START ?? Date.now() / 1000) * 1000;
const deadline = since + minutes * 60_000;
const out = resolve(option("--out", join(cache, `result-${runtime}.json`)));

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

function versions() {
  const found = { [OURS]: json(join(root, "package.json")).version };
  const pinned = json(join(here, "package.json")).dependencies;
  const names = { "js-yaml-4": "js-yaml 4", "js-yaml-5": "js-yaml 5", yaml: "yaml 2" };
  for (const [alias, name] of Object.entries(names)) {
    const { version } = json(join(here, "node_modules", alias, "package.json"));
    if (pinned[alias] !== version && !pinned[alias].endsWith(`@${version}`)) {
      throw new Error(`${alias} ${version} is installed, ${pinned[alias]} is pinned`);
    }
    found[name] = version;
  }
  if (runtime === "bun") found["Bun.YAML"] = process.versions.bun;
  return found;
}

/** Writes what cell.mjs reads: each file, what it reads as, and the edits. */
async function prepare() {
  mkdirSync(cache, { recursive: true });
  const put = (name, text) => writeFileSync(join(cache, name), text);
  const { parse } = await import("yaml");
  for (const [name, source] of Object.entries(REAL_FILES)) {
    const path = join(cache, `${name}.yaml`);
    let text = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (sha256(text) !== source.sha256) {
      const url = `https://raw.githubusercontent.com/${source.repository}/${source.revision}/${source.path}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      text = await response.text();
      if (sha256(text) !== source.sha256) throw new Error(`${name}: SHA-256 is ${sha256(text)}`);
      writeFileSync(path, text);
    }
    const value = JSON.stringify(parse(text));
    if (sha256(value) !== source.value) throw new Error(`${name}: the value is ${sha256(value)}`);
    put(`${name}.json`, value);
  }
  for (const [name, bytes] of Object.entries(RECORD_FILES)) {
    const made = records(bytes);
    put(`${name}.yaml`, made.text);
    put(`${name}.json`, JSON.stringify(made.value));
    put(
      `${name}.edit.json`,
      JSON.stringify({ changes: made.changes, text: made.editedText, value: made.edited }),
    );
  }
}

/** The one core every timed process is pinned to: the last this one may use. */
function core() {
  const status = readFileSync("/proc/self/status", "utf8");
  const list = /^Cpus_allowed_list:\s*(\S+)/m.exec(status)[1];
  return Number(list.split(/[,-]/).at(-1));
}
const pinned = dry ? null : core();

function cell(mode, row, library) {
  let command = [process.execPath, join(here, "cell.mjs"), mode, row.task, row.file, library];
  if (mode === "time") command = ["taskset", "-c", String(pinned), ...command];
  const done = spawnSync(command[0], command.slice(1), {
    encoding: "utf8",
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
  try {
    if (done.status !== 0) throw new Error();
    return JSON.parse(done.stdout.trim().split("\n").at(-1));
  } catch {
    const said = /^\w*Error.*$|^error: .*$/m.exec(done.stderr ?? "")?.[0];
    const why = said ?? done.error?.message ?? `exit ${done.status ?? done.signal}`;
    return { error: why.replaceAll(root, ".").slice(0, 200) };
  }
}

function shuffled(list, previous) {
  const order = [...list];
  do {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } while (order.length > 1 && previous && order.join() === previous.join());
  return order;
}

const git = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
const result = {
  mode: dry ? "dry" : "timed",
  finished: false,
  revision: (process.env.GITHUB_SHA ?? git()).trim(),
  workflowRun: process.env.GITHUB_RUN_ID ?? null,
  runtime: { name: runtime, version: process.versions.bun ?? process.versions.node },
  libraries: versions(),
  machine: {
    runnerImage: process.env.ImageOS ? `${process.env.ImageOS} ${process.env.ImageVersion}` : null,
    cpu: cpus()[0]?.model ?? "unknown",
    cores: cpus().length,
    pinnedCore: pinned,
  },
  load: { before: loadavg(), after: null },
  started: new Date().toISOString(),
  ended: null,
  checks: [],
  rounds: [],
};
const save = () => writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);

mkdirSync(resolve(out, ".."), { recursive: true });
save();
await prepare();

// Same work first: a library that gets a row wrong is not timed on it.
const table = ROWS.map((row) => {
  const timed = libraries(row.task, runtime).filter((library) => {
    const answer = cell("check", row, library);
    result.checks.push({ row: row.name, library, ...answer });
    console.log(`check ${row.name}, ${library}: ${answer.how ?? answer.error}`);
    return !answer.error;
  });
  // Ours alone, or without ours, is not a comparison.
  return { row, timed: timed.includes(OURS) && timed.length > 1 ? timed : [], cost: 0 };
}).filter((entry) => entry.timed.length > 0);
save();

// Pass by pass, each row once in each, until the next row would not fit.
let full = false;
for (let round = 1; !full && table.length > 0; round++) {
  for (const entry of table) {
    // A margin over what the row took last time. In the first pass, unknown.
    if (!dry && Date.now() + entry.cost * 1.25 > deadline) {
      full = true;
      break;
    }
    const start = Date.now();
    entry.order = shuffled(entry.timed, entry.order);
    const record = { row: entry.row.name, round, order: entry.order, times: {}, errors: {} };
    for (const library of entry.order) {
      const answer = cell(dry ? "dry" : "time", entry.row, library);
      if (answer.error) record.errors[library] = answer.error;
      else record.times[library] = answer;
    }
    entry.cost = Date.now() - start;
    result.rounds.push(record);
    for (const [library, error] of Object.entries(record.errors)) {
      console.log(`failed ${entry.row.name}, ${library}: ${error}`);
    }
    save();
  }
  const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
  console.log(`pass ${round}${full ? " (not finished)" : ""}: ${left} s left`);
  if (dry) break;
}

result.load.after = loadavg();
result.ended = new Date().toISOString();
result.finished = true;
save();
console.log(`${result.checks.filter((c) => c.error).length} checks failed; wrote ${out}`);
if (
  dry &&
  (result.checks.some((c) => c.error) || result.rounds.some((r) => Object.keys(r.errors).length))
) {
  process.exitCode = 1;
}
