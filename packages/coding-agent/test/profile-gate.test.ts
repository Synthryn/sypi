import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import {
  createScopedSettingsReader,
  extensionGateName,
  readExtensionGate,
  readBashTimeoutProfile,
  readBashOutputMinimizerEnabled,
  readInputFillerEnabled,
  readOutputCleanerEnabled,
  readProfileBlock,
  readProfileState,
  readProfileStateWithWarning,
  readProfileToolNames,
  readSubagentToolNames,
  readStructuralSummaryThreshold,
  resolveEffectiveProfile,
  resolveProfileName,
} from "../src/core/profile.ts";
import { resolvePermissionProfile } from "../src/core/permission-profile.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

let agentDir: string;
let cwd: string;
let installedPackages: string[];

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "sypi-profile-gate-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  installedPackages = [];
});

afterEach(() => {
  rmSync(join(agentDir, ".."), { recursive: true, force: true });
});

function writeProfile(name: string, body: unknown): void {
  const dir = join(agentDir, "profiles");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(body));
}

function setActive(name: string): void {
  writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: name }));
}

function pin(name: string): void {
  const dir = join(cwd, ".sypi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile"), `${name}\n`);
}

function options(projectTrusted = false): {
  cwd: string;
  agentDir: string;
  projectTrusted: boolean;
} {
  return { cwd, agentDir, projectTrusted };
}

function extPath(name: string): string {
  return join(cwd, "extensions", name, "index.ts");
}

describe("extensionGateName", () => {
  it("names a directory extension for its directory and a single-file one for its stem", () => {
    expect(extensionGateName(join("a", "b", "sypi-web", "index.ts"))).toBe("sypi-web");
    expect(extensionGateName(join("a", "b", "sypi-web", "index.js"))).toBe("sypi-web");
    expect(extensionGateName(join("a", "b", "sypi-web.ts"))).toBe("sypi-web");
    expect(extensionGateName(join("a", "b", "sypi-web.js"))).toBe("sypi-web");
  });
});

