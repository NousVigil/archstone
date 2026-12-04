import { defineConfig } from "tsup";

export default defineConfig({
  // `./guarded-fetch` is Node-only and its own subpath: the root is imported by edge-safe
  // surfaces. `splitting: false` keeps each entry self-contained, so no shared chunk can carry
  // a node: import into the root bundle.
  entry: ["src/index.ts", "src/guarded-fetch.ts"],
  splitting: false,
  removeNodeProtocol: false,
  format: ["esm"],
  platform: "node",
  target: "es2022",
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["@archstone/compiler", "@archstone/emitter-support"],
});
