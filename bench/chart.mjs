// Writes the two charts of docs/img/ and the generated parts of
// docs/performance.md, speed and memory, from the result files in bench/results/, or in the
// directory named.   node bench/chart.mjs [directory]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  failuresOf,
  othersOf,
  RUNS,
  readMemory,
  readResults,
  rowOf,
  runsOf,
  times,
} from "./figures.mjs";
import { OURS, ROWS } from "./rows.mjs";

const root = resolve(import.meta.dirname, "..");
const PAGE = "docs/performance.md";
const REPOSITORY = "https://github.com/recursive-ai-oss/oneyaml-typescript";

/** A figure this close to 1.00 is called level, whichever side it is on. */
export const LEVEL = 0.05;

/** The runs and the rows of each runtime. */
export function measured(files) {
  return ["node", "bun"].map((name) => {
    const { runs, broken } = runsOf(files, name);
    const rows = runs.length === 0 ? [] : ROWS.map((row) => rowOf(row, name, runs));
    return { name, label: name === "bun" ? "Bun" : "Node", runs, broken, rows };
  });
}

const standing = (median) =>
  Math.abs(median - 1) <= LEVEL ? "level" : median > 1 ? "faster" : "slower";

const interim = (runtimes) => runtimes.some(({ runs }) => runs.length !== RUNS);
const progress = (runtimes) =>
  runtimes.map(({ label, runs }) => `${runs.length} of ${RUNS} runs on ${label}`).join(", ");

// The chart.

const THEMES = {
  light: {
    back: "#ffffff",
    text: "#1f2328",
    quiet: "#59636e",
    line: "#d1d9e0",
    faster: "#1a7f37",
    level: "#59636e",
    slower: "#bc4c00",
  },
  dark: {
    back: "#0d1117",
    text: "#e6edf3",
    quiet: "#9198a1",
    line: "#3d444d",
    faster: "#3fb950",
    level: "#9198a1",
    slower: "#db6d28",
  },
};

const WIDTH = 840;
const LEFT = 200;
const RIGHT = 640;
const STEP = 22;

const escaped = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const short = (value) => `${value.toFixed(value < 10 ? 2 : 1)}×`;

