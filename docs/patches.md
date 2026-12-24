# Patches

How to apply a JSON Patch ([RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)) or
a JSON Merge Patch ([RFC 7396](https://www.rfc-editor.org/rfc/rfc7396)) to a YAML
file. Both edit by the rules of [Editing](editing.md): only the values they touch
change, and comments elsewhere stay.

Both methods take JavaScript values. If your patch is text, read it with
`JSON.parse`, or with `parse` if it is YAML.

## JSON Patch

`patch` takes an array of operations. It applies all of them, or none if one
fails.

```ts
import { parseDocument, YAMLEditError } from "oneyaml";

const doc = parseDocument(`# service
name: api
replicas: 2   # raised by the release job
tags: [web]
`);

doc.patch([
  { op: "test", path: "/name", value: "api" },
  { op: "replace", path: "/replicas", value: 3 },
  { op: "add", path: "/tags/-", value: "edge" },
  { op: "copy", from: "/name", path: "/title" },
]);

try {
  doc.patch([
    { op: "replace", path: "/replicas", value: 9 },
    { op: "test", path: "/name", value: "web" },
  ]);
} catch (error) {
  if (!(error instanceof YAMLEditError)) throw error;
  console.log(error.code, "-", error.message);
}
console.log(doc.toString());
```

```text
patch-test - operation 1: the value is not the one expected
# service
name: api
replicas: 3   # raised by the release job
tags: [web, edge]
title: api
```

The message starts with the index of the operation that failed, counted from 0.
[When an edit fails](editing.md#when-an-edit-fails) lists the codes.

| Operation | What it does                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------ |
| `add`     | adds a key or replaces its value; in a sequence, inserts before the index, or at the end for `-` |
| `replace` | replaces a value that is there                                                                   |
| `remove`  | removes an entry, with its comments                                                              |
| `move`    | removes the value at `from` and adds it at `path`, as it is written                              |
| `copy`    | adds the value at `from` at `path`, as it is written                                             |
| `test`    | fails the patch unless the value at `path` equals `value`                                        |

Paths are JSON Pointers ([RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)):
`/tags/0`. Inside a key, write `~` as `~0` and `/` as `~1`, so
`app.kubernetes.io/name` is `app.kubernetes.io~1name`. The empty string is the
root.

Unlike `set`, `add` doesn't create missing parents: RFC 6902 makes that an error.

### What `move` and `copy` carry

The value keeps its text: numbers such as `0x1F`, quotes, tags, `|` and `>`
blocks, and flow collections such as `[a, b]`. Comments inside a mapping or a
list come with it, indented for the new place. The comments of its entry, those
above it, at the end of its line and after it, don't.

- Anchors are left behind. An alias stays an alias where its anchor is the only
  one of that name and comes before the new place. Otherwise what it stands for
  is written out.
- A value that can't keep its text is written another way that reads the same:
  a block mapping becomes `{}` style inside `[a, b]`, for example.
- A patch that would lose a comment, such as one that puts a commented mapping
  inside `[a, b]`, is refused as `patch-invalid`. So is the rare one whose value
  can't be written at the new place as it reads.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument(`base:
  mode: 0x1F # octal is 037
  tags: ['a', "b"]
`);
doc.patch([{ op: "copy", from: "/base", path: "/next" }]);
console.log(doc.toString());
```

```text
base:
  mode: 0x1F # octal is 037
  tags: ['a', "b"]
next:
  mode: 0x1F # octal is 037
  tags: ['a', "b"]
```

## Merge patches

`mergePatch` takes an object in the shape of the file. A member that is `null`
removes the key, an object is merged into the mapping there, and anything else
replaces the value, arrays included.

```ts
import { parseDocument } from "oneyaml";

const doc = parseDocument(`name: api
limits:
  cpu: 1   # cores
  memory: 2
tags: [a, b]
`);
doc.mergePatch({
  limits: { cpu: 4, memory: null },
  tags: ["c"],
  tier: "gold",
});
console.log(doc.toString());
```

```text
name: api
limits:
  cpu: 4   # cores
tags: [c]
tier: gold
```

A merge patch can't set a value to null, because `null` means "remove". Use `set`
or a JSON Patch for that.

## Where YAML differs from JSON

- **A pointer matches a key by its text,** so `/80` finds the key `80`, a number,
  as well as `"80"`. If both are there, the operation is refused as
  `refused-ambiguous`.
- **`test` compares values, numbers by their value alone.** `1` matches `1.0`,
  `1e0` and `0x1`: JavaScript has one number type, and RFC 6902 section 4.6
  compares numbers numerically. A `bigint` matches only an integer of its value,
  `-0` matches `0`, and `NaN` matches `.nan`. Other types stay apart, so `"1"` is
  not `1`. Mappings may hold their keys in any order.
- **Aliases** are followed by `test` and by the `from` of a `copy`. Writing
  below an alias, or merging an object into one, is refused as `refused-alias`.
- **The keys of a merge patch are strings.** A `Map` with other keys is refused.

## Which document

Both methods work on the first document of a stream unless you name another:
`doc.patch(operations, { document: 1 })`.

A stream with no document, such as an empty file or one of comments only, is
edited as if it held one empty document, and its comments stay. So a JSON Patch
has to write the root before it can add below it: `add` or `replace` at `""`. A
merge patch writes the first document by itself.

## Limits on a patch

A few `copy` operations can double a document again and again, so what they bring
in, comments included, counts against `maxAliasNodes` and `maxAliasBytes`, and
the result may not exceed
`maxInputBytes`. A patch past a limit is a `YAMLLimitError` and changes
nothing. See [Limits](limits.md).
