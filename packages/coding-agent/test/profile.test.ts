/**
 * The profile subsystem through the product API: profile documents
 * (readProfileDocument/writeProfileDocument), effective resolution with the
 * trusted project layer, the strict-field diagnostics, and the state.json
 * silent-reset retention. The root facade's `rulesetFor`, `resolveProfileField`
 * provenance object, file mtime-cache, and fs.watch watcher are gone — the
 * document reader is uncached (a write is always reflected), the provenance is
 * read from the effective body via the field catalog, and in-process change
 * notification is a manual refresh, not a filesystem watcher.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAgentDir } from "../src/config.ts";
import {
  listStoredProfileNames,
  onProfileChange,
  readProfileDocumentText,
  readExtensionGate,
  readProfileDocument,
  readProjectProfileName,
  readProfileState,
  refreshProfileChanges,
  renameProfileDocument,
  repairProfileDocument,
  resolveActiveProfileName,
  resolveEffectiveProfile,
  resolveEffectiveProfileWithWarning,
  setActiveProfile,
  setProjectProfileName,
  writeProfileDocument,
  type EffectiveProfileOptions,
} from "../src/core/profile.ts";
import { getProfileField } from "../src/core/profile-catalog.ts";
import {
  describeProfileDiagnostic,
  profileDiagnostics,
  type Profile,
  type ProfileDiagnostic,
} from "../src/core/profile-schema.ts";
import { createHarness } from "../../../test/harness.ts";

/** The harness agent dir (the product owns the state root; this is a test shim). */
function agentDir(): string {
  return getAgentDir();
}

/** The stored profile document path. */
function profilePath(name: string): string {
  return join(agentDir(), "profiles", `${name}.json`);
}

/** The global profile-selection state path. */
function statePath(): string {
  return join(agentDir(), "state.json");
}

/** The options shape the product profile readers take. */
function options(cwd: string, projectTrusted = false): EffectiveProfileOptions {
  return { cwd, agentDir: agentDir(), projectTrusted };
}

/** Write a stored profile body (what the root `writeProfile` facade mapped to). */
function writeProfile(body: Readonly<Record<string, unknown>>): void {
  const name = typeof body["name"] === "string" ? body["name"] : "personal";
  writeProfileDocument(agentDir(), name, body);
}

/** Read a stored profile body (what the root `readProfile` facade mapped to). */
function readProfile(name: string): Readonly<Record<string, unknown>> | undefined {
  return readProfileDocument(agentDir(), name);
}

/** Write a project override layer into `<cwd>/.sypi/profile.json`. */
function writeOverride(cwd: string, body: unknown): void {
  const dir = join(cwd, ".sypi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile.json"), `${JSON.stringify(body, null, 2)}\n`);
}

/** Write a profile file byte for byte, bypassing writeProfileDocument's formatting. */
function writeRaw(name: string, raw: string): void {
  const path = profilePath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, raw);
}

/** Parse a stored profile body, or report the unreadable/non-object case. */
function parseBody(name: string): { body: Record<string, unknown> | undefined } {
  const path = profilePath(name);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? { body: parsed as Record<string, unknown> }
      : { body: undefined };
  } catch {
    return { body: undefined };
  }
}

/** Everything wrong with one stored profile, mirroring the old readProfileReport. */
function readProfileReport(name: string): {
  profile: Record<string, unknown> | undefined;
  diagnostics: ProfileDiagnostic[];
} {
  const { body } = parseBody(name);
  if (body === undefined) {
    return existsSync(profilePath(name))
      ? {
          profile: undefined,
          diagnostics: [
            { path: "", issue: "unreadable", reason: "expected a JSON object", layer: "profile" },
          ],
        }
      : { profile: undefined, diagnostics: [] };
  }
  const diagnostics = profileDiagnostics(body, "profile");
  const rejected = diagnostics.some((one) => one.issue === "invalid" || one.issue === "unreadable");
  return { profile: rejected ? undefined : body, diagnostics };
}

