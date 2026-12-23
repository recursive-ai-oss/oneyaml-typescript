// Fails when a file of this public repository carries internal text.
//
// Private terms are not written here. They are read from the file named by
// PUBLICTEXT_PATTERNS: one regular expression per line, blank lines and lines
// starting with "#" ignored. A line starting with "prose:" is matched only in
// comments and Markdown, for short names that are ordinary identifiers in
// code. Without the file only the built-in checks run.
import { readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { listFiles } from "./files.ts";

export interface Patterns {
  anywhere: RegExp[];
  prose: RegExp[];
}

// Home directories and scratch paths belong to one machine. Spelt in pieces
// so that this file passes its own check.
const localPath = new RegExp(["/(?:home", "Users)/[a-z_][a-z0-9_.-]*/"].join("|"));
const commitHash = /\b[0-9a-f]{40}\b/;
const provenance = /revision|provenance|uses:|reverts commit|rev\s*=/i;
// Lock files are generated and full of hashes; licences are fixed text.
const skipped = /(^|\/)(package-lock\.json|LICENSE-APACHE|LICENSE-MIT)$/;

export function readPatterns(text: string): Patterns {
  const patterns: Patterns = { anywhere: [], prose: [] };
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (line === "" || line.startsWith("#")) continue;
    // The files are shared with checkers whose syntax allows a leading (?i).
    const source = line.replace(/^prose:\s*/, "");
    const insensitive = source.startsWith("(?i)");
    const pattern = new RegExp(source.replace(/^\(\?i\)/, ""), insensitive ? "i" : "");
    (line.startsWith("prose:") ? patterns.prose : patterns.anywhere).push(pattern);
  }
  return patterns;
}

/** The part of each line that is prose: comments, or all of a Markdown file. */
function prose(path: string, lines: string[]): string[] {
  const extension = extname(path);
  if (extension === ".md") return lines;
  if (![".ts", ".js", ".mjs"].includes(extension)) {
    return lines.map((line) => (line.includes("#") ? line.slice(line.indexOf("#")) : ""));
  }
  let inBlock = false;
  return lines.map((line) => {
    const start = inBlock ? 0 : line.search(/\/[/*]/);
    if (start < 0) return "";
    const text = line.slice(start);
    inBlock = (inBlock || text.startsWith("/*")) && !text.includes("*/");
    return text;
  });
}

export function checkPublicText(root: string, patterns: Patterns): string[] {
  const findings: string[] = [];
  for (const path of listFiles(root)) {
    if (skipped.test(path)) continue;
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    const comments = prose(path, lines);
    lines.forEach((line, index) => {
      let match = [localPath, ...patterns.anywhere].map((p) => p.exec(line)).find(Boolean)?.[0];
      match ??= patterns.prose.map((p) => p.exec(comments[index] ?? "")).find(Boolean)?.[0];
      if (match === undefined && commitHash.test(line) && !provenance.test(line)) {
        match = "commit hash outside a provenance line";
      }
      if (match !== undefined) {
        findings.push(`${path}:${index + 1}: ${match}: ${line.trim().slice(0, 100)}`);
      }
    });
  }
  return findings;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const file = process.env.PUBLICTEXT_PATTERNS;
  const patterns = readPatterns(file ? readFileSync(file, "utf8") : "");
  if (file && patterns.anywhere.length + patterns.prose.length === 0) {
    throw new Error("PUBLICTEXT_PATTERNS names a file without patterns");
  }
  if (!file) console.log("public text: PUBLICTEXT_PATTERNS is not set, built-in checks only");
  const findings = checkPublicText(resolve(process.argv[2] ?? "."), patterns);
  for (const finding of findings) console.log(finding);
  console.log(`public text: ${findings.length === 0 ? "clean" : `${findings.length} findings`}`);
  process.exitCode = findings.length === 0 ? 0 : 1;
}
