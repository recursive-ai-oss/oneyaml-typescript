# Contributing

Thanks for helping. Bug reports, small reproductions, documentation fixes and pull
requests are all welcome.

## Before you start

- **Found a vulnerability?** Don't open an issue. Follow
  [SECURITY.md](SECURITY.md).
- **Found a bug?** Open an issue with the smallest YAML and code that show it, the
  versions of oneyaml and your runtime, and what you expected. An edit that
  changes anything but the value you set is a bug.
- **Want a feature?** Open an issue first and describe the problem you want to
  solve. The API is small on purpose, so a feature that wasn't discussed may not
  be accepted.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node 22.15 or later, which the test tools use, and Bun and Deno for the
full check. ([Users need less](docs/stability.md#runtimes).)

```sh
npm ci
npm run build   # dist/, and maps/ and internal/, which are not published
npm test        # every test, after a build
npm run gate    # everything that must pass
```

To run one test file: `npm test -- test/api.test.ts`. The tests read the built
package, so build again after a change in `src/`. `npm run format` formats the
code.

- `src/` is the public API, and `src/core/` the parser, loader, writer and editor.
- `src/compat/` is the API of other libraries.
- `test/` holds the tests, `tools/` the build and the checks.
- `.gitignore` lists what may be committed at the top level, so a new file there
  needs a line in it.

## What a good pull request has

- **One change.** Keep it to one fix or one feature.
- **A test that fails without it.**
- **A passing `npm run gate`.** It builds, checks types and format, runs the
  tests, loads the package on Node, Bun and Deno, and checks what would be
  published.
- **No new dependency.** The package has none.
- **Documentation.** Exports and options have a doc comment. A change that users
  can see is described in `docs/`, and has a line under Unreleased in
  [CHANGELOG.md](CHANGELOG.md). Mark breaking changes.
- **No difference left unsaid.** If a drop-in module behaves differently from its
  original, the guide for [js-yaml](docs/migrate-js-yaml.md) or
  [yaml](docs/migrate-yaml.md) says so.

## Samples in the documentation

`test/docs.test.ts` checks the types of every `ts` or `js` block in `README.md` and
`docs/`, runs it, and compares what it prints with the `text` block that follows.
Each block is a whole program with its imports. The test also checks links
between the pages. Run it with `npm test -- test/docs.test.ts`.

## License

The project is licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
Unless you say otherwise, your contribution is licensed the same way, without
additional terms.
