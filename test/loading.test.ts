// What a program reads at its start, and what waits for the first document.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "oneyaml-loading-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(args: string[]): string {
  return execFileSync(process.execPath, args, { cwd: root, encoding: "utf8" }).trim();
}

/** The source files behind what was read from dist/ at each step. */
const script = `
  import { readFileSync } from "node:fs";
  import { registerHooks } from "node:module";
  const read = [];
  registerHooks({
    load(url, context, next) {
      if (url.includes("/dist/")) read.push(url);
      return next(url, context);
    },
  });
  const sources = () =>
    read.flatMap((url) => JSON.parse(readFileSync(new URL(url.replace("/dist/", "/maps/") + ".map"), "utf8")).sources)
      .map((source) => source.slice(source.lastIndexOf("src/") + 4));
  const { parse, parseAll, parseDocument, stringify, YAMLError } = await import("oneyaml");
  const steps = { files: read.length };
  parse(stringify({ a: 1 }));
  parseAll("a: 1");
  let fromParse;
  try { parse("a: ["); } catch (error) { fromParse = error; }
  steps.values = sources();
  parseDocument("a: 1").set(["a"], 2);
  steps.documents = sources();
  let fromDocument;
  try { parseDocument("a: ["); } catch (error) { fromDocument = error; }
  steps.oneClass = [fromParse, fromDocument].every((error) => error instanceof YAMLError);
  console.log(JSON.stringify(steps));
`;

interface Steps {
  files: number;
  values: string[];
  documents: string[];
  oneClass: boolean;
}

const editor = ["core/document.ts", "core/edit.ts", "core/patch.ts", "core/reparse.ts"];

test("reading and writing values does not read the editor", () => {
  const steps = JSON.parse(run(["--input-type=module", "-e", script])) as Steps;
  // The entry and what it shares with the editor: each file costs time.
  assert.equal(steps.files, 2);
  assert.ok(steps.values.includes("core/load.ts"), steps.values.join());
  assert.deepEqual(
    steps.values.filter((source) => editor.includes(source)),
    [],
  );
  assert.deepEqual(steps.documents.filter((source) => editor.includes(source)).sort(), editor);
  assert.ok(steps.oneClass);
});

// A bundler cannot follow a file that is read later, so it is given one without.
test("a bundled Node application can open documents", async () => {
  const outfile = join(scratch, "app.mjs");
  const entry = `
    import { parseDocument } from "oneyaml";
    const doc = parseDocument("a: 1");
    doc.set(["a"], 2);
    console.log(doc.toString());
  `;
  writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
  // With conditions of its own, esbuild takes what Node would read, and finds
  // the editor through the `require` in it.
  for (const conditions of [undefined, []]) {
    await build({
      stdin: { contents: entry, resolveDir: root },
      bundle: true,
      format: "esm",
      platform: "node",
      ...(conditions && { conditions }),
      outfile,
      logLevel: "silent",
    });
    assert.equal(run([outfile]), "a: 2");
  }
});

test("a global require, as `node -e` has one, is not used to find the editor", () => {
  const code = `import("oneyaml").then(({ parseDocument }) =>
    console.log(parseDocument("a: 1").toString()));`;
  assert.equal(run(["-e", code]), "a: 1");
});
