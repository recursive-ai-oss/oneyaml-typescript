# Comparison

How oneyaml compares with the YAML libraries that JavaScript projects use most:
[js-yaml](https://github.com/nodeca/js-yaml), [`yaml`](https://eemeli.org/yaml/)
and [`Bun.YAML`](https://bun.com/docs/runtime/yaml), which is built into Bun. We
wrote oneyaml, so we chose the criteria; corrections are welcome as issues.
Checked on 2026-12-23 with js-yaml 5.6.1 and 4.3.2, yaml 2.9.1 and Bun 1.5.0.

## Where the others are the better choice

**js-yaml**

- It already works for you. Your dependencies and tools probably install it
  anyway, and staying costs nothing.
- You need more than reading and writing: version 5 gives you its parse events and
  a syntax tree, and lets you define tags that build your own types while it
  reads. oneyaml gives you a `Tagged` value to turn into a type afterwards.
- You control the layout of what you write in detail: line width, quoting, the
  level where flow style starts, a sort function for keys.
- You support Node releases older than 22.13.

**yaml**

- You work with the parts of a document as nodes: read and change comments, set
  the style of one scalar, name anchors, visit every node. The document of
  oneyaml has values and paths only. The drop-in module for yaml 2,
  `oneyaml/compat/yaml`, has most of these nodes, but not all of the package.
- You build editors, linters or formatters. yaml has a lexer and a concrete syntax
  tree, and it goes on after an error and lists them all. oneyaml stops at the
  first.
- You want a whole file laid out afresh. yaml's `toString` does that, and
  oneyaml deliberately doesn't.
- You read files as YAML 1.1: yaml has a `version` option for it, which the
  drop-in module follows. (js-yaml 5 has a schema for it.)

**Bun.YAML**

- Your program runs only on Bun, and it only reads or writes values. It is built
  in, so there is nothing to install. It is also the closest to oneyaml in speed:
  loading a small file takes about as long ([Performance](performance.md)).
- You want to `import` a YAML file as a module, with hot reload, or have the
  bundler read it at build time.
- Memory is tight: to load or to dump 1 MB, oneyaml takes more of it than
  `Bun.YAML` ([Performance](performance.md#memory)).

**All three**

- They are used widely today. oneyaml is new.
- Each states that it passes the YAML test suite, so that is no reason to switch.
  [Conformance](conformance.md) has our results, with every case that we fail.

## Where oneyaml is the better choice

- **You change files that people also edit by hand,** and the diff must hold only
  your change ([Editing](editing.md)).
- **You apply a JSON Patch or a merge patch to YAML**
  ([Patches](patches.md)). None of the others has one built in.
- **Speed matters to you.** In our benchmark, oneyaml loads and dumps faster than
  js-yaml and yaml, and edits faster than yaml. We chose its files and tasks, and it
  doesn't cover start-up time ([Performance](performance.md)). Memory is measured
  separately, and there oneyaml doesn't win every task.
- **You read files from strangers** and want one setting that caps size, depth,
  aliases and numbers ([Limits](limits.md)).
- **Silent changes to values would hurt you.** Large integers stay exact, unknown
  tags are kept, and keys that a plain object would merge are not lost
  ([Values](values.md)).

## Side by side

|                                    | oneyaml                                 | js-yaml 5                                     | yaml 2                                         | Bun.YAML                 |
| ---------------------------------- | --------------------------------------- | --------------------------------------------- | ---------------------------------------------- | ------------------------ |
| Runs on                            | Node, Bun, Deno, browsers, edge         | Node, Bun, Deno, browsers                     | Node, Bun, Deno, browsers                      | Bun                      |
| An edit keeps the rest of the file | byte for byte                           | no comments                                   | comments and blank lines; the layout is redone | no documents             |
| JSON Patch, merge patch            | yes                                     | no                                            | no                                             | no                       |
| Nodes or a syntax tree             | in the drop-in module for yaml 2        | yes                                           | yes                                            | no                       |
| `<<` merges                        | with `merge: true`                      | with `mergeTag`                               | with `merge: true`                             | always                   |
| Dates                              | strings                                 | strings; `Date` with `timestampTag`           | strings; `Date` with a custom tag              | strings                  |
| Integers beyond ±(2^53 − 1)        | exact `bigint`                          | rounded                                       | rounded; `bigint` with `intAsBigInt`           | rounded                  |
| An unknown tag                     | kept as `Tagged`                        | an error                                      | a warning; the bare value                      | the bare value           |
| A repeated key                     | an error                                | an error                                      | an error                                       | the last one wins        |
| Several documents                  | `parseAll`                              | `loadAll`                                     | `parseAllDocuments`                            | `parse` returns an array |
| Limits you can set                 | [eight, and presets](limits.md#presets) | `maxDepth`, `maxAliases`, `maxTotalMergeKeys` | `maxAliasCount`                                | none                     |

js-yaml 4 differs from 5: `<<` merges and dates become a `Date` by default. It is
still widely used: about two thirds of js-yaml's npm downloads from 15 to 21
December 2026 were of version 4
([npm's counts for the last seven days](https://api.npmjs.org/versions/js-yaml/last-week),
read on 2026-12-23).

## Trying it

If you already use js-yaml 4 or yaml 2, the drop-in modules let you try oneyaml by
changing one import. They do not follow js-yaml 5, whose API and values differ
([what that means](migrate-js-yaml.md#version-5)). The guides list every known
difference: from
[js-yaml 4](migrate-js-yaml.md#differences-of-the-drop-in-module) and from
[yaml 2](migrate-yaml.md#differences-of-the-drop-in-module). Compare the results on
your own files before you switch.
