// Prints the tables of every result file in bench/results/, or in the directory
// named.   node bench/summary.mjs [directory]
import { join, resolve } from "node:path";
import {
  failuresOf,
  othersOf,
  percent,
  RUNS,
  readResults,
  rowOf,
  runsOf,
  times,
} from "./figures.mjs";
import { libraries, OURS, ROWS } from "./rows.mjs";

const directory = resolve(process.argv[2] ?? join(import.meta.dirname, "results"));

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
  const others = othersOf(runtime);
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
  const failures = failuresOf(rows, runs);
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

const { files, finished } = readResults(directory);

console.log(`# Benchmark results\n\nCommit \`${finished[0].revision}\`.\n`);
for (const [name, version] of Object.entries(
  Object.assign({}, ...finished.map((f) => f.libraries)),
)) {
  if (name !== OURS) console.log(`- ${name}: ${version}`);
}
console.log("");
for (const runtime of ["node", "bun"]) {
  const { runs, broken } = runsOf(files, runtime);
  report(runtime, runs, broken);
}
for (const file of files) {
  if (!file.runtime && !/node|bun/.test(file.name)) console.log(`Unreadable file: ${file.name}`);
}
