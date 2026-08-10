import { describe, expect, it } from "vitest";
import { normalizeExtensionModules, orderExtensionModules } from "./extensions.js";

describe("extension view manifest", () => {
  it("keeps only enabled and available modules, with unknown kinds as inspectors", () => {
    expect(
      normalizeExtensionModules({
        extensions: [
          { id: "off", enabled: false, capabilities: [{ kind: "status" }] },
          { id: "on", name: "On", capabilities: [{ kind: "new-kind", data: { x: "<safe>" } }] },
          { id: "missing", capabilities: [{ kind: "command", available: false }] },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        id: "on-new-kind-0",
        extensionId: "on",
        kind: "inspector",
        title: "On",
      }),
    ]);
  });

  it("represents an enabled extension with no declared view as an inspector", () => {
    expect(normalizeExtensionModules({ extensions: [{ id: "plain", enabled: true }] })).toEqual([
      expect.objectContaining({ id: "plain-inspector-0", kind: "inspector" }),
    ]);
  });

  it("puts pinned modules first and honors saved order", () => {
    const modules = [
      { id: "three", title: "Three" },
      { id: "one", title: "One" },
      { id: "two", title: "Two" },
    ];
    const preferences = { pinned: new Set(["two"]), order: ["one", "two", "three"] };
    expect(orderExtensionModules(modules, preferences).map((module) => module.id)).toEqual([
      "two",
      "one",
      "three",
    ]);
  });
});