function chart(runtimes, theme) {
  const color = THEMES[theme];
  const steady = runtimes.map(({ rows }) => rows.filter((row) => !row.why));
  const medians = steady.flat().map((row) => row.figures.get(row.against).median);
  // Whole powers of two around the figures, and always from 1.
  const from = Math.floor(Math.log2(Math.min(1, ...medians)));
  const to = Math.max(1, Math.ceil(Math.log2(Math.max(1, ...medians))));
  const x = (value) => LEFT + ((Math.log2(value) - from) / (to - from)) * (RIGHT - LEFT);

  const all = runtimes.flatMap(({ rows }) => rows);
  const left = all.filter((row) => row.why).length;
  const title = `How many times as long the fastest other library takes as ${OURS}`;
  const notes = [
    `Log scale. 1× is level with ${OURS}; a bar to the right of it means that ${OURS} is faster.`,
    ...(left > 0 ? [`Left out: ${left} of ${all.length} rows, which gave no steady figure.`] : []),
    ...(interim(runtimes) ? [`Interim figures: ${progress(runtimes)}.`] : []),
  ];

  const marks = [];
  const words = [];
  const text = (at, y, size, content, more = "") =>
    `<text x="${at}" y="${y}" font-size="${size}"${more}>${escaped(content)}</text>`;
  const top = 38 + notes.length * 17;
  let y = top;
  for (const [i, { label, runs }] of runtimes.entries()) {
    if (steady[i].length === 0) continue;
    const name = `${label} ${runs[0].runtime.version}`;
    marks.push(text(16, y + 16, 13, name, ' font-weight="600"'));
    y += 26;
    for (const row of steady[i]) {
      const { median } = row.figures.get(row.against);
      const how = standing(median);
      const [start, end] = [x(1), x(median)].sort((a, b) => a - b);
      const figure = `${short(median)} ${row.against}${how === "faster" ? "" : `, ${how}`}`;
      marks.push(
        text(LEFT - 10, y + 14, 12, row.name, ' text-anchor="end"'),
        `<rect x="${start.toFixed(1)}" y="${y + 2}" width="${(end - start).toFixed(1)}" height="16" fill="${color[how]}"/>`,
        text(RIGHT + 12, y + 14, 12, figure),
      );
      words.push(`${name}, ${row.name}: ${figure}`);
      y += STEP;
    }
    y += 8;
  }
  const ticks = Array.from({ length: to - from + 1 }, (_, i) => 2 ** (from + i));
  const axis = ticks.flatMap((tick) => {
    const at = x(tick).toFixed(1);
    const width = tick === 1 ? 2 : 1;
    const label = tick < 1 ? `1/${1 / tick}×` : `${tick}×`;
    return [
      `<line x1="${at}" y1="${top}" x2="${at}" y2="${y}" stroke="${color.line}" stroke-width="${width}"/>`,
      text(at, y + 16, 11, label, ` text-anchor="middle" fill="${color.quiet}"`),
    ];
  });
  const height = y + 28;
  return `${[
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${escaped(title)}</title>`,
    `<desc id="desc">${escaped(`${notes.join(" ")} ${words.join("; ")}.`)}</desc>`,
    `<rect width="${WIDTH}" height="${height}" fill="${color.back}"/>`,
    `<g font-family="system-ui, -apple-system, Segoe UI, sans-serif" fill="${color.text}">`,
    text(16, 26, 15, title, ' font-weight="600"'),
    ...notes.map((note, i) => text(16, 46 + i * 17, 12, note, ` fill="${color.quiet}"`)),
    ...axis,
    ...marks,
    "</g>",
    "</svg>",
  ].join("\n")}\n`;
}

// The parts of the page.

/** A table with its columns lined up, as the formatter wants it. */
function table(head, body) {
  const rows = [head, ...body].map((cells) => cells.map(String));
  const widths = head.map((_, i) => Math.max(3, ...rows.map((cells) => cells[i].length)));
  const line = (cells) => `| ${cells.map((cell, i) => cell.padEnd(widths[i])).join(" | ")} |`;
  const rule = line(widths.map((width) => "-".repeat(width)));
  return [line(rows[0]), rule, ...rows.slice(1).map(line)].join("\n");
}

const code = (name) => `\`${name}\``;
const rounds = (faster, of) => `${faster} of ${of}`;

function status(runtimes, finished) {
  const days = finished.map((run) => run.started.slice(0, 10)).sort();
  const when = days[0] === days.at(-1) ? `on ${days[0]}` : `from ${days[0]} to ${days.at(-1)}`;
  const { revision } = finished[0];
  const link = `[${code(revision.slice(0, 7))}](${REPOSITORY}/tree/${revision})`;
  const lines = [`Measured ${when}, with ${OURS} at revision ${link}.`];
  if (interim(runtimes)) {
    lines.unshift(`**Interim figures:** ${progress(runtimes)}. They will change.\n`);
  }
  return lines.join("\n");
}

function weakest({ label, rows }) {
  if (rows.length === 0) return `**${label}:** no finished run yet.`;
  const parts = [];
  const steady = rows.filter((row) => !row.why);
  const closest = steady
    .map((row) => ({ row, ...row.figures.get(row.against) }))
    .sort((a, b) => a.median - b.median)[0];
  if (closest) {
    const { row, median, faster } = closest;
    const how = standing(median);
    const figure = `${row.against} takes ${times(closest)} times as long as ${OURS}`;
    const verdict = {
      faster: "",
      level: ", which is level in practice",
      slower: `, so ${OURS} is the slower one`,
    }[how];
    parts.push(
      `**${label}:** the weakest steady row is ${code(row.name)}. There ${figure}${verdict}. ` +
        `${OURS} was faster in ${rounds(faster, row.rounds)} rounds.`,
    );
  } else parts.push(`**${label}:** no row is steady.`);

  const slower = rows.flatMap((row) =>
    [...row.figures]
      .filter(([, f]) => f.median < 1)
      .map(([library, f]) => {
        const size = row.why ? "no steady figure" : times(f);
        return `  - ${code(row.name)}, against ${library}: ${size}; faster in ${rounds(f.faster, row.rounds)} rounds`;
      }),
  );
  if (slower.length > 0) parts.push(`\n\n  ${OURS} is slower here:\n${slower.join("\n")}`);
  else parts.push(` In no row, steady or not, is ${OURS} the slower one by the median.`);
  return parts.join("");
}

