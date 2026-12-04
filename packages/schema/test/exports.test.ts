import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The schema files are public: `@archstone/schema/schemas/<name>.schema.json`.

const schemas = resolve(dirname(fileURLToPath(import.meta.url)), "../schemas");
const require = createRequire(import.meta.url);

describe("@archstone/schema — exported schema files", () => {
  const files = readdirSync(schemas).filter((f) => f.endsWith(".schema.json"));

  it("resolves every schema file by its package specifier", () => {
    expect(files).toContain("cdl.schema.json");
    for (const file of files) {
      const path = require.resolve(`@archstone/schema/schemas/${file}`);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(readFileSync(resolve(schemas, file), "utf8")));
    }
  });

  it("ships the directory the export points into", () => {
    const manifest = JSON.parse(readFileSync(resolve(schemas, "../package.json"), "utf8")) as { files: string[]; exports: Record<string, unknown> };
    expect(manifest.files).toContain("schemas");
    expect(manifest.exports["./schemas/*.json"]).toBe("./schemas/*.json");
  });
});