/** Project-layer diagnostics through the trust gate (the old resolvedProfileDiagnostics). */
function resolvedProfileDiagnostics(cwd: string, projectTrusted = false): ProfileDiagnostic[] {
  if (!projectTrusted) return [];
  const path = join(cwd, ".sypi", "profile.json");
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? profileDiagnostics(parsed, "project")
      : [];
  } catch {
    return [];
  }
}

/** The rendered line for one diagnostic, or a marker when there is none to render. */
function firstLine(diagnostics: readonly ProfileDiagnostic[]): string {
  const [first] = diagnostics;
  return first === undefined ? "(none)" : describeProfileDiagnostic(first);
}

describe("core/profile", () => {
  it("defaults to trusted, then persists last-used", () => {
    const h = createHarness();
    expect(resolveActiveProfileName(h.cwd)).toBe("trusted");
    writeProfile({ name: "work", permissions: "strict" });
    setActiveProfile(agentDir(), "work");
    expect(resolveActiveProfileName(h.cwd)).toBe("work");
  });

  it("rejects switching to a profile that does not exist", () => {
    createHarness();
    expect(() => setActiveProfile(agentDir(), "ghost")).toThrow(/does not exist/);
  });

  it("reads profiles back with name, model and permissions", () => {
    const h = createHarness();
    writeProfile({ name: "work", permissions: "strict", model: "anthropic/claude" });
    const profile = readProfile("work");
    expect(profile?.name).toBe("work");
    expect(profile?.model).toBe("anthropic/claude");
    expect(profile?.permissions).toBe("strict");
    expect(listStoredProfileNames()).toContain("work");
    expect(resolveActiveProfileName(h.cwd)).toBe("trusted");
  });

  it("gates extensions via enabled whitelist or disabled blacklist", () => {
    const h = createHarness();
    writeProfile({ name: "only", extensions: { enabled: ["sypi-goal"] } });
    setActiveProfile(agentDir(), "only");
    expect(readExtensionGate(options(h.cwd)).allows("sypi-goal")).toBe(true);
    expect(readExtensionGate(options(h.cwd)).allows("sypi-mcp")).toBe(false);

    writeProfile({ name: "minus", extensions: { disabled: ["sypi-mcp"] } });
    setActiveProfile(agentDir(), "minus");
    expect(readExtensionGate(options(h.cwd)).allows("sypi-mcp")).toBe(false);
    expect(readExtensionGate(options(h.cwd)).allows("sypi-goal")).toBe(true);
  });

  it("lists and reads every name setActiveProfile will accept", () => {
    const h = createHarness();
    writeProfile({ name: "a..b", theme: "maple" });
    setActiveProfile(agentDir(), "a..b");

    expect(listStoredProfileNames()).toContain("a..b");
    expect(readProfile("a..b")?.["theme"]).toBe("maple");
    expect(resolveActiveProfileName(h.cwd)).toBe("a..b");
  });

  it("honors a project .sypi/profile pin over global state", () => {
    const h = createHarness();
    writeProfile({ name: "work" });
    setActiveProfile(agentDir(), "work");
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(join(overrideDir, "profile"), "pinned\n");
    expect(resolveActiveProfileName(h.cwd)).toBe("work");
    expect(resolveActiveProfileName(h.cwd, true)).toBe("pinned");
    expect(resolveActiveProfileName(process.cwd())).toBe("work");
  });

  it("ignores trusted project pins that are not profile-name path segments", () => {
    const h = createHarness();
    writeProfile({ name: "work", theme: "maple" });
    setActiveProfile(agentDir(), "work");
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });

    for (const pin of ["../outside", "nested/profile", "nested\\profile", "/outside"]) {
      writeFileSync(join(overrideDir, "profile"), `${pin}\n`);
      expect(resolveActiveProfileName(h.cwd, true)).toBe("work");
      expect(resolveEffectiveProfile(options(h.cwd, true)).body.theme).toBe("maple");
    }
  });

  it("notifies in-process listeners on switch", () => {
    const h = createHarness();
    writeProfile({ name: "a" });
    writeProfile({ name: "b" });
    setActiveProfile(agentDir(), "a");
    const seen: string[] = [];
    const off = onProfileChange(options(h.cwd), (name) => seen.push(name));
    setActiveProfile(agentDir(), "b");
    expect(seen).toContain("b");
    off();
  });

  it("reads and updates a trusted project pin without affecting untrusted resolution", () => {
    const h = createHarness();
    writeProfile({ name: "work" });
    const trusted = options(h.cwd, true);

    expect(readProjectProfileName(trusted)).toBeUndefined();
    setProjectProfileName(trusted, "work");
    expect(readProjectProfileName(trusted)).toBe("work");
    expect(resolveActiveProfileName(h.cwd, true)).toBe("work");
    expect(resolveActiveProfileName(h.cwd)).toBe("trusted");
    expect(() => setProjectProfileName(options(h.cwd), "work")).toThrow("project is not trusted");
  });

  it("renames a stored profile without rewriting its document and follows global state", () => {
    const h = createHarness();
    writeRaw("personal", '{"future": [1, 2]}\n');
    setActiveProfile(agentDir(), "personal");

    renameProfileDocument(agentDir(), "personal", "renamed");

    expect(readProfileDocumentText(agentDir(), "renamed")).toBe('{"future": [1, 2]}\n');
    expect(readProfileDocumentText(agentDir(), "personal")).toBeUndefined();
    expect(readProfileState(agentDir())).toEqual({ activeProfile: "renamed" });
    expect(resolveActiveProfileName(h.cwd)).toBe("renamed");
  });

  it("repairs a malformed profile only after creating a timestamped backup", () => {
    createHarness();
    writeRaw("broken", "{ malformed\n");

    const backup = repairProfileDocument(
      agentDir(),
      "broken",
      { model: "provider/repaired" },
      "2026-08-01T00-00-00-000Z",
    );

    expect(readProfileDocument(agentDir(), "broken")).toEqual({ model: "provider/repaired" });
    expect(readFileSync(backup, "utf8")).toBe("{ malformed\n");
  });
});

