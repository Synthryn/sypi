import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePackageCatalog } from "../../../../packages/runtime/src/plugins/catalog.ts";
import { parseBundleCatalog } from "../../../../packages/runtime/src/plugins/bundles.ts";

const root = new URL("../../../../catalog/", import.meta.url);
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, root), "utf8"));
const packages = parsePackageCatalog(read("packages.json"));
const bundle = (patch: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  bundles: [{ id: "x", title: "X", icon: "code", description: "d", plugins: ["git"], ...patch }],
});

describe("bundle catalog", () => {
  it("accepts the shipped bundles: every member is an official package", () => {
    const { bundles } = parseBundleCatalog(read("bundles.json"), packages);
    expect(bundles.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "coding",
        "agent",
        "assistant",
        "on-call",
        "team",
        "web",
        "devops",
        "data",
        "docs",
        "minimal",
        "developer",
        "writer",
        "reviewer",
      ]),
    );
    expect(bundles.find(({ id }) => id === "coding")?.plugins).toEqual(
      expect.arrayContaining(["checkpoints", "git", "search-fetch", "code-intelligence", "plan"]),
    );
  });

  it("ships the preselected first-run bundle with plans, checkpoints and sub-agents", () => {
    const { bundles } = parseBundleCatalog(read("bundles.json"), packages);
    expect(bundles.find(({ id }) => id === "essentials")?.plugins).toEqual([
      "plan",
      "checkpoints",
      "subagents",
    ]);
  });

  it("keeps the migration runner out of first-run bundles", () => {
    const { bundles } = parseBundleCatalog(read("bundles.json"), packages);
    expect(bundles.flatMap(({ plugins }) => plugins)).not.toContain("db-migrations");
  });

  it("keeps the assistant and agent personas apart", () => {
    const { bundles } = parseBundleCatalog(read("bundles.json"), packages);
    const members = (id: string) => bundles.find((b) => b.id === id)?.plugins ?? [];
    expect(members("assistant")).toEqual(expect.arrayContaining(["scheduler", "memory", "slack"]));
    expect(members("agent")).not.toContain("slack");
  });

  it.each([
    ["an unknown package", { plugins: ["nope"] }, /official/u],
    ["no packages", { plugins: [] }, /Invalid bundle/u],
    ["a package twice", { plugins: ["git", "git"] }, /twice/u],
    ["a bad id", { id: "Bad Id" }, /Invalid bundle/u],
    ["no description", { description: "" }, /Invalid bundle/u],
    ["a bad icon", { icon: "../x" }, /Invalid bundle/u],
  ])("refuses a bundle with %s", (_name, patch, message) => {
    expect(() => parseBundleCatalog(bundle(patch), packages)).toThrow(message);
  });

  it("refuses a duplicate bundle id and a community package", () => {
    const twice = { schemaVersion: 1, bundles: [...bundle().bundles, ...bundle().bundles] };
    expect(() => parseBundleCatalog(twice, packages)).toThrow(/Duplicate/u);
    const community = {
      ...packages,
      packages: packages.packages.map((entry) => ({ ...entry, provenance: "community" as const })),
    };
    expect(() => parseBundleCatalog(bundle(), community)).toThrow(/official/u);
  });
});