describe("effective profile state", () => {
  it("reads global state and profile blocks from the product state root", () => {
    setActive("work");
    writeProfile("work", { theme: { name: "night" }, future: true });

    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    expect(resolveProfileName(options())).toBe("work");
    expect(readProfileBlock(options(), "theme")).toEqual({ name: "night" });
    expect(resolveEffectiveProfile(options())).toEqual({
      name: "work",
      body: { theme: { name: "night" }, future: true },
    });
  });

  it("reads explicit agent and subagent tool lists and preserves intentional empty lists", () => {
    setActive("work");
    writeProfile("work", {
      tools: [" read ", "bash", "read"],
      subagentTools: [" read ", "agent", "read"],
    });
    expect(readProfileToolNames(options())).toEqual(["read", "bash"]);
    expect(readSubagentToolNames(options())).toEqual(["read", "agent"]);

    writeProfile("work", { tools: [], subagentTools: [] });
    expect(readProfileToolNames(options())).toEqual([]);
    expect(readSubagentToolNames(options())).toEqual([]);
  });

  it("lets trusted project tool overrides narrow but never widen the profile", () => {
    setActive("work");
    writeProfile("work", {
      tools: ["read", "grep"],
      subagentTools: ["read"],
    });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ tools: ["read", "bash"], subagentTools: ["read", "agent"] }),
    );

    expect(readProfileToolNames(options(true))).toEqual(["read"]);
    expect(readSubagentToolNames(options(true))).toEqual(["read"]);
  });

  it("fails malformed profile tool ceilings closed", () => {
    setActive("work");
    writeProfile("work", { tools: "read", subagentTools: "read" });
    expect(readProfileToolNames(options())).toEqual([]);
    expect(readSubagentToolNames(options())).toEqual([]);
  });

  it("reads project pins and layers only when the caller confirms trust", () => {
    setActive("personal");
    writeProfile("personal", { theme: { name: "day", contrast: "low" }, model: "global" });
    writeProfile("work", { theme: { name: "work" }, model: "pinned" });
    pin("work");
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ theme: { contrast: "high" }, model: "project" }),
    );

    expect(resolveEffectiveProfile(options())).toEqual({
      name: "personal",
      body: { theme: { name: "day", contrast: "low" }, model: "global" },
    });
    expect(resolveEffectiveProfile(options(true))).toEqual({
      name: "work",
      body: { theme: { name: "work", contrast: "high" }, model: "project" },
    });
  });

  it("does not read project profile files before trust", () => {
    setActive("personal");
    writeProfile("personal", { theme: { name: "day", contrast: "low" }, model: "global" });
    writeProfile("work", { theme: { name: "work" }, model: "pinned" });
    pin("work");
    const projectProfile = join(cwd, ".sypi", "profile.json");
    writeFileSync(
      projectProfile,
      JSON.stringify({ theme: { contrast: "high" }, model: "project" }),
    );
    const reads: string[] = [];
    const readText = (path: string): string => {
      reads.push(path);
      return readFileSync(path, "utf-8");
    };

    expect(resolveEffectiveProfile({ ...options(false), readText })).toEqual({
      name: "personal",
      body: { theme: { name: "day", contrast: "low" }, model: "global" },
    });
    expect(reads.filter((path) => path.startsWith(join(cwd, ".sypi")))).toEqual([]);

    reads.length = 0;
    expect(resolveEffectiveProfile({ ...options(true), readText })).toEqual({
      name: "work",
      body: { theme: { name: "work", contrast: "high" }, model: "project" },
    });
    expect(reads).toContain(join(cwd, ".sypi", "profile"));
    expect(reads).toContain(projectProfile);
    expect(readFileSync(join(agentDir, "profiles", "work.json"), "utf-8")).toBe(
      JSON.stringify({ theme: { name: "work" }, model: "pinned" }),
    );
  });

  it("resolves trusted permission rulesets without changing the global profile", () => {
    setActive("personal");
    const globalPath = join(agentDir, "profiles", "personal.json");
    writeProfile("personal", { permissions: "global-rules" });
    const before = readFileSync(globalPath, "utf-8");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ permissions: "project-rules" }),
    );

    expect(resolvePermissionProfile(options())).toEqual({ ok: true, ruleset: "global-rules" });
    expect(resolvePermissionProfile(options(true))).toEqual({ ok: true, ruleset: "project-rules" });
    expect(readFileSync(globalPath, "utf-8")).toBe(before);
  });

  it("does not read untrusted project permission selection", () => {
    writeProfile("trusted", { permissions: "global-rules" });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile.json"), "{ invalid");
    const reads: string[] = [];
    const readText = (path: string): string => {
      reads.push(path);
      return readFileSync(path, "utf-8");
    };

    expect(resolvePermissionProfile({ ...options(), readText })).toEqual({
      ok: true,
      ruleset: "global-rules",
    });
    expect(reads.filter((path) => path.startsWith(join(cwd, ".sypi")))).toEqual([]);
  });

  it("refuses malformed or unsafe trusted permission selection with a remedy", () => {
    writeProfile("trusted", { permissions: "global-rules" });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    const path = join(cwd, ".sypi", "profile.json");
    writeFileSync(path, "{ invalid");

    const malformed = resolvePermissionProfile(options(true));
    expect(malformed).toMatchObject({ ok: false });
    if (malformed.ok) throw new Error("expected malformed project profile refusal");
    expect(malformed.message).toContain("invalid JSON");
    expect(malformed.message).toContain("repair or remove");

    writeFileSync(path, JSON.stringify({ permissions: "../escape" }));
    const unsafe = resolvePermissionProfile(options(true));
    expect(unsafe).toMatchObject({ ok: false });
    if (unsafe.ok) throw new Error("expected unsafe ruleset refusal");
    expect(unsafe.message).toContain("single ruleset name");
  });

  it("rejects unsafe names and never consults legacy project state", () => {
    setActive("../outside");
    writeProfile("trusted", { marker: "safe" });
    const legacy = join(cwd, ".pi");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "profile"), "legacy\n");

    expect(resolveProfileName(options(true))).toBe("trusted");
    expect(resolveEffectiveProfile(options(true)).body).toEqual({ marker: "safe" });
  });

  it("keeps a last valid selection when state becomes malformed, then accepts repair", () => {
    setActive("work");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    const statePath = join(agentDir, "state.json");
    writeFileSync(statePath, "{ truncated", "utf8");

    const unreadable = readProfileStateWithWarning(agentDir);
    expect(unreadable.state).toEqual({ activeProfile: "work" });
    expect(unreadable.warning).toMatchObject({ kind: "malformed", path: statePath });
    expect(unreadable.warning?.message).toContain(
      'keeping last active profile "work", not resetting to default',
    );
    expect(unreadable.warning?.message).toContain(`recovery: repair ${statePath}`);
    expect(readFileSync(statePath, "utf8")).toBe("{ truncated");

    writeFileSync(statePath, JSON.stringify({ activeProfile: "personal" }), "utf8");
    expect(readProfileStateWithWarning(agentDir)).toEqual({ state: { activeProfile: "personal" } });
  });

  it("classifies state permission, path, shape, and generic read failures", () => {
    setActive("work");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    const statePath = join(agentDir, "state.json");

    for (const [code, kind] of [
      ["EACCES", "permission"],
      ["EISDIR", "path"],
      ["EIO", "unreadable"],
    ] as const) {
      const result = readProfileStateWithWarning(agentDir, failingReader(code));
      expect(result.state).toEqual({ activeProfile: "work" });
      expect(result.warning).toMatchObject({ kind, path: statePath });
    }

    writeFileSync(statePath, JSON.stringify({ activeProfile: 42 }), "utf8");
    const incompatible = readProfileStateWithWarning(agentDir);
    expect(incompatible.state).toEqual({ activeProfile: "work" });
    expect(incompatible.warning).toMatchObject({ kind: "shape", path: statePath });
  });
});

