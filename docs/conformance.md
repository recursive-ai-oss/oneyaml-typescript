# Conformance

How oneyaml scores against the
[yaml-test-suite](https://github.com/yaml/yaml-test-suite), and every case that it
fails, with the reason.

We test against two sets of cases:

- **The yaml-test-suite,** the public suite that YAML libraries share, in its
  release `data-2022-01-17` with 402 cases.
- **Our own cases,** for what that suite doesn't cover: edits and patches, limits,
  the types of values, written output, and where errors point. They are not
  published, so you can't check that part of the results yourself.

We run both for each release and copy the results here.

## Results

Run on 2026-12-24, with oneyaml at
revision [`e73d17f`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/e73d17f78d39349d5b8b2b902878f6e9976eee05), on
Node 22.22.1.

| Cases                                     | Count | Loose | Strict |
| ----------------------------------------- | ----- | ----- | ------ |
| yaml-test-suite: structure of valid input | 308   | 308   | 308    |
| yaml-test-suite: invalid input            | 94    | 94    | 83     |
| **yaml-test-suite: both of these**        | 402   | 402   | 391    |
| yaml-test-suite: values of valid input    | 279   | 278   | 278    |
| Our own: structure and values             | 145   | 137   | 137    |
| Our own: errors and where they point      | 110   | 110   | 110    |
| Our own: edits and patches                | 514   | 512   | 512    |
| Our own: written output                   | 33    | 32    | 32     |
| Our own: limits and hostile input         | 72    | 72    | 72     |
| **All**                                   | 1,555 | 1,543 | 1,532  |

- **Loose** asks for the right outcome: for valid input exactly the expected
  structure, value or text, and for invalid input an error of any kind. Projects
  that publish a score for the yaml-test-suite usually mean this count.
- **Strict** asks for the details too: the kind and the place of an error, and what
  was read before it. For written output it also asks that YAML 1.1 readers get the
  same value.

The suite describes the structure of a file as a list of events. oneyaml has no
public call for those, so these cases run through a call that only our tests use.
Of the 402 cases, 279 also give the value of the file, which we compare with what
`parseAll` returns. Those count twice in the last row.

## Cases that fail in both counts

Twelve cases fail in the loose count, and so in the strict one too. In one of them
oneyaml refuses valid YAML: a mapping with both `1` and `1.0` as keys. The
others are about the value that comes out.

### JavaScript has one number type

`1.0` and `1` are the same number in JavaScript, so oneyaml reads, writes and
compares `1.0` as `1`. YAML has two types there, and these cases of our own expect
them to stay apart:

- **Reading:** `anchor-keeps-the-resolved-type`, `core-float-forms`, `core-floats`,
  `explicit-tags-force-the-type`.
- **Keys:** `integer-and-float-keys-of-one-number-are-distinct`. To oneyaml, the
  keys `1` and `1.0` are one key that is there twice, which is an error.
- **Writing:** `integral-float-keeps-its-point`.
- **The `test` operation of a JSON Patch:** `test-error-float-is-not-integer`,
  `test-error-integer-is-not-float`. Here RFC 6902 is on oneyaml's side: it
  compares numbers by their value ([patches](patches.md#where-yaml-differs-from-json)).

### Keys of a plain object are text

A mapping is read as a plain object, whose keys are always strings, so the keys `1`,
`true` and null become `"1"`, `"true"` and `"null"`. With
[`maps: true`](values.md#mappings) they keep their types. The cases, all our own, are
`empty-key-is-null`, `non-string-key` and
`margin-colon-after-a-block-scalar-key-belongs-to-the-outer-mapping`.

### `!!binary` is read as bytes

`565N` of the yaml-test-suite expects the base64 text of a `!!binary` value. oneyaml
gives the bytes it stands for, as a `Uint8Array`.

## Cases that fail only in the strict count

### The suite's expected result is wrong

For 11 invalid files, the yaml-test-suite lists the wrong events before the error.
Some lists were copied from another case, and some leave out a marker or end a
document that is still open. With the lists corrected, oneyaml passes 402 of 402 in
the strict count. The cases are `4H7K`, `BS4K`, `EB22`, `MUS6/01`, `T833` and
`Y79Y/004` to `Y79Y/009`.

We corrected one expected value too, and that one counts against us: `UGM3` lists
the price `450.00` as the integer 450. oneyaml passes the case as it is published,
but not as corrected, because of [the one number type](#javascript-has-one-number-type).

## The drop-in modules

These results are for the main API. `oneyaml/compat/js-yaml` and
`oneyaml/compat/yaml` follow the libraries they stand in for, also where those
differ from YAML 1.2. The guides list the differences:
[js-yaml](migrate-js-yaml.md#differences-of-the-drop-in-module),
[yaml](migrate-yaml.md#differences-of-the-drop-in-module).
