// The repository checks must fail on what they are there to catch.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { findLargeFiles, maxBytes } from "../tools/check-large.ts";
import { checkPackage } from "../tools/check-package.ts";
import { listFiles } from "../tools/files.ts";
import { checkPublicText, readPatterns } from "../tools/publictext.ts";

const scratch = mkdtempSync(join(tmpdir(), "oneyaml-checks-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function tree(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  const all = { ".gitignore": "/*\n!/.gitignore\n!/src/\n*.tgz\n", ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("only what .gitignore allows is checked", () => {
  const root = tree("list", { "src/a.ts": "", "src/b.tgz": "", "notes.txt": "" });
  assert.deepEqual(listFiles(root), [".gitignore", "src/a.ts"]);
});

test("the large-file check fails on a large file", () => {
  const root = tree("large", {
    "src/ok": "x".repeat(maxBytes),
    "src/big": "x".repeat(maxBytes + 1),
  });
  assert.deepEqual(findLargeFiles(root), [`src/big: larger than ${maxBytes} bytes`]);
});

test("the public-text check fails on internal text", () => {
  // The planted text is spelt in pieces so that this file stays clean.
  const hash = "0123456789".repeat(4);
  const root = tree("text", {
    "src/path.ts": `const x = "${"/ho"}me/someone/file";`,
    "src/hash.ts": `// fixed in ${hash}\n// revision ${hash}`,
    "src/term.ts": "const secretword = 1; // fine in code\n// about the secretword\n",
    "src/any.ts": "const Hidden = 2;",
  });
  const patterns = readPatterns("# comment\nprose: secretword\n(?i)\\bhidden\\b\n");
  assert.deepEqual(
    checkPublicText(root, patterns).map((finding) => finding.split(":").slice(0, 2).join(":")),
    ["src/any.ts:1", "src/hash.ts:1", "src/path.ts:1", "src/term.ts:2"],
  );
});

test("the package check fails on a stray file or a dependency", () => {
  const files = ["package.json", "README.md", "LICENSE-APACHE", "LICENSE-MIT", "dist/index.d.ts"];
  const manifest = { license: "MIT OR Apache-2.0", private: true, version: "0.0.0" };
  assert.deepEqual(checkPackage(manifest, files), []);
  assert.deepEqual(
    checkPackage({ ...manifest, dependencies: { a: "1" }, exports: "./dist/index.js" }, [
      ...files,
      "notes.txt",
    ]),
    ["unexpected file: notes.txt", "missing file: dist/index.js", "unexpected dependencies"],
  );
});

test("the package is private until it has a version to publish", () => {
  const files = ["package.json", "README.md", "LICENSE-APACHE", "LICENSE-MIT", "dist/index.d.ts"];
  const license = "MIT OR Apache-2.0";
  const problems = (fields: { private?: boolean; version?: string }) =>
    checkPackage({ license, ...fields }, files);
  const refused = ["the package must be private at 0.0.0, or have a version and no private field"];

  assert.deepEqual(problems({ private: true, version: "0.0.0" }), []);
  for (const version of ["0.1.0", "1.0.0", "1.0.0-rc.1", "2.3.4+build.5"]) {
    assert.deepEqual(problems({ version }), [], version);
    // Ready by its version and still held back.
    assert.deepEqual(problems({ private: true, version }), refused, version);
  }
  // Free to be published with no version.
  assert.deepEqual(problems({ version: "0.0.0" }), refused);
  for (const version of ["1.0", "v1.0.0", "01.0.0", "1.0.0-01", ""]) {
    assert.deepEqual(problems({ version }), refused, version);
  }
  assert.deepEqual(problems({}), refused);
  assert.deepEqual(problems({ private: false, version: "1.0.0" }), refused);
});
