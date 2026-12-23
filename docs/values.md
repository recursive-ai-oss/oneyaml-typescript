# Values

How YAML becomes JavaScript values, and how JavaScript values become YAML.

`parse` and `get` read by the core schema of YAML 1.2, the one closest to JSON.
`stringify` and the edits of a document write values that read back the same,
apart from [a few types](#from-javascript-to-yaml) that YAML doesn't have. The
[API reference](api.md) lists the options of each call.

## From YAML to JavaScript

| YAML                                             | JavaScript                                              |
| ------------------------------------------------ | ------------------------------------------------------- |
| `null`, `~`, or nothing                          | `null`                                                  |
| `true`, `True`, `TRUE`, and the same for `false` | a boolean                                               |
| `17`, `0x1F`, `0o17`, and `017`, which is 17     | a number                                                |
| an integer beyond ±(2^53 − 1)                    | a `bigint` with every digit                             |
| `1.5`, `1e3`, `.inf`, `.nan`                     | a number, rounded as JavaScript rounds                  |
| `yes`, `no`, `on`, `off`                         | a string                                                |
| `2024-05-01`, `12:30`, `1_000`                   | a string                                                |
| anything in quotes, or in a `\|` or `>` block    | a string                                                |
| a sequence                                       | an array                                                |
| a mapping                                        | a plain object, or a `Map` where an object would not do |
| `!!binary`                                       | a `Uint8Array`                                          |
| an unknown tag, such as `!Ref`                   | a [`Tagged`](#tags)                                     |
| an alias                                         | the same object as its anchor                           |

```ts
import { parse } from "oneyaml";

console.log(parse("[017, 0x1F, yes, 2024-05-01, 9007199254740993, ~]"));
```

```text
[ 17, 31, 'yes', '2024-05-01', 9007199254740993n, null ]
```

### Large integers

A JavaScript number can't hold every integer beyond ±(2^53 − 1), so such an
integer is a `bigint` and no digit is lost. A `bigint` can't be mixed with numbers
in arithmetic, and `JSON.stringify` refuses it
([writing values as JSON](#writing-values-as-json)).

An ID that isn't for arithmetic is better quoted in the file, which makes it a
string.

### Mappings

A mapping is a plain object as long as an object can hold every entry. If it
can't, that one mapping is a `Map`:

- two keys read as the same text, such as `1` and `"1"`,
- or a key is a sequence, a mapping, a `!!binary` or a tagged value.

```ts
import { parse } from "oneyaml";

console.log(parse("1: number\n'1': string\n"));
console.log(parse("[a, b]: pair\n"));
```

```text
Map(2) { 1 => 'number', '1' => 'string' }
Map(1) { [ 'a', 'b' ] => 'pair' }
```

`JSON.stringify` writes a `Map` as `{}`, so check for one if your files can have
such keys ([writing values as JSON](#writing-values-as-json)).

A plain object has two more effects that `maps: true` avoids. Its keys are
strings, so the key `80` becomes `"80"`. And JavaScript lists keys that look like
indexes first, in number order. With `maps: true` every mapping is a `Map` with
typed keys in the order of the file:

```ts
import { parse } from "oneyaml";

const text = "web: 1\n443: 2\n80: 3\n";
console.log(parse(text));
console.log(parse(text, { maps: true }));
```

```text
{ '80': 3, '443': 2, web: 1 }
Map(3) { 'web' => 1, 443 => 2, 80 => 3 }
```

A repeated key is an error, a `YAMLDuplicateKeyError`. Keys are compared as
values, so `1` and `0x1` are the same key. `1` and `1.0` are too, because they
are the same number in JavaScript.

### Merge keys

`<<` comes from YAML 1.1. YAML 1.2 has no such key, so by default it is a key
like any other. Files for tools such as Docker Compose rely on it: read them with
`merge: true`.

```ts
import { parse } from "oneyaml";

const text = `
base: &base { image: nginx, port: 80 }
web:
  <<: *base
  port: 8080
`;
console.log(parse(text));
console.log(parse(text, { merge: true }));
```

```text
{
  base: { image: 'nginx', port: 80 },
  web: { '<<': { image: 'nginx', port: 80 }, port: 8080 }
}
{
  base: { image: 'nginx', port: 80 },
  web: { image: 'nginx', port: 8080 }
}
```

The value of `<<` is a mapping, an alias to one, or a sequence of them. The
mapping's own keys win wherever they are written, and in a sequence the earlier
mapping wins. A quoted `"<<"` is always an ordinary key.

### Tags

A tag that the core schema doesn't know becomes a `Tagged`, with the tag and the
value it stands on. The value of a tagged scalar is its text, always a string, so
`!port 80` holds `"80"`. `stringify` writes the tag back. Tags of YAML 1.1 such as
`!!timestamp` and `!!set` are kept this way too.

To give your tags a meaning, walk the result:

```ts
import { parse, Tagged } from "oneyaml";

const settings: Record<string, string> = { DB_HOST: "db.internal" };

function resolve(value: unknown): unknown {
  if (value instanceof Tagged) {
    if (value.tag === "!env") return settings[String(value.value)];
    throw new Error(`unknown tag ${value.tag}`);
  }
  if (Array.isArray(value)) return value.map(resolve);
  if (typeof value === "object" && value?.constructor === Object) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v)]));
  }
  return value;
}

const text = "database:\n  host: !env DB_HOST\n  port: 5432\n";
console.log(parse(text));
console.log(resolve(parse(text)));
```

```text
{
  database: { host: Tagged { tag: '!env', value: 'DB_HOST' }, port: 5432 }
}
{ database: { host: 'db.internal', port: 5432 } }
```

A core tag decides the type: `!!str 12` is `"12"`. If the text doesn't fit, as in
`!!int 1.5`, it is an error.

### Aliases

`parse` gives an alias the same object as its anchor, not a copy, so a change to
one shows in the other. Copy a part before you change it alone.
An alias inside the node it names, which would make a cycle, is an error.

### Several documents

`parse` reads a stream of one document, and refuses a second one rather than drop
it. `parseAll` returns an array with the value of each. For an empty file, `parse`
returns `null` and `parseAll` returns `[]`.

```ts
import { parse, parseAll, YAMLError } from "oneyaml";

const text = "kind: Service\n---\nkind: Deployment\n";
console.log(parseAll(text));
try {
  parse(text);
} catch (error) {
  if (!(error instanceof YAMLError)) throw error;
  console.log(error.message);
}
```

```text
[ { kind: 'Service' }, { kind: 'Deployment' } ]
the stream holds more than one document; parseAll reads them all (line 2, column 1)
```

### Bytes

All three readers take a string or a `Uint8Array`, which a Node `Buffer` is. Bytes
may be UTF-8, UTF-16 or UTF-32. If they are not valid text in their encoding, that
is a `YAMLEncodingError`, where decoding them yourself might replace characters
without a word.

## Writing values as JSON

YAML can say more than JSON, so some values don't survive `JSON.stringify`:

| Value             | What `JSON.stringify` does            |
| ----------------- | ------------------------------------- |
| a `bigint`        | throws a `TypeError`                  |
| a `Map`           | writes `{}`, without its entries      |
| a `Tagged`        | writes an object of `tag` and `value` |
| a `Uint8Array`    | writes an object with a key per byte  |
| `NaN`, `Infinity` | writes `null`                         |

A replacer decides what happens instead. This one writes a `bigint` as a string and
refuses the rest, so nothing is lost without a word:

```ts
import { parse, Tagged } from "oneyaml";

function toJson(value: unknown): string {
  return JSON.stringify(value, (key, item) => {
    if (typeof item === "bigint") return item.toString();
    const lost =
      item instanceof Map ||
      item instanceof Tagged ||
      item instanceof Uint8Array ||
      (typeof item === "number" && !Number.isFinite(item));
    if (lost) throw new TypeError(`JSON cannot hold the value of "${key}"`);
    return item;
  });
}

console.log(toJson(parse("id: 9007199254740993\nport: 80\n")));
try {
  toJson(parse("ports:\n  1: number\n  '1': string\n"));
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
  console.log(error.message);
}
```

```text
{"id":"9007199254740993","port":80}
JSON cannot hold the value of "ports"
```

It works for a `YAMLDocument` too: `toJson(doc)`.

## From JavaScript to YAML

`stringify` writes one document. It treats values as `JSON.stringify` does, and
writes more of them:

| JavaScript                                | YAML                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| a string                                  | plain where that is safe, else quoted; several lines as a `\|` block   |
| a number                                  | as short as possible; `.inf`, `-.inf` and `.nan` where JSON has `null` |
| a `bigint`                                | an integer                                                             |
| an array, a `Set`                         | a sequence                                                             |
| an object, a `Map`                        | a mapping; a `Map` may have keys of any kind                           |
| a `Uint8Array`                            | `!!binary`                                                             |
| a `Tagged`                                | its value, with its tag                                                |
| an object with `toJSON`, such as a `Date` | what `toJSON` returns: for a `Date`, a string                          |
| `undefined`, a function or a symbol       | left out of a mapping, `null` in a sequence, a `TypeError` by itself   |

```ts
import { stringify } from "oneyaml";

console.log(
  stringify({
    name: "api",
    country: "no",
    released: new Date("2024-05-01T00:00:00Z"),
    script: "make build\nmake test\n",
    ports: [80, 443],
  }),
);
```

```text
name: api
country: 'no'
released: '2024-05-01T00:00:00.000Z'
script: |
  make build
  make test
ports:
  - 80
  - 443
```

- **Strings are safe for other readers.** `stringify` quotes what a YAML 1.1
  reader would take for something else, such as `no` or a date. The keys `y` and
  `n` are quoted for the same reason.
- **Long strings stay on one line.** Nothing is folded.
- **An object that appears twice is written twice.** `stringify` makes no anchors,
  and a cycle is a `TypeError` that says where it is. What repeated objects add
  counts against the [alias limits](limits.md#what-the-alias-limits-count).
- **Options:** `indent` (spaces per level, 2 by default), `flow` (everything in
  `[]` and `{}` on one line), `sortKeys` and `limits`.

Some values change on the way through a file: a `Date` comes back as a string,
and a `Set` as an array.

## When a file cannot be read

Every error about YAML is a `YAMLError`. Its `code` doesn't change between
releases, unlike its message. Each class has only its own codes in its type, so
after `instanceof` TypeScript knows which ones are possible.

| Class                   | `code`          | When                                                                    |
| ----------------------- | --------------- | ----------------------------------------------------------------------- |
| `YAMLSyntaxError`       | `syntax`        | the text isn't valid YAML, or a value doesn't fit its tag               |
| `YAMLDuplicateKeyError` | `duplicate-key` | a mapping has the same key twice                                        |
| `YAMLLimitError`        | `limit`         | the input goes past a [limit](limits.md)                                |
| `YAMLEncodingError`     | `encoding`      | the bytes aren't valid text, or a string holds half of a surrogate pair |
| `YAMLEditError`         | five of its own | an [edit or patch](editing.md#when-an-edit-fails) can't be made         |

An error about a place in the input says where: `line` and `column` count from 1,
and `offset` is an index into the string. Its message ends with the line and
column, as in `(line 3, column 1)`. For other errors, such as a failed edit, all
three are `undefined`.

A mistake in the call itself is a `TypeError`: input that is neither text nor
bytes, or an option that the call doesn't take.
