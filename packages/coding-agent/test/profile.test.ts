import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProfileDiagnostic } from "../../../core/profile.ts";
import {
  activeProfile,
  currentProfileWatcher,
  describeProfileDiagnostic,
  isEnabled,
  listProfiles,
  onProfileChange,
  profilePath,
  readProfile,
  readProfileReport,
  readState,
  resetProfileWatch,
  resolvedProfileDiagnostics,
  resolveProfile,
  resolveProfileField,
  rulesetFor,
  setActiveProfile,
  writeProfile,
  writeState,
} from "../../../core/profile.ts";
import { statePath } from "../../../core/paths.ts";
import { createHarness } from "../../../test/harness.ts";

describe("core/profile", () => {
  it("defaults to personal, then persists last-used", () => {
    createHarness();
    expect(activeProfile()).toBe("personal");
    writeProfile({ name: "work", permissions: "strict" });
    setActiveProfile("work");
    expect(activeProfile()).toBe("work");
  });

  it("rejects switching to a profile that does not exist", () => {
    createHarness();
    expect(() => setActiveProfile("ghost")).toThrow(/does not exist/);
  });

  it("reads profiles back with name + ruleset", () => {
    createHarness();
    writeProfile({ name: "work", permissions: "strict", model: "anthropic/claude" });
    const profile = readProfile("work");
    expect(profile?.name).toBe("work");
    expect(profile?.model).toBe("anthropic/claude");
    expect(rulesetFor(profile)).toBe("strict");
    expect(rulesetFor(undefined)).toBe("personal");
    expect(listProfiles()).toContain("work");
  });

  it("gates extensions via enabled whitelist or disabled blacklist", () => {
    createHarness();
    writeProfile({ name: "only", extensions: { enabled: ["sypi-goal"] } });
    setActiveProfile("only");
    expect(isEnabled("sypi-goal")).toBe(true);
    expect(isEnabled("sypi-mcp")).toBe(false);

    writeProfile({ name: "minus", extensions: { disabled: ["sypi-mcp"] } });
    setActiveProfile("minus");
    expect(isEnabled("sypi-mcp")).toBe(false);
    expect(isEnabled("sypi-goal")).toBe(true);
  });

  it("honors a project .sypi/profile pin over global state", () => {
    const h = createHarness();
    writeProfile({ name: "work" });
    setActiveProfile("work");
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(join(overrideDir, "profile"), "pinned\n");
    expect(activeProfile(h.cwd)).toBe("work");
    expect(activeProfile(h.cwd, true)).toBe("pinned");
    expect(activeProfile()).toBe("work");
  });

  it("ignores trusted project pins that are not profile-name path segments", () => {
    const h = createHarness();
    writeProfile({ name: "work", theme: "maple" });
    setActiveProfile("work");
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });

    for (const pin of ["../outside", "nested/profile", "nested\\profile", "/outside"]) {
      writeFileSync(join(overrideDir, "profile"), `${pin}\n`);
      expect(activeProfile(h.cwd, true)).toBe("work");
      expect(resolveProfile(h.cwd, true)?.theme).toBe("maple");
    }
  });

  it("notifies in-process listeners on switch", () => {
    createHarness();
    writeProfile({ name: "a" });
    writeProfile({ name: "b" });
    setActiveProfile("a");
    const seen: string[] = [];
    const off = onProfileChange((name) => seen.push(name));
    setActiveProfile("b");
    expect(seen).toContain("b");
    off();
  });
});

/** Write a project override layer into `<cwd>/.sypi/profile.json`. */
function writeOverride(cwd: string, body: unknown): void {
  const dir = join(cwd, ".sypi");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile.json"), `${JSON.stringify(body, null, 2)}\n`);
}

/** Write a profile file byte for byte, bypassing writeProfile's validation. */
function writeRaw(name: string, raw: string): void {
  const path = profilePath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, raw);
}

/** The rendered line for one diagnostic, or a marker when there is none to render. */
function firstLine(diagnostics: readonly ProfileDiagnostic[]): string {
  const [first] = diagnostics;
  return first === undefined ? "(none)" : describeProfileDiagnostic(first);
}

