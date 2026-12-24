# API reference

Every name that the module `oneyaml` exports: signatures, options with their
defaults, results and errors. To learn how to do something, start with a guide:
[values](values.md), [editing](editing.md), [patches](patches.md) or
[limits](limits.md).

| To                       | Use                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------- |
| read values              | [`parse`](#parse), [`parseAll`](#parseall)                                         |
| write values             | [`stringify`](#stringify)                                                          |
| edit and keep the layout | [`parseDocument`](#parsedocument), which returns a [`YAMLDocument`](#yamldocument) |
| cap what input may cost  | [`Limits`](#limits)                                                                |
| handle a tag of your own | [`Tagged`](#tagged)                                                                |
| handle a failure         | [the error classes](#errors)                                                       |

The exports are named; there is no default export. Types are exported beside the
functions and classes:

```typescript
import { parse, YAMLError, type ParseOptions } from "oneyaml";
```

Every function checks its arguments. Input that is neither a string nor bytes, an
option the call doesn't take, or an option with a value of the wrong kind is a
`TypeError`. An option that is `undefined` counts as left out.

## Reading values

### `parse`

```typescript
function parse(input: Input, options?: ParseOptions): unknown;
```

Reads a stream of at most one document.

- **Returns** the value of the document, or `null` if the stream has none.
  [Values](values.md#from-yaml-to-javascript) lists what each kind of YAML
  becomes.
- **Throws** a [`YAMLError`](#yamlerror) if the input isn't valid YAML, holds a
  second document, or goes past a limit.

### `parseAll`

```typescript
function parseAll(input: Input, options?: ParseOptions): unknown[];
```

Reads a stream of any number of documents.

- **Returns** an array with the value of each document, in order. It is empty if
  the stream has none.
- **Throws** a [`YAMLError`](#yamlerror) if the input isn't valid YAML or goes
  past a limit.

### `ParseOptions`

The options of `parse` and `parseAll`.

| Option   | Type                                                 | Default     | What it does                                                                                              |
| -------- | ---------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------- |
| `limits` | [`LimitPreset`](#limitpreset) or [`Limits`](#limits) | `"default"` | caps what reading may cost                                                                                |
| `maps`   | `boolean`                                            | `false`     | reads every mapping as a `Map` with typed keys, in the order of the file ([mappings](values.md#mappings)) |
| `merge`  | `boolean`                                            | `false`     | reads a plain `<<` key as a merge key ([merge keys](values.md#merge-keys))                                |

### `Input`

```typescript
type Input = string | Uint8Array;
```

YAML text, or its bytes in UTF-8, UTF-16 or UTF-32. A Node `Buffer` is a
`Uint8Array`.

## Writing values

### `stringify`

```typescript
function stringify(value: unknown, options?: StringifyOptions): string;
```

Writes a value as one document.

- **Returns** the YAML text, which ends in a line break.
  [Values](values.md#from-javascript-to-yaml) lists how each kind of value is
  written.
- **Throws**
  - a `TypeError` for a value that YAML can't hold: `undefined`, a function or a
    symbol by itself, a cycle, a `Map` with two keys that are written the same, or
    a [`Tagged`](#tagged) whose tag can't be written,
  - a [`YAMLLimitError`](#error-classes) if the value goes past a limit,
  - a [`YAMLEncodingError`](#error-classes) if a string holds half of a surrogate
    pair.

### `StringifyOptions`

| Option     | Type                                                 | Default     | What it does                                                                                                |
| ---------- | ---------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------- |
| `indent`   | `number`                                             | `2`         | spaces per level of block style, a whole number from 1 to 16                                                |
| `flow`     | `boolean`                                            | `false`     | writes every collection in `[]` or `{}`, on one line                                                        |
| `sortKeys` | `boolean`                                            | `false`     | writes the keys of each mapping in order, not as they were inserted                                         |
| `limits`   | [`LimitPreset`](#limitpreset) or [`Limits`](#limits) | `"default"` | caps depth and what repeated objects add; writing uses `maxDepth`, `maxAliasNodes` and `maxAliasBytes` only |

`sortKeys` compares strings as JavaScript's `sort` does, by UTF-16 code units, so
`"10"` comes before `"9"`. The keys of a plain object are all strings. In a `Map`,
numbers come first, by value, then strings, then keys of any other kind.

```ts
import { stringify } from "oneyaml";

const value = { ports: [80, 443], name: "api" };
console.log(stringify(value, { indent: 4, sortKeys: true }));
console.log(stringify(value, { flow: true }));
```

```text
name: api
ports:
    - 80
    - 443

{ports: [80, 443], name: api}
```

## Editing a document

### `parseDocument`

```typescript
function parseDocument(input: Input, options?: DocumentOptions): YAMLDocument;
```

Opens a stream for editing, with any number of documents or none.

- **Returns** a [`YAMLDocument`](#yamldocument) that holds the whole stream.
- **Throws** a [`YAMLError`](#yamlerror) if the input isn't valid YAML or goes
  past a limit. What aliases add is counted later, by
  [`get`](#get) and [`toJSON`](#tojson).

### `DocumentOptions`

| Option        | Type                                                 | Default     | What it does                                                                                                                                                                |
| ------------- | ---------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limits`      | [`LimitPreset`](#limitpreset) or [`Limits`](#limits) | `"default"` | caps what reading the input may cost, and later what each edit and read of the document may                                                                                 |
| `quoteYaml11` | `boolean`                                            | `true`      | quotes the strings an edit writes where YAML 1.1 would read them as something else; `false` judges by YAML 1.2 alone ([readers of YAML 1.1](editing.md#readers-of-yaml-11)) |

### `YAMLDocument`

An open stream. Only `parseDocument` makes one, so it is exported as a type. It
has one property and nine methods:

| Member                                         | What it does                         |
| ---------------------------------------------- | ------------------------------------ |
| [`documentCount`](#documentcount)              | tells how many documents there are   |
| [`has`](#has), [`get`](#get)                   | read at a path                       |
| [`set`](#set), [`delete`](#delete)             | change what is at a path             |
| [`patch`](#patch), [`mergePatch`](#mergepatch) | apply a patch, whole or not at all   |
| [`toJSON`](#tojson)                            | gives the content as values          |
| [`toString`](#tostring), [`toBytes`](#tobytes) | give the text or bytes to write back |

These rules hold for all of them:

- A [`Path`](#path) is matched as [Paths](editing.md#paths) says. One that isn't an
  array of strings and numbers is a `TypeError`.
- `target` names the document to work on, the first if you leave it out
  ([`DocumentTarget`](#documenttarget)).
- An edit that throws leaves the document as it was. The `code` of a
  [`YAMLEditError`](#error-classes) [says why](#yamlerrorcode) it can't be made.
- An edit that would go past a limit is a [`YAMLLimitError`](#error-classes).
- A path or value with half of a surrogate pair in a string is a
  [`YAMLEncodingError`](#error-classes).

#### `documentCount`

```typescript
readonly documentCount: number;
```

The number of documents in the stream. It is 0 for an empty file or one of
comments only, until an edit writes the first document.

#### `has`

```typescript
has(path: Path, target?: DocumentTarget): boolean;
```

- **Returns** `true` if there is a node at `path`, null included. It returns
  `false` if there is nothing, also where `target` names a document that isn't
  there.
- **Throws** a `YAMLEditError` with the code `refused-ambiguous` if a step matches
  two keys.

#### `get`

```typescript
get(path: Path, target?: DocumentTarget): unknown;
```

- **Returns** the value at `path`, read as `parse` reads it without options, or
  `undefined` where `has` returns `false`. The value is a copy: changing it doesn't
  change the document.
- **Throws** a `YAMLEditError` with the code `refused-ambiguous` if a step matches
  two keys, and a `YAMLLimitError` if aliases add more than the limits allow. Each
  call has the alias limits to itself.

#### `set`

```typescript
set(path: Path, value: unknown, target?: DocumentTarget): void;
```

Replaces the value at `path`, or adds it as a new key or as the item after a
sequence's last one. Missing parents are created as mappings
([adding](editing.md#adding)). A key it adds is always a string: in a mapping
without a key `80`, `set([80], 1)` writes `'80': 1`.

- **Throws** a `YAMLEditError` if the edit can't be made, and a `TypeError` for a
  value that is `undefined`, a function, a symbol or holds a cycle.

#### `delete`

```typescript
delete(path: Path, target?: DocumentTarget): boolean;
```

Removes the entry at `path` with [its comments](editing.md#removing).

- **Returns** `true` if an entry was removed, and `false` where `has` returns
  `false`.
- **Throws** a `YAMLEditError` if the entry is there and can't go: the root, an
  entry below an alias, or one with an anchor that an alias uses. It also throws
  one if a step matches two keys.

#### `patch`

```typescript
patch(operations: readonly PatchOperation[], target?: DocumentTarget): void;
```

Applies a JSON Patch (RFC 6902): all operations in order, or none if one fails
([JSON Patch](patches.md#json-patch)).

- **Throws** a `YAMLEditError` if an operation fails or isn't valid, and a
  `TypeError` for a value that holds a cycle. The message of an operation that
  failed starts with its index, counted from 0, as in `operation 1: `.

#### `mergePatch`

```typescript
mergePatch(patch: unknown, target?: DocumentTarget): void;
```

Applies a merge patch (RFC 7396): `null` removes a key, an object is merged, and
anything else replaces what is there ([merge patches](patches.md#merge-patches)).

- **Throws** a `YAMLEditError` if the patch can't be applied, and a `TypeError` for
  a patch that is `undefined`, a function, a symbol or holds a cycle.

#### `toJSON`

```typescript
toJSON(): unknown;
```

Gives the content as values. `JSON.stringify(doc)` calls it.

- **Returns** the value of the document, an array of the values if the stream has
  several documents, or `undefined` if it has none. The values are a copy of the
  content. As with `parse`, an alias is the same object as its anchor.
- **Throws** a `YAMLLimitError` if aliases add more than the limits allow, counted
  as `parseAll` counts them.

JSON can't hold every value: `JSON.stringify` throws on a `bigint` and writes a
`Map` as `{}` ([writing values as JSON](values.md#writing-values-as-json)).

#### `toString`

```typescript
toString(): string;
```

- **Returns** the text of the stream, exactly as it was opened but for your edits.
  A byte order mark in the input stays at its start.

#### `toBytes`

```typescript
toBytes(): Uint8Array;
```

- **Returns** the stream as bytes, in the encoding of the byte input, or in UTF-8
  if you opened a string.

### `Path`

```typescript
type Path = readonly (string | number)[];
```

The keys and indexes that lead from the root of a document to a node, such as
`["tags", 0]`. The empty path `[]` is the root.

### `DocumentTarget`

| Option     | Type     | Default | What it does                            |
| ---------- | -------- | ------- | --------------------------------------- |
| `document` | `number` | `0`     | the index of the document in the stream |

### `PatchOperation`

```typescript
type PatchOperation =
  | { op: "add" | "replace" | "test"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "move" | "copy"; from: string; path: string };
```

One operation of a JSON Patch. `path` and `from` are JSON Pointers, such as
`/tags/0`. [JSON Patch](patches.md#json-patch) says what each operation does;
`move` and `copy` take a value [as it is written](patches.md#what-move-and-copy-carry).

## Limits and presets

### `Limits`

Single limits, set over a preset. Each is a whole number from 0, or `Infinity` for
no cap. One you leave out has the value of the preset.

| Limit              | What it caps                                                    | `"default"`                                 | `"untrusted"`                            |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------- |
| `maxDepth`         | nesting of collections                                          | 1,024                                       | 128                                      |
| `maxInputBytes`    | the whole input, or an edited document, in UTF-8                | 256 MiB                                     | 16 MiB                                   |
| `maxScalarBytes`   | one scalar or tag, in UTF-8                                     | 64 MiB                                      | 1 MiB                                    |
| `maxDocuments`     | documents in one stream                                         | no cap                                      | 1,000                                    |
| `maxNumberDigits`  | digits in one integer                                           | 4,300                                       | 4,300                                    |
| `maxKeyCollisions` | [keys that collide](limits.md#keys-that-collide)                | no cap                                      | 128                                      |
| `maxAliasNodes`    | [nodes that aliases add](limits.md#what-the-alias-limits-count) | 10 times the file's own, at least 1,000,000 | 2 times the file's own, at least 100,000 |
| `maxAliasBytes`    | [text that aliases add](limits.md#what-the-alias-limits-count)  | 10 times the input, at least 64 MiB         | 2 times the input, at least 8 MiB        |

| Option   | Type                          | Default     | What it does                   |
| -------- | ----------------------------- | ----------- | ------------------------------ |
| `preset` | [`LimitPreset`](#limitpreset) | `"default"` | gives the values you don't set |

[Where each limit applies](limits.md#where-each-limit-applies) says which calls use
which.

### `LimitPreset`

```typescript
type LimitPreset = "default" | "untrusted" | "none";
```

- `"default"` is far above what real files need.
- `"untrusted"` is for [files from strangers](limits.md#files-from-strangers). Under
  it, all documents of a stream share the two alias limits. Under `"default"`,
  each document has them to itself.
- `"none"` has no caps.

## Tags

### `Tagged`

```typescript
class Tagged {
  constructor(tag: string, value: unknown);
  readonly tag: string;
  readonly value: unknown;
}
```

A value with a tag that the core schema doesn't know. Reading returns one, and you
can make one to write a tag ([tags](values.md#tags)).

| Property | What it holds                                                                        |
| -------- | ------------------------------------------------------------------------------------ |
| `tag`    | the tag: `!color`, or a full URI such as `tag:yaml.org,2002:set`                     |
| `value`  | the text of a scalar, always a string, or the array, object or `Map` of a collection |

```ts
import { parse, stringify, Tagged } from "oneyaml";

const text = stringify({ port: new Tagged("!env", "PORT") });
console.log(text);
console.log(parse(text));
```

```text
port: !env PORT

{ port: Tagged { tag: '!env', value: 'PORT' } }
```

## Errors

### `YAMLError`

The abstract base class of every error about YAML. It extends `Error`. Test for it
with `instanceof`; only the library makes these errors.

| Property  | Type                              | What it holds                                           |
| --------- | --------------------------------- | ------------------------------------------------------- |
| `code`    | [`YAMLErrorCode`](#yamlerrorcode) | what went wrong; it stays the same between releases     |
| `line`    | `number` or `undefined`           | the line in the input, from 1                           |
| `column`  | `number` or `undefined`           | the column, from 1, counted in characters (code points) |
| `offset`  | `number` or `undefined`           | the index in the input, from 0, in UTF-16 code units    |
| `message` | `string`                          | what is wrong, for people; it may change in any release |
| `name`    | `string`                          | the name of the class                                   |

An error about a place in the input has all three of `line`, `column` and `offset`,
and its message ends with the first two, as in `(line 3, column 1)`. For any other
error, such as a failed edit, they are `undefined`.

A syntax error points at the first character that cannot be part of any valid
document. The drop-in modules mostly point where the libraries they replace do.

LF, CR LF and a lone CR each end a line. For string input, `input.slice(offset)`
starts at the error. For bytes, `offset` is an index into the text that
`TextDecoder` returns, which leaves out a leading byte order mark.

### Error classes

Each class extends `YAMLError` and has only its own codes in its type.

| Class                   | `code`                                                                            |
| ----------------------- | --------------------------------------------------------------------------------- |
| `YAMLSyntaxError`       | `syntax`                                                                          |
| `YAMLDuplicateKeyError` | `duplicate-key`                                                                   |
| `YAMLLimitError`        | `limit`                                                                           |
| `YAMLEncodingError`     | `encoding`                                                                        |
| `YAMLEditError`         | `patch-path`, `patch-test`, `patch-invalid`, `refused-alias`, `refused-ambiguous` |

### `YAMLErrorCode`

The type of `code`, a union of these strings:

| Code                | What went wrong                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `syntax`            | the text isn't valid YAML, a value doesn't fit its tag, or `parse` found a second document |
| `duplicate-key`     | a mapping has the same key twice                                                           |
| `limit`             | the input, a value or an edit goes past a [limit](#limits)                                 |
| `encoding`          | the bytes aren't valid text, or a string holds half of a surrogate pair                    |
| `patch-path`        | an edit leads nowhere: no such key, index or document, or a scalar in the way              |
| `patch-test`        | the `test` operation of a patch failed                                                     |
| `patch-invalid`     | a patch isn't valid, or an edit would remove the root or not read back as written          |
| `refused-alias`     | an edit would write below an alias, or remove an anchor in use                             |
| `refused-ambiguous` | a path goes through a key that two keys match; `get` and `has` throw this too              |

## The drop-in modules

Two more modules have the API of another library, so look their calls up in its
documentation:

| Import path              | Follows          | Guide                                          |
| ------------------------ | ---------------- | ---------------------------------------------- |
| `oneyaml/compat/js-yaml` | js-yaml 4, not 5 | [migrating from js-yaml 4](migrate-js-yaml.md) |
| `oneyaml/compat/yaml`    | yaml 2           | [migrating from yaml 2](migrate-yaml.md)       |

Both add one option, `limits`, which takes a [`LimitPreset`](#limitpreset) or
[`Limits`](#limits) as the main module does. At a limit they throw or report the
errors of the library they follow, not a `YAMLError`
([the drop-in modules](limits.md#the-drop-in-modules)). The guides list every
known difference.
