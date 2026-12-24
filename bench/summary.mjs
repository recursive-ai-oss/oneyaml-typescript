// Prints the tables of every result file in bench/results/, or in the directory
// named.   node bench/summary.mjs [directory]
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { libraries, OURS, ROWS } from "./rows.mjs";

const RUNS = 3;
const LIMIT = 0.1;

const directory = resolve(process.argv[2] ?? join(import.meta.dirname, "results"));
const files = readdirSync(directory)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => {
    try {
      return { name, ...JSON.parse(readFileSync(join(directory, name), "utf8")) };
    } catch {
      return { name, finished: false };
    }
  });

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

function rowOf(row, runtime, runs) {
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

const percent = (value) => `${(value * 100).toFixed(1)}%`;
const times = (f) => `${f.median.toFixed(2)} (${f.low.toFixed(2)}–${f.high.toFixed(2)})`;
const load = (value) => (value ? value.map((n) => n.toFixed(2)).join(" ") : "?");

function table(head, rows) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  console.log([line(head), line(head.map(() => "---")), ...rows.map(line), ""].join("\n"));
}

function report(runtime, runs, broken) {
  console.log(`## ${runtime === "bun" ? "Bun" : "Node"}\n`);
  if (runs.length !== RUNS) {
    console.log(
      `**${runs.length} finished runs, not ${RUNS}: these are not the final figures.**\n`,
    );
  }
  if (runs.length > 0) {
    table(
      ["File", "Version", "CPU", "Cores", "Runner image", "Load before", "Load after", "Rounds"],
      runs.map((run) => [
        run.name,
        run.runtime.version,
        run.machine.cpu,
        run.machine.cores,
        run.machine.runnerImage ?? "?",
        load(run.load.before),
        load(run.load.after),
        run.rounds.length,
      ]),
    );
  }
  for (const run of broken) console.log(`Broken run, not used: ${run.name}\n`);
  if (runs.length === 0) return;

  const rows = ROWS.map((row) => rowOf(row, runtime, runs));
  const others = [...new Set(ROWS.flatMap((row) => libraries(row.task, runtime)))].filter(
    (library) => library !== OURS,
  );
  const applies = (row, library) => libraries(row.name.split(" ")[0], runtime).includes(library);

  console.log(`### Figures\n\nTime of the other library over time of ${OURS}: above 1.00, ${OURS}`);
  console.log("is faster. Median of the rounds, and the middle half of them.\n");
  table(
    ["Row", "Rounds", ...others, "Spread"],
    rows
      .filter((row) => !row.why)
      .map((row) => [
        row.name,
        row.rounds,
        ...others.map((library) => {
          if (!applies(row, library)) return "";
          return row.figures.has(library) ? times(row.figures.get(library)) : "failed";
        }),
        percent(row.spread),
      ]),
  );

  console.log("### Rows left out\n");
  const left = rows.filter((row) => row.why);
  if (left.length === 0) console.log("None.");
  for (const row of left) console.log(`- ${row.name}: ${row.why}`);

  console.log("\n### Failures\n");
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
  console.log(failures.length === 0 ? "None." : failures.join("\n"));

  console.log(`\n### Rounds in which ${OURS} was faster\n`);
  const count = (f) => `${f.faster} of ${f.of}`;
  const paired = (row, library) => {
    const found = row.figures.get(library);
    return found ? { faster: found.faster, of: row.rounds } : null;
  };
  table(
    ["Row", ...others],
    [
      ...rows.map((row) => [
        row.name,
        ...others.map((library) => {
          const found = paired(row, library);
          return found ? count(found) : "";
        }),
      ]),
      [
        "All rows",
        ...others.map((library) => {
          const found = rows.map((row) => paired(row, library)).filter(Boolean);
          const sum = (key) => found.reduce((total, one) => total + one[key], 0);
          return count({ faster: sum("faster"), of: sum("of") });
        }),
      ],
    ],
  );

  console.log(`### Rows where ${OURS} is slower\n`);
  const slower = rows.flatMap((row) =>
    [...row.figures]
      .filter(([, f]) => f.median < 1)
      .map(([library, f]) => {
        const rounds = `faster in ${f.faster} of ${row.rounds} rounds`;
        const size = row.why ? "no figure, the row is unsteady" : times(f);
        return `- ${row.name}, against ${library}: ${size}; ${rounds}`;
      }),
  );
  console.log(slower.length === 0 ? "None.\n" : `${slower.join("\n")}\n`);
}

const dry = files.filter((file) => file.mode === "dry");
if (dry.length > 0) throw new Error(`dry runs hold no times: ${dry.map((f) => f.name).join(", ")}`);
const finished = files.filter((file) => file.finished);
if (finished.length === 0) throw new Error(`no finished result file in ${directory}`);

// Runs are only added up if they measured the same things.
for (const key of ["revision", "libraries"]) {
  for (const runtime of ["node", "bun"]) {
    const of = key === "libraries" ? finished.filter((f) => f.runtime.name === runtime) : finished;
    if (new Set(of.map((file) => JSON.stringify(file[key]))).size > 1) {
      throw new Error(`the result files differ in ${key}`);
    }
  }
}

console.log(`# Benchmark results\n\nCommit \`${finished[0].revision}\`.\n`);
for (const [name, version] of Object.entries(
  Object.assign({}, ...finished.map((f) => f.libraries)),
)) {
  if (name !== OURS) console.log(`- ${name}: ${version}`);
}
console.log("");
for (const runtime of ["node", "bun"]) {
  // A broken file may hold too little to say its runtime; its name does.
  const mine = files.filter((f) => (f.runtime?.name ?? /node|bun/.exec(f.name)?.[0]) === runtime);
  report(
    runtime,
    mine.filter((f) => f.finished),
    mine.filter((f) => !f.finished),
  );
}
for (const file of files) {
  if (!file.runtime && !/node|bun/.test(file.name)) console.log(`Unreadable file: ${file.name}`);
}
