// What gets published: few files, and nothing of Node in a browser or edge
// bundle.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import type * as api from "oneyaml";

const root = join(import.meta.dirname, "..");

async function bundle(
  platform: "browser" | "neutral" | "node",
  conditions: string[],
  entry = "oneyaml",
) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform,
    // Given an empty list, esbuild would leave out `module`.
    ...(conditions.length > 0 && { conditions }),
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  return { code: result.outputFiles[0]?.text ?? "", inputs: Object.keys(result.metafile.inputs) };
}

const nodeOnly = /node:|createRequire|\brequire\(|\bprocess\b/;

for (const [name, platform, conditions] of [
  ["browser", "browser", []],
  ["workerd", "neutral", ["workerd"]],
  ["edge-light", "neutral", ["edge-light"]],
  ["unknown runtime", "neutral", []],
] as const) {
  test(`a ${name} bundle has no Node built-ins`, async () => {
    const { code, inputs } = await bundle(platform, [...conditions]);
    assert.deepEqual(inputs, ["dist/standalone.js"]);
    assert.doesNotMatch(code, nodeOnly);
  });
}

test("a browser bundle reads, writes and edits", async () => {
  const { code } = await bundle("browser", []);
  const built = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as typeof api;
  assert.deepEqual(built.parse(built.stringify({ a: 1 })), { a: 1 });
  const doc = built.parseDocument("a: 1 # kept");
  doc.set(["a"], 2);
  assert.equal(doc.toString(), "a: 2 # kept");
});

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  exports: Record<string, string | Record<string, string>>;
};
const entries = Object.entries(manifest.exports).filter(([name]) => name !== "./package.json");

// Loading one entry point must not load another. For Node, a bundler is given
// the one file that has nothing to read later; what Node itself reads is checked
// in loading.test.ts.
for (const [name, targets] of entries) {
  test(`bundling oneyaml${name.slice(1)} for Node takes one file`, async () => {
    const { inputs } = await bundle("node", [], `oneyaml${name.slice(1)}`);
    const { module, node, default: other } = targets as Record<string, string>;
    assert.deepEqual(inputs, [(module ?? node ?? other)?.slice(2)]);
  });
}

test("a browser bundle drops what is not imported", async () => {
  const { outputFiles } = await build({
    stdin: { contents: 'export { Tagged } from "oneyaml";', resolveDir: root },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const code = outputFiles[0]?.text ?? "";
  assert.match(code, /Tagged/);
  assert.doesNotMatch(code, /Parser|Dumper/);
});

test("no source map is published, and no file names one", () => {
  const files = readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" });
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.doesNotMatch(file, /\.map$/);
    if (!file.endsWith(".js")) continue;
    assert.doesNotMatch(readFileSync(join(root, "dist", file), "utf8"), /sourceMappingURL/, file);
  }
});

test("what only the tests reach is not published", async () => {
  for (const [name] of entries) {
    const module = (await import(`oneyaml${name.slice(1)}`)) as Record<string, unknown>;
    for (const hidden of ["internals", "events", "reparse", "parseSyntax"]) {
      assert.ok(!(hidden in module), `${hidden} of ${name}`);
    }
  }
  const published = readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" });
  for (const file of published) {
    assert.doesNotMatch(file, /internal/);
    if (!file.endsWith(".js")) continue;
    const code = readFileSync(join(root, "dist", file), "utf8");
    assert.doesNotMatch(code, /\binternals\b|\beventLines\b|export\s*\{[^}]*\breparse\b/, file);
  }
});

// Entry points are bundled apart, so a class that two of them export would be
// two classes, and `instanceof` would fail between them.
// Classes of the `yaml` layer that share a name with another entry point's but
// are not copies of it: they have the shape `yaml` gives them.
const separate = new Set(["./compat/yaml YAMLError", "./compat/yaml Schema"]);

test("no two entry points export their own copy of the same thing", async () => {
  const seen = new Map<string, unknown>();
  for (const [name] of entries) {
    const module = (await import(`oneyaml${name.slice(1)}`)) as Record<string, unknown>;
    for (const [exported, value] of Object.entries(module)) {
      if (typeof value !== "function" || !/^[A-Z]/.test(exported)) continue;
      if (separate.has(`${name} ${exported}`)) continue;
      assert.equal(value, seen.get(exported) ?? value, `${exported} of ${name}`);
      seen.set(exported, value);
    }
  }
});

test("the package can be loaded with require()", () => {
  // A CommonJS script of its own, so that `require` is the one Node gives it.
  const script = `console.log(JSON.stringify(require("oneyaml").parse("a: 1")))`;
  const printed = execFileSync(process.execPath, ["--input-type=commonjs", "-e", script], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(printed.trim(), '{"a":1}');
});

test("the js-yaml layer has no Node built-ins", async () => {
  const { code, inputs } = await bundle("browser", [], "oneyaml/compat/js-yaml");
  assert.deepEqual(inputs, ["dist/compat/js-yaml/index.js"]);
  assert.doesNotMatch(code, nodeOnly);
});

test("the yaml layer has no Node built-ins", async () => {
  const { code, inputs } = await bundle("browser", [], "oneyaml/compat/yaml");
  assert.deepEqual(inputs, ["dist/compat/yaml/index.js"]);
  assert.doesNotMatch(code, /["']node:|createRequire|\brequire\(/);
  const built = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
    stringify(value: unknown): string;
  };
  assert.equal(built.stringify({ a: 1 }), "a: 1\n");
});
