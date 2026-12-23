// Lists the files that would be committed, from .gitignore alone, so that the
// checks behave the same in a checkout and in a plain copy of the directory.
// Understands the forms our .gitignore uses: a top-level allowlist (`!/name`)
// and name patterns that apply at any depth.
import { readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";

export function listFiles(root: string): string[] {
  const allowed = new Set<string>();
  const ignored: string[] = [];
  for (const raw of readFileSync(join(root, ".gitignore"), "utf8").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line === "/*") continue;
    if (line.startsWith("!/")) allowed.add(line.slice(2).replace(/\/$/, ""));
    else ignored.push(line.replace(/\/$/, ""));
  }

  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (dir === "" && !allowed.has(entry.name)) continue;
      if (ignored.some((pattern) => matchesGlob(entry.name, pattern))) continue;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk("");
  return files.sort();
}
