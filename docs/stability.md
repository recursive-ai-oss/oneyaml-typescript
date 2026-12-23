# Stability

What a release of oneyaml promises, and where it runs.

## Versions

oneyaml follows [Semantic Versioning](https://semver.org/). From 1.0.0 on,
breaking changes come only in a major release. Before that, a minor release may
hold them, and the [changelog](../CHANGELOG.md) marks each one.

The promise covers what the documentation describes:

- the exports of `oneyaml` ([API reference](api.md)), `oneyaml/compat/js-yaml` and
  `oneyaml/compat/yaml`, and their types,
- the classes of errors and their `code`,
- the values that valid YAML reads as.

A minor or patch release may still:

- **add** exports, options, methods and error codes, so give a `switch` on
  `code` a default case,
- **fix bugs,** which includes refusing input that YAML 1.2 calls invalid, and
  output that didn't read back as the value written,
- **change the text of error messages.** Match errors by class and `code`,
- **bring a drop-in module closer to its original.** Each follows one version of
  it, named in its guide: [js-yaml](migrate-js-yaml.md), [yaml](migrate-yaml.md).
  The changelog lists every such change, fixes included.

Files inside the package that aren't in its `exports` are not part of the API.

## Runtimes

| Runtime                 | Supported                                             |
| ----------------------- | ----------------------------------------------------- |
| Node                    | 22.13 or later                                        |
| Bun, Deno               | the current release                                   |
| browsers, edge runtimes | those with ES2023 and `String.prototype.isWellFormed` |

The package is ES modules only. On Node, `require("oneyaml")` works too: 22.13 is
the first release that loads ES modules that way without a warning.

22.13 is the oldest Node that oneyaml runs on, not the one to choose for files from
strangers: [those need a patched release](limits.md#files-from-strangers).

It has no dependencies, and the same code runs everywhere. Types are included.

The types need TypeScript 5.6 or later. CI checks them with 5.6.3; 5.5 cannot
read them.

### When support is dropped

Every Node line that [nodejs.org](https://nodejs.org/en/about/previous-releases)
still supports is supported, from 22.13 on. Dropping a line that has reached its
end of life can come in a minor release, and the
[changelog](../CHANGELOG.md) says so.