describe("core/profile resolution order", () => {
  afterEach(() => {
    resetProfileWatch();
  });

  it("resolves the global profile when no project layer exists", () => {
    const h = createHarness();
    writeProfile({ name: "personal", permissions: "loose", theme: "maple" });
    expect(resolveProfile(h.cwd)?.permissions).toBe("loose");
    expect(resolveProfile()?.theme).toBe("maple");
  });

  it("lets a project layer win per key, leaving the rest of the profile standing", () => {
    const h = createHarness();
    writeProfile({ name: "personal", permissions: "loose", theme: "maple", model: "m" });
    writeOverride(h.cwd, { permissions: "strict" });
    expect(resolveProfile(h.cwd)?.permissions).toBe("loose");
    const resolved = resolveProfile(h.cwd, true);
    expect(resolved?.permissions).toBe("strict"); // layer wins
    expect(resolved?.theme).toBe("maple"); // untouched keys survive
    expect(resolved?.model).toBe("m");
    expect(resolved?.name).toBe("personal");
    // The layer is project-scoped: the global profile itself never changes.
    expect(readProfile("personal")?.permissions).toBe("loose");
    expect(resolveProfile()?.permissions).toBe("loose");
  });

  it("merges a block key by key rather than replacing the block", () => {
    const h = createHarness();
    writeProfile({ name: "personal", compaction: { autoCompact: false, threshold: 0.5 } });
    writeOverride(h.cwd, { compaction: { threshold: 0.9 } });
    expect(resolveProfile(h.cwd, true)?.compaction).toEqual({
      autoCompact: false,
      threshold: 0.9,
    });
  });

  it("reports effective field provenance without losing false, zero, or inherited defaults", () => {
    const h = createHarness();
    writeProfile({
      name: "personal",
      compaction: { autoCompact: false, threshold: 0 },
      effort: "high",
    });
    writeOverride(h.cwd, { compaction: { threshold: 0.8 } });

    expect(resolveProfileField("personal", "compaction.autoCompact")).toEqual({
      value: false,
      source: "profile",
    });
    expect(
      resolveProfileField("personal", "compaction.threshold", {
        cwd: h.cwd,
        trusted: true,
      }),
    ).toEqual({ value: 0.8, source: "project" });
    expect(resolveProfileField("personal", "effort", { defaultValue: "medium" })).toEqual({
      value: "high",
      source: "profile",
    });
    expect(resolveProfileField("personal", "permissions", { defaultValue: "personal" })).toEqual({
      value: "personal",
      source: "default",
    });
  });

  it("does not apply an active project's layer while inspecting another profile", () => {
    const h = createHarness();
    writeProfile({ name: "personal", effort: "medium" });
    writeProfile({ name: "work", effort: "high" });
    writeOverride(h.cwd, { effort: "low" });

    expect(resolveProfileField("work", "effort", { cwd: h.cwd, trusted: true })).toEqual({
      value: "high",
      source: "profile",
    });
  });

  it("replaces a list outright — a half-merged gate would allow what neither layer says", () => {
    const h = createHarness();
    writeProfile({ name: "personal", extensions: { disabled: ["sypi-mcp"] } });
    writeOverride(h.cwd, { extensions: { disabled: ["sypi-web"] } });
    expect(resolveProfile(h.cwd, true)?.extensions?.disabled).toEqual(["sypi-web"]);
  });

  it("applies over the pinned profile, not the globally active one", () => {
    const h = createHarness();
    writeProfile({ name: "personal", theme: "maple" });
    writeProfile({ name: "work", theme: "slate", permissions: "strict" });
    setActiveProfile("personal");
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "profile"), "work\n");
    writeOverride(h.cwd, { theme: "ink" });
    const resolved = resolveProfile(h.cwd, true);
    expect(resolved?.name).toBe("work");
    expect(resolved?.theme).toBe("ink");
    expect(resolved?.permissions).toBe("strict");
  });

  it("skips a malformed layer instead of failing the session", () => {
    const h = createHarness();
    writeProfile({ name: "personal", theme: "maple" });
    writeOverride(h.cwd, { theme: 42 }); // wrong type — the whole layer is dropped
    expect(resolveProfile(h.cwd, true)?.theme).toBe("maple");

    writeFileSync(join(h.cwd, ".sypi", "profile.json"), "{ not json");
    expect(resolveProfile(h.cwd, true)?.theme).toBe("maple");
  });

  it("never lets a layer rename the active profile", () => {
    const h = createHarness();
    writeProfile({ name: "personal", theme: "maple" });
    writeOverride(h.cwd, { name: "somewhere-else", theme: "ink" });
    const resolved = resolveProfile(h.cwd, true);
    expect(resolved?.name).toBe("personal");
    expect(resolved?.theme).toBe("ink");
  });

  it("resolves a layer even when the global profile file is missing", () => {
    const h = createHarness();
    writeOverride(h.cwd, { permissions: "strict" });
    expect(resolveProfile(h.cwd, true)).toEqual({ name: "personal", permissions: "strict" });
  });

  it("uses a project extension gate only when the caller confirms trust", () => {
    const h = createHarness();
    writeProfile({ name: "personal", extensions: { enabled: ["sypi-mcp"] } });
    writeOverride(h.cwd, { extensions: { enabled: ["sypi-goal"] } });

    expect(isEnabled("sypi-mcp")).toBe(true);
    expect(isEnabled("sypi-goal")).toBe(false);
    expect(isEnabled("sypi-mcp", h.cwd)).toBe(true);
    expect(isEnabled("sypi-goal", h.cwd)).toBe(false);
    expect(isEnabled("sypi-mcp", h.cwd, true)).toBe(false);
    expect(isEnabled("sypi-goal", h.cwd, true)).toBe(true);
  });

  it("leaves global profile state unchanged after trusted resolution", () => {
    const h = createHarness();
    writeProfile({ name: "personal", permissions: "loose" });
    writeProfile({ name: "work", permissions: "strict" });
    setActiveProfile("personal");
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "profile"), "work\n");
    writeOverride(h.cwd, { permissions: "locked" });

    expect(resolveProfile(h.cwd, true)?.permissions).toBe("locked");
    expect(activeProfile()).toBe("personal");
    expect(readState().activeProfile).toBe("personal");
    expect(readProfile("personal")?.permissions).toBe("loose");
  });
});

