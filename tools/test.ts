// Runs every test. Arguments name the test files to run.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const files = process.argv.length > 2 ? process.argv.slice(2) : ["test/*.test.ts"];
const result = spawnSync(
  process.execPath,
  ["--import", "./tools/typescript.js", "--test", "--test-reporter=spec", ...files],
  { cwd: resolve(import.meta.dirname, ".."), stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
