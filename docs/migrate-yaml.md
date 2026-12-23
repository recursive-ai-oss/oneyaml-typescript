# Migrating from yaml 2

How to move from [`yaml`](https://eemeli.org/yaml/) 2: swap one import, or move to the
main API, which is smaller and edits by path. You can do the first now and the
second file by file.

## What surprises people when reading

| In the file                       | `parse` of `oneyaml`                              | The drop-in module                                   |
| --------------------------------- | ------------------------------------------------- | ---------------------------------------------------- |
| `<<: *base`                       | an ordinary key, unless you pass `merge: true`    | the same, as in yaml                                 |
| `2024-05-01`, `yes`, `no`         | strings                                           | the same, as in yaml                                 |
| `017`                             | 17                                                | the same, as in yaml                                 |
| an integer beyond ±(2^53 − 1)     | an exact `bigint`, which `JSON.stringify` refuses | the same; yaml rounds it unless `intAsBigInt` is set |
| both `1` and `"1"` as keys        | a `Map`, because a plain object would lose one    | one entry, the last, as in yaml                      |
| an unknown tag, such as `!Ref`    | a `Tagged` value                                  | `parse` throws; yaml warns and gives the bare value  |
| a repeated key                    | an error                                          | an error, as in yaml                                 |
| several documents                 | `parse` refuses them; use `parseAll`              | `parse` refuses them, as in yaml                     |
| `\|` or `>`, no line break at end | no final break: `"x"`                             | `"x\n"`, as in yaml                                  |

[Values](values.md) has the full rules of the main API.

```ts
import { parse } from "oneyaml";
import YAML from "oneyaml/compat/yaml";

const text = "id: 9007199254740993\n1: number\n'1': string\n";
console.log(YAML.parse(text));
console.log(parse(text));
```

```text
{ '1': 'string', id: 9007199254740993n }
Map(3) { 'id' => 9007199254740993n, 1 => 'number', '1' => 'string' }
```

## Swap the import

```diff
-import YAML, { parse, parseDocument, stringify } from "yaml";
+import YAML, { parse, parseDocument, stringify } from "oneyaml/compat/yaml";
```

`parse`, `stringify`, `parseDocument`, `parseAllDocuments`, `Document`, the node
classes (`Scalar`, `YAMLMap`, `YAMLSeq`, `Pair`, `Alias`) with their `is…`
checks, `visit`, `visitAsync`, `LineCounter`, `YAMLError`, `YAMLParseError` and
`YAMLWarning` follow yaml 2 (2.9.1), with its parse, document, schema, create,
`toJS` and `toString` options. The default import, named imports and `require()`
all work, and types written for `yaml` are accepted. It runs in Node, Bun, Deno
and browsers.

`parse` gives the values yaml gives, `stringify` and a `Document` you built give
the text yaml gives, apart from what is listed in
[Differences](#differences-of-the-drop-in-module). Before you switch, run both
libraries on your own files and compare the values, the errors and the text they
write.

### A parsed document keeps its text

yaml's `toString` lays the whole document out again. Here it returns the source,
with only what you changed written anew: comments, blank lines, indentation,
quoting, flow spacing and line endings elsewhere stay as they were.

```ts
import * as original from "yaml";
import { parseDocument } from "oneyaml/compat/yaml";

const text = "a:    1   # one\nb: [x,y]\n";

const before = original.parseDocument(text);
before.set("a", 2);
console.log(String(before));

const after = parseDocument(text);
after.set("a", 2);
console.log(String(after));
```

```text
a: 2 # one
b: [ x, y ]

a:    2   # one
b: [x,y]
```

- New entries follow the document's indentation.
- Formatting options such as `indent`, `lineWidth` or `singleQuote` apply to new
  and changed text only. `collectionStyle: "block"` or `"flow"` lays out the
  whole document.
- An entry that changes its kind (a scalar becomes a collection) or its comments
  is written anew, with the comments its nodes hold.
- The whole document is written as yaml would write it when its root is replaced
  or emptied, or when its own comments or directives change.

A test that compares the output of `toString` with yaml's re-layout of an input
will see the difference.

## Move to the main API

| yaml                                                        | oneyaml                                                               |
| ----------------------------------------------------------- | --------------------------------------------------------------------- |
| `parse(text)`, `parse(text, { merge: true })`               | the same                                                              |
| `parse(text, { mapAsMap: true })`                           | `parse(text, { maps: true })`                                         |
| `parseAllDocuments(text).map((doc) => doc.toJS())`          | `parseAll(text)`                                                      |
| `parse(text, reviver)`                                      | walk the result                                                       |
| `customTags`                                                | [`Tagged` values](values.md#tags), which you turn into your own types |
| `stringify(value)`                                          | the same                                                              |
| `indent`, `sortMapEntries: true`, `collectionStyle: "flow"` | `indent`, `sortKeys: true`, `flow: true`                              |
| `lineWidth: 0`, `aliasDuplicateObjects: false`              | always so: nothing is folded, and shared objects are written in full  |
| `parseDocument(text)`                                       | the same name; the [`YAMLDocument`](editing.md) is another class      |
| `doc.getIn(["a", "b"])`                                     | `doc.get(["a", "b"])`, which returns plain values, not nodes          |
| `doc.get("a")`, `doc.set("a", 1)`, `doc.has("a")`           | `doc.get(["a"])`, `doc.set(["a"], 1)`, `doc.has(["a"])`               |
| `doc.setIn(["a", "b"], 1)`                                  | `doc.set(["a", "b"], 1)`                                              |
| `doc.deleteIn(["a", "b"])`                                  | `doc.delete(["a", "b"])`                                              |
| `doc.toJS()`, `String(doc)`                                 | `doc.get([])`, `doc.toString()`                                       |
| nodes, `visit`, comments as properties                      | none: keep the drop-in module for these                               |
| `doc.errors`, `YAMLParseError`                              | thrown, as a `YAMLError`                                              |
| `error.code`, `error.linePos[0]`                            | `error.code` (other values), `error.line`, `error.column`             |

Watch for these when you switch:

- `parseDocument` throws on a file with errors, where yaml collects them in
  `doc.errors`.
- `delete` returns `false` also where a parent is missing, where `deleteIn`
  throws.
- A path follows aliases when it reads. `getIn` does not.
- `stringify` quotes strings that YAML 1.1 reads as something else, such as `yes`
  and dates, and throws on a cycle.
- `stringify(undefined)` is a `TypeError`, where yaml returns `undefined`.
- An option that a call doesn't take is a `TypeError`, not ignored.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument("server:\n    port: 80   # http\nold: true\n");
doc.set(["server", "port"], 8080);
doc.set(["server", "host"], "::1");
doc.delete(["old"]);
console.log(doc.get([]));
console.log(doc.toString());
```

```text
{ server: { port: 8080, host: '::1' } }
server:
    port: 8080   # http
    host: '::1'
```

## Differences of the drop-in module

### Not supported

Each of these throws an error that names it: `CST`, `Lexer`, `Parser`,
`Composer`, `Schema` objects, `keepSourceTokens`, `stringKeys`, `compat`,
`onTagObj`, `setSchema(null)`, custom tags with `createNode` or `nodeClass`, and
the custom tag names other than `binary`, `floatTime`, `intTime`, `merge`,
`omap`, `pairs`, `set` and `timestamp`.

Tools built on the CST layer, such as `yaml-eslint-parser`, need `yaml` itself.

### Values

| Input                          | yaml                        | Here                                 |
| ------------------------------ | --------------------------- | ------------------------------------ |
| an integer beyond ±(2^53 − 1)  | a rounded number            | an exact `bigint`                    |
| a tag the schema does not have | a warning and the bare text | `parse` and `toJS` throw the warning |
| `!!float 1`                    | the string, with a warning  | the number, as YAML 1.2 says         |
| `e3` under `version: "1.1"`    | `NaN`                       | the string                           |

With an unknown tag, the document still opens, keeps the tag and can be edited.
`logLevel: "error"` or `"silent"` gives yaml's bare value. Under the `failsafe`
and `json` schemas this includes standard tags such as `!!int` that they lack.
Name your tags in `customTags` to read them.

### Valid input

Input is read as YAML 1.2.2, strictly, whatever `strict` says. Refused here and
read by yaml: control characters, `{a:{}}` (a space must follow the `:`),
`\ud800` escapes with no pair, a byte order mark inside a document, a repeated
`%YAML` directive and malformed tags. Read here and refused by yaml: lines ended
by a lone CR, and a byte order mark at the start of the stream.

### Limits

`parse`, `parseDocument`, `parseAllDocuments`, `new Document` and `stringify`
take `limits`, an option `yaml` does not have. It is the option of the main API,
with the same [presets, names and numbers](limits.md#presets): `"default"`,
`"untrusted"`, `"none"`, or an object that changes single limits. The default
limits hold if you leave it out. A misspelt name is a `TypeError`. A document
keeps the limits it was made with.

```ts
import { parse, YAMLParseError } from "oneyaml/compat/yaml";

const deep = "[".repeat(200) + "]".repeat(200);
parse(deep); // within the default limits
parse(deep, { limits: { preset: "untrusted", maxDepth: 500 } });
try {
  parse(deep, { limits: "untrusted" });
} catch (error) {
  if (!(error instanceof YAMLParseError)) throw error;
  console.log(error.code);
}
```

```text
RESOURCE_EXHAUSTION
```

- **Reading** holds all of them. Input past a limit on its shape gives a
  `YAMLParseError` with the code `RESOURCE_EXHAUSTION`: `parse` throws it, and a
  document has it in `errors`. An integer with too many digits stays a string,
  with a warning.
- **Aliases** are counted when a document is turned into values, by `parse` or
  `toJS`. They count nodes and the bytes of values, anchor names and tags. Past a
  limit, the call throws a `ReferenceError`, as `yaml` does for `maxAliasCount`.
  That option works as in `yaml`, and the two alias limits hold whatever it says.
- **Under `"untrusted"`** all documents of one stream share the two alias limits,
  however many calls read them. Each document counts once, so reading it again
  costs nothing. Otherwise each document has its own.
- **Writing** holds `maxDepth` and the two alias limits, for a value that is
  turned into nodes: by `stringify`, `new Document`, `createNode`, or when a
  plain value you set is written. The alias limits bound what one object written
  many times with `aliasDuplicateObjects: false` may add. Without `limits` a value
  may be of any depth. Nodes you build or move yourself are written as they are.
- The other limits are about input, and do not apply to writing.

### Errors

- Reading stops at the first syntax error: `errors` holds that one, the contents
  hold what came before it, and later documents of the stream are not read.
- Syntax errors have this parser's messages and positions, and their `code` is
  not always the one yaml picks. `DUPLICATE_KEY`, `MULTIPLE_DOCS` and
  `TAG_RESOLVE_FAILED` match.
- An alias with no anchor before it in an unchanged document does not stop
  `toString`, which returns the source.

### Writing

- Control characters that yaml leaves bare in a double-quoted string are escaped.
- A string with an unpaired surrogate is a `TypeError`.

### Smaller differences

- A comment beside a tag or anchor, on an empty key, or between a flow entry and
  its comma can be attached to the neighbouring node, which shows in
  `commentBefore` and `comment` and where such a document is written anew.
- A `!!omap` is a sequence of single-entry maps: `toJS` gives a `Map`, but `get`
  and `set` take an index, not a key.
