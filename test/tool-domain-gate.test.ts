import { describe, expect, it } from "vitest";
import { type Discovered, reconcile, type Registry } from "../tooling/commands/scan.ts";

const budget = {
  max: 0,
  maxUnused: 0,
  raises: [{ date: "2026-07-31", max: 0, reason: "test" }],
} as const;

function registry(surface: string): Registry {
  return {
    budget,
    commands: [],
    tools: [
      {
        name: "<computed overrides>",
        domain: "tools",
        surface,
        why: "restyles existing tools without changing their model-facing definitions",
        dynamic: true,
      },
    ],
  };
}

function discovered(surface: string): Discovered {
  return {
    commands: new Map(),
    tools: new Map(),
    dynamicTools: [surface],
  };
}

describe("dynamic model-facing tool declarations", () => {
  it("accepts a computed registration declared by its owning surface", () => {
    expect(
      reconcile(registry("extensions/cards"), discovered("extensions/cards")).failures,
    ).toEqual([]);
  });

  it("does not let an unrelated dynamic declaration excuse the registration", () => {
    const failures = reconcile(
      registry("extensions/cards"),
      discovered("extensions/undeclared"),
    ).failures.join("\n");

    expect(failures).toContain("extensions/undeclared");
    expect(failures).toContain("extensions/cards");
  });
});
