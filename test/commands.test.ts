import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CommandEntry,
  discover,
  loadRegistry,
  parseRegistry,
  reconcile,
  type Registry,
  RegistryError,
} from "../tooling/commands/scan.ts";
import {
  measureCoreToolSchemas,
  type ToolSchemaMeasurement,
} from "../tooling/commands/schema-budget.ts";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function withCommands(base: Registry, commands: CommandEntry[]): Registry {
  return { ...base, commands };
}

/** A command entry that clears every criterion, for the cases testing something else. */
function passing(name: string): CommandEntry {
  return {
    name,
    kind: "command",
    surface: "extensions/x",
    why: "a reason long enough to be a sentence",
    bar: { b1: true, b2: true, b3: true, b4: true },
  };
}

const MINIMAL = `{
  "budget": {
    "max": 1,
    "maxUnused": 1,
    "raises": [{ "date": "2026-07-29", "max": 1, "reason": "opening" }],
    "tools": {
      "max": 0,
      "maxBytes": 0,
      "raises": [{ "date": "2026-08-02", "max": 0, "maxBytes": 0, "reason": "opening" }]
    }
  },
  "commands": [],
  "tools": []
}`;

const EMPTY_SCHEMA: ToolSchemaMeasurement = {
  coreToolNames: new Set(),
  schemas: [],
  totalBytes: 0,
};

function scan(
  registry: Registry,
  found: Parameters<typeof reconcile>[1],
  schemaMeasurement: ToolSchemaMeasurement = EMPTY_SCHEMA,
) {
  return reconcile(registry, found, schemaMeasurement);
}

describe("commands registry", () => {
  const registry = loadRegistry(ROOT);
  const found = discover(ROOT);
  const schemaMeasurement = measureCoreToolSchemas(ROOT);

  it("the tree reconciles against the registry with the budget respected", () => {
    const { failures, counted, toolCounted, coreSchemaBytes } = scan(
      registry,
      found,
      schemaMeasurement,
    );
    expect(failures).toEqual([]);
    expect(counted).toBe(29);
    expect(counted).toBe(registry.budget.max);
    expect(toolCounted).toBe(registry.budget.tools.max);
    expect(coreSchemaBytes).toBe(registry.budget.tools.maxBytes);
  });

  it("measures the canonical core schema byte breakdown", () => {
    expect(schemaMeasurement.schemas).toEqual([
      { name: "bash", bytes: 491 },
      { name: "edit", bytes: 1753 },
      { name: "find", bytes: 585 },
      { name: "grep", bytes: 1008 },
      { name: "ls", bytes: 441 },
      { name: "read", bytes: 653 },
      { name: "write", bytes: 399 },
    ]);
  });

  it("counts the palette the same way the count was measured by hand", () => {
    // 24 built-in routes including compatibility aliases. The number is the
    // deliverable, so a silent drift in discovery is a failure.
    expect(found.commands.size).toBeGreaterThan(0);
    expect([...found.commands.values()].filter((owner) => owner === "builtin").length).toBe(24);
  });

  it("discovers hidden built-in aliases without another palette command", () => {
    expect(found.commands.get("exit")).toBe("builtin");
    expect(found.commands.get("quit")).toBe("builtin");
    expect(found.commands.get("models")).toBe("builtin");
  });

  it("maps the published view optional to its package rather than a root wrapper", () => {
    expect(found.commands.get("md")).toBe("packages/extensions/optional/sypi-view");
    expect(found.tools.get("md")).toBe("packages/extensions/optional/sypi-view");
  });

  it("every entry carries a reason, and every command a full set of verdicts", () => {
    for (const entry of registry.commands) {
      expect(entry.why.length, entry.name).toBeGreaterThan(20);
      const verdictField = entry.kind === "alias" ? entry.aliasOf : entry.bar;
      expect(verdictField, entry.name).toBeDefined();
    }
    for (const tool of registry.tools) expect(tool.why.length, tool.name).toBeGreaterThan(20);
  });

  it("a scheduled entry names its replacement and what unblocks it", () => {
    for (const entry of registry.commands.filter((e) => e.kind === "scheduled")) {
      expect(entry.instead, entry.name).toBeDefined();
      expect(entry.expires, entry.name).toBeDefined();
    }
  });
});

