import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import {
  gateAllows,
  parseToggleGate,
  readProfileDocument,
  setGateEntry,
  writeProfileDocument,
} from "../src/core/profile.ts";
import {
  gateAllows as namedGateAllows,
  setGateEntry as namedSetGateEntry,
  type GateAction,
} from "../src/core/extension-gate-edit.ts";
import {
  activeProfile as rootActiveProfile,
  gateAllows as rootGateAllows,
  isEnabled as rootIsEnabled,
  readProfile as rootReadProfile,
  resetProfileStore as rootResetProfileStore,
  setGateEntry as rootSetGateEntry,
  writeProfile as rootWriteProfile,
} from "../../../core/profile.ts";

let agentDir: string;
let cwd: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "sypi-gate-edit-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  vi.stubEnv(ENV_AGENT_DIR, agentDir);
  rootResetProfileStore();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rootResetProfileStore();
  rmSync(dirname(agentDir), { recursive: true, force: true });
});

function setActive(name: string): void {
  writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: name }));
}

function readProfileFile(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(agentDir, "profiles", `${name}.json`), "utf-8")) as Record<
    string,
    unknown
  >;
}

function pin(name: string): void {
  const dir = join(cwd, ".sypi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile"), `${name}\n`);
}

describe("parseToggleGate", () => {
  it("validates gate blocks and fails open on malformed entries", () => {
    expect(parseToggleGate(undefined)).toBeUndefined();
    expect(parseToggleGate("extensions")).toBeUndefined();
    expect(parseToggleGate({})).toBeUndefined();
    expect(parseToggleGate({ enabled: ["a", "b"] })).toEqual({ enabled: ["a", "b"] });
    expect(parseToggleGate({ disabled: ["a"] })).toEqual({ disabled: ["a"] });
    expect(parseToggleGate({ enabled: ["a"], disabled: ["b"] })).toEqual({
      enabled: ["a"],
      disabled: ["b"],
    });
    expect(parseToggleGate({ disabled: [42] })).toBeUndefined();
    expect(parseToggleGate({ enabled: ["a"], disabled: "x" })).toEqual({ enabled: ["a"] });
  });
});

describe("pure gate functions mirror the root profile.ts", () => {
  type RootGate = Parameters<typeof rootSetGateEntry>[0];
  const entries: Array<{ gate: RootGate; name: string; enabled: boolean }> = [
    { gate: undefined, name: "sypi-web", enabled: true },
    { gate: undefined, name: "sypi-web", enabled: false },
    { gate: {}, name: "sypi-web", enabled: true },
    { gate: {}, name: "sypi-web", enabled: false },
    { gate: { enabled: ["b", "a"] }, name: "c", enabled: true },
    { gate: { enabled: ["b", "a"] }, name: "a", enabled: true },
    { gate: { enabled: ["b", "a"] }, name: "b", enabled: false },
    { gate: { enabled: ["a"] }, name: "x", enabled: false },
    { gate: { disabled: ["x"] }, name: "y", enabled: false },
    { gate: { disabled: ["x", "y"] }, name: "y", enabled: true },
    { gate: { disabled: ["x", "y"] }, name: "z", enabled: true },
    { gate: { enabled: ["a"], disabled: ["b"] }, name: "b", enabled: false },
    { gate: { enabled: ["a"], disabled: ["b"] }, name: "c", enabled: true },
  ];

  it("produces the exact gate the root setGateEntry would", () => {
    for (const entry of entries) {
      expect(setGateEntry(entry.gate, entry.name, entry.enabled)).toEqual(
        rootSetGateEntry(entry.gate, entry.name, entry.enabled),
      );
    }
  });

  it("answers gateAllows exactly as the root gateAllows would", () => {
    const names = ["a", "b", "c", "x", "y", "z", "sypi-web", "sypi-mcp"];
    const gates: RootGate[] = [
      undefined,
      {},
      { enabled: ["a"] },
      { enabled: [] },
      { disabled: ["a"] },
      { disabled: [] },
      { enabled: ["a"], disabled: ["b"] },
    ];
    for (const gate of gates) {
      for (const name of names) {
        expect(gateAllows(gate, name)).toBe(rootGateAllows(gate, name));
      }
    }
  });
});

describe("named setGateEntry round-trips through the active profile", () => {
  it("deny adds a blacklist entry, allow clears it", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", {});

    namedSetGateEntry("sypi-web", "deny", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ disabled: ["sypi-web"] });

    namedSetGateEntry("sypi-web", "allow", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ disabled: [] });
  });

  it("allow/deny/clear edit a whitelist gate without flipping its mode", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { enabled: [] } });

    namedSetGateEntry("sypi-web", "allow", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ enabled: ["sypi-web"] });

    namedSetGateEntry("sypi-mcp", "deny", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ enabled: ["sypi-web"] });

    namedSetGateEntry("sypi-web", "clear", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ enabled: [] });
  });

  it("clear on a blacklist forgets the name", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { disabled: ["a", "b"] } });

    namedSetGateEntry("a", "clear", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({ disabled: ["b"] });
  });

  it("creates the profile document when absent and returns the new gate", () => {
    setActive("personal");

    const gate = namedSetGateEntry("sypi-web", "deny", { cwd });
    expect(gate).toEqual({ disabled: ["sypi-web"] });
    expect(readProfileFile("personal")["extensions"]).toEqual({ disabled: ["sypi-web"] });
  });

  it("preserves sibling profile fields and sorts persisted lists", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", {
      model: "provider/x",
      theme: { name: "night" },
      extensions: { enabled: [] },
    });

    namedSetGateEntry("sypi-web", "allow", { cwd });
    expect(readProfileFile("personal")).toEqual({
      model: "provider/x",
      theme: { name: "night" },
      extensions: { enabled: ["sypi-web"] },
    });

    namedSetGateEntry("sypi-mcp", "allow", { cwd });
    expect(readProfileFile("personal")["extensions"]).toEqual({
      enabled: ["sypi-mcp", "sypi-web"],
    });
  });

  it("writes to the profile pinned by a trusted project", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", {});
    writeProfileDocument(agentDir, "work", {});
    pin("work");

    namedSetGateEntry("sypi-web", "deny", { cwd, projectTrusted: true });
    expect(readProfileFile("personal")["extensions"]).toBeUndefined();
    expect(readProfileFile("work")["extensions"]).toEqual({ disabled: ["sypi-web"] });
  });

  it("defaults to the state active profile when no cwd is given", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { enabled: ["sypi-web"] } });

    namedSetGateEntry("sypi-mcp", "allow");
    expect(readProfileFile("personal")["extensions"]).toEqual({
      enabled: ["sypi-mcp", "sypi-web"],
    });
  });
});

