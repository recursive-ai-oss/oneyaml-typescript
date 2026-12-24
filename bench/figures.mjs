// Reads the result files and forms the figures, for summary.mjs and chart.mjs.
// The memory files are read here too, apart from the timing runs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { libraries, OURS, ROWS } from "./rows.mjs";

export const RUNS = 3;
const LIMIT = 0.1;

/** Every result file of a directory, checked to be of the same measurement. */
export function readResults(directory) {
  const files = readdirSync(directory)
    // The memory files are not timing runs.
    .filter((name) => name.endsWith(".json") && !name.startsWith("memory-"))
    .sort()
    .map((name) => {
      try {
        return { name, ...JSON.parse(readFileSync(join(directory, name), "utf8")) };
      } catch {
        return { name, finished: false };
      }
    });
  const dry = files.filter((file) => file.mode === "dry");
  if (dry.length > 0)
    throw new Error(`dry runs hold no times: ${dry.map((f) => f.name).join(", ")}`);
  const finished = files.filter((file) => file.finished);
  if (finished.length === 0) throw new Error(`no finished result file in ${directory}`);

  // Runs are only added up if they measured the same things.
  for (const key of ["revision", "libraries"]) {
    for (const runtime of ["node", "bun"]) {
      const of =
        key === "libraries" ? finished.filter((f) => f.runtime.name === runtime) : finished;
      if (new Set(of.map((file) => JSON.stringify(file[key]))).size > 1) {
        throw new Error(`the result files differ in ${key}`);
      }
    }
  }
  return { files, finished };
}

/** The memory file of a runtime in a directory, or null. */
export function readMemory(directory, runtime) {
  const path = join(directory, `memory-${runtime}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** The finished and the broken runs of a runtime. */
export function runsOf(files, runtime) {
  // A broken file may hold too little to say its runtime; its name does.
  const mine = files.filter((f) => (f.runtime?.name ?? /node|bun/.exec(f.name)?.[0]) === runtime);
  return { runs: mine.filter((f) => f.finished), broken: mine.filter((f) => !f.finished) };
}

/** The other libraries that a runtime has rows for. */
export function othersOf(runtime) {
  const all = new Set(ROWS.flatMap((row) => libraries(row.task, runtime)));
  return [...all].filter((library) => library !== OURS);
}

/** Every check and every timing that failed, as lines of a list. */
export function failuresOf(rows, runs) {
  const failures = rows.flatMap((row) =>
    [...row.failed].map(([library, why]) => `- ${row.name}, ${library}: ${why}`),
  );
  for (const run of runs) {
    for (const round of run.rounds) {
      for (const [library, why] of Object.entries(round.errors)) {
        failures.push(`- ${round.row}, ${library}, round ${round.round} of ${run.name}: ${why}`);
      }
    }
  }
  return failures;
}

/** Linear interpolation between the two nearest ranks. */
function quantile(sorted, q) {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.ceil(at)] - sorted[low]) * (at - low);
}

function figure(ratios) {
  const sorted = [...ratios].sort((a, b) => a - b);
  const [low, median, high] = [0.25, 0.5, 0.75].map((q) => quantile(sorted, q));
  return { low, median, high, spread: (high - low) / median };
}

/** The figures of one row over all rounds of `runs`, or why it has none. */
export function rowOf(row, runtime, runs) {
  const failed = new Map();
  for (const run of runs) {
    for (const check of run.checks) {
      if (check.row === row.name && check.error) failed.set(check.library, check.error);
    }
  }
  const timed = libraries(row.task, runtime).filter((library) => !failed.has(library));
  const others = timed.filter((library) => library !== OURS);
  // A round counts only if every library in it gave a time.
  const rounds = runs
    .flatMap((run) => run.rounds)
    .filter((round) => round.row === row.name && timed.every((library) => round.times[library]));
  const found = { name: row.name, failed, rounds: rounds.length, figures: new Map(), why: null };
  if (failed.has(OURS)) found.why = `${OURS} failed: ${failed.get(OURS)}`;
  else if (others.length === 0) found.why = "no other library to compare with";
  else if (rounds.length === 0) found.why = "no complete round";
  if (found.why) return found;
  for (const library of others) {
    const ratios = rounds.map((round) => round.times[library].ns / round.times[OURS].ns);
    const faster = ratios.filter((ratio) => ratio > 1).length;
    found.figures.set(library, { ...figure(ratios), faster });
  }
  // The fastest other library of the row decides whether the row is steady.
  const [name, fastest] = [...found.figures].sort((a, b) => a[1].median - b[1].median)[0];
  found.spread = fastest.spread;
  found.against = name;
  if (fastest.spread > LIMIT) {
    found.why = `spread ${percent(fastest.spread)} against ${name}, over ${percent(LIMIT)}`;
  }
  return found;
}

export const percent = (value) => `${(value * 100).toFixed(1)}%`;
export const times = (f) => `${f.median.toFixed(2)} (${f.low.toFixed(2)}–${f.high.toFixed(2)})`;