describe("commands gate", () => {
  const base = parseRegistry(MINIMAL);
  const empty = { commands: new Map(), tools: new Map(), dynamicTools: [] };

  it("fails a command whose recorded verdicts do not clear the bar", () => {
    const registry = withCommands(base, [
      {
        name: "widget",
        kind: "command",
        surface: "extensions/x",
        why: "a reason long enough to be a sentence",
        bar: { b1: true, b2: false, b3: true, b4: true },
      },
    ]);
    const found = { ...empty, commands: new Map([["widget", "extensions/x"]]) };
    expect(scan(registry, found).failures.join("\n")).toContain("b2 recorded false");
  });

  it("fails a registration with no registry entry", () => {
    const found = { ...empty, commands: new Map([["surprise", "extensions/x"]]) };
    expect(scan(base, found).failures.join("\n")).toContain("no entry in");
  });

  it("fails a rejection that is still registered, so a claimed cut is a made cut", () => {
    const registry = withCommands(base, [
      {
        name: "gone",
        kind: "rejected",
        surface: "extensions/x",
        why: "folded into the command it belonged to",
        instead: "/other gone",
        bar: { b1: true, b2: false, b3: true, b4: false },
      },
    ]);
    const found = { ...empty, commands: new Map([["gone", "extensions/x"]]) };
    expect(scan(registry, found).failures.join("\n")).toContain("still registered");
  });

  it("fails an alias pointing at nothing live", () => {
    const registry = withCommands(base, [
      {
        name: "shortcut",
        kind: "alias",
        aliasOf: "nowhere",
        surface: "extensions/x",
        why: "the word a migrating user already types",
      },
    ]);
    const found = { ...empty, commands: new Map([["shortcut", "extensions/x"]]) };
    expect(scan(registry, found).failures.join("\n")).toContain("is not a live command");
  });

  it("does not count an alias against the budget", () => {
    const registry = withCommands(base, [
      {
        name: "real",
        kind: "command",
        surface: "extensions/x",
        why: "a reason long enough to be a sentence",
        bar: { b1: true, b2: true, b3: true, b4: true },
      },
      {
        name: "short",
        kind: "alias",
        aliasOf: "real",
        surface: "extensions/x",
        why: "the word a migrating user already types",
      },
    ]);
    const found = {
      ...empty,
      commands: new Map([
        ["real", "extensions/x"],
        ["short", "extensions/x"],
      ]),
    };
    const result = scan(registry, found);
    expect(result.counted).toBe(1);
    expect(result.failures).toEqual([]);
  });

  it("fails when the count passes the budget", () => {
    const registry = withCommands(base, [passing("one"), passing("two")]);
    const found = {
      ...empty,
      commands: new Map([
        ["one", "extensions/x"],
        ["two", "extensions/x"],
      ]),
    };
    expect(scan(registry, found).failures.join("\n")).toContain("exceeds the budget");
  });

  it("fails a budget whose last raise disagrees with max", () => {
    const registry: Registry = {
      ...base,
      budget: {
        ...base.budget,
        max: 9,
        maxUnused: 1,
        raises: [{ date: "2026-07-29", max: 1, reason: "opening" }],
      },
    };
    expect(scan(registry, empty).failures.join("\n")).toContain("the last raise recorded");
  });

  it("fails two model-facing tools sharing one domain", () => {
    const registry: Registry = {
      ...base,
      tools: [
        { name: "a", domain: "d", surface: "extensions/x", why: "one op union for the domain" },
        { name: "b", domain: "d", surface: "extensions/x", why: "one op union for the domain" },
      ],
    };
    const found = {
      ...empty,
      tools: new Map([
        ["a", "extensions/x"],
        ["b", "extensions/x"],
      ]),
    };
    expect(scan(registry, found).failures.join("\n")).toContain("only one is allowed");
  });

  it("fails when required tool schemas pass the count budget", () => {
    const registry: Registry = {
      ...base,
      tools: [
        {
          name: "required",
          domain: "required",
          surface: "extensions/required",
          why: "one required model-facing schema for this domain",
        },
      ],
    };
    const found = { ...empty, tools: new Map([["required", "extensions/required"]]) };

    expect(scan(registry, found).failures.join("\n")).toContain(
      "shipped tool count 1 exceeds the budget of 0",
    );
  });

  it("counts optional tools separately without consuming the shipped budget", () => {
    const registry: Registry = {
      ...base,
      tools: [
        {
          name: "optional",
          domain: "optional",
          surface: "extensions/optional",
          why: "one optional model-facing schema for this domain",
          optional: true,
        },
      ],
    };
    const found = { ...empty, tools: new Map([["optional", "extensions/optional"]]) };
    const result = scan(registry, found);

    expect(result.failures).toEqual([]);
    expect(result.toolCounted).toBe(0);
    expect(result.optionalToolCounted).toBe(1);
  });

  it("fails when canonical core schema bytes exceed their ceiling", () => {
    const registry: Registry = {
      ...base,
      budget: {
        ...base.budget,
        tools: {
          max: 1,
          maxBytes: 5,
          raises: [{ date: "2026-08-02", max: 1, maxBytes: 5, reason: "opening" }],
        },
      },
    };
    const measurement: ToolSchemaMeasurement = {
      coreToolNames: new Set(["read"]),
      schemas: [{ name: "read", bytes: 6 }],
      totalBytes: 6,
    };

    expect(scan(registry, empty, measurement).failures.join("\n")).toContain(
      "core tool schemas use 6 bytes, above the budget of 5",
    );
  });

  it("fails when the last tool raise disagrees with either live ceiling", () => {
    const registry: Registry = {
      ...base,
      budget: {
        ...base.budget,
        tools: {
          max: 1,
          maxBytes: 10,
          raises: [{ date: "2026-08-02", max: 0, maxBytes: 9, reason: "stale opening" }],
        },
      },
    };

    expect(scan(registry, empty).failures.join("\n")).toContain(
      "last raise recorded 0 tools/9 bytes",
    );
  });

  it("rejects a registry that is missing its budget log", () => {
    expect(() =>
      parseRegistry(
        `{ "budget": { "max": 1, "maxUnused": 1, "raises": [] }, "commands": [], "tools": [] }`,
      ),
    ).toThrow(RegistryError);
  });

  it("rejects a registry that is missing its tool budget log", () => {
    expect(() =>
      parseRegistry(
        `{ "budget": { "max": 1, "maxUnused": 1, "raises": [{ "date": "2026-07-29", "max": 1, "reason": "opening" }], "tools": { "max": 0, "maxBytes": 0, "raises": [] } }, "commands": [], "tools": [] }`,
      ),
    ).toThrow(RegistryError);
  });

  it("fails when unused command capacity grows past the advisory-debt ceiling", () => {
    const registry: Registry = {
      ...base,
      budget: {
        ...base.budget,
        max: 2,
        maxUnused: 1,
        raises: [{ date: "2026-07-29", max: 2, reason: "opening" }],
      },
    };

    expect(scan(registry, empty).failures.join("\n")).toContain("command advisory debt grew");
  });
});
