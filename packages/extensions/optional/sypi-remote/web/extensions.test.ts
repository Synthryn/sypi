import type { BrowserTestGlobals } from "../browser-test-globals.js";

import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import {
  createExtensionViews,
  extensionInvocation,
  normalizeExtensionModules,
  orderExtensionModules,
} from "./extensions.js";

const browserGlobal = globalThis as unknown as BrowserTestGlobals;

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

  it("keeps a giant summary bounded until its explicit detail control is used", () => {
    const { document, Element, Event } = parseHTML("<div></div>");
    const previousDocument = browserGlobal.document;
    const previousElement = browserGlobal.Element;
    browserGlobal.document = document;
    browserGlobal.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount });
      controller.update({ modules: [{ id: "long", label: "Long", description: "x".repeat(512) }] });
      const toggle = mount.querySelector('button[aria-label="Show full extension description"]');
      const card = mount.querySelector('[data-module-id="long"]');
      if (toggle === null || card === null) throw new Error("description control is missing");
      toggle.dispatchEvent(new Event("click"));
      expect(card.classList.contains("is-description-expanded")).toBe(true);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      controller.update({ modules: [{ id: "short", label: "Short", description: "Brief" }] });
      expect(mount.querySelector(".extension-description-toggle")).toBeNull();
    } finally {
      browserGlobal.document = previousDocument;
      browserGlobal.Element = previousElement;
    }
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

  it("clips every retained descriptor string before search or rendering", () => {
    const giant = "x".repeat(20_000);
    const modules = normalizeExtensionModules({
      modules: [
        {
          id: giant,
          label: giant,
          description: giant,
          features: [giant],
          actions: [
            {
              id: giant,
              label: giant,
              description: giant,
              reason: giant,
              method: giant,
              available: false,
            },
          ],
          metadata: {
            commands: [{ name: giant, description: giant, source: giant }],
          },
          views: [{ id: giant, title: giant, description: giant, reason: giant }],
        },
      ],
    });
    const module = modules[0];
    if (module === undefined) throw new Error("normalized module is missing");
    expect(module.id.length).toBeLessThanOrEqual(128);
    expect(module.title.length).toBeLessThanOrEqual(512);
    expect(module.description.length).toBeLessThanOrEqual(512);
    expect(module.features[0]?.length).toBeLessThanOrEqual(512);
    expect(module.actions[0]?.description.length).toBeLessThanOrEqual(512);
    expect(module.resources[0]?.source.length).toBeLessThanOrEqual(512);
    expect(module.views[0]?.description.length).toBeLessThanOrEqual(512);
    expect(JSON.stringify(modules).length).toBeLessThan(40_000);
  });

  it("fails closed when a contract descriptor omits availability fields", () => {
    const modules = normalizeExtensionModules({
      contract: { id: "sypi.remote.capabilities", version: "1.0" },
      protocolVersion: "0.2",
      modules: [
        {
          id: "strict-action",
          name: "Strict action",
          label: "Strict action",
          version: "1.0",
          kind: "extension",
          status: "available",
          enabled: true,
          available: true,
          description: "Strict action descriptor",
          features: [],
          actions: [{ id: "run", method: "POST", description: "Run" }],
          views: [],
        },
        {
          id: "strict-module",
          name: "Strict module",
          label: "Strict module",
          version: "1.0",
          kind: "extension",
          status: "available",
          description: "Strict module descriptor",
          features: [],
          actions: [],
          views: [],
        },
      ],
    });
    const module = modules[0];
    if (module === undefined) throw new Error("normalized module is missing");
    expect(module).toMatchObject({
      enabled: true,
      available: true,
      status: "available",
    });
    expect(module.actions[0]).toMatchObject({
      available: false,
      reason: "The host returned an action without a valid availability decision.",
    });
    expect(extensionInvocation(module, module.actions[0])).toBeUndefined();
    expect(modules[1]).toMatchObject({
      enabled: false,
      available: false,
      status: "unavailable",
      reason: "The host returned a capability without a valid availability decision.",
    });
  });

  it("shows an actionable unsupported state for incompatible contracts", () => {
    const { document, Element } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount });
      controller.update({
        contract: { id: "other.capabilities", version: "9.0" },
        protocolVersion: "0.2",
        modules: [],
      });
      expect(mount.querySelector(".extension-error")?.textContent).toContain("Unsupported");
      expect(mount.querySelector(".extension-boundary-title")?.textContent).toBe(
        "Extension workspace unavailable",
      );
      expect(mount.querySelector(".extension-boundary-remedy")?.textContent).toContain(
        "Reconnect a compatible host",
      );
      expect(mount.textContent).not.toContain("No extension capabilities were reported");
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });

  it("starts with a loading boundary and renders useful actions with safe host details", () => {
    const { document, Element, Event } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const invocations: unknown[] = [];
      const controller = createExtensionViews({
        mount,
        onAction: (invocation) => {
          invocations.push(invocation);
        },
      });
      expect(mount.querySelector(".extension-boundary-loading")?.textContent).toContain(
        "Loading extension workspace",
      );
      controller.update({
        modules: [
          {
            id: "extensions",
            label: "Extensions",
            metadata: {
              commands: [{ name: "checkpoint", description: "Save a checkpoint" }],
              accessToken: "host-secret",
            },
            actions: [
              {
                id: "command",
                available: true,
                input: {
                  type: "object",
                  properties: { name: { type: "string" }, args: { type: "string" } },
                },
              },
            ],
          },
        ],
      });
      const details = mount.querySelector(".extension-host-details");
      const command = mount.querySelector<HTMLButtonElement>(
        'button[aria-label="Close extension workspace"]',
      );
      const run = mount.querySelector<HTMLButtonElement>(
        ".extension-resource-row .extension-action",
      );
      if (details === null || command === null || run === null)
        throw new Error("extension workspace controls are missing");
      expect(details.textContent).toContain("Capability id");
      expect(details.textContent).not.toContain("host-secret");
      expect(mount.textContent).toContain("checkpoint");
      run.dispatchEvent(new Event("click"));
      expect(invocations).toEqual([
        { module: "extensions", action: "command", input: { name: "checkpoint", args: "" } },
      ]);
      command.dispatchEvent(new Event("click"));
      expect(mount.querySelector('button[aria-label="Open extension workspace"]')).not.toBeNull();
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });

  it("contains a malformed host update and recovers on the next valid manifest", () => {
    const { document, Element } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount });
      const malformed = {};
      Object.defineProperty(malformed, "modules", {
        get: () => {
          throw new Error("host manifest failed while loading");
        },
      });
      expect(() => controller.update(malformed)).not.toThrow();
      expect(mount.querySelector(".extension-error")?.textContent).toContain(
        "host manifest failed",
      );
      expect(mount.querySelector(".extension-boundary-remedy")?.textContent).toContain(
        "Reconnect a compatible host",
      );

      controller.update({ modules: [{ id: "recovered", label: "Recovered" }] });
      expect(mount.querySelector('[data-module-id="recovered"]')).not.toBeNull();
      expect(mount.querySelector(".extension-boundary")).toBeNull();
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });

  it("rejects oversized preference bytes before parsing and retaining IDs", () => {
    const { document, Element, Event } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    let saved = "";
    const storage: Storage = {
      length: 0,
      clear: () => {},
      getItem: () => `{"collapsed":["${"x".repeat(100_000)}"]}`,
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
      expect(new TextEncoder().encode(saved).byteLength).toBeLessThanOrEqual(64 * 1024);
      expect(saved).not.toContain("x".repeat(100));
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });

  it("disables actions with unsupported input schemas", () => {
    const modules = normalizeExtensionModules({
      modules: [
        {
          id: "input",
          actions: [
            { id: "array", available: true, input: { type: "array" } },
            { id: "primitive", available: true, input: "string" },
            { id: "object", available: true, input: { type: "object", properties: [] } },
          ],
        },
      ],
    });
    const actions = modules[0]?.actions;
    if (actions === undefined) throw new Error("normalized actions are missing");
    expect(actions.every((action) => !action.available)).toBe(true);
    expect(actions.every((action) => action.reason).toString()).toBe("true");
    expect(actions.every((action) => extensionInvocation(modules[0], action) === undefined)).toBe(
      true,
    );
  });

  it("renders bounded details for view kinds without full controls", () => {
    const { document, Element } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    globalThis.document = document;
    globalThis.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount });
      controller.update({
        modules: [
          {
            id: "views",
            views: [
              { id: "command", kind: "command", data: { message: "run" } },
              { id: "approval", kind: "approval", data: { message: "approve" } },
              { id: "artifact", kind: "artifact", data: { message: "file" } },
              { id: "form", kind: "form", data: { message: "fill" } },
            ],
          },
        ],
      });
      expect(mount.querySelectorAll(".extension-inspector")).toHaveLength(4);
      expect(mount.textContent).toContain("interactive controls unavailable");
    } finally {
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });

  it("preserves search selection and control focus across rerenders", () => {
    const { document, Element, Event } = parseHTML("<div></div>");
    const previousDocument = globalThis.document;
    const previousElement = globalThis.Element;
    const previousCreateElement = document.createElement.bind(document);
    let active: ReturnType<typeof document.createElement> | undefined;
    document.createElement = (tagName: string) => {
      const element = previousCreateElement(tagName);
      element.focus = () => {
        active = element;
      };
      return element;
    };
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => active,
    });
    globalThis.document = document;
    globalThis.Element = Element;
    try {
      const mount = document.querySelector("div");
      if (mount === null) throw new Error("test mount is missing");
      const controller = createExtensionViews({ mount });
      controller.update({ modules: [{ id: "focus", title: "Focus" }] });
      const search = mount.querySelector<HTMLInputElement>(".extension-search");
      if (search === null) throw new Error("search control is missing");
      search.value = "focus";
      search.focus();
      if (typeof search.setSelectionRange === "function") search.setSelectionRange(1, 4);
      else {
        search.selectionStart = 1;
        search.selectionEnd = 4;
      }
      search.dispatchEvent(new Event("input"));
      const nextSearch = mount.querySelector<HTMLInputElement>(".extension-search");
      expect(nextSearch).toBe(document.activeElement);
      expect(nextSearch?.selectionStart).toBe(1);
      expect(nextSearch?.selectionEnd).toBe(4);

      const pin = mount.querySelector<HTMLButtonElement>('button[aria-label="Pin extension"]');
      if (pin === null) throw new Error("pin control is missing");
      pin.focus();
      pin.dispatchEvent(new Event("click"));
      expect((document.activeElement as HTMLElement | undefined)?.dataset.extensionControl).toBe(
        "pin",
      );

      const filter = mount.querySelector<HTMLButtonElement>('[data-filter="available"]');
      if (filter === null) throw new Error("filter control is missing");
      filter.focus();
      filter.dispatchEvent(new Event("click"));
      expect((document.activeElement as HTMLElement | undefined)?.dataset.filter).toBe("available");
    } finally {
      document.createElement = previousCreateElement;
      globalThis.document = previousDocument;
      globalThis.Element = previousElement;
    }
  });
});
