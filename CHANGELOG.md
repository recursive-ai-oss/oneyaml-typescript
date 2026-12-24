# Changelog

Notable changes to oneyaml for TypeScript and JavaScript. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). [Stability](docs/stability.md) says
what that covers.

## [Unreleased]

## [0.1.0] - 2026-12-24

The first release: YAML 1.2 for TypeScript and JavaScript, written in plain
TypeScript with no dependencies, for Node 22.13 or later, Bun, Deno, browsers
and edge runtimes.

### Added

- `parse` and `parseAll` read YAML 1.2 into JavaScript values, and `stringify`
  writes them ([values](docs/values.md)).
- `parseDocument` opens a file for editing and keeps its comments and layout:
  `get`, `has`, `set` and `delete` by path ([editing](docs/editing.md)).
  `JSON.stringify` writes the content of the document it returns, unless that
  holds a `bigint`, which it refuses, or a `Map`, which it writes as `{}`
  ([JSON](docs/values.md#writing-values-as-json)).
- `patch` applies an RFC 6902 JSON Patch to a document and `mergePatch` an RFC
  7396 merge patch, all or nothing ([patches](docs/patches.md)).
- Limits on every read, with an `"untrusted"` preset for files from strangers
  ([limits](docs/limits.md)).
- `oneyaml/compat/js-yaml`, a drop-in module for js-yaml 4
  ([differences](docs/migrate-js-yaml.md#differences-of-the-drop-in-module)), and
  `oneyaml/compat/yaml`, one for yaml 2
  ([differences](docs/migrate-yaml.md#differences-of-the-drop-in-module)).

[Unreleased]: https://github.com/recursive-ai-oss/oneyaml-typescript/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/recursive-ai-oss/oneyaml-typescript/releases/tag/v0.1.0
