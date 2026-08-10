import { describe, expect, it } from "vitest";
import {
  extensionInvocation,
  normalizeExtensionModules,
  orderExtensionModules,
} from "./extensions.js";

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

  it("joins extension metadata and action descriptors into useful command views", () => {
    const modules = normalizeExtensionModules({
      modules: [
        {
          id: "extensions",
          label: "Extensions",
          enabled: true,
          available: true,
          metadata: {
            commands: [
              { name: "checkpoint", description: "Save a checkpoint", source: "checkpoint" },
            ],
            tools: [{ name: "review", description: "Review a change", source: "review" }],
          },
          actions: [
            { id: "commands", available: true },
            { id: "tools", available: true },
            {
              id: "command",
              available: true,
              input: { properties: { name: { type: "string" }, args: { type: "string" } } },
            },
          ],
          views: [
            { id: "commands", kind: "list", enabled: true, available: true },
            { id: "tools", kind: "list", enabled: true, available: true },
            { id: "command", kind: "command", enabled: true, available: true },
          ],
        },
      ],
    });

    expect(modules.map((module) => module.data.items?.[0]?.label)).toEqual([
      "checkpoint",
      "review",
      undefined,
    ]);
    expect(modules[2]).toMatchObject({ action: { id: "command", available: true } });
    expect(
      extensionInvocation(modules[2], modules[2].action, { name: "checkpoint", args: "now" }),
    ).toEqual({
      module: "extensions",
      action: "command",
      input: { name: "checkpoint", args: "now" },
    });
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