describe("core/profile resolution order", () => {
  it("resolves the global profile when no project layer exists", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", permissions: "loose", theme: "maple" });
    expect(resolveEffectiveProfile(options(h.cwd)).body.permissions).toBe("loose");
    expect(resolveEffectiveProfile(options(process.cwd())).body.theme).toBe("maple");
  });

  it("lets a project layer win per key, leaving the rest of the profile standing", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", permissions: "loose", theme: "maple", model: "m" });
    writeOverride(h.cwd, { permissions: "strict" });
    expect(resolveEffectiveProfile(options(h.cwd)).body.permissions).toBe("loose");
    const resolved = resolveEffectiveProfile(options(h.cwd, true));
    expect(resolved.body.permissions).toBe("strict"); // layer wins
    expect(resolved.body.theme).toBe("maple"); // untouched keys survive
    expect(resolved.body.model).toBe("m");
    expect(resolved.name).toBe("trusted");
    // The layer is project-scoped: the global profile itself never changes.
    expect(readProfile("trusted")?.permissions).toBe("loose");
    expect(resolveEffectiveProfile(options(h.cwd)).body.permissions).toBe("loose");
  });

  it("merges a block key by key rather than replacing the block", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", compaction: { autoCompact: false, threshold: 0.5 } });
    writeOverride(h.cwd, { compaction: { threshold: 0.9 } });
    expect(resolveEffectiveProfile(options(h.cwd, true)).body.compaction).toEqual({
      autoCompact: false,
      threshold: 0.9,
    });
  });

  it("keeps false, zero, and inherited defaults readable through the field catalog", () => {
    const h = createHarness();
    writeProfile({
      name: "trusted",
      compaction: { autoCompact: false, threshold: 0 },
      effort: "high",
    });
    writeOverride(h.cwd, { compaction: { threshold: 0.8 } });

    const global = resolveEffectiveProfile(options(h.cwd)).body;
    const trusted = resolveEffectiveProfile(options(h.cwd, true)).body;
    expect(getProfileField(global as Profile, "compaction.autoCompact")).toBe(false);
    expect(getProfileField(global as Profile, "compaction.threshold")).toBe(0);
    expect(getProfileField(trusted as Profile, "compaction.threshold")).toBe(0.8);
    expect(getProfileField(global as Profile, "effort")).toBe("high");
    expect(getProfileField(global as Profile, "permissions")).toBeUndefined();
  });

  it("does not apply an active project's layer while inspecting another profile", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", effort: "medium" });
    writeProfile({ name: "work", effort: "high" });
    writeOverride(h.cwd, { effort: "low" });

    expect(resolveEffectiveProfile(options(h.cwd, true)).body.effort).toBe("low");
    expect(readProfile("work")?.effort).toBe("high");
  });

  it("replaces a list outright — a half-merged gate would allow what neither layer says", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", extensions: { disabled: ["sypi-mcp"] } });
    writeOverride(h.cwd, { extensions: { disabled: ["sypi-web"] } });
    const extensions = resolveEffectiveProfile(options(h.cwd, true)).body["extensions"];
    expect((extensions as { disabled?: readonly string[] } | undefined)?.disabled).toEqual([
      "sypi-web",
    ]);
  });

  it("applies over the pinned profile, not the globally active one", () => {
    const h = createHarness();
    writeProfile({ name: "personal", theme: "maple" });
    writeProfile({ name: "work", theme: "slate", permissions: "strict" });
    setActiveProfile(agentDir(), "personal");
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "profile"), "work\n");
    writeOverride(h.cwd, { theme: "ink" });
    const resolved = resolveEffectiveProfile(options(h.cwd, true));
    expect(resolved.name).toBe("work");
    expect(resolved.body.theme).toBe("ink");
    expect(resolved.body.permissions).toBe("strict");
  });

  it("skips an unreadable layer instead of failing the session; wrong-typed values pass through", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", theme: "maple" });
    // A wrong-typed value is not a load gate: the loader passes it through and
    // the diagnostics layer reports it — the session never fails to resolve.
    writeOverride(h.cwd, { theme: 42 });
    expect(resolveEffectiveProfile(options(h.cwd, true)).body.theme).toBe(42);

    writeFileSync(join(h.cwd, ".sypi", "profile.json"), "{ not json");
    const read = resolveEffectiveProfileWithWarning(options(h.cwd, true));
    expect(read.profile.body.theme).toBe("maple"); // unreadable layer skipped
    expect(read.warning).toBeDefined();
  });

  it("never lets a layer rename the active profile", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", theme: "maple" });
    writeOverride(h.cwd, { name: "somewhere-else", theme: "ink" });
    const resolved = resolveEffectiveProfile(options(h.cwd, true));
    expect(resolved.name).toBe("trusted");
    expect(resolved.body.theme).toBe("ink");
  });

  it("resolves a layer even when the global profile file is missing", () => {
    const h = createHarness();
    writeOverride(h.cwd, { permissions: "strict" });
    expect(resolveEffectiveProfile(options(h.cwd, true))).toEqual({
      name: "trusted",
      body: { permissions: "strict" },
    });
  });

  it("uses a project extension gate only when the caller confirms trust", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", extensions: { enabled: ["sypi-mcp"] } });
    writeOverride(h.cwd, { extensions: { enabled: ["sypi-goal"] } });

    expect(readExtensionGate(options(h.cwd)).allows("sypi-mcp")).toBe(true);
    expect(readExtensionGate(options(h.cwd)).allows("sypi-goal")).toBe(false);
    expect(readExtensionGate(options(h.cwd, true)).allows("sypi-mcp")).toBe(false);
    expect(readExtensionGate(options(h.cwd, true)).allows("sypi-goal")).toBe(true);
  });

  it("leaves global profile state unchanged after trusted resolution", () => {
    const h = createHarness();
    writeProfile({ name: "personal", permissions: "loose" });
    writeProfile({ name: "work", permissions: "strict" });
    setActiveProfile(agentDir(), "personal");
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "profile"), "work\n");
    writeOverride(h.cwd, { permissions: "locked" });

    expect(resolveEffectiveProfile(options(h.cwd, true)).body.permissions).toBe("locked");
    expect(resolveActiveProfileName(h.cwd)).toBe("personal");
    expect(readProfileState(agentDir()).activeProfile).toBe("personal");
    expect(readProfile("personal")?.permissions).toBe("loose");
  });
});

