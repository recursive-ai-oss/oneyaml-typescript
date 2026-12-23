// Loads the built package the way a user would, on whichever runtime runs this.
// The oldest Node that is supported runs it too, so it uses nothing newer.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { parse, parseDocument, stringify } from "oneyaml";
import jsYaml from "oneyaml/compat/js-yaml";
import * as yaml from "oneyaml/compat/yaml";
import * as standalone from "../dist/standalone.js";

const warnings = [];
globalThis.process?.on("warning", (warning) => warnings.push(warning.message));

function check(oneyaml) {
  assert.deepEqual(oneyaml.parse(oneyaml.stringify({ a: 1 })), { a: 1 });
  const doc = oneyaml.parseDocument("a: 1");
  doc.set(["a"], 2);
  assert.equal(doc.toString(), "a: 2");
}
const checkJsYaml = (module) => assert.equal(module.dump(module.load("a: 1")), "a: 1\n");
const checkYaml = (module) => assert.equal(module.stringify(module.parse("a: 1")), "a: 1\n");

// For Node, the editor is a file of its own, read when first needed.
check({ parse, parseDocument, stringify });
checkJsYaml(jsYaml);
checkYaml(yaml);
// The one file that browsers, edge runtimes and bundlers get.
check(standalone);

// On Node, `require` loads these ES modules too, and says nothing about it.
if (!("Bun" in globalThis || "Deno" in globalThis)) {
  const require = createRequire(import.meta.url);
  check(require("oneyaml"));
  // As with js-yaml itself, what `require` gives is the object, not a namespace.
  checkJsYaml(require("oneyaml/compat/js-yaml"));
  checkYaml(require("oneyaml/compat/yaml"));
  // A warning is delivered on a later turn.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warnings, []);
}
console.log("loaded");