function figures({ label, name, runs, rows }) {
  if (runs.length === 0) return `No finished run on ${label} yet.`;
  const others = othersOf(name);
  const cell = (row, library) => {
    if (row.failed.has(library)) return "failed";
    return row.figures.has(library) ? times(row.figures.get(library)) : "–";
  };
  const steady = rows
    .filter((row) => !row.why)
    .map((row) => [
      code(row.name),
      ...others.map((library) => cell(row, library)),
      rounds(row.figures.get(row.against).faster, row.rounds),
    ]);
  const totals = others.map((library) => {
    const found = rows.filter((row) => row.figures.has(library));
    const faster = found.reduce((sum, row) => sum + row.figures.get(library).faster, 0);
    const of = found.reduce((sum, row) => sum + row.rounds, 0);
    return `${rounds(faster, of)} against ${library}`;
  });
  return [
    table(["Row", ...others, "Rounds won"], steady),
    `\nRounds won over all rows, those left out below included: ${totals.join(", ")}.`,
  ].join("\n");
}

function leftOut(runtimes) {
  const others = [...new Set(runtimes.flatMap(({ name }) => othersOf(name)))];
  const rows = runtimes.flatMap(({ label, rows }) =>
    rows
      .filter((row) => row.why)
      .map((row) => [
        label,
        code(row.name),
        row.why,
        ...others.map((library) => {
          const found = row.figures.get(library);
          return found ? rounds(found.faster, row.rounds) : "–";
        }),
      ]),
  );
  return rows.length === 0 ? "None." : table(["Runtime", "Row", "Why", ...others], rows);
}

function failures(runtimes) {
  const lines = runtimes.flatMap(({ label, rows, runs, broken }) => [
    ...failuresOf(rows, runs).map((line) => line.replace("- ", `- ${label}, `)),
    ...broken.map((run) => `- ${run.name} is of a broken run and is not used`),
  ]);
  return lines.length === 0
    ? "No library failed a check, no timing failed, and no run broke."
    : `These failed:\n\n${lines.join("\n")}`;
}

function machines(finished) {
  const versions = Object.entries(Object.assign({}, ...finished.map((run) => run.libraries)))
    .filter(([library]) => library !== OURS && library !== "Bun.YAML")
    .map(([library, version]) => `${library.split(" ")[0]} ${version}`);
  return [
    `Libraries: ${versions.join(", ")}, and the \`Bun.YAML\` of the Bun version below.\n`,
    table(
      ["Results", "Runtime", "CPU", "Runner image", "Started (UTC)", "Rounds"],
      finished.map((run) => [
        `[${run.name}](../bench/results/${run.name})`,
        `${run.runtime.name === "bun" ? "Bun" : "Node"} ${run.runtime.version}`,
        run.machine.cpu,
        run.machine.runnerImage ?? "?",
        run.started.slice(0, 16).replace("T", " "),
        run.rounds.length,
      ]),
    ),
  ].join("\n");
}

function fill(page, parts) {
  let text = page;
  for (const [name, content] of Object.entries(parts)) {
    const [open, close] = [`<!-- generated:${name} -->`, "<!-- end generated -->"];
    const start = text.indexOf(open);
    const end = text.indexOf(close, start);
    if (start < 0 || end < 0) throw new Error(`${PAGE} has no part ${name}`);
    text = `${text.slice(0, start)}${open}\n${content}\n${text.slice(end)}`;
  }
  return text;
}

// Memory. Each row of a memory file has the median, lowest and highest of what a
// task added to the peak, in KiB.

const RUNTIMES = [
  ["node", "Node"],
  ["bun", "Bun"],
];
const mb = (kb) => (kb / 1024).toFixed(1);