describe("core/profile diagnostics", () => {
  it("names the exact field and the reason a value was rejected", () => {
    createHarness();
    writeRaw("broken", JSON.stringify({ bashTimeout: { defaultMs: "soon" } }));

    const report = readProfileReport("broken");
    expect(report.profile).toBeUndefined();
    expect(report.diagnostics).toEqual([
      {
        path: "bashTimeout.defaultMs",
        issue: "invalid",
        reason: "must be number",
        layer: "profile",
      },
    ]);
    expect(firstLine(report.diagnostics)).toBe(
      '"bashTimeout.defaultMs" must be number - correct the value',
    );
  });

  it("reports every rejected field in one pass, one line per field", () => {
    createHarness();
    writeRaw("broken", JSON.stringify({ effort: 3, theme: [], memory: { dream: "yes" } }));

    const paths = readProfileReport("broken").diagnostics.map((one) => one.path);
    expect(paths.toSorted()).toEqual(["effort", "memory.dream", "theme"]);
  });

  it("warns about an unknown field rather than rejecting the profile", () => {
    createHarness();
    writeRaw("typo", JSON.stringify({ permissions: "work", compaction: { autoComapct: true } }));

    const report = readProfileReport("typo");
    expect(report.profile?.permissions).toBe("work"); // still loaded
    expect(report.diagnostics).toEqual([
      {
        path: "compaction.autoComapct",
        issue: "unknown",
        reason: "not a known setting",
        layer: "profile",
      },
    ]);
    expect(firstLine(report.diagnostics)).toBe(
      '"compaction.autoComapct" not a known setting - check the spelling or remove it',
    );
  });

  it("leaves the editor pointer and a free-form record block alone", () => {
    createHarness();
    writeProfile({ name: "clean", mcp: { anything: { url: "x" } }, subagents: { atlas: {} } });
    expect(readProfileReport("clean").diagnostics).toEqual([]);
  });

  it("diagnoses unparseable and non-object files without throwing", () => {
    createHarness();
    writeRaw("torn", '{"permissions": ');
    expect(readProfileReport("torn").diagnostics[0]?.issue).toBe("unreadable");

    writeRaw("list", "[1, 2]");
    expect(readProfileReport("list").diagnostics).toEqual([
      { path: "", issue: "unreadable", reason: "expected a JSON object", layer: "profile" },
    ]);
  });

  it("says nothing about a profile that does not exist", () => {
    createHarness();
    expect(readProfileReport("ghost")).toEqual({ profile: undefined, diagnostics: [] });
  });

  it("attributes a project override's faults to the project layer", () => {
    const h = createHarness();
    writeProfile({ name: "trusted", permissions: "loose" });
    writeOverride(h.cwd, { effort: 7, nonsense: true });

    expect(resolvedProfileDiagnostics(h.cwd)).toEqual([]);
    const diagnostics = resolvedProfileDiagnostics(h.cwd, true);
    expect(diagnostics.map((one) => [one.layer, one.path, one.issue])).toEqual([
      ["project", "effort", "invalid"],
      ["project", "nonsense", "unknown"],
    ]);
    expect(firstLine(diagnostics)).toBe(
      'project override "effort" must be string - correct the value',
    );
    // The rejected layer is not fatal: the global profile still stands.
    expect(resolveEffectiveProfile(options(h.cwd, true)).body.permissions).toBe("loose");
  });
});

