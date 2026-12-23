// Loaded with `--import` to run the .ts tools and tests. Some Node builds, Linux
// distributions' among them, leave out type stripping; esbuild stands in there.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

if (!process.features.typescript) {
  const { transformSync } = await import("esbuild");
  registerHooks({
    load(url, context, next) {
      if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), "utf8"), { loader: "ts" });
      return { format: "module", source: code, shortCircuit: true };
    },
  });
}
