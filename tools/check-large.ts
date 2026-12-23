// Fails when a file too large for the repository would be committed.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { listFiles } from "./files.ts";

export const maxBytes = 512 * 1024;

export function findLargeFiles(root: string): string[] {
  return listFiles(root)
    .filter((path) => statSync(join(root, path)).size > maxBytes)
    .map((path) => `${path}: larger than ${maxBytes} bytes`);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const findings = findLargeFiles(resolve(process.argv[2] ?? "."));
  for (const finding of findings) console.log(finding);
  console.log(`large files: ${findings.length === 0 ? "none" : findings.length}`);
  process.exitCode = findings.length === 0 ? 0 : 1;
}
