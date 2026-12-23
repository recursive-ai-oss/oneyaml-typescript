# Migrating from js-yaml 4

**Using js-yaml 5?** The drop-in module follows version 4, not 5: read
[Version 5](#version-5) before you change the import.

How to move from [js-yaml](https://github.com/nodeca/js-yaml) 4: swap one import, or
move to the main API for YAML 1.2 values and edits that keep the file. You can do
the first now and the second file by file.

## What surprises people when reading

| In the file                       | `parse` of `oneyaml`                              | The drop-in module                   |
| --------------------------------- | ------------------------------------------------- | ------------------------------------ |
| `<<: *base`                       | an ordinary key, unless you pass `merge: true`    | merges, as js-yaml 4 does            |
| `2024-05-01`                      | a string                                          | a `Date`, as in js-yaml 4            |
| `yes`, `no`                       | strings                                           | the same, as in js-yaml 4            |
| `017`                             | 17                                                | the same, as in js-yaml 4            |
| an integer beyond ±(2^53 − 1)     | an exact `bigint`, which `JSON.stringify` refuses | the same; js-yaml rounds it          |
| both `1` and `"1"` as keys        | a `Map`, because a plain object would lose one    | an error, as in js-yaml 4            |
| an unknown tag, such as `!Ref`    | a `Tagged` value                                  | an error, as in js-yaml 4            |
| a repeated key                    | an error                                          | an error, as in js-yaml 4            |
| several documents                 | `parse` refuses them; use `parseAll`              | `load` refuses them, as in js-yaml 4 |
| `\|` or `>`, no line break at end | no final break: `"x"`                             | `"x\n"`, as in js-yaml 4             |

[Values](values.md) has the full rules of the main API.

```ts
import { parse } from "oneyaml";
import yaml from "oneyaml/compat/js-yaml";

const text = `
base: &base { port: 80 }
web:
  <<: *base
  released: 2024-05-01
`;
console.log(yaml.load(text));
console.log(parse(text));
console.log(parse(text, { merge: true }));
```

```text
{
  base: { port: 80 },
  web: { port: 80, released: 2024-05-01T00:00:00.000Z }
}
{
  base: { port: 80 },
  web: { '<<': { port: 80 }, released: '2024-05-01' }
}
{ base: { port: 80 }, web: { port: 80, released: '2024-05-01' } }
```

## Swap the import

```diff
-import yaml from "js-yaml";
+import yaml from "oneyaml/compat/js-yaml";
```

`load`, `loadAll`, `dump`, `Type`, `Schema`, the four schemas, `types` and
`YAMLException` follow js-yaml 4 (4.3.2), with the same load and dump options
except `listener`. The default import, named imports and `require()` all work,
and types written against `@types/js-yaml` are accepted. It is the same
TypeScript code on every runtime, browsers included.

`dump` writes the text js-yaml writes and `load` gives the values js-yaml gives,
apart from what is listed in [Differences](#differences-of-the-drop-in-module).
Before you switch, run both libraries on your own files and compare the values, the
errors and the text they write.

If you use js-yaml 5, read [Version 5](#version-5) first.

## Move to the main API

| js-yaml 4                                | oneyaml                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `yaml.load(text)`                        | `parse(text)`; add `merge: true` if your files use `<<`               |
| `yaml.loadAll(text)`                     | `parseAll(text)`                                                      |
| `yaml.loadAll(text, fn)`                 | `for (const value of parseAll(text)) fn(value)`                       |
| `yaml.dump(value)`                       | `stringify(value)`                                                    |
| `indent`, `sortKeys: true`               | the same names                                                        |
| `flowLevel: 0`                           | `flow: true`                                                          |
| `lineWidth: -1`, `noRefs: true`          | always so: nothing is folded, and shared objects are written in full  |
| `skipInvalid: true`                      | always so: functions and `undefined` are left out of mappings         |
| a `sortKeys` function                    | sort the entries yourself, for example into a `Map`                   |
| `new yaml.Type(...)`, `schema`           | [`Tagged` values](values.md#tags), which you turn into your own types |
| `json: true`, where the last key wins    | none: a repeated key is an error                                      |
| `maxDepth`, `maxTotalMergeKeys`          | [`limits`](limits.md): `maxDepth`, `maxAliasNodes`                    |
| `YAMLException`                          | `YAMLError`, with `code`                                              |
| `error.reason`, `error.mark.line` from 0 | `error.message`, `error.line` from 1                                  |

Watch for these when you switch:

- `load("")` gives `undefined`, and `parse("")` gives `null`.
- `stringify` throws on a cycle, where `dump` writes an anchor and an alias.
- `stringify` writes a `Date` as a quoted string, and `parse` gives a string back.
- An option that a call doesn't take is a `TypeError`, not ignored.

### Changing a file

With js-yaml, a program that changes a file loads it and dumps it again, which
loses the comments and the layout. A `YAMLDocument` keeps them:

```ts
import yaml from "js-yaml";
import { parseDocument } from "oneyaml";

const text = "# public port\nport:   80   # http\ntags: [web, api]\n";

const config = yaml.load(text) as { port: number };
config.port = 8080;
console.log(yaml.dump(config));

const doc = parseDocument(text);
doc.set(["port"], 8080);
console.log(doc.toString());
```

```text
port: 8080
tags:
  - web
  - api

# public port
port:   8080   # http
tags: [web, api]
```

[Editing](editing.md) has the rules.

## Differences of the drop-in module

### Limits

js-yaml 4 has no limit on aliases; this library's limits stay on. An input that
hits one can raise it with the extra `limits` option, which takes what the
[main API](limits.md#presets) takes:

```ts
import yaml from "oneyaml/compat/js-yaml";

const text = "name: api\n";
const limits = { maxAliasNodes: 5_000_000, maxAliasBytes: 500_000_000 };
console.log(yaml.load(text, { limits }));
console.log(yaml.load(text, { limits: "untrusted" }));
```

```text
{ name: 'api' }
{ name: 'api' }
```

- Aliases may not expand to more than a budget of nodes and bytes.
- `loadAll` returns every document at once, so on the default limits a stream of
  many small documents can expand to the alias limits once for each of them.
  `limits: "untrusted"` holds all of them to one.
- An integer may have at most 4300 digits (`maxNumberDigits`).
- `dump` refuses values nested deeper than 1024 (`maxDepth`), and with `noRefs`,
  shared objects that would expand past the alias budgets.
- `load` keeps js-yaml's `maxDepth` of 100 and `maxTotalMergeKeys` of 10000.
  `maxDepth` counts collections only, so it accepts one or two levels more than
  js-yaml does.

### Loading

| Input                                               | js-yaml 4                            | Here                              |
| --------------------------------------------------- | ------------------------------------ | --------------------------------- |
| `-.5`, `+.5`                                        | a string                             | a number, as YAML 1.2 says        |
| an integer beyond ±(2^53 − 1)                       | a rounded number                     | an exact `bigint`                 |
| `2001-02-30`                                        | 2 March                              | the string: there is no such date |
| a year from 0000 to 0099                            | 1900 to 1999                         | that year                         |
| `!` on an empty node                                | `null`                               | `""`                              |
| a tag on an empty node before `---`                 | `null`                               | the tag applies                   |
| `<<: [[...]]`, a sequence inside the merge list     | merges its indexes                   | an error                          |
| `? <<`                                              | a key named `<<`                     | a merge                           |
| `&a x` again inside a collection also anchored `&a` | `*a` may give the outer node         | the latest anchor                 |
| `- ` items under an empty item                      | may move to the wrong sequence       | stay where they are               |
| bytes (a `Buffer`)                                  | replaced characters where ill-formed | an error                          |

YAML 1.2 decides what is valid:

- Valid YAML that js-yaml refuses is read, for example a lone `:` (a `null` key
  and value) and a key such as `---: 1`.
- Invalid YAML that js-yaml accepts is refused, for example a block mapping or
  sequence that starts on the `---` line, a comment with no space before `#`, an
  anchor with no space after its name, a line indented between two levels,
  unpaired surrogates written as `\ud800` escapes, and a byte order mark inside a
  document.
- As js-yaml does, lines of a flow collection or quoted string that are indented
  too little are accepted, with the warning `deficient indentation`.

### Errors

Errors are `YAMLException`s with `reason`, `mark` and message as in js-yaml. The
wording and position of **syntax errors** are this library's, and an error about
a tag, alias or key points at where that node starts, where js-yaml often points
after it. Code that compares message text needs updating.

`listener` is refused with an error: it exposes the internal state of js-yaml's
parser.

### Dumping

The text differs only where js-yaml's would not read back as the same value:

| Value                                                              | js-yaml 4 writes                                | Here                |
| ------------------------------------------------------------------ | ----------------------------------------------- | ------------------- |
| the string `...`                                                   | `...`, which reads as nothing                   | `'...'`             |
| a root string over lines that starts with a space or an empty line | a block scalar that reads back with more spaces | a double-quoted one |
| an integer number beyond ±(2^53 − 1)                               | digits, which read as a `bigint`                | with `.0`           |
| a `bigint`                                                         | an error                                        | its digits          |
| `new Uint8Array(0)`                                                | `!!binary AAAA`, three bytes                    | `!!binary ''`       |
| `"a:]"` and the like in flow style                                 | unquoted                                        | quoted              |
| keys under `condenseFlow` that need quoting                        | `"'1'":2`                                       | `'1':2`             |
| the `empty` null style at the root or in `[]`                      | nothing                                         | `null`              |
| a repeated object of a custom type                                 | `!tag *ref_0`                                   | `*ref_0`            |
| `noArrayIndent` below a key longer than 1024                       | invalid YAML                                    | indented            |
| a repeated mapping whose every entry is left out                   | `&ref_0{}`, invalid YAML                        | `&ref_0 {}`         |
| an invalid `Date`                                                  | `RangeError`                                    | `YAMLException`     |

Strings such as `-.5` that are numbers here are quoted.

### Version 5

js-yaml 5 has a different API, which this module does not follow. Code written
for it would miss, among other things, its event and AST functions (such as
`parseEvents`, `eventsToAst` and `present`), its own tag definitions and schema
types, and its default of `CORE_SCHEMA` for loading (here, as in version 4, the
default is `DEFAULT_SCHEMA`, with timestamps and merge keys). Pass
`{ schema: yaml.CORE_SCHEMA }` for that.

### After 4.3.2

js-yaml 4.3.3 shortens sequence keys past 20 items and refuses binary keys, to
bound their cost. Here the alias budgets bound it, and keys are kept whole.
