/**
 * Regenerates the dependency carve-outs in `registry.json` from the package
 * manifests. L21 couples the two: a dependency added is a name permitted,
 * removal revokes both. Run with `--check` to fail instead of writing, which
 * is how the gate proves the roster still matches the manifests.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { trackedFiles } from "./scan.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REGISTRY = join(ROOT, "tooling/naming/registry.json");
const GENERATED = "dependencies";
const INHERITED = "packages/";

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/**
 * Scope and bare name are separate tokens: prose names a package either way
 * (`@scope/thing`, `thing`), and the scan matches on identifier boundaries, so
 * a specifier only resolves if both halves are permitted.
 */
function tokensFor(specifier: string): string[] {
  if (!specifier.startsWith("@")) return [specifier];
  const slash = specifier.indexOf("/");
  if (slash < 0) return [specifier.slice(1)];
  return [specifier.slice(1, slash), specifier.slice(slash + 1)];
}

function manifestPaths(): string[] {
  return trackedFiles(ROOT).filter((f) => f.endsWith("package.json") && !f.startsWith(INHERITED));
}

export function dependencyTokens(): string[] {
  const tokens = new Set<string>();
  for (const path of manifestPaths()) {
    const parsed: unknown = JSON.parse(readFileSync(join(ROOT, path), "utf8"));
    if (parsed === null || typeof parsed !== "object") continue;
    const manifest = parsed as Record<string, unknown>;
    for (const field of DEPENDENCY_FIELDS) {
      const block = manifest[field];
      if (block === null || typeof block !== "object") continue;
      for (const specifier of Object.keys(block)) {
        for (const token of tokensFor(specifier)) tokens.add(token);
      }
    }
  }
  return [...tokens].toSorted();
}

function generatedEntry(tokens: string[]): Record<string, unknown> {
  return {
    name: "declared-dependencies",
    category: "dependency",
    reason:
      "every package this repository declares - software that cannot say what it runs cannot be documented (L2); regenerated from the manifests, never hand-edited (L21)",
    match: tokens,
    surfaces: ["**"],
    generated: GENERATED,
  };
}

function rewrite(raw: string, tokens: string[]): string {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("registry.json: expected an object at the root");
  }
  const root = parsed as Record<string, unknown>;
  const permitted = Array.isArray(root["permitted"]) ? root["permitted"] : [];
  const kept = permitted.filter(
    (e) =>
      e === null ||
      typeof e !== "object" ||
      (e as Record<string, unknown>)["generated"] !== GENERATED,
  );
  root["permitted"] = [...kept, generatedEntry(tokens)];
  return `${JSON.stringify(root, null, 2)}\n`;
}

function main(): void {
  const tokens = dependencyTokens();
  const current = readFileSync(REGISTRY, "utf8");
  const next = rewrite(current, tokens);
  if (!process.argv.includes("--check")) {
    writeFileSync(REGISTRY, next);
    console.log(`naming: regenerated ${tokens.length} dependency carve-out(s)`);
    return;
  }
  // Compare parsed shape, not bytes: a formatter pass over the registry must
  // not read as a stale roster.
  if (JSON.stringify(JSON.parse(current)) !== JSON.stringify(JSON.parse(next))) {
    console.error(
      "naming: dependency carve-outs are stale - run `npm run naming:deps` and commit the result",
    );
    process.exit(1);
  }
  console.log(`naming: ${tokens.length} dependency carve-out(s) in sync`);
}

main();
