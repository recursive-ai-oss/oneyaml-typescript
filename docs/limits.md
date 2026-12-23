# Limits

How to bound what a YAML file can cost you, and what to do with files from
strangers.

A small file can ask for a lot: aliases that name aliases can stand for billions
of nodes, and nesting can go on for as long as the file does. So every read has
limits, on by default. They are far above what real files need. A read past one
throws a `YAMLLimitError`, whose message names the limit. The
[drop-in modules](#the-drop-in-modules) have errors of their own.

## Files from strangers

For any input you don't control, do three things:

1. **Pass `limits: "untrusted"`.**
2. **Set your own `maxInputBytes`,** as low as your data allows. Within the other
   limits, a larger file still takes more time and memory.
3. **Run a patched runtime.** On Node, that is 22.22.2, 24.14.1 or 25.8.2, or a
   later release of the same line, or any release from 26 on. Older ones can be
   slowed down with chosen keys, which no limit here catches. On Bun, keys can be
   made that slow it down and pass the limits, so a low `maxInputBytes` matters
   more there. We have not checked Deno for either weakness.
   [Keys that collide](#keys-that-collide) has the details.

```ts
import { parse, YAMLError } from "oneyaml";

function readUpload(text: string): unknown {
  return parse(text, { limits: { preset: "untrusted", maxInputBytes: 100_000 } });
}

const deep = "[".repeat(200) + "]".repeat(200);
try {
  readUpload(deep);
} catch (error) {
  if (!(error instanceof YAMLError)) throw error;
  console.log(error.name, error.code, error.line, error.column);
  console.log(error.message);
}
```

```text
YAMLLimitError limit 1 129
collections are nested deeper than maxDepth (line 1, column 129)
```

`parse`, `parseAll` and `parseDocument` take the same `limits` option, and so do
the drop-in modules.

Reading runs no code: a tag never builds an object of a class it names, and an
[unknown one](values.md#tags) is kept as a `Tagged` value. What you do with the
values is up to you:

- **Check the shape.** `parse` returns `unknown`. Before you use a value, check
  it with your own code or a schema library.
- **Expect every kind of value.** A stranger can send a `Map`, a `bigint`, a
  `Uint8Array` or a `Tagged` where you expect an object or a number.
- **Aliases share objects.** Two places of the result can be the same object, so
  changing one changes the other.
- **`__proto__` is an ordinary key.** Reading it sets a property of that name and
  leaves the prototype alone. Code of yours that copies keys with
  `target[key] = value` would not.
- **Cap the upload before you read it.** `maxInputBytes` is checked once the
  text is in memory.

[SECURITY.md](../SECURITY.md) says what the library promises and how to report a
problem.

## Presets

`limits` is the name of a preset, or an object that changes single limits:

```ts
import { parse } from "oneyaml";

const text = "name: api\n";
parse(text); // the default limits
parse(text, { limits: "untrusted" });
parse(text, { limits: { maxDepth: 50 } }); // default, but for one
parse(text, { limits: { preset: "untrusted", maxDocuments: 1 } });
parse(text, { limits: { maxInputBytes: Infinity } }); // no cap on this one
console.log(parse(text, { limits: "none" })); // no caps at all
```

```text
{ name: 'api' }
```

A misspelt name is a `TypeError`, so a typo can't leave you without a limit. Use
`"none"` only for files you trust.

| Limit              | What it caps                            | `"default"`                                 | `"untrusted"`                            |
| ------------------ | --------------------------------------- | ------------------------------------------- | ---------------------------------------- |
| `maxDepth`         | nesting of collections                  | 1,024                                       | 128                                      |
| `maxInputBytes`    | the whole input, in UTF-8               | 256 MiB                                     | 16 MiB                                   |
| `maxScalarBytes`   | one scalar or tag, in UTF-8             | 64 MiB                                      | 1 MiB                                    |
| `maxDocuments`     | documents in one stream                 | no cap                                      | 1,000                                    |
| `maxNumberDigits`  | digits in one integer                   | 4,300                                       | 4,300                                    |
| `maxKeyCollisions` | [keys that collide](#keys-that-collide) | no cap                                      | 128                                      |
| `maxAliasNodes`    | nodes that aliases add                  | 10 times the file's own, at least 1,000,000 | 2 times the file's own, at least 100,000 |
| `maxAliasBytes`    | text that aliases add                   | 10 times the input, at least 64 MiB         | 2 times the input, at least 8 MiB        |

The two alias limits grow with the file, so a large file that reuses its anchors
isn't refused. A number you set yourself applies as it is.

## What the alias limits count

- **`maxAliasNodes`** counts the nodes each alias stands for, as if they were
  written out. With `merge: true`, it counts the entries a `<<` adds too.
- **`maxAliasBytes`** counts UTF-8 bytes of text that a document stands for beyond
  what it holds. Each alias counts what it brings in: values, anchor names, and
  tags written out in full. So does each tag under a handle that `%TAG`
  declares, over the whole stream.

Under `"default"` each document of a stream has both limits to itself. `parseAll`
returns every document at once, so a stream of many small documents can reach
them once for each. Under `"untrusted"`, also with other values set beside it, all
documents of a stream share them.

An alias shares the object of its anchor, so `parse` itself copies nothing. The
limits count what the values cost code that walks them, such as
`JSON.stringify`, which writes out every place.

## Where each limit applies

| Call                         | Limits it uses                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `parse`, `parseAll`          | all                                                                                                                    |
| `parseDocument`              | all. What aliases add is counted later, when you read or copy it                                                       |
| `get`                        | the alias limits, for each call by itself                                                                              |
| `toJSON`                     | the alias limits, as `parseAll` counts them                                                                            |
| `set`, `patch`, `mergePatch` | the document's own. The result may not exceed `maxInputBytes`, and what a patch copies counts against the alias limits |
| `stringify`                  | `maxDepth` and the alias limits, for objects that appear more than once                                                |

## The drop-in modules

Both take `limits` with the presets above, and use the default limits without it.
They differ from the main API in what they do at a limit:

- **`oneyaml/compat/js-yaml`**, for js-yaml 4 and not 5, throws a `YAMLException`. Its `load` allows a depth
  of 100, as js-yaml does, unless you give a `maxDepth`
  ([details](migrate-js-yaml.md#limits)).
- **`oneyaml/compat/yaml`**, for yaml 2, reports a `YAMLParseError` with the code
  `RESOURCE_EXHAUSTION`, or throws a `ReferenceError` for aliases. An integer with
  too many digits stays a string, with a warning. `stringify` caps the depth of a
  value only if you pass `limits` ([details](migrate-yaml.md#limits)).

## Keys that collide

A file can hold keys chosen to land in the same bucket of JavaScript's hash
tables, which makes reading them take time that grows with the square of their
number. `maxKeyCollisions` refuses a mapping of 1,024 keys or more when, on
average, more than this many earlier keys share a bucket of V8's `Map` with each
of its keys. Strings longer than 16,383 characters are counted over the whole
input. The answer is the same on every runtime.

It has gaps you should know about:

- Many mappings of fewer than 1,024 such keys each still read several times
  slower than ordinary ones.
- It counts by V8's rules. Keys can be made that slow Bun down and pass.
- Tags and `%TAG` handles are not counted.
- Node without the fix for
  [CVE-2026-21717](https://nodejs.org/en/blog/vulnerability/march-2026-security-releases)
  hashes strings of digits predictably, which this limit doesn't catch.
  [Files from strangers](#files-from-strangers) names the releases that have it.
- It doesn't protect tables that your own code builds from the values.

## What limits do not cover

- **Memory held by a `YAMLDocument`.** It keeps the text and an index of it, so set
  `maxInputBytes` for files from strangers.
- **Time spent on input within the limits.** Tighten `maxInputBytes` if a
  request must finish quickly.
- **Your own code,** such as the `construct` function of a custom type in the
  drop-in for js-yaml 4, or nodes you build yourself in the one for yaml 2.