function failingReader(code: string): (path: string) => string {
  return () => {
    throw Object.assign(new Error(code), { code });
  };
}

describe("scoped profile settings reader", () => {
  it("reads the requested global block", () => {
    writeProfile("trusted", { settings: { source: "global" }, sibling: { value: true } });

    expect(createScopedSettingsReader(options())("settings")).toEqual({ source: "global" });
  });

  it("reads a trusted project override", () => {
    writeProfile("trusted", { settings: { source: "global", inherited: true } });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ settings: { source: "project" } }),
    );

    expect(createScopedSettingsReader(options(true))("settings")).toEqual({
      source: "project",
      inherited: true,
    });
  });

  it("ignores an untrusted project override", () => {
    writeProfile("trusted", { settings: { source: "global" } });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ settings: { source: "project" } }),
    );

    expect(createScopedSettingsReader(options())("settings")).toEqual({ source: "global" });
  });

  it("returns undefined for malformed or non-object blocks", () => {
    writeProfile("trusted", { settings: "invalid" });
    const reader = createScopedSettingsReader(options());

    expect(reader("settings")).toBeUndefined();
    writeFileSync(join(agentDir, "profiles", "trusted.json"), "{ truncated");
    expect(reader("settings")).toBeUndefined();
  });

  it("returns only the requested block and excludes sibling settings", () => {
    writeProfile("trusted", {
      settings: { enabled: true },
      sibling: { secret: true },
      name: "profile-document",
    });

    expect(createScopedSettingsReader(options())("settings")).toEqual({ enabled: true });
  });

  it("returns an immutable snapshot without exposing subsequent readers", () => {
    writeProfile("trusted", { settings: { enabled: true, nested: { value: "source" } } });
    const reader = createScopedSettingsReader(options());
    const first = reader("settings");
    if (first === undefined) throw new Error("expected scoped settings");

    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first["nested"])).toBe(true);
    expect(Reflect.set(first, "enabled", false)).toBe(false);
    expect(Reflect.set(first["nested"] as object, "value", "changed")).toBe(false);
    expect(reader("settings")).toEqual({ enabled: true, nested: { value: "source" } });
  });
});