describe("core/profile diagnostics", () => {
  afterEach(() => {
    resetProfileWatch();
  });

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
    writeProfile({ name: "personal", permissions: "loose" });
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
    // The rejected layer is skipped, not fatal: the global profile still stands.
    expect(resolveProfile(h.cwd, true)?.permissions).toBe("loose");
  });
});

describe("core/profile silent-reset resilience", () => {
  afterEach(() => {
    resetProfileWatch();
  });

  it("keeps the active profile when state.json is transiently unparseable", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile("work"); // writes state.json + caches the last-known-good
    expect(activeProfile()).toBe("work");

    // Simulate another process catching state.json mid-write (a partial file).
    writeFileSync(statePath(), '{ "activeProfile": ');
    // The corrupt read must NOT collapse to the default — last good wins.
    expect(readState().activeProfile).toBe("work");
    expect(activeProfile()).toBe("work");
  });

  it("does not drop activeProfile when a cache write races a corrupt read", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile("work");

    // A concurrent writer corrupts the file, then an unrelated cache write lands.
    writeFileSync(statePath(), "");
    writeState({ cache: { version: "1.2.3" } });

    // The merge must preserve the active profile rather than write it away.
    const state = readState();
    expect(state.activeProfile).toBe("work");
    expect(state.cache).toEqual({ version: "1.2.3" });
    expect(activeProfile()).toBe("work");
  });

  it("does not let a first-run reset guard fire when the file is only corrupt", () => {
    createHarness();
    writeProfile({ name: "work" });
    setActiveProfile("work");

    // Reproduce the retired profile seed guard against a corrupt state.json:
    // `if (readState().activeProfile === undefined) writeState({ activeProfile })`.
    writeFileSync(statePath(), "not json");
    if (readState().activeProfile === undefined) {
      writeState({ activeProfile: "personal" });
    }
    // The guard must be a no-op — the work profile survives the corruption.
    expect(activeProfile()).toBe("work");
  });

  it("still defaults to personal on a genuine first run (fresh home)", () => {
    createHarness(); // fresh PI_CODING_AGENT_DIR — the last-good cache is dropped
    expect(activeProfile()).toBe("personal");
  });
});

