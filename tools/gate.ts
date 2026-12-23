// The one command that must pass before a pull request is merged.
//
// Needs `npm ci`, and Bun and Deno on PATH (or named by the BUN and DENO
// environment variables).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const env = process.env;

const node = process.execPath;
const tool = (name: string): string[] => ["--import", "./tools/typescript.js", `tools/${name}.ts`];
const bun = env.BUN ?? "bun";
const deno = env.DENO ?? "deno";
const bin = (path: string): string => `node_modules/${path}`;

function run(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
  if (result.error) console.log(`${command}: ${result.error.message}`);
  return result.status === 0;
}

const denoRun = ["run", "--no-prompt", "--allow-read"];
const steps: [string, () => boolean][] = [
  // First, because the tests are type-checked against the built package.
  ["build", () => run(node, tool("build"))],
  ["type check", () => run(node, [bin("typescript/bin/tsc"), "-p", "tsconfig.json"])],
  ["lint and format", () => run(node, [bin("@biomejs/biome/bin/biome"), "ci", "."])],
  ["tests", () => run(node, tool("test"))],
  ["load on Node", () => run(node, ["tools/smoke.mjs"])],
  ["load on Bun", () => run(bun, ["tools/smoke.mjs"])],
  ["load on Deno", () => run(deno, [...denoRun, "tools/smoke.mjs"])],
  ["package contents", () => run(node, tool("check-package"))],
  ["public text", () => run(node, tool("publictext"))],
  ["large files", () => run(node, tool("check-large"))],
];

const failed: string[] = [];
for (const [name, step] of steps) {
  console.log(`\n== ${name}`);
  const ok = step();
  console.log(`-- ${name}: ${ok ? "ok" : "FAILED"}`);
  if (!ok) failed.push(name);
  if (!ok && name === "build") break;
}
console.log(`\ngate: ${failed.length === 0 ? "passed" : `FAILED: ${failed.join(", ")}`}`);
process.exitCode = failed.length === 0 ? 0 : 1;
