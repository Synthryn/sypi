import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DISPOSITIONS = new Set(["core", "optional", "remove"]);

type OwnerRecord = {
  readonly disposition: string;
  readonly owner: string;
  readonly prerequisite: string;
};

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function ownerRecord(value: unknown, dependency: string): OwnerRecord {
  const parsed = record(value, `ownership for ${dependency}`);
  const disposition = parsed["disposition"];
  const owner = parsed["owner"];
  const prerequisite = parsed["prerequisite"];
  if (typeof disposition !== "string" || !DISPOSITIONS.has(disposition)) {
    throw new Error(`ownership for ${dependency} needs core, optional, or remove disposition`);
  }
  if (typeof owner !== "string" || owner.length === 0) {
    throw new Error(`ownership for ${dependency} needs package owner`);
  }
  if (typeof prerequisite !== "string" || prerequisite.length === 0) {
    throw new Error(`ownership for ${dependency} needs migration prerequisite`);
  }
  return { disposition, owner, prerequisite };
}

describe("root dependency ownership", () => {
  it("maps every root dependency to a package disposition and prerequisite", () => {
    const rootManifest = record(readJson("../package.json"), "root package manifest");
    const dependencies = record(rootManifest["dependencies"], "root dependencies");
    const ownership = record(
      readJson("../tooling/root-dependency-owners.json"),
      "ownership registry",
    );
    expect(ownership["version"]).toBe(1);
    const declared = record(ownership["dependencies"], "ownership dependencies");

    expect(Object.keys(declared).toSorted()).toEqual(Object.keys(dependencies).toSorted());
    for (const dependency of Object.keys(dependencies)) {
      ownerRecord(declared[dependency], dependency);
    }
  });
});
