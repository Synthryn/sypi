import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  activeProfile,
  currentProfileWatcher,
  isEnabled,
  listProfiles,
  onProfileChange,
  readProfile,
  readState,
  resetProfileWatch,
  rulesetFor,
  setActiveProfile,
  writeProfile,
  writeState,
} from "../../core/profile.ts";
import { statePath } from "../../core/paths.ts";
import { createHarness } from "../harness.ts";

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
    writeProfile({ name: "only", extensions: { enabled: ["jardopi-goal"] } });
    setActiveProfile("only");
    expect(isEnabled("jardopi-goal")).toBe(true);
    expect(isEnabled("jardopi-mcp")).toBe(false);

    writeProfile({ name: "minus", extensions: { disabled: ["jardopi-mcp"] } });
    setActiveProfile("minus");
    expect(isEnabled("jardopi-mcp")).toBe(false);
    expect(isEnabled("jardopi-goal")).toBe(true);
  });

  it("honors a project .pi/jardopi/profile pin over global state", () => {
    const h = createHarness();
    writeProfile({ name: "work" });
    setActiveProfile("work");
    const overrideDir = join(h.cwd, ".pi", "jardopi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(join(overrideDir, "profile"), "pinned\n");
    expect(activeProfile(h.cwd)).toBe("pinned");
    expect(activeProfile()).toBe("work");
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

describe("core/profile silent-reset resilience (T-161)", () => {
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

    // Reproduce the jardopi-profile seed guard against a corrupt state.json:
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
