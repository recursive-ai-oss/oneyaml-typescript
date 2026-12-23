// Checks what `npm pack` would publish: the built library and its licences,
// nothing else, and no dependency on anything.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const allowed = /^(package\.json|README\.md|LICENSE-APACHE|LICENSE-MIT|dist\/.+\.(js|d\.ts))$/;
const required = ["README.md", "LICENSE-APACHE", "LICENSE-MIT", "dist/index.d.ts"];

// As semver.org gives it: no leading zeros, then a pre-release and build data.
const number = "(?:0|[1-9]\\d*)";
const part = `(?:${number}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)`;
const semver = new RegExp(
  `^${number}(?:\\.${number}){2}(?:-${part}(?:\\.${part})*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`,
);

interface Manifest {
  version?: string;
  license?: string;
  private?: boolean;
  dependencies?: object;
  peerDependencies?: object;
  optionalDependencies?: object;
  exports?: unknown;
  imports?: unknown;
}

function targets(value: unknown): string[] {
  if (typeof value === "string") return [value.replace(/^\.\//, "")];
  return Object.values((value ?? {}) as object).flatMap(targets);
}

export function checkPackage(manifest: Manifest, files: string[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    if (!allowed.test(file)) problems.push(`unexpected file: ${file}`);
  }
  for (const file of [...required, ...targets(manifest.exports), ...targets(manifest.imports)]) {
    if (!files.includes(file)) problems.push(`missing file: ${file}`);
  }
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
    if (Object.keys(manifest[field] ?? {}).length > 0) problems.push(`unexpected ${field}`);
  }
  if (manifest.license !== "MIT OR Apache-2.0") problems.push("wrong licence");
  // Kept from publishing until it has a version to publish.
  const { private: held, version = "" } = manifest;
  const unreleased = held === true && version === "0.0.0";
  const release = held === undefined && version !== "0.0.0" && semver.test(version);
  if (!unreleased && !release) {
    problems.push("the package must be private at 0.0.0, or have a version and no private field");
  }
  return problems;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const root = resolve(process.argv[2] ?? ".");
  const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const [pack] = JSON.parse(output) as [{ files: { path: string }[] }];
  const files = pack.files.map((file) => file.path);
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as Manifest;
  const problems = checkPackage(manifest, files);
  for (const problem of problems) console.log(problem);
  console.log(`package: ${files.length} files, ${problems.length} problems`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
