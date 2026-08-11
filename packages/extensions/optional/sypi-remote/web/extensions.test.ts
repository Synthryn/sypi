import { describe, expect, it } from "vitest";
import {
  extensionInvocation,
  normalizeExtensionModules,
  orderExtensionModules,
} from "./extensions.js";

describe("extension capability surface", () => {
  it("keeps enabled, disabled, degraded, and unknown modules honest", () => {
    const modules = normalizeExtensionModules({
      modules: [
        {
          id: "disabled",
          name: "Disabled extension",
          enabled: false,
          actions: [{ id: "run", available: true }],
        },
        {
          id: "missing",
          name: "Missing extension",
          available: false,
          reason: "optional adapter is not installed",
          actions: [{ id: "run", available: true }],
        },
        { id: "degraded", name: "Degraded extension", status: "degraded" },
        { id: "unknown", name: "Unknown extension", views: [{ id: "new", kind: "future" }] },
      ],
    });

    expect(modules.map((module) => [module.id, module.status, module.available])).toEqual([
      ["disabled", "unavailable", false],
      ["missing", "unavailable", false],
      ["degraded", "degraded", true],
      ["unknown", "available", true],
    ]);
    expect(modules[0]?.actions[0]).toMatchObject({
      id: "run",
      available: false,
      reason: "This extension is disabled on the connected host.",
    });
    expect(modules[1]?.reason).toBe("optional adapter is not installed");
    expect(modules[3]?.views[0]).toMatchObject({ id: "new", kind: "inspector" });
  });

  it("normalizes extension metadata into bounded command and tool resources", () => {
    const commands = Array.from({ length: 30 }, (_, index) => ({ name: `command-${index}` }));
    const modules = normalizeExtensionModules({
      extensions: [
        {
          id: "extension-surface",
          kind: "extension",
          metadata: {
            commands,
            tools: [{ name: "review", description: "Review a change", source: "review.ts" }],
          },
          actions: [
            { id: "commands", method: "GET", available: true },
            { id: "command", method: "POST", available: true },
          ],
        },
      ],
    });

    expect(modules).toHaveLength(1);
    expect(modules[0]?.resources).toHaveLength(25);
    expect(modules[0]?.resources[0]).toMatchObject({
      name: "command-0",
      kind: "commands",
    });
    expect(modules[0]?.resources.at(-1)).toMatchObject({ name: "review", kind: "tools" });
  });

  it("falls back to the alternate manifest field when the primary field is malformed", () => {
    expect(
      normalizeExtensionModules({ modules: "not-a-list", extensions: [{ id: "fallback" }] }),
    ).toEqual([expect.objectContaining({ id: "fallback", title: "Fallback" })]);
    expect(
      normalizeExtensionModules({ extensions: [{ actions: [{ id: "run", available: true }] }] })[0],
    ).toMatchObject({
      available: false,
      reason: "The host returned a capability without an identifier.",
    });
  });

  it("only creates invocations for actions that are actually available", () => {
    const [module] = normalizeExtensionModules({
      modules: [
        {
          id: "actions",
          actions: [
            { id: "run", available: true },
            { id: "blocked", available: false },
          ],
        },
      ],
    });
    if (module === undefined) throw new Error("normalized module is missing");
    const availableAction = module.actions[0];
    const unavailableAction = module.actions[1];
    if (availableAction === undefined || unavailableAction === undefined)
      throw new Error("normalized actions are missing");
    expect(extensionInvocation(module, availableAction, { value: 1 })).toEqual({
      module: "actions",
      action: "run",
      input: { value: 1 },
    });
    expect(extensionInvocation(module, unavailableAction)).toBeUndefined();
    expect(extensionInvocation(module, undefined)).toBeUndefined();
  });

  it("puts pinned modules first and tolerates missing preference fields", () => {
    const modules = [
      { id: "three", title: "Three" },
      { id: "one", title: "One" },
      { id: "two", title: "Two" },
    ];
    expect(orderExtensionModules(modules).map((module) => module.id)).toEqual([
      "one",
      "three",
      "two",
    ]);
    expect(
      orderExtensionModules(modules, {
        pinned: new Set(["two"]),
        order: ["one", "two", "three"],
      }).map((module) => module.id),
    ).toEqual(["two", "one", "three"]);
  });
});
