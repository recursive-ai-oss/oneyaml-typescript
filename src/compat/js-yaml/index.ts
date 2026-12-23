// The API of js-yaml 4, for code that changes one import:
//
//     import yaml from "oneyaml/compat/js-yaml";
//
// It runs on the TypeScript parser on every runtime.
import type { DumpOptions as Dumping } from "./dump.ts";
import { dump } from "./dump.ts";
import { type Mark as Position, YAMLException } from "./exception.ts";
import {
  type EventType as Event,
  type LoadOptions as Loading,
  load,
  loadAll,
  type State as ParserState,
} from "./load.ts";
import {
  CORE_SCHEMA,
  DEFAULT_SCHEMA,
  type SchemaDefinition as Definition,
  FAILSAFE_SCHEMA,
  JSON_SCHEMA,
  Schema,
  Type,
  type TypeConstructorOptions as TypeOptions,
  types,
} from "./schema.ts";

export type { DumpOptions } from "./dump.ts";
export type { Mark } from "./exception.ts";
export type { EventType, LoadOptions, State } from "./load.ts";
export type { SchemaDefinition, TypeConstructorOptions } from "./schema.ts";
export {
  CORE_SCHEMA,
  DEFAULT_SCHEMA,
  dump,
  FAILSAFE_SCHEMA,
  JSON_SCHEMA,
  load,
  loadAll,
  Schema,
  Type,
  types,
  YAMLException,
};

function removed(from: string, to: string): (...args: unknown[]) => never {
  return () => {
    throw new Error(
      `Function yaml.${from} is removed in js-yaml 4. ` +
        `Use yaml.${to} instead, which is now safe by default.`,
    );
  };
}

export const safeLoad = removed("safeLoad", "load");
export const safeLoadAll = removed("safeLoadAll", "loadAll");
export const safeDump = removed("safeDump", "dump");

const yaml = {
  Type,
  Schema,
  FAILSAFE_SCHEMA,
  JSON_SCHEMA,
  CORE_SCHEMA,
  DEFAULT_SCHEMA,
  load,
  loadAll,
  dump,
  YAMLException,
  types,
  safeLoad,
  safeLoadAll,
  safeDump,
};

// So that code can write `yaml.LoadOptions` after a default import.
declare namespace yaml {
  export type DumpOptions = Dumping;
  export type EventType = Event;
  export type LoadOptions = Loading;
  export type Mark = Position;
  export type SchemaDefinition = Definition;
  export type State = ParserState;
  export type TypeConstructorOptions = TypeOptions;
  export type Schema = InstanceType<typeof import("./schema.ts").Schema>;
  export type Type = InstanceType<typeof import("./schema.ts").Type>;
  export type YAMLException = InstanceType<typeof import("./exception.ts").YAMLException>;
}

// `require()` gives the same object as the default import, as it does for js-yaml.
export { yaml as default, yaml as "module.exports" };
