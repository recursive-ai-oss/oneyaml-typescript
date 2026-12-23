// Type-checked by CI with the oldest TypeScript that docs/stability.md names,
// to show that it can read the declarations of every entry point.
import { type ParseOptions, parse, parseDocument, type YAMLDocument, YAMLError } from "oneyaml";
import jsYaml, { type LoadOptions } from "oneyaml/compat/js-yaml";
import YAML, { type Document } from "oneyaml/compat/yaml";

const options: ParseOptions = { merge: true };
export const value: unknown = parse("a: 1", options);
export const document: YAMLDocument = parseDocument("a: 1");
export const code = (error: unknown) => (error instanceof YAMLError ? error.code : undefined);
const loading: LoadOptions = { json: true };
export const loaded: unknown = jsYaml.load("a: 1", loading);
export const other: Document = YAML.parseDocument("a: 1");
