// One library on one row, in a process of its own:
//   cell.mjs <check|dry|time|idle|peak> <task> <file> <library>
// Reads what run.mjs or memory.mjs prepared and prints one line of JSON.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { OURS } from "./rows.mjs";

const WARMUP_MS = 2000;
const MEASURE_MS = 500;
const LEAST_RUNS = 5;

const [mode, task, file, library] = process.argv.slice(2);
const cache = join(import.meta.dirname, ".cache");
const read = (name) => readFileSync(join(cache, name), "utf8");

async function open(name) {
  if (name === OURS) {
    const ours = await import("../dist/index.js");
    return {
      load: ours.parse,
      dump: (value) => ours.stringify(value),
      parseDocument: ours.parseDocument,
      set: (document, path, value) => document.set(path, value),
    };
  }
  if (name === "js-yaml 4") {
    const { default: yaml } = await import("js-yaml-4");
    return { load: yaml.load, dump: (value) => yaml.dump(value) };
  }
  if (name === "js-yaml 5") {
    const yaml = await import("js-yaml-5");
    return { load: yaml.load, dump: (value) => yaml.dump(value) };
  }
  if (name === "yaml 2") {
    const yaml = await import("yaml");
    return {
      load: yaml.parse,
      dump: (value) => yaml.stringify(value),
      parseDocument: yaml.parseDocument,
      set: (document, path, value) => document.setIn(path, value),
    };
  }
  if (name === "Bun.YAML") {
    const { YAML } = globalThis.Bun;
    // Without an indent it writes one line of flow style, which is other work.
    return { load: YAML.parse, dump: (value) => YAML.stringify(value, null, 2) };
  }
  throw new Error(`no library named ${name}`);
}

const api = await open(library);
let run;
let expected;
if (task === "load") {
  const text = read(`${file}.yaml`);
  run = () => api.load(text);
} else if (task === "dump") {
  const value = JSON.parse(read(`${file}.json`));
  run = () => api.dump(value);
} else {
  const text = read(`${file}.yaml`);
  // For memory, only the changes: the expected text would sit on the heap too.
  const inputs = mode === "idle" || mode === "peak" ? "changes" : "edit";
  const edit = JSON.parse(read(`${file}.${inputs}.json`));
  expected = edit;
  // Timed from the file's text to the new text, the parse included.
  run = () => {
    const document = api.parseDocument(text);
    for (const [path, value] of edit.changes) api.set(document, path, value);
    return document.toString();
  };
}

// Another library reads back what one wrote, so that no library judges itself.
async function readBack(text) {
  const referee = await open(library === "yaml 2" ? "js-yaml 4" : "yaml 2");
  return referee.load(text);
}

async function check() {
  const result = run();
  if (task === "load") {
    if (!isDeepStrictEqual(result, JSON.parse(read(`${file}.json`)))) {
      throw new Error("the value read is not the expected one");
    }
    return "value";
  }
  if (task === "dump") {
    if (!isDeepStrictEqual(await readBack(result), JSON.parse(read(`${file}.json`)))) {
      throw new Error("the text written does not read back as the value");
    }
    return "value";
  }
  if (result === expected.text) return "bytes";
  // Ours promises to change only the bytes it must.
  if (library !== OURS && isDeepStrictEqual(await readBack(result), expected.value)) return "value";
  throw new Error("the edited text is not the expected one");
}

function measure() {
  let result;
  const warm = performance.now() + WARMUP_MS;
  do result = run();
  while (performance.now() < warm);
  const times = [];
  const end = performance.now() + MEASURE_MS;
  do {
    const start = performance.now();
    result = run();
    times.push(performance.now() - start);
  } while (times.length < LEAST_RUNS || performance.now() < end);
  // Also keeps the work from being optimized away.
  if (result === undefined) throw new Error("no result");
  times.sort((a, b) => a - b);
  const half = times.length >> 1;
  const median = times.length % 2 ? times[half] : (times[half - 1] + times[half]) / 2;
  return { ns: Math.round(median * 1e6), runs: times.length };
}

/** The most memory this process has had resident so far, in KiB. */
function peakMemory() {
  return Number(/^VmHWM:\s*(\d+) kB/m.exec(readFileSync("/proc/self/status", "utf8"))[1]);
}

let answer;
if (mode === "check") answer = { how: await check() };
else if (mode === "time") answer = measure();
else if (mode === "idle") answer = { kb: peakMemory() };
else if (mode === "peak") {
  // The result is still held when the peak is read.
  const result = run();
  const kb = peakMemory();
  if (result === undefined) throw new Error("no result");
  answer = { kb };
} else {
  if (run() === undefined) throw new Error("no result");
  answer = {};
}
console.log(JSON.stringify(answer));
