// Builds the TypeScript into dist/. The source maps go to maps/, beside it:
// they are not published, as they would be more than half of the package. What
// only the tests and conformance checks reach is built into internal/.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type BuildOptions, build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const run = (command: string, args: string[]): void => {
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
};

for (const output of ["dist", "maps", "internal"])
  rmSync(join(root, output), { recursive: true, force: true });

// Type declarations stay one per source file; only the JavaScript is bundled.
run(process.execPath, [
  join(root, "node_modules/typescript/bin/tsc"),
  "-p",
  "tsconfig.build.json",
  "--emitDeclarationOnly",
]);

// What package.json exports says what to build. A target under the `node`
// condition is what a server runtime reads; any other is one file holding
// everything, for browsers, edge runtimes and bundlers. `#editor` is where the
// two differ.
//
// Every file read at the start costs a command-line tool time, so an entry point
// is bundled into as few as can be. On a server the editor is left to be read
// when it is first needed, which a bundler could not follow, hence `module`.
function targets(value: unknown, node = false): { file: string; node: boolean }[] {
  if (typeof value === "string") return value.endsWith(".js") ? [{ file: value, node }] : [];
  return Object.entries((value ?? {}) as object).flatMap(([condition, next]) =>
    targets(next, node || condition === "node"),
  );
}
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const all = Object.values(manifest.exports as object).flatMap((value) => targets(value));

const common: BuildOptions = {
  absWorkingDir: root,
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2023",
  external: ["node:*"],
  // Less to read at every start. Names stay, for stack traces.
  minifyWhitespace: true,
  minifySyntax: true,
  lineLimit: 120,
  sourcemap: true,
  logLevel: "warning",
};
const alias = (editor: string): Record<string, string> => ({
  "#editor": `./src/platform/${editor}.ts`,
});
const entries = (node: boolean) =>
  [...new Set(all.filter((target) => target.node === node).map(({ file }) => file))].map(
    (file) => ({
      in: `src/${source(file)}.ts`,
      out: file.slice(7, -3),
    }),
  );
// dist/standalone.js is dist/index.js with nothing left to read later.
const source = (file: string) => (file === "./dist/standalone.js" ? "index" : file.slice(7, -3));

await build({
  ...common,
  entryPoints: entries(false),
  outdir: "dist",
  alias: alias("static"),
});
// Splitting puts what the editor shares with the rest in one file, so that
// there is one copy of the reader and of each class.
await build({
  ...common,
  entryPoints: [...entries(true), { in: "src/editor.ts", out: "editor" }],
  outdir: "dist",
  splitting: true,
  alias: alias("lazy"),
});
await build({
  ...common,
  entryPoints: ["tools/internals.ts"],
  outdir: "internal",
  sourcemap: "inline",
});
// The same length, so that the source maps stay right.
for (const file of readdirSync(join(root, "dist"))) {
  if (!file.endsWith(".js")) continue;
  const path = join(root, "dist", file);
  const text = readFileSync(path, "utf8");
  if (/\bREQUIRE\b/.test(text)) writeFileSync(path, text.replace(/\bREQUIRE\b/g, "require"));
}
// The editor is read and compiled during the first edit, where short names are
// worth about half a millisecond. Its source map still holds the long ones.
await build({
  ...common,
  entryPoints: [join(root, "dist/editor.js")],
  outfile: "dist/editor.js",
  allowOverwrite: true,
  bundle: false,
  external: [],
  minify: true,
});
// Last, so that the second minification above can read the first one's map.
// Each map stays as deep below the root, which keeps its paths to src/ right.
for (const file of readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" })) {
  if (file.endsWith(".js")) {
    const path = join(root, "dist", file);
    const text = readFileSync(path, "utf8");
    writeFileSync(path, text.replace(/^\/\/# sourceMappingURL=.*\n/m, ""));
  } else if (file.endsWith(".js.map")) {
    mkdirSync(dirname(join(root, "maps", file)), { recursive: true });
    renameSync(join(root, "dist", file), join(root, "maps", file));
  }
}
