// What `#editor` is where everything is one file: in browsers, in edge runtimes
// and in a bundled application.
// Named, not `import * as`: a namespace object would keep the editor in every
// application that bundles the package, whether it opens a document or not.
import { openDocument } from "../editor.ts";

export function loadEditor(): typeof import("../editor.ts") {
  return { openDocument };
}
