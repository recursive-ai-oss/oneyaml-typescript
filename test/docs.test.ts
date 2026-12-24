// The documentation: its samples compile and print what it says, its links lead
// somewhere, and its table of limits has the numbers of the code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { transformSync } from "esbuild";
import { resolveLimits } from "./support.ts";

const root = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "oneyaml-docs-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const sampled = ["README.md", ...readdirSync(join(root, "docs")).map((name) => `docs/${name}`)]
  .filter((path) => path.endsWith(".md"))
  .sort();
const pages = [...sampled, "CHANGELOG.md", "CODE_OF_CONDUCT.md", "CONTRIBUTING.md", "SECURITY.md"];
const read = (path: string): string =>
  readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");

interface Sample {
  /** The page and the line its code starts on. */
  readonly name: string;
  readonly file: string;
  /** Whether it is plain JavaScript, which has to run as it stands. */
  readonly plain: boolean;
  readonly code: string;
  readonly output: string | undefined;
}

function samplesOf(path: string): Sample[] {
  const text = read(path);
  const blocks = /^```(ts|js)\n(.*?)^```\n(?:\n```sh\n[^`]*^```\n)?(?:\n+```text\n(.*?)^```$)?/gms;
  return Array.from(text.matchAll(blocks), (match) => {
    const line = text.slice(0, match.index).split("\n").length + 1;
    const file = `${path.replace(/\W/g, "-")}-${line}`;
    const [, language, code = "", output] = match;
    return { name: `${path}:${line}`, file, plain: language === "js", code, output };
  });
}

const samples = sampled.flatMap(samplesOf);

// The samples import the package by its name, as its users do, and the libraries
// they compare it with.
mkdirSync(join(scratch, "node_modules/@types"), { recursive: true });
symlinkSync(root, join(scratch, "node_modules/oneyaml"), "junction");
for (const name of ["js-yaml", "yaml", "@types/js-yaml", "@types/node"]) {
  symlinkSync(join(root, "node_modules", name), join(scratch, "node_modules", name), "junction");
}
writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
for (const { file, plain, code } of samples) {
  writeFileSync(join(scratch, `${file}.ts`), code);
  const script = plain ? code : transformSync(code, { loader: "ts" }).code;
  writeFileSync(join(scratch, `${file}.js`), script);
}

test("there are samples, and each shows what it prints", () => {
  assert.ok(samples.length > 0);
  for (const { name, output } of samples) assert.ok(output !== undefined, name);
});

test("the samples pass the type checker", () => {
  const options = {
    strict: true,
    noEmit: true,
    target: "es2023",
    module: "nodenext",
    types: ["node"],
  };
  const files = samples.map(({ file }) => `${file}.ts`);
  writeFileSync(
    join(scratch, "tsconfig.json"),
    JSON.stringify({ compilerOptions: options, files }),
  );
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  try {
    execFileSync(process.execPath, [tsc, "-p", scratch], { cwd: scratch, encoding: "utf8" });
  } catch (error) {
    assert.fail(String((error as { stdout?: unknown }).stdout ?? error));
  }
});

for (const { name, file, output = "" } of samples) {
  test(`${name} prints what it shows`, () => {
    const printed = execFileSync(process.execPath, [join(scratch, `${file}.js`)], {
      encoding: "utf8",
    });
    assert.equal(stripVTControlCharacters(printed).trimEnd(), output.trimEnd());
  });
}

/** The anchors GitHub gives the headings of a page. */
function anchorsOf(path: string): Set<string> {
  const prose = read(path).replace(/^```.*?^```$/gms, "");
  return new Set(
    Array.from(prose.matchAll(/^#+ (.+)$/gm), ([, heading = ""]) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replaceAll(" ", "-"),
    ),
  );
}

const repository = "https://github.com/recursive-ai-oss/oneyaml-typescript/blob/";
// npm keeps showing a version's README, so its links lead to that version's tag.
// The other pages are read in the repository, where main is current.
const { version } = JSON.parse(read("package.json")) as { version: string };
const refOf = (page: string): string => (page === "README.md" ? `v${version}` : "main");

for (const page of pages) {
  test(`the links of ${page} lead somewhere`, () => {
    const own = `${repository}${refOf(page)}/`;
    const prose = read(page).replace(/^```.*?^```$/gms, "");
    for (const [, target = ""] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (target.startsWith(repository)) {
        assert.ok(target.startsWith(own), `${target}: not at ${refOf(page)}`);
      }
      const local = target.startsWith(own);
      if (!local && /^[a-z]+:/.test(target)) continue;
      const [file = "", anchor] = (local ? target.slice(own.length) : target).split("#");
      const base = local ? root : dirname(join(root, page));
      const path = file === "" ? page : relative(root, join(base, file)).replaceAll("\\", "/");
      assert.ok(existsSync(join(root, path)), `${target}: no such file`);
      if (anchor !== undefined) {
        assert.ok(anchorsOf(path).has(anchor), `${target}: no such heading`);
      }
    }
  });
}

// npm shows the README by itself, without the files beside it.
test("the README has no relative links", () => {
  for (const [, target = ""] of read("README.md").matchAll(/\]\(([^)\s]+)\)/g)) {
    assert.match(target, /^(?:https:|#)/);
  }
});

test("the table of limits has the presets' numbers", () => {
  const MiB = 1024 * 1024;
  const show = (name: string, value: number): string => {
    if (value === Infinity) return "no cap";
    return name.endsWith("Bytes") ? `${value / MiB} MiB` : value.toLocaleString("en-US");
  };
  const presets = [resolveLimits("default"), resolveLimits("untrusted")];
  const page = read("docs/limits.md");
  const cells = (name: string): string[] | undefined =>
    page
      .split("\n")
      .find((line) => line.startsWith(`| \`${name}\` `))
      ?.split("|")
      .slice(3, 5)
      .map((cell) => cell.trim());
  for (const name of [
    "maxDepth",
    "maxInputBytes",
    "maxScalarBytes",
    "maxDocuments",
    "maxNumberDigits",
    "maxKeyCollisions",
  ] as const) {
    assert.deepEqual(
      cells(name),
      presets.map((preset) => show(name, preset[name])),
      name,
    );
  }
  for (const [name, field, own] of [
    ["maxAliasNodes", "aliasNodes", "the file's own"],
    ["maxAliasBytes", "aliasBytes", "the input"],
  ] as const) {
    const expected = presets.map(({ [field]: { factor, floor } }) => {
      return `${factor} times ${own}, at least ${show(name, floor)}`;
    });
    assert.deepEqual(cells(name), expected, name);
  }
});