describe("core/profile mtime-cache", () => {
  afterEach(() => {
    resetProfileWatch();
  });

  it("serves an unchanged profile from cache but re-reads when its file identity changes", () => {
    createHarness();
    resetProfileWatch();
    const path = profilePath("p");
    // Equal-length bodies + a fixed ms-precision mtime isolate ctime as the
    // identity change (APFS keeps sub-ms mtimes utimesSync would round).
    const frozen = new Date(1_700_000_000_000);
    writeFileSync(path, '{"model":"aaa"}\n');
    utimesSync(path, frozen, frozen);
    expect(readProfile("p")?.model).toBe("aaa"); // reads + caches at `frozen`
    expect(readProfile("p")?.model).toBe("aaa"); // unchanged cache hit

    writeFileSync(path, '{"model":"bbb"}\n');
    utimesSync(path, frozen, frozen); // restored mtime + size; ctime identifies the rewrite
    expect(readProfile("p")?.model).toBe("bbb");

    const later = new Date(frozen.getTime() + 2000);
    writeFileSync(path, '{"model":"ccc"}\n');
    utimesSync(path, later, later);
    expect(readProfile("p")?.model).toBe("ccc"); // hand-edit picked up on mtime change
  });

  it("missing or schema-invalid profile stays undefined and heals on edit", () => {
    createHarness();
    resetProfileWatch();
    expect(readProfile("ghost")).toBeUndefined(); // missing file
    const path = profilePath("bad");
    writeFileSync(path, '{"model":123}\n'); // model must be a string → invalid
    expect(readProfile("bad")).toBeUndefined();
    const later = new Date(statSync(path).mtime.getTime() + 2000);
    writeFileSync(path, '{"model":"ok"}\n');
    utimesSync(path, later, later);
    expect(readProfile("bad")?.model).toBe("ok");
  });

  it("writeProfile invalidates the cache so an immediate read reflects the write", () => {
    createHarness();
    resetProfileWatch();
    writeProfile({ name: "p", model: "first" });
    expect(readProfile("p")?.model).toBe("first"); // caches
    writeProfile({ name: "p", model: "second" }); // same-ms rewrite must still show
    expect(readProfile("p")?.model).toBe("second");
  });

  it("caches state.json by mtime; a frozen-mtime edit is not re-read, a real write is", () => {
    createHarness();
    resetProfileWatch();
    const path = statePath();
    mkdirSync(dirname(path), { recursive: true });
    const frozen = new Date(1_700_000_000_000);
    writeFileSync(path, '{"activeProfile":"aaa"}');
    utimesSync(path, frozen, frozen);
    expect(readState().activeProfile).toBe("aaa"); // reads + caches at `frozen`

    writeFileSync(path, '{"activeProfile":"bbb"}'); // equal length
    utimesSync(path, frozen, frozen);
    expect(readState().activeProfile).toBe("aaa"); // cache hit — no re-read

    const later = new Date(frozen.getTime() + 2000);
    writeFileSync(path, '{"activeProfile":"ccc"}');
    utimesSync(path, later, later);
    expect(readState().activeProfile).toBe("ccc"); // external write picked up
  });
});

describe("core/profile watch resilience", () => {
  afterEach(() => {
    resetProfileWatch();
  });

  it("survives a watcher 'error' event and keeps notifying in-process", () => {
    createHarness();
    writeProfile({ name: "a" });
    writeProfile({ name: "b" });
    setActiveProfile("a"); // writes state.json so the watcher can arm
    resetProfileWatch(); // drop any watcher leaked by earlier tests

    const seen: string[] = [];
    const off = onProfileChange((name) => seen.push(name));
    const watcher = currentProfileWatcher();
    expect(watcher).toBeDefined();

    // An emitted watch error (file replaced/removed) must not throw and must
    // drop the watcher rather than crash the process.
    expect(() => watcher?.emit("error", new Error("watch boom"))).not.toThrow();
    expect(currentProfileWatcher()).toBeUndefined();

    // In-process switches still notify after the watch error.
    setActiveProfile("b");
    expect(seen).toContain("b");
    off();
  });
});
