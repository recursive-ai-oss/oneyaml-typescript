# oneyaml

**Under development.** Nothing is published yet, and the API can still change.

**`JSON`-style YAML 1.2 and comment-preserving editing for TypeScript and
JavaScript, in one package.** Edit a file or apply a JSON Patch to it and only
what you touch changes.

[![Node 22.13+](https://img.shields.io/badge/node-22.13%2B-339933)](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/stability.md#runtimes)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)

On every file and task of our benchmark, on Node and on Bun, oneyaml is as fast as
the fastest of js-yaml, yaml and `Bun.YAML`, or faster.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/recursive-ai-oss/oneyaml-typescript/main/docs/img/speed-dark.svg">
  <img alt="Bar chart: how many times as long the fastest other library takes as oneyaml to load, dump and edit YAML files, on Node and on Bun." src="https://raw.githubusercontent.com/recursive-ai-oss/oneyaml-typescript/main/docs/img/speed-light.svg">
</picture>

[Full results, and how they were measured →](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/performance.md)

## Why oneyaml

- **Edits that keep your file.** An unedited document writes back byte for byte.
  An edit changes only what you touch, and comments elsewhere stay where they
  were
  ([editing](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/editing.md)).
- **JSON Patch and merge patch on YAML.** RFC 6902 and RFC 7396 patches apply to
  a YAML file all or nothing, and keep its layout
  ([patches](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/patches.md)).
- **Values you can predict.** `no` is a string, large integers keep every
  digit, and a repeated key is an error
  ([values](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/values.md)).
  So a value can hold a `bigint`, which `JSON.stringify` refuses, or a `Map`,
  which it writes as `{}`:
  [how to write JSON](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/values.md#writing-values-as-json).
- **Limits on by default.** Nesting, size and alias expansion are capped, and
  `limits: "untrusted"` tightens the caps for files from strangers
  ([limits](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/limits.md)).
- **Drop-in modules for js-yaml 4 and yaml 2.** Try them by changing one import.
  They don't follow
  [js-yaml 5](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/migrate-js-yaml.md#version-5),
  whose API differs. Common calls work as they are. Large integers, unknown tags
  and limits can behave differently, and some parts of the API throw. Read what
  differs from
  [js-yaml 4](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/migrate-js-yaml.md#differences-of-the-drop-in-module)
  or
  [yaml 2](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/migrate-yaml.md#differences-of-the-drop-in-module),
  and compare the results on your own files before you switch.
- **Plain TypeScript, no dependencies.** The same code runs on Node 22.13 or
  later, Bun, Deno, browsers and edge runtimes. To read files from strangers, use
  [a patched release of Node](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/limits.md#files-from-strangers).

## Install

```sh
npm install oneyaml
```

This works from the first release on. Until then `oneyaml` is not on npm.

## Quick start

Save this as `quick.mjs`. It reads YAML into values, then changes one value and
adds a key. The comments and every other byte stay.

```js
import { parse, parseDocument } from "oneyaml";

const text = `# deploy settings
name: api
replicas: 2   # raised by the release job
`;

// Read it into values.
console.log(parse(text));

// Edit it, and get the new text.
const doc = parseDocument(text);
doc.set(["replicas"], 3);
doc.set(["server", "port"], 8080);
console.log(doc.toString());
```

```sh
node quick.mjs
```

```text
{ name: 'api', replicas: 2 }
# deploy settings
name: api
replicas: 3   # raised by the release job
server:
  port: 8080
```

`bun quick.mjs` and `deno run quick.mjs` run the same file; they only print the
object on the first line in a slightly different layout.

- **An edit changes `doc` in memory, not a file.** To save it, write
  `doc.toString()` to the file yourself.
- **In TypeScript, `parse` returns `unknown`.** Check the value before you use it,
  or cast it if you know the file: `parse(text) as { replicas: number }`.
- `stringify` writes a value as YAML, and `parseAll` reads a file of several
  documents.

## Where to go

- **Tasks:**
  [editing a file](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/editing.md),
  [patches](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/patches.md),
  [limits and files from strangers](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/limits.md).
- **Reference:**
  [every function, option and error](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/api.md),
  [how YAML becomes JavaScript values, and back](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/values.md).
- **Moving from another library:**
  [js-yaml 4](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/migrate-js-yaml.md),
  [yaml 2](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/migrate-yaml.md).
- **Choosing a library:**
  [how oneyaml compares](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/comparison.md),
  including where the others are the better choice,
  [performance](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/performance.md),
  [conformance to YAML 1.2](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/conformance.md).
- **Releases:**
  [changelog](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/CHANGELOG.md),
  [stability and runtimes](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/docs/stability.md).
- **Contributing and security:**
  [CONTRIBUTING.md](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/CONTRIBUTING.md),
  [SECURITY.md](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/SECURITY.md),
  [CODE_OF_CONDUCT.md](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/CODE_OF_CONDUCT.md).
- **The oneyaml family:** oneyaml for
  [Rust](https://github.com/recursive-ai-oss/oneyaml-rust),
  [Go](https://github.com/recursive-ai-oss/oneyaml-go),
  [C#](https://github.com/recursive-ai-oss/oneyaml-csharp) and
  [Python](https://github.com/recursive-ai-oss/oneyaml-python).

## License

Licensed under either of
[Apache License, Version 2.0](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/LICENSE-APACHE)
or
[MIT license](https://github.com/recursive-ai-oss/oneyaml-typescript/blob/main/LICENSE-MIT)
at your option.
