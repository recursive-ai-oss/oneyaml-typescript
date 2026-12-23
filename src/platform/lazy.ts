// What `#editor` is on a server runtime running the package as installed: the
// editor is a file of its own, read when the first document is opened. Required,
// not imported, because the call that opens one cannot wait.
import { createRequire } from "node:module";
import type * as Editor from "../editor.ts";

// `REQUIRE` becomes `require` once the package is built. Node has no such thing
// in a module, so `createRequire` reads the file there. A bundler that does not
// follow `createRequire` does follow a plain `require`, and takes the file into
// its output. `node -e` and the REPL define a global of the same name, which
// would resolve from the wrong place.
declare const REQUIRE: (path: string) => unknown;
const load = createRequire(import.meta.url);
const bundled = () =>
  typeof REQUIRE === "function" && REQUIRE !== Reflect.get(globalThis, "require");

let editor: typeof Editor | undefined;

// The paths are from dist/, where the build puts the code that runs this.
export function loadEditor(): typeof Editor {
  editor ??= (bundled() ? REQUIRE("./editor.js") : load("./editor.js")) as typeof Editor;
  return editor;
}