describe("bash timeout profile", () => {
  it("uses safe defaults and clamps profile values to the product ceiling", () => {
    expect(readBashTimeoutProfile(options())).toEqual({ defaultMs: 120_000, maxMs: 600_000 });
    writeProfile("trusted", { bashTimeout: { defaultMs: 900_000, maxMs: 1_000 } });
    expect(readBashTimeoutProfile(options())).toEqual({ defaultMs: 1_000, maxMs: 1_000 });
    writeProfile("trusted", { bashTimeout: { defaultMs: -1, maxMs: Number.POSITIVE_INFINITY } });
    expect(readBashTimeoutProfile(options())).toEqual({ defaultMs: 120_000, maxMs: 600_000 });
  });

  it("reads a project override only after trust is granted", () => {
    writeProfile("trusted", { bashTimeout: { defaultMs: 10_000, maxMs: 20_000 } });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ bashTimeout: { defaultMs: 2_000 } }),
    );
    expect(readBashTimeoutProfile(options())).toEqual({ defaultMs: 10_000, maxMs: 20_000 });
    expect(readBashTimeoutProfile(options(true))).toEqual({ defaultMs: 2_000, maxMs: 20_000 });
  });
});

describe("structural read profile", () => {
  it("uses only a positive trusted threshold override", () => {
    expect(readStructuralSummaryThreshold(options())).toBeUndefined();
    writeProfile("trusted", { read: { structuralSummaryThreshold: 240.9 } });
    expect(readStructuralSummaryThreshold(options())).toBe(240);
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ read: { structuralSummaryThreshold: 80 } }),
    );
    expect(readStructuralSummaryThreshold(options())).toBe(240);
    expect(readStructuralSummaryThreshold(options(true))).toBe(80);
  });
});

describe("input cleaning profile", () => {
  it("defaults filler compression on and respects trusted profile overrides", () => {
    expect(readInputFillerEnabled(options())).toBe(true);
    writeProfile("trusted", { inclean: { filler: false } });
    expect(readInputFillerEnabled(options())).toBe(false);
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ inclean: { filler: true } }),
    );
    expect(readInputFillerEnabled(options())).toBe(false);
    expect(readInputFillerEnabled(options(true))).toBe(true);
  });
});

describe("output cleaning profile", () => {
  it("requires an explicit trusted profile setting", () => {
    writeProfile("trusted", { outclean: { prose: true } });
    expect(readOutputCleanerEnabled(options())).toBe(true);
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ outclean: { prose: false } }),
    );
    expect(readOutputCleanerEnabled(options())).toBe(true);
    expect(readOutputCleanerEnabled(options(true))).toBe(false);
  });
});

describe("bash-output minimization profile", () => {
  it("defaults disabled and ignores untrusted project overrides", () => {
    expect(readBashOutputMinimizerEnabled(options())).toBe(false);
    writeProfile("trusted", { bash: { minimizeOutput: true } });
    expect(readBashOutputMinimizerEnabled(options())).toBe(true);
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ bash: { minimizeOutput: false } }),
    );
    expect(readBashOutputMinimizerEnabled(options())).toBe(true);
    expect(readBashOutputMinimizerEnabled(options(true))).toBe(false);
  });
});

