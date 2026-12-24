# Editing

How to change a YAML file so that only your change shows in the diff.

`parseDocument` returns a `YAMLDocument` that holds the whole text. `toString()`
gives the text back exactly until you edit it, and an edit changes only the value
it addresses. Comments, blank lines, quoting and indentation elsewhere stay. The
comments of the entry you change depend on the edit:

| Edit                               | The comment lines directly above it, and the comment on its line | Comments inside it                          |
| ---------------------------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| replace its value                  | stay                                                             | go, unless the new value equals the old one |
| delete it                          | go                                                               | go                                          |
| move it with a [patch](patches.md) | go                                                               | come with it                                |

The [API reference](api.md#yamldocument) lists every method.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument(`# deploy settings
name: 'api'
replicas: 2   # raised by the release job
tags: [web]
script: |
  make build
`);

doc.set(["replicas"], 3);
doc.set(["tags", 1], "edge");
doc.set(["script"], "make build\nmake test\n");
doc.set(["owner"], "ops");
console.log(doc.toString());
```

```text
# deploy settings
name: 'api'
replicas: 3   # raised by the release job
tags: [web, edge]
script: |
  make build
  make test
owner: 'ops'
```

To edit a file, read it, edit the document and write `toString()` back. If you
opened it from bytes, write `toBytes()` instead
([encodings](#streams-and-encodings)).

## Paths

A path is an array of keys and indexes, starting at the document's root:
`["tags", 0]`. The empty path `[]` is the root itself.

- In a mapping, a step matches a key by its text, so `80` and `"80"` both find
  the key `80`.
- In a sequence, a step is an index from 0. There are no negative indexes.
- If two keys read as the same text, such as `1` and `"1"`, a path through them
  is refused as `refused-ambiguous`.

Because each key is its own step, a key such as `app.kubernetes.io/name` needs no
escaping.

## Reading

`get` returns the value at a path, by the same rules as `parse`
([values](values.md)). It returns `undefined` if nothing is there. `has` tells
whether there is a node, which tells a missing key from one that is null: `get`
gives `null` for that.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument("server:\n  port: 8080\nproxy:\n");

console.log(doc.get(["server", "port"]));
console.log(doc.get(["proxy"]), doc.has(["proxy"]));
console.log(doc.get(["cache"]), doc.has(["cache"]));
console.log(doc.get([]));
```

```text
8080
null true
undefined false
{ server: { port: 8080 }, proxy: null }
```

`get([])` reads one whole document. `toJSON()` reads the whole stream, as an array
if it has several documents, so `JSON.stringify(doc)` writes the content as JSON.

A document shows what is written, so `<<` is an ordinary key here, and
`parseDocument` takes no `merge` option. To read merged values, use
`parse(text, { merge: true })`.

## Adding

`set` on a missing key adds it at the end of its mapping. The new key is always a
string, so `set([80], 1)` writes `'80': 1`. `set` at the index after the last item
adds an item. To insert before an item, use the `add` operation of a
[patch](patches.md).

Missing parents are created as mappings, as long as the missing steps are
strings. A number there could mean a list, so it is an error. A parent that is
there but holds something else, null included, is never replaced for you: the
error says what to set first.

```ts
import { parseDocument, YAMLEditError } from "oneyaml";

const doc = parseDocument("name: api\ncache: # to do\n");
doc.set(["server", "tls", "port"], 443);

try {
  doc.set(["cache", "size"], 10);
} catch (error) {
  if (!(error instanceof YAMLEditError)) throw error;
  console.log(error.message);
}

doc.set(["cache"], { size: 10 });
console.log(doc.toString());
```

```text
cannot set ["cache","size"]: ["cache"] is null, not a mapping; set ["cache"] to a mapping first
name: api
cache: # to do
  size: 10
server:
  tls:
    port: 443
```

A stream with no document, such as an empty file or one of comments only, takes
`set` too. The new document goes after what is there.

A file without a final line break stays without one, with one exception that
comes from block scalars. There, a `|` or `>` block on the last line has a value
that ends without a break, and every edit keeps the value:

- When an edit puts something after the block, its header changes to `|-` or
  `>-`. Otherwise the new line break would become part of the value.
- When an edit leaves a value that ends in a line break in a block on the last
  line, the file gets a final line break.

## Removing

`delete` removes an entry with the comment on its line and the comment lines
directly above it. The comment above the next entry stays, and so does one set
apart by a blank line. A collection that loses its last entry becomes `{}` or
`[]`.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument(`# licence header

# about a
a: 1
# about b
b: 2 # two
`);
doc.delete(["a"]);
console.log(doc.toString());
```

```text
# licence header

# about b
b: 2 # two
```

`delete` returns `true` if an entry went, and `false` where `has` would be
`false`, as for a missing parent. It throws where the entry is there and can't go:
the root, an anchor that an alias uses, or anything below an alias. The `remove`
operation of a [patch](patches.md) also fails for what isn't there.

## Style

A new value takes the style of what it replaces: a quoted string stays quoted, a
block stays a block, `[a, b]` stays on its line. A new entry follows its
neighbours. If the old style can't hold the new value, only that value changes
style.

Quotes that a neighbour could not do without are not a style to follow. Next to
`country: 'no'`, a new `city` is written `Oslo`; next to `name: 'Kari'`, it is
`'Oslo'`. A new string that needs quotes itself takes the kind its neighbour
has.

Only strings without a tag are asked, so a number, a boolean, a null or a
tagged value next to the new entry is passed over.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument('a: plain\nb: plain\nc: plain\nd: "quoted"\n');
doc.set(["a"], "nginx:1.25"); // reads as a string: stays plain
doc.set(["b"], "true"); // would read as a boolean: quoted
doc.set(["c"], "two\nlines"); // needs an escape: double quotes
doc.set(["d"], "now: plain?"); // stays double-quoted
console.log(doc.toString());
```

```text
a: nginx:1.25
b: 'true'
c: "two\nlines"
d: "now: plain?"
```

- Setting the value that is already there changes nothing, so `0x1F` stays
  `0x1F` when you set 31.
- **Text that YAML 1.1 readers misread is quoted.** `no`, `12:30` and
  `2024-05-01` are strings in YAML 1.2, but a program that reads YAML 1.1 takes
  them for a boolean, a number and a date. See
  [readers of YAML 1.1](#readers-of-yaml-11).
- Replacing a whole mapping writes a new one, and the comments inside the old one
  go with it. To change some entries and keep the rest, set each one, or use
  [`mergePatch`](patches.md#merge-patches).

You can set anything [`stringify` can write](values.md#from-javascript-to-yaml).

## Readers of YAML 1.1

A string that an edit writes, whether a value, a key or a list item, also inside
a new collection, is quoted where a YAML 1.1 reader would read it as something
else: the test that `stringify` uses. There is one exception. A value that
replaces a plain string which is itself misread stays plain, because the file
already holds such text there. `copy` and `move` keep the text of the value they
carry too. What an edit doesn't write stays as it is.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument("country: se\non_call: yes\n");
doc.set(["country"], "no");
doc.set(["on_call"], "no");
doc.set(["window"], "12:30");
console.log(doc.toString());
```

```text
country: 'no'
on_call: no
window: '12:30'
```

A `%YAML 1.1` directive makes no difference. If only YAML 1.2 readers see your
file, open it with `quoteYaml11: false`, and a string is quoted only where YAML
1.2 needs it:

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument("country: se\n", { quoteYaml11: false });
doc.set(["country"], "no");
console.log(doc.toString());
```

```text
country: no
```

## Anchors, aliases and tags

An anchor stays on a value you replace, so its aliases read the new one. A tag of
your own, such as `!Ref`, stays when you set a string.

Reading follows aliases. Writing below one is refused, because it would change
every place that shares the value: edit the anchored value, or replace the alias
as a whole. An anchor that an alias still uses can't be removed.

```ts
import { parseDocument, YAMLEditError } from "oneyaml";

const doc = parseDocument("base: &base {port: 80}\nweb: *base\n");
doc.set(["base", "port"], 8080);
console.log(doc.get(["web", "port"]));

try {
  doc.set(["web", "port"], 9090);
} catch (error) {
  if (!(error instanceof YAMLEditError)) throw error;
  console.log(error.code);
}

doc.set(["web"], { port: 9090 });
console.log(doc.toString());
```

```text
8080
refused-alias
base: &base {port: 8080}
web:
  port: 9090
```

## Streams and encodings

A file of several documents is one `YAMLDocument`. Every method that reads or edits
at a path, or applies a patch, takes the index of the document to work on, 0 if you
leave it out.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument("kind: Service\n---\nkind: Deployment\n");
doc.set(["replicas"], 3, { document: 1 });
console.log(doc.documentCount);
console.log(doc.toString());
```

```text
2
kind: Service
---
kind: Deployment
replicas: 3
```

`parseDocument` also takes bytes in UTF-8, UTF-16 or UTF-32. `toBytes()` writes
them back in the same encoding with the same byte order mark, so an unedited
document gives back the bytes it was given.

## When an edit fails

An edit that can't be made throws and leaves the document as it was. Most
failures are a `YAMLEditError`, whose `code` says why:

| `code`              | The edit                                                              |
| ------------------- | --------------------------------------------------------------------- |
| `patch-path`        | leads nowhere: no such key, index or document, or a scalar in the way |
| `refused-alias`     | would write below an alias, or remove an anchor in use                |
| `refused-ambiguous` | goes through a key that two keys match                                |
| `patch-invalid`     | is not valid, would remove the root, or would not read back           |
| `patch-test`        | failed the `test` operation of a patch                                |

`get` and `has` can throw a `YAMLEditError` too, with `refused-ambiguous`: reading
through a key that two keys match is refused as an edit is. An edit past a
[limit](limits.md) is a `YAMLLimitError`. A value that YAML can't hold is a
`TypeError`, and so is a path that isn't an array.

## What there is no call for

- **Changing comments.** A document keeps them but can't add or change one. The
  [drop-in for yaml 2](migrate-yaml.md) can, through its nodes.
- **Renaming a key in place.** The `move` operation of a patch renames it, but
  puts it last in its mapping, without the comments of its entry.