describe("core/profile silent-reset resilience", () => {
  it("keeps the active profile when state.json is transiently unparseable", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile(agentDir(), "work"); // writes state.json + caches the last-known-good
    expect(resolveActiveProfileName(process.cwd())).toBe("work");

    // Simulate another process catching state.json mid-write (a partial file).
    writeFileSync(statePath(), '{ "activeProfile": ');
    // The corrupt read must NOT collapse to the default — last good wins.
    expect(readProfileState(agentDir()).activeProfile).toBe("work");
    expect(resolveActiveProfileName(process.cwd())).toBe("work");
  });

  it("retains the active profile across a corrupt read, and a valid absent entry defaults", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile(agentDir(), "work");

    // A concurrent writer corrupts the file; the retained last-known-good stands.
    writeFileSync(statePath(), "");
    expect(readProfileState(agentDir()).activeProfile).toBe("work");

    // A later valid write without activeProfile is respected: the merge must
    // not resurrect a stale selection that was deliberately written away.
    writeFileSync(statePath(), '{"cache":{"version":"1.2.3"}}');
    expect(readProfileState(agentDir()).activeProfile).toBeUndefined();
    expect(resolveActiveProfileName(process.cwd())).toBe("trusted");
  });

  it("does not let a first-run reset guard fire when the file is only corrupt", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile(agentDir(), "work");

    // Reproduce the retired profile seed guard against a corrupt state.json:
    // `if (readState().activeProfile === undefined) writeState({ activeProfile })`.
    writeFileSync(statePath(), "not json");
    if (readProfileState(agentDir()).activeProfile === undefined) {
      writeProfileDocument(agentDir(), "work", { name: "work" });
    }
    // The guard must be a no-op — the work profile survives the corruption.
    expect(resolveActiveProfileName(process.cwd())).toBe("work");
  });

  it("still defaults to trusted on a genuine first run (fresh home)", () => {
    const h = createHarness(); // fresh SYPI_CODING_AGENT_DIR — the last-good cache is dropped
    expect(resolveActiveProfileName(h.cwd)).toBe("trusted");
  });
});

