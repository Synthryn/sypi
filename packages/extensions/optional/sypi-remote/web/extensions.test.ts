import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import {
  createExtensionViews,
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

  it("bounds oversized modules and view declarations before normalization", () => {
    const views = Array.from({ length: 39 }, (_, index) => ({ id: `view-${index}` }));
    views.push({ id: "view-tail-sentinel" });
    const capabilities = Array.from({ length: 40 }, (_, index) => ({ id: `capability-${index}` }));
    const declaredModules = Array.from({ length: 96 }, (_, index) => ({
      id: `module-${index}`,
      views: index === 0 ? views : undefined,
      capabilities: index === 1 ? capabilities : undefined,
    }));

    const modules = normalizeExtensionModules({ modules: declaredModules });

    expect(modules).toHaveLength(64);
    expect(modules.total).toBe(96);
    expect(modules.truncated).toBe(true);
    expect(modules[0]?.views).toHaveLength(24);
    expect(modules[0]?.views.total).toBe(40);
    expect(modules[0]?.views.truncated).toBe(true);
    expect(JSON.stringify(modules)).not.toContain("view-tail-sentinel");
    expect(modules[1]?.views).toHaveLength(24);
    expect(modules[1]?.views.total).toBe(40);
    expect(modules[1]?.views.truncated).toBe(true);
  });

  it("does not retain untrusted tails in normalized module state", () => {
    const tail = "tail-sentinel";
    const oversized = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`field-${index}`, `value-${index}`]),
    );
    oversized.tail = tail;
    const modules = normalizeExtensionModules({
      modules: [
        {
          id: "bounded",
          metadata: { oversized },
          actions: [{ id: "run", input: { properties: oversized }, raw: tail }],
          views: [{ id: "details", data: { oversized }, raw: tail }],
          raw: tail,
        },
      ],
    });

    const module = modules[0];
    if (module === undefined) throw new Error("normalized module is missing");
    expect(JSON.stringify(modules)).not.toContain(tail);
    expect(module).not.toHaveProperty("raw");
    expect(module.actions[0]).not.toHaveProperty("raw");
    expect(module.views[0]).not.toHaveProperty("raw");
    expect(Object.keys(module.metadata)).toHaveLength(1);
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
    expect(
      orderExtensionModules(
        Array.from({ length: 96 }, (_, index) => ({ id: `module-${index}`, title: "Module" })),
      ),
    ).toHaveLength(64);
  });

  it("caps oversized stored preferences before ordering and persistence", () => {
    const { document, Element, Event } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    let saved = "";
    const storage: Storage = {
      length: 0,
      clear: () => {},
      getItem: () =>
        JSON.stringify({
          collapsed: Array.from({ length: 1_000 }, (_, index) => `module-${index}`),
          pinned: Array.from({ length: 1_000 }, (_, index) => `module-${index}`),
          order: Array.from({ length: 1_000 }, (_, index) => `module-${index}`),
        }),
      key: () => null,
      removeItem: () => {},
      setItem: (_key: string, value: string) => {
        saved = value;
      },
    };

    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount, storage });
      controller.update({ modules: [{ id: "module-0" }] });
      const pin = mount.querySelector('button[aria-label="Pin extension"]');
      if (pin === null) throw new Error("pin control is missing");
      pin.dispatchEvent(new Event("click"));

      const persisted = JSON.parse(saved);
      expect(persisted.collapsed).toHaveLength(1);
      expect(persisted.pinned).toHaveLength(0);
      expect(persisted.order).toHaveLength(1);
      expect(persisted.collapsed.length).toBeLessThanOrEqual(64);
      expect(persisted.pinned.length).toBeLessThanOrEqual(64);
      expect(persisted.order.length).toBeLessThanOrEqual(64);
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });
});