/** The tasks of a memory file: ours, the other library that uses least, and the ratio. */
export function memoryRows(file) {
  return [...new Set(file.rows.map((row) => row.row))].map((name) => {
    const all = file.rows.filter((row) => row.row === name);
    const ours = all.find((row) => row.library === OURS);
    const [least] = all.filter((row) => row !== ours).sort((a, b) => a.median - b.median);
    return { name, all, ours, least, ratio: ours.median / least.median };
  });
}

function memoryMore(files) {
  return RUNTIMES.map(([name, label]) => {
    if (!files[name]) return `- **${label}:** not measured yet.`;
    const rows = memoryRows(files[name]);
    const more = rows.filter((row) => row.ratio > 1);
    if (more.length === 0) {
      return `- **${label}:** in no row does ${OURS} use more than the lowest other library.`;
    }
    const lines = more.map(({ name, ours, least, ratio }) => {
      const level = ratio <= 1 + LEVEL ? ", which is level in practice" : "";
      const figures = `${mb(ours.median)} MB, ${ratio.toFixed(2)} times the ${mb(least.median)} MB`;
      return `  - ${code(name)}: ${figures} of ${least.library}${level}`;
    });
    const count = `${OURS} uses more in ${more.length} of ${rows.length} rows`;
    return `- **${label}:** ${count}:\n${lines.join("\n")}`;
  }).join("\n");
}

function memoryTable(file, label) {
  if (!file) return `Not measured on ${label} yet.`;
  const others = [...new Set(file.rows.map((row) => row.library))].filter((one) => one !== OURS);
  const body = memoryRows(file).map(({ name, all, ratio }) => [
    code(name),
    ...[OURS, ...others].map((library) => {
      const found = all.find((row) => row.library === library);
      return found ? `${mb(found.median)} (${mb(found.low)}–${mb(found.high)})` : "–";
    }),
    ratio.toFixed(2),
  ]);
  return table(["Row", OURS, ...others, `${OURS} / lowest other`], body);
}

function memoryRuns(files) {
  const found = RUNTIMES.filter(([name]) => files[name]);
  if (found.length === 0) return "No memory measurement yet.";
  return table(
    ["Results", "Runtime", `${OURS} revision`, "CPU", "Cores", "Date (UTC)"],
    found.map(([name, label]) => {
      const { revision, runtime, machine, started } = files[name];
      return [
        `[memory-${name}.json](../bench/results/memory-${name}.json)`,
        `${label} ${runtime.version}`,
        `revision [${code(revision.slice(0, 7))}](${REPOSITORY}/tree/${revision})`,
        machine.cpu,
        machine.cores,
        started.slice(0, 10),
      ];
    }),
  );
}

/** What each file has to hold for the results in `directory`, by its path. */
export function outputs(directory, page) {
  const { files, finished } = readResults(directory);
  const runtimes = measured(files);
  const [node, bun] = runtimes;
  const memory = Object.fromEntries(RUNTIMES.map(([name]) => [name, readMemory(directory, name)]));
  return {
    "docs/img/speed-light.svg": chart(runtimes, "light"),
    "docs/img/speed-dark.svg": chart(runtimes, "dark"),
    [PAGE]: fill(page, {
      "speed-status": status(runtimes, finished),
      "speed-weakest": runtimes.map((one) => `- ${weakest(one)}`).join("\n"),
      "speed-node": figures(node),
      "speed-bun": figures(bun),
      "speed-left-out": leftOut(runtimes),
      "speed-failures": failures(runtimes),
      "speed-machines": machines(finished),
      "memory-more": memoryMore(memory),
      "memory-node": memoryTable(memory.node, "Node"),
      "memory-bun": memoryTable(memory.bun, "Bun"),
      "memory-runs": memoryRuns(memory),
    }),
  };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const directory = resolve(process.argv[2] ?? join(import.meta.dirname, "results"));
  const page = readFileSync(join(root, PAGE), "utf8");
  for (const [path, content] of Object.entries(outputs(directory, page))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
    console.log(`wrote ${path}`);
  }
}