describe("named gateAllows reads the effective gate", () => {
  it("defaults to allowed when no gate exists", () => {
    setActive("personal");
    expect(namedGateAllows("sypi-web", { cwd })).toBe(true);
    writeProfileDocument(agentDir, "personal", {});
    expect(namedGateAllows("sypi-web", { cwd })).toBe(true);
    writeProfileDocument(agentDir, "personal", { extensions: {} });
    expect(namedGateAllows("sypi-web", { cwd })).toBe(true);
  });

  it("honors a whitelist and a blacklist", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { enabled: ["sypi-mcp"] } });
    expect(namedGateAllows("sypi-mcp", { cwd })).toBe(true);
    expect(namedGateAllows("sypi-web", { cwd })).toBe(false);

    writeProfileDocument(agentDir, "personal", { extensions: { disabled: ["sypi-web"] } });
    expect(namedGateAllows("sypi-web", { cwd })).toBe(false);
    expect(namedGateAllows("sypi-mcp", { cwd })).toBe(true);
  });

  it("reads the active profile from state.json", () => {
    setActive("work");
    writeProfileDocument(agentDir, "work", { extensions: { disabled: ["sypi-web"] } });
    expect(namedGateAllows("sypi-web", { cwd })).toBe(false);
  });

  it("agrees with the root isEnabled resolution", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { disabled: ["sypi-web"] } });
    for (const name of ["sypi-web", "sypi-mcp"]) {
      expect(namedGateAllows(name, { cwd })).toBe(rootIsEnabled(name, cwd, false));
    }
    expect(rootActiveProfile(cwd, false)).toBe("personal");
  });

  it("applies a trusted project override only after trust is granted", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", { extensions: { enabled: ["a"] } });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ extensions: { enabled: ["b"] } }),
    );

    expect(namedGateAllows("a", { cwd })).toBe(true);
    expect(namedGateAllows("b", { cwd })).toBe(false);
    expect(namedGateAllows("a", { cwd, projectTrusted: true })).toBe(false);
    expect(namedGateAllows("b", { cwd, projectTrusted: true })).toBe(true);
  });
});

describe("persistence parity with the root gate behavior", () => {
  it("persists every action byte-identical to the root write path", () => {
    setActive("personal");
    writeProfileDocument(agentDir, "personal", {});
    writeProfileDocument(agentDir, "rooted", {});

    const steps: Array<{ name: string; action: GateAction }> = [
      { name: "sypi-web", action: "deny" },
      { name: "sypi-mcp", action: "deny" },
      { name: "sypi-mcp", action: "deny" },
      { name: "sypi-web", action: "allow" },
      { name: "sypi-web", action: "clear" },
      { name: "sypi-extra", action: "allow" },
      { name: "sypi-extra", action: "clear" },
    ];
    let mirror: Parameters<typeof rootSetGateEntry>[0];
    for (const step of steps) {
      namedSetGateEntry(step.name, step.action, { cwd });
      const enabled =
        step.action === "allow"
          ? true
          : step.action === "deny"
            ? false
            : mirror?.enabled === undefined;
      mirror = rootSetGateEntry(mirror, step.name, enabled);
      // The persisted extensions block equals the root pure-gate result at every step.
      expect(readProfileFile("personal")["extensions"]).toEqual(mirror);
    }

    // The root write path produces the same persisted extensions block bytes.
    rootWriteProfile({ name: "rooted", extensions: mirror });
    expect(JSON.stringify(readProfileFile("rooted")["extensions"])).toBe(
      JSON.stringify(readProfileFile("personal")["extensions"]),
    );

    // The product-written profile reads back identically through the root stack.
    expect(rootReadProfile("personal")?.extensions).toEqual(mirror);
  });
});

describe("profile document read/write", () => {
  it("round-trips a document with canonical two-space formatting", () => {
    expect(readProfileDocument(agentDir, "personal")).toBeUndefined();
    writeProfileDocument(agentDir, "personal", {
      model: "provider/x",
      extensions: { disabled: ["a"] },
    });
    expect(readProfileDocument(agentDir, "personal")).toEqual({
      model: "provider/x",
      extensions: { disabled: ["a"] },
    });
    const raw = readFileSync(join(agentDir, "profiles", "personal.json"), "utf-8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw).toBe(
      `${JSON.stringify({ model: "provider/x", extensions: { disabled: ["a"] } }, null, 2)}\n`,
    );
  });

  it("rejects unsafe names without touching files outside the profiles dir", () => {
    expect(readProfileDocument(agentDir, "../escape")).toBeUndefined();
    expect(() => writeProfileDocument(agentDir, "a/b", {})).toThrow("invalid profile name");
    expect(() => writeProfileDocument(agentDir, "..", {})).toThrow("invalid profile name");
  });
});
