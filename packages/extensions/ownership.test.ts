import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function readObject(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, path), "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not an object`);
  }
  return parsed as Record<string, unknown>;
}

function objectField(record: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = record[field];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} is not an object`);
  }
  return value as Record<string, unknown>;
}

describe("official optional package workspace", () => {
  it("is an npm workspace kept in lock metadata and aggregate typechecking", () => {
    const manifest = readObject("package.json");
    const lockRoot = objectField(objectField(readObject("package-lock.json"), "packages"), "");
    const typecheck = readFileSync(join(ROOT, "tsconfig.packages.json"), "utf8");

    expect(manifest["workspaces"]).toEqual(expect.arrayContaining(["packages/extensions/*"]));
    expect(lockRoot["workspaces"]).toEqual(expect.arrayContaining(["packages/extensions/*"]));
    expect(typecheck).toContain('"packages/extensions/**/*.ts"');
  });
});
