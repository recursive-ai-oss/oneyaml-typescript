# Security policy

## Supported versions

Security fixes go into the latest release. Older releases are not patched, so
upgrade to the latest. [Stability](docs/stability.md) says what a release
promises.

## Reporting a vulnerability

Report it privately through GitHub, with
[this form](https://github.com/recursive-ai-oss/oneyaml-typescript/security/advisories/new).
Please don't open a public issue or pull request for it.

Include the input or code that shows the problem, the versions of oneyaml and your
runtime, and what you expected. A few lines of YAML or TypeScript are the most
useful thing you can send.

A crash, a hang, or time or memory out of proportion to the input is a valid
report, whether or not you can show that it is exploitable.

## What the library promises

- **Limits by default.** Nesting, input size, scalar size, the digits of an
  integer and what aliases add are capped unless you turn the caps off.
  `limits: "untrusted"` is stricter: use it for any input you don't control.
  [Limits](docs/limits.md) lists each one.
- **No code from the file.** A tag never makes the library build a class or call a
  function that the file names. An unknown tag is kept as data.
- **No stack overflow from deep input.** Nesting is followed without recursion.
- **No change of prototypes.** A key named `__proto__` is an ordinary property of
  the result.
- **No dependencies.** The package brings in no other code.

## What it does not promise

- With `limits: "none"` nothing is capped. Never use it on input you don't trust.
- The default limits allow large files. They are meant for your own files, not for
  uploads.
- `maxKeyCollisions` has [known gaps](docs/limits.md#keys-that-collide).
- What your code does with the values is outside the library's limits, and so are
  functions you give to it, such as the `construct` of a custom type.
