import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The package root is imported by edge-safe surfaces (`@archstone/runtime/http`, the embedded
// agent), so neither it nor what it is built into may reach a Node built-in. The guarded fetch is
// Node-only and lives behind its own subpath.

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SPEC_RE = /(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const isBuiltin = (spec: string) => spec.startsWith("node:") || builtinModules.includes(spec);

/** Every specifier reachable from `entry` by following relative imports. */
function specifiers(entry: string, extensions: string[]): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, "utf8").matchAll(SPEC_RE)) {
      const spec = (m[1] ?? m[2])!;
      found.push(spec);
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(file), spec);
      const next = extensions.map((e) => `${base}${e}`).find((c) => existsSync(c));
      if (next) queue.push(next);
    }
  }
  return found;
}

describe("@archstone/provider-rest — the root stays edge-safe", () => {
  it("src/index.ts reaches no Node built-in and not the guarded fetch", () => {
    const found = specifiers(resolve(pkg, "src/index.ts"), [".ts"]);
    expect(found.filter((s) => isBuiltin(s) || s.includes("guarded-fetch") || s === "./address")).toEqual([]);
    expect(found).toContain("./host-pattern");
  });

  it("the built root bundle reaches no Node built-in, through any chunk", () => {
    const found = specifiers(resolve(pkg, "dist/index.js"), ["", ".js"]);
    expect(found.filter((s) => isBuiltin(s) || s.includes("guarded-fetch"))).toEqual([]);
    expect(found).toContain("@archstone/emitter-support");
  });

  it("the guarded fetch resolves through its subpath export, and the root does not export it", async () => {
    const subpath = await import("@archstone/provider-rest/guarded-fetch");
    expect(typeof subpath.createGuardedFetch).toBe("function");
    expect(Object.keys(await import("@archstone/provider-rest"))).not.toContain("createGuardedFetch");
  });
});