describe("core/profile document reads", () => {
  it("always reflects a write and picks up external edits on the next read", () => {
    createHarness();
    const path = profilePath("p");
    writeProfileDocument(agentDir(), "p", { model: "first" });
    expect(readProfile("p")?.model).toBe("first");
    writeProfileDocument(agentDir(), "p", { model: "second" }); // same-ms rewrite must show
    expect(readProfile("p")?.model).toBe("second");
    writeFileSync(path, '{"model":"bbb"}\n'); // external edit — no cache to serve stale
    expect(readProfile("p")?.model).toBe("bbb");
  });

  it("missing and unsafe names read undefined; wrong-typed values surface via diagnostics", () => {
    createHarness();
    expect(readProfile("ghost")).toBeUndefined(); // missing file
    expect(readProfileDocument(agentDir(), "../escape")).toBeUndefined(); // unsafe name
    const path = profilePath("bad");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{"model":123}\n'); // model must be a string
    expect(readProfile("bad")).toEqual({ model: 123 }); // the reader passes through
    expect(profileDiagnostics({ model: 123 }, "profile")).toEqual([
      { path: "model", issue: "invalid", reason: "must be string", layer: "profile" },
    ]);
  });
});

describe("core/profile subscription resilience", () => {
  it("notifies in-process listeners when an external state change is refreshed", () => {
    const h = createHarness();
    writeProfile({ name: "a" });
    writeProfile({ name: "b" });
    setActiveProfile(agentDir(), "a"); // writes state.json so the subscription can arm
    const seen: string[] = [];
    const off = onProfileChange(options(h.cwd), (name) => seen.push(name));

    // An external writer swaps state.json; the manual refresh re-evaluates.
    writeFileSync(statePath(), JSON.stringify({ activeProfile: "b" }));
    refreshProfileChanges(agentDir());
    expect(seen).toContain("b");
    off();

    // Unsubscribed listeners stop receiving notifications.
    setActiveProfile(agentDir(), "a");
    expect(seen).toEqual(["b"]);
  });
});