describe("readExtensionGate", () => {
  it("defaults to enabled: no state, no profile, no gate", () => {
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
    writeProfile("trusted", {});
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
    writeProfile("trusted", { extensions: {} });
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
  });

  it("honors a disabled blacklist and an enabled whitelist", () => {
    writeProfile("trusted", { extensions: { disabled: ["sypi-web"] } });
    let gate = readExtensionGate(options());
    expect(gate.allows(extPath("sypi-web"))).toBe(false);
    expect(gate.allows(extPath("sypi-mcp"))).toBe(true);

    writeProfile("trusted", { extensions: { enabled: ["sypi-mcp"] } });
    gate = readExtensionGate(options());
    expect(gate.allows(extPath("sypi-mcp"))).toBe(true);
    expect(gate.allows(extPath("sypi-web"))).toBe(false);
  });

  it("gates a single-file extension by its stem", () => {
    writeProfile("trusted", { extensions: { disabled: ["solo"] } });
    const gate = readExtensionGate(options());
    expect(gate.allows(join(agentDir, "extensions", "solo.ts"))).toBe(false);
    expect(gate.allows(join(agentDir, "extensions", "other.ts"))).toBe(true);
  });

  it("reads the active profile from state.json", () => {
    setActive("work");
    writeProfile("work", { extensions: { disabled: ["sypi-web"] } });
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(false);
  });

  it("lets a project pin override state.json", () => {
    setActive("personal");
    writeProfile("personal", {});
    writeProfile("pinned", { extensions: { disabled: ["sypi-web"] } });
    pin("pinned");
    expect(readExtensionGate(options(true)).allows(extPath("sypi-web"))).toBe(false);
  });

  it("fails open on malformed state, profile, or gate", () => {
    writeFileSync(join(agentDir, "state.json"), "{ truncated");
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);

    setActive("personal");
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(join(agentDir, "profiles", "personal.json"), "not json");
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);

    writeProfile("personal", { extensions: { disabled: "sypi-web" } });
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
    writeProfile("personal", { extensions: { disabled: [42] } });
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
  });

  it("applies an explicit allowlist to every extension", () => {
    writeProfile("trusted", { extensions: { enabled: [] } });
    const gate = readExtensionGate(options());
    expect(gate.allows(extPath("sypi-web"))).toBe(false);
  });

  it("ignores a pin the user never opted into by creating the override dir", () => {
    setActive("personal");
    writeProfile("personal", {});
    writeProfile("pinned", { extensions: { disabled: ["sypi-web"] } });
    expect(readExtensionGate(options()).allows(extPath("sypi-web"))).toBe(true);
  });
});

describe("resolve() applies the profile gate before import", () => {
  function installExtension(name: string): string {
    const dir = join(agentDir, "extensions", name);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "index.ts");
    writeFileSync(path, "export default function () {}\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
    );
    installedPackages.push(dir);
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: installedPackages }));
    return path;
  }

  async function resolveExtensions(projectTrusted = true): Promise<Map<string, boolean>> {
    const manager = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted }),
    });
    const resolved = await manager.resolve();
    return new Map(resolved.extensions.map((r) => [r.path, r.enabled]));
  }

  it("marks a profile-disabled extension not enabled and leaves the rest alone", async () => {
    const web = installExtension("sypi-web");
    const mcp = installExtension("sypi-mcp");
    writeProfile("trusted", { extensions: { disabled: ["sypi-web"] } });

    const enabled = await resolveExtensions();

    expect(enabled.get(web)).toBe(false);
    expect(enabled.get(mcp)).toBe(true);
  });

  it("enables everything when no profile gate applies", async () => {
    const web = installExtension("sypi-web");

    const enabled = await resolveExtensions();

    expect(enabled.get(web)).toBe(true);
  });

  it("does not apply a project pin before the package manager receives trust", async () => {
    const web = installExtension("sypi-web");
    writeProfile("personal", {});
    writeProfile("work", { extensions: { disabled: ["sypi-web"] } });
    pin("work");

    expect((await resolveExtensions(false)).get(web)).toBe(true);
    expect((await resolveExtensions(true)).get(web)).toBe(false);
  });
});
