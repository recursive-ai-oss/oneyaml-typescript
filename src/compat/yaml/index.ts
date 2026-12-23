// The `yaml` package's API over this library's parser: one import changes, and
// a parsed document keeps every byte of its source that was not edited.
//
// Not supported, each with an error that names it: the CST layer (`CST`,
// `Lexer`, `Parser`, `Composer`), `Schema` objects, `keepSourceTokens`,
// `stringKeys`, `compat`, `onTagObj`, `setSchema(null)`, custom tags with
// `createNode` or `nodeClass`.
//
// `import YAML from "yaml"` gives the module itself, and `YAML.Document` has to
// work as a type too.
export * from "./api.ts";
export * as default from "./api.ts";
