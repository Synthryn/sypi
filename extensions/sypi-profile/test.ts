import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  activeProfile,
  getProfileField,
  listProfiles,
  profileDiagnostics,
  profileFieldCatalog,
  profilePath,
  readProfile,
  setProfileField,
  writeProfile,
} from "../../core/profile.ts";
import { applyCommandRules } from "../../core/command-rules.ts";
import { card } from "../../core/tui/card.ts";
import { span } from "../../core/tui/span.ts";
import { visibleWidth } from "../../core/width.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import profileExtension, {
  buildEditorRows,
  buildProfileMenu,
  bundledProfileBody,
  commandsSummary,
  commandState,
  createProfileEditorBoard,
  createProfileEditorInventory,
  createProfilePicker,
  editableCommandNames,
  fieldRows,
  fieldValueLabel,
  groupEditorRows,
  knownExtensions,
  mcpServerOn,
  NEW_PROFILE_ROW,
  profileNameProblem,
  profileSummary,
  profileValueDescription,
  retireLegacyPresets,
  settingsSummary,
  SHIPPED_PROFILES,
  toggleMcpServer,
  updateProfile,
} from "./index.ts";

/** Flush the profile seeding deferred a macrotask past first paint so the
 * seeded files + diagnostics are observable. */
async function flushDeferred(): Promise<void> {
  await new Promise((done) => setTimeout(done, 0));
}

/** Identity colouring function, so a board renders without an initialized theme. */
const identityFg = (_color: string, text: string): string => text;

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

async function setup(): Promise<Harness> {
  const h = createHarness();
  writeProfile({ name: "work", theme: "maple", model: "anthropic/claude-x" });
  writeProfile({ name: "personal" });
  await h.load(profileExtension);
  return h;
}

/**
 * Run /profile with a scripted command ctx: `overlays` feeds successive
 * `ctx.ui.custom` results (picker + editor + sub-pickers, including the
 * centered model/theme field prompts) and `reload` is stubbed (counted).
 */
async function runProfile(
  h: Harness,
  args: string,
  overlays: Array<string | undefined> = [],
): Promise<number> {
  const command = h.commands.get("profile");
  if (command === undefined) throw new Error("profile command not registered");
  let reloads = 0;
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    reload: async (): Promise<void> => {
      reloads += 1;
    },
    ui: {
      ...(base["ui"] as Record<string, unknown>),
      custom: async (): Promise<string | undefined> => overlays.shift(),
    },
  } as unknown as ExtensionContext;
  await command.handler(args, ctx);
  return reloads;
}

/** Read the getArgumentCompletions the extension registered (untyped on the harness). */
function completionsOf(
  h: Harness,
): ((prefix: string) => Array<{ value: string }> | null) | undefined {
  const cmd = h.commands.get("profile");
  return (
    cmd as unknown as { getArgumentCompletions?: (p: string) => Array<{ value: string }> | null }
  ).getArgumentCompletions;
}

describe("sypi-profile", () => {
  it("summarizes provider hints without treating global appearance as profile policy", () => {
    expect(profileSummary({ name: "work", theme: "maple", model: "anthropic/claude-x" })).toBe(
      "anthropic",
    );
    expect(profileSummary({ name: "bare" })).toBe("(no details)");
    expect(profileSummary(undefined)).toBe("(unreadable)");
  });

  it("builds picker rows, marks the active profile with * and points activeIndex at it", async () => {
    await setup();

    const menu = buildProfileMenu();

    // listProfiles sorts: ["personal", "work"]; default active is "personal".
    expect(menu.active).toBe("personal");
    expect(menu.activeIndex).toBe(0);
    expect(menu.items[0]).toEqual({
      value: "personal",
      label: "personal *",
      description: "(no details)",
    });
    expect(menu.items[1]).toEqual({
      value: "work",
      label: "work",
      description: "anthropic",
    });
  });

  it("measures first paint around one inventory pass without loading skills", async () => {
    const h = await setup();
    let lists = 0;
    let reads = 0;
    let elapsed = -1;
    const ticks = [20, 27];
    const menu = buildProfileMenu(h.cwd, {
      list: () => {
        lists += 1;
        return ["personal", "work"];
      },
      read: (name) => {
        reads += 1;
        return readProfile(name);
      },
      now: () => ticks.shift() ?? 27,
      onFirstPaint: (duration) => {
        elapsed = duration;
      },
    });

    expect(menu.items).toHaveLength(3);
    expect(lists).toBe(1);
    expect(reads).toBe(2);
    expect(elapsed).toBe(7);
  });

  it("factory preselects the active row and resolves on select / undefined on cancel", async () => {
    await setup();
    const menu = buildProfileMenu();

    let resolved: string | undefined = "sentinel";
    const list = createProfilePicker(menu.items, menu.activeIndex, FAKE_THEME, (value) => {
      resolved = value;
    });

    expect(list.getSelectedItem()?.value).toBe("personal");

    const work: SelectItem = { value: "work", label: "work" };
    list.onSelect?.(work);
    expect(resolved).toBe("work");

    resolved = "sentinel";
    list.onCancel?.();
    expect(resolved).toBeUndefined();
  });

  it("switches, persists to state.json, and reloads via the arg fast-path", async () => {
    const h = await setup();

    const reloads = await runProfile(h, "work");

    expect(activeProfile()).toBe("work");
    const state = readFileSync(join(h.home, "state.json"), "utf8");
    expect(state).toContain("work");
    expect(h.notifications.at(-1)).toEqual({ message: "profile: work", level: "info" });
    // Extension set + MCP servers cannot hot-apply — a switch always reloads.
    expect(reloads).toBe(1);
  });

  it("leaves the active profile unchanged when the picker is cancelled (custom returns undefined)", async () => {
    const h = await setup();
    await runProfile(h, "work");
    const before = h.notifications.length;

    await runProfile(h, "", [undefined]);

    expect(activeProfile()).toBe("work");
    // Cancel path notifies nothing.
    expect(h.notifications.length).toBe(before);
  });

  it("offers a first-run row instead of an error when no profiles exist", async () => {
    createHarness();

    const menu = buildProfileMenu();

    expect(menu.items).toEqual([
      { value: NEW_PROFILE_ROW, label: "new profile", description: "start your first profile" },
    ]);
  });

  it("notifies at error level on an unknown profile and keeps the active one", async () => {
    const h = await setup();
    await runProfile(h, "work");

    await runProfile(h, "ghost");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("ghost");
    expect(activeProfile()).toBe("work");
  });

  it("offers argument completions of profile names filtered by prefix", async () => {
    const h = await setup();
    const complete = completionsOf(h);

    expect(complete?.("w")?.map((c) => c.value)).toEqual(["work"]);
    expect(complete?.("")?.map((c) => c.value)).toEqual(["personal", "work"]);
    expect(complete?.("p")?.map((c) => c.value)).toEqual(["personal"]);
    expect(complete?.("zzz")).toBeNull();
  });
});

describe("sypi-profile seeding (session_start)", () => {
  it("seeds the four shipped profiles + state.json on first session", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await flushDeferred();

    for (const name of SHIPPED_PROFILES) {
      expect(existsSync(join(h.home, "profiles", `${name}.json`))).toBe(true);
    }
    const personal = JSON.parse(
      readFileSync(join(h.home, "profiles", "personal.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(personal["$schema"]).toBeDefined(); // editor annotation, not profile content
    expect(personal["permissions"]).toBe("personal");
    expect(activeProfile()).toBe("personal");
  });

  it("ships profiles that state a purpose and differ from each other", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await flushDeferred();

    const bodies = SHIPPED_PROFILES.map((name) => readProfile(name));
    for (const body of bodies) {
      expect(body?.description).toMatch(/\S/);
      // A profile that is the default with one field changed is not a profile.
      expect(Object.keys(body ?? {}).length).toBeGreaterThan(4);
    }
    // The two model-class profiles pull the same knobs in opposite directions.
    expect(readProfile("frontier")?.effort).toBe("high");
    expect(readProfile("economy")?.effort).toBe("low");
    expect(readProfile("frontier")?.scope?.maxFiles).toBeGreaterThan(
      readProfile("economy")?.scope?.maxFiles ?? 0,
    );
    expect(new Set(bodies.map((body) => body?.description)).size).toBe(SHIPPED_PROFILES.length);
  });

  it("keeps every shipped profile inside the current profile schema", () => {
    expect(SHIPPED_PROFILES.length).toBeGreaterThanOrEqual(2);
    expect(SHIPPED_PROFILES.length).toBeLessThanOrEqual(5);
    for (const name of SHIPPED_PROFILES) {
      expect(profileDiagnostics({ name, ...bundledProfileBody(name) }, "profile")).toEqual([]);
    }
  });

  it("never overwrites an existing profile or state on a later session", async () => {
    const h = createHarness();
    // A user-edited profile + a non-default active profile must survive re-seed.
    writeProfile({ name: "personal", theme: "custom", permissions: "readonly" });
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await h.emit("session_start", {});
    await flushDeferred();

    const personal = join(h.home, "profiles", "personal.json");
    const kept = JSON.parse(readFileSync(personal, "utf8")) as Record<string, unknown>;
    delete kept["$schema"]; // editor annotation, not profile content
    expect(kept).toEqual({ theme: "custom", permissions: "readonly" });
  });

  it("refuses to seed the default over a present-but-unreadable state.json", async () => {
    const h = createHarness();
    // A torn/corrupt state.json must NOT be silently replaced with the default
    // profile — that was the silent work→default switch.
    mkdirSync(h.home, { recursive: true });
    writeFileSync(join(h.home, "state.json"), "{ not json");
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await flushDeferred();

    expect(readFileSync(join(h.home, "state.json"), "utf8")).toBe("{ not json");
    expect(h.notifications.some((n) => n.message.includes("state.json unreadable"))).toBe(true);
  });
});

describe("profile schema", () => {
  it("round-trips the new skills/subagentPreset/effort fields", async () => {
    createHarness();
    writeProfile({
      name: "full",
      skills: { disabled: ["deep-research"] },
      subagentPreset: "work",
      effort: "high",
      extensions: { enabled: ["sypi-web"] },
    });
    const read = readProfile("full");
    expect(read?.skills).toEqual({ disabled: ["deep-research"] });
    expect(read?.subagentPreset).toBe("work");
    expect(read?.effort).toBe("high");
    expect(read?.extensions).toEqual({ enabled: ["sypi-web"] });
  });

  it("rejects a profile whose known field has the wrong shape", async () => {
    createHarness();
    writeFileSync(profilePath("broken"), JSON.stringify({ theme: 42 }));
    expect(readProfile("broken")).toBeUndefined();
  });

  it("keeps unknown extra keys forward-compatible", async () => {
    createHarness();
    writeFileSync(profilePath("future"), JSON.stringify({ theme: "maple", future: { x: true } }));
    expect(readProfile("future")?.theme).toBe("maple");
  });
});

describe("extension gate", () => {
  it("uses declared optional names without scanning a checkout", () => {
    expect(knownExtensions()).toEqual([]);
    expect(knownExtensions(["sypi-web", "sypi-profile", "sypi-web"])).toEqual([
      "sypi-profile",
      "sypi-web",
    ]);
  });

  it("a switch reloads so the host re-reads the gate", async () => {
    const h = await setup();
    updateProfile("work", (p) => ({ ...p, extensions: { disabled: ["sypi-rtk"] } }));

    expect(await runProfile(h, "work")).toBe(1);
    expect(readProfile("work")?.extensions?.disabled).toEqual(["sypi-rtk"]);
  });

  it("a switch never touches the old ctx after reload tears the session down", async () => {
    const h = await setup();
    const command = h.commands.get("profile");
    if (command === undefined) throw new Error("profile command not registered");

    let stale = false;
    let reloads = 0;
    const base = h.ctx as unknown as Record<string, unknown>;
    const raw = {
      ...base,
      reload: async (): Promise<void> => {
        reloads += 1;
        stale = true; // reload replaces the session — the old ctx dies here
      },
    };
    // Mirror Pi's guard: once stale, ANY property access on the old ctx throws.
    const ctx = new Proxy(raw, {
      get: (t, prop, receiver): unknown => {
        if (stale) {
          throw new Error("This extension ctx is stale after session replacement or reload.");
        }
        return Reflect.get(t, prop, receiver);
      },
    }) as unknown as ExtensionContext;

    await expect(Promise.resolve(command.handler("work", ctx))).resolves.toBeUndefined();
    expect(reloads).toBe(1);
    expect(activeProfile()).toBe("work");
  });
});

describe("/profile editor", () => {
  it("builds editor rows with per-domain summaries", () => {
    const rows = buildEditorRows(
      {
        name: "work",
        model: "anthropic/claude-x",
        effort: "high",
        mcp: { linear: { command: "npx" }, jira: { command: "npx", enabled: false } },
        extensions: { disabled: ["sypi-web"] },
      },
      { extensions: ["sypi-profile", "sypi-web", "sypi-mcp"], skills: ["demo"] },
    );
    const byKey = new Map(rows.map((row) => [row.value, row]));
    expect(byKey.get("use")?.description).toContain('"work"');
    expect(byKey.get("extensions")?.description).toBe("1 on / 1 off");
    expect(byKey.get("skills")?.description).toBe("1 on / 0 off");
    expect(byKey.get("mcp")?.description).toBe("1 on / 1 off");
    expect(byKey.get("subagentPreset")?.description).toBe("stored preset · code default");
    expect(byKey.get("model")?.description).toBe("anthropic/claude-x · profile override");
    expect(byKey.get("effort")?.description).toBe("high · profile override");
    expect(byKey.get("permissions")?.description).toBe("personal · code default");
    expect(byKey.has("theme")).toBe(false);
  });

  it("shows the input-clean row as filler-on by default and filler-off when set false", () => {
    const known = { extensions: ["sypi-profile"], skills: [] };
    // No inclean field → default on.
    const on = buildEditorRows({ name: "p" }, known).find((row) => row.value === "inclean");
    expect(on?.description).toBe("filler on · code default");
    // Explicit false → off.
    const off = buildEditorRows({ name: "p", inclean: { filler: false } }, known).find(
      (row) => row.value === "inclean",
    );
    expect(off?.description).toBe("filler off · profile override");
  });

  it("defers skill discovery until opened and reuses the result", () => {
    let scans = 0;
    const inventory = createProfileEditorInventory("/repo", true, () => {
      scans += 1;
      return ["one", "two"];
    });

    expect(scans).toBe(0);
    expect(inventory.skills()).toEqual(["one", "two"]);
    expect(inventory.skills()).toEqual(["one", "two"]);
    expect(scans).toBe(1);
  });

  it("labels effective values with their provenance", () => {
    expect(profileValueDescription({ value: false, source: "project" })).toBe(
      "false · trusted project",
    );
    expect(profileValueDescription({ value: 0, source: "profile" })).toBe("0 · profile override");
    expect(profileValueDescription({ value: undefined, source: "default" })).toBe(
      "inherited · code default",
    );
  });

  it("toggleMcpServer flips the enabled flag without losing config", () => {
    const mcp = { linear: { command: "npx", args: ["-y", "x"] } };
    const off = toggleMcpServer(mcp, "linear");
    expect(off["linear"]).toEqual({ command: "npx", args: ["-y", "x"], enabled: false });
    expect(mcpServerOn(off, "linear")).toBe(false);
    const on = toggleMcpServer(off, "linear");
    expect(on["linear"]).toEqual({ command: "npx", args: ["-y", "x"] });
    expect(mcpServerOn(on, "linear")).toBe(true);
  });

  it("selecting a profile opens the editor; toggling an extension persists to the JSON", async () => {
    const h = await setup();
    updateProfile("work", (profile) => ({ ...profile, extensions: { enabled: ["sypi-web"] } }));

    // picker → "work"; editor → "extensions"; toggle "sypi-web"; Esc; Esc.
    await runProfile(h, "", ["work", "extensions", "sypi-web", undefined, undefined]);

    expect(readProfile("work")?.extensions).toEqual({ enabled: [] });
    // Editing a NON-active profile must not switch.
    expect(activeProfile()).toBe("personal");
  });

  it("effort sub-picker and model input persist; '(unset)' clears", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "effort", "high", undefined]);
    expect(readProfile("work")?.effort).toBe("high");

    // The model field prompt now mounts centered through `ctx.ui.custom` (a
    // `runForm`), so the entered value is queued as another overlay.
    await runProfile(h, "", ["work", "model", "openrouter/deepseek-v4", undefined]);
    expect(readProfile("work")?.model).toBe("openrouter/deepseek-v4");

    // The empty sentinel value clears the field.
    await runProfile(h, "", ["work", "effort", "", undefined]);
    expect(readProfile("work")?.effort).toBeUndefined();
  });

  it("esc on the centered model field prompt aborts cleanly, leaving the field untouched", async () => {
    const h = await setup();
    await runProfile(h, "", ["work", "model", "openrouter/deepseek-v4", undefined]);
    expect(readProfile("work")?.model).toBe("openrouter/deepseek-v4");

    // Reopening and escaping the centered prompt (undefined) commits nothing.
    const reloads = await runProfile(h, "", ["work", "model", undefined, undefined]);
    expect(readProfile("work")?.model).toBe("openrouter/deepseek-v4");
    expect(reloads).toBe(0);
  });

  it("input-clean sub-picker persists inclean.filler on/off", async () => {
    const h = await setup();

    // picker → "work"; editor → "inclean"; sub-picker → "off"; Esc.
    await runProfile(h, "", ["work", "inclean", "off", undefined]);
    expect(readProfile("work")?.inclean).toEqual({ filler: false });

    // Re-enable via the same row → writes filler:true.
    await runProfile(h, "", ["work", "inclean", "on", undefined]);
    expect(readProfile("work")?.inclean).toEqual({ filler: true });
  });

  it("editing the ACTIVE profile re-applies (reload) on close; 'use' switches", async () => {
    const h = await setup();

    const reloads = await runProfile(h, "", ["personal", "effort", "low", undefined]);
    expect(readProfile("personal")?.effort).toBe("low");
    expect(reloads).toBe(1); // dirty edit to the active profile → apply

    const switchReloads = await runProfile(h, "", ["work", "use"]);
    expect(activeProfile()).toBe("work");
    expect(switchReloads).toBe(1);
  });
});

/** Backup siblings of a target created by a reset (`<name>.bak-<stamp>`). */
function backups(dir: string, prefix: string): string[] {
  return readdirSync(dir).filter((entry) => entry.startsWith(`${prefix}.bak-`));
}

describe("reset to defaults", () => {
  it("offers a reset row in the editor", () => {
    const rows = buildEditorRows({ name: "work" }, { extensions: ["sypi-profile"], skills: [] });
    expect(rows.find((row) => row.value === "reset")?.label).toBe("reset to defaults ");
  });

  it("backs up the subagent roster and points at /reload (no reload of its own)", async () => {
    const h = await setup();
    const rosterDir = join(h.home, "subagents", "roster");
    mkdirSync(rosterDir, { recursive: true });
    writeFileSync(join(rosterDir, "atlas.md"), "seed");

    // picker → "work"; editor → "reset"; domain → "roster"; editor Esc.
    const reloads = await runProfile(h, "", ["work", "reset", "roster", undefined]);

    expect(existsSync(rosterDir)).toBe(false);
    const parent = join(h.home, "subagents");
    const [backup] = backups(parent, "roster");
    if (backup === undefined) throw new Error("no roster backup directory was created");
    expect(readFileSync(join(parent, backup, "atlas.md"), "utf8")).toBe("seed");
    // Another extension's seeder can't run from here — /reload re-seeds, no reload now.
    expect(reloads).toBe(0);
    expect(h.notifications.some((n) => n.message.includes("/reload to re-seed"))).toBe(true);
  });

  it("backs up the permission rulesets dir", async () => {
    const h = await setup();
    const rulesetsDir = join(h.home, "permissions");
    mkdirSync(rulesetsDir, { recursive: true });
    writeFileSync(join(rulesetsDir, "work.jsonl"), "rule");

    await runProfile(h, "", ["work", "reset", "rulesets", undefined]);

    expect(existsSync(rulesetsDir)).toBe(false);
    expect(backups(h.home, "permissions")).toHaveLength(1);
  });

  it("resets this profile and re-seeds the bundled default immediately", async () => {
    const h = await setup();
    // setup() gives "work" a theme + model; reset must back those up and restore
    // the bundled seed.
    expect(readProfile("work")?.theme).toBe("maple");

    await runProfile(h, "", ["work", "reset", "profile", undefined]);

    const profilesDir = join(h.home, "profiles");
    expect(backups(profilesDir, "work.json")).toHaveLength(1);
    expect(readProfile("work")).toEqual({ name: "work", ...bundledProfileBody("work") });
  });

  it("a cancelled confirm leaves the target untouched", async () => {
    const h = await setup();
    h.queueConfirm(false);
    const before = readProfile("work");

    await runProfile(h, "", ["work", "reset", "profile", undefined]);

    expect(readProfile("work")).toEqual(before);
    expect(readdirSync(join(h.home, "profiles")).filter((e) => e.includes(".bak-"))).toHaveLength(
      0,
    );
  });

  it("'everything above' backs up roster, rulesets, and the profile; reloads for the active one", async () => {
    const h = await setup();
    const rosterDir = join(h.home, "subagents", "roster");
    const rulesetsDir = join(h.home, "permissions");
    mkdirSync(rosterDir, { recursive: true });
    mkdirSync(rulesetsDir, { recursive: true });
    writeFileSync(join(rosterDir, "atlas.md"), "seed");
    writeFileSync(join(rulesetsDir, "personal.jsonl"), "rule");

    // "personal" is the active profile → resetting it re-seeds + reloads on close.
    const reloads = await runProfile(h, "", ["personal", "reset", "everything", undefined]);

    expect(existsSync(rosterDir)).toBe(false);
    expect(existsSync(rulesetsDir)).toBe(false);
    expect(readProfile("personal")).toEqual({
      name: "personal",
      ...bundledProfileBody("personal"),
    });
    expect(reloads).toBe(1);
  });

  it("reports nothing to reset when a domain has no on-disk state", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "reset", "roster", undefined]);

    expect(h.notifications.some((n) => n.message.includes("nothing to reset"))).toBe(true);
  });
});

describe("profile editor board layout", () => {
  it("groups editor rows into logical sections in display/nav order", () => {
    const rows = buildEditorRows(
      { name: "work" },
      { extensions: ["sypi-profile"], skills: ["demo"] },
    );
    const { ordered, sections } = groupEditorRows(rows);

    expect(sections.map((s) => s.title)).toEqual([
      "modules",
      "model & agents",
      "environment",
      "profile",
    ]);
    // Flattened nav order follows the sections top-to-bottom.
    expect(ordered.map((r) => r.value)).toEqual([
      "extensions",
      "skills",
      "mcp",
      "commands",
      "model",
      "effort",
      "subagentPreset",
      "permissions",
      "inclean",
      "settings",
      "use",
      "duplicate",
      "delete",
      "reset",
    ]);
    // Every source row survives the regrouping (nothing dropped).
    expect(ordered).toHaveLength(rows.length);
  });

  it("puts an unrecognized row into a trailing 'other' section", () => {
    const rows: SelectItem[] = [
      { value: "use", label: "use" },
      { value: "mystery", label: "mystery", description: "?" },
    ];
    const { ordered, sections } = groupEditorRows(rows);
    expect(sections.at(-1)).toEqual({
      title: "other",
      rows: [{ value: "mystery", label: "mystery", description: "?" }],
    });
    expect(ordered.map((r) => r.value)).toContain("mystery");
  });
});

describe("legacy preset retirement", () => {
  it("seeds only the shipped profiles on a fresh install — no lean/full/paranoid", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await flushDeferred();

    expect(listProfiles()).toEqual([...SHIPPED_PROFILES].toSorted());
    for (const name of ["lean", "full", "paranoid"]) {
      expect(existsSync(profilePath(name))).toBe(false);
    }
  });

  it("bundledProfileBody falls back: retired preset > seed > empty", () => {
    expect(bundledProfileBody("full").effort).toBe("high");
    expect(bundledProfileBody("work").permissions).toBe("work");
    expect(bundledProfileBody("nope")).toEqual({});
  });

  it("deletes a pristine legacy preset file (bytes still equal the bundled body)", () => {
    createHarness();
    writeProfile({ name: "lean", ...bundledProfileBody("lean") });

    retireLegacyPresets();

    expect(existsSync(profilePath("lean"))).toBe(false);
  });

  it("leaves a user-edited legacy preset file untouched and selectable", () => {
    createHarness();
    writeProfile({ name: "paranoid", ...bundledProfileBody("paranoid"), effort: "low" });

    retireLegacyPresets();

    expect(existsSync(profilePath("paranoid"))).toBe(true);
    expect(readProfile("paranoid")?.effort).toBe("low");
    expect(listProfiles()).toContain("paranoid");
  });

  it("is idempotent — a second pass no-ops once a pristine copy is already gone", () => {
    createHarness();
    writeProfile({ name: "full", ...bundledProfileBody("full") });

    retireLegacyPresets();
    retireLegacyPresets();

    expect(existsSync(profilePath("full"))).toBe(false);
  });

  it("never touches personal or work", async () => {
    const h = await setup();

    retireLegacyPresets();

    expect(readProfile("personal")).toBeDefined();
    expect(readProfile("work")).toBeDefined();
    expect(h.notifications.some((n) => n.message.includes("personal"))).toBe(false);
  });

  it("runs the migration again every session_start (still catches a pristine copy left by an old build)", async () => {
    const h = createHarness();
    writeProfile({ name: "lean", ...bundledProfileBody("lean") });
    await h.load(profileExtension);

    await h.emit("session_start", {});
    await flushDeferred();

    expect(existsSync(profilePath("lean"))).toBe(false);
  });
});

describe("profile names", () => {
  it("refuses an empty, oversized, path-escaping or already-taken name", () => {
    expect(profileNameProblem("staging", ["work"])).toBeUndefined();
    expect(profileNameProblem("  ", [])).toBe("give it a name");
    expect(profileNameProblem("x".repeat(49), [])).toContain("too long");
    expect(profileNameProblem("../escape", [])).toContain("letters, digits");
    expect(profileNameProblem("a/b", [])).toContain("letters, digits");
    expect(profileNameProblem("a..b", [])).toBe("no two dots in a row");
    expect(profileNameProblem("work", ["work"])).toContain("already exists");
  });
});

describe("create and duplicate", () => {
  it("creates a profile from the picker's new-profile row and opens its editor", async () => {
    const h = await setup();

    // picker → new; name prompt → "staging"; editor Esc.
    await runProfile(h, "", [NEW_PROFILE_ROW, "staging", undefined]);

    expect(listProfiles()).toEqual(["personal", "staging", "work"]);
    // A fresh profile is an empty body — every field falls back to its default.
    expect(readProfile("staging")).toEqual({ name: "staging" });
    expect(h.notifications.some((n) => n.message === 'profile: created "staging"')).toBe(true);
    // Creating is not switching.
    expect(activeProfile()).toBe("personal");
  });

  it("duplicate copies the source body under the new name and edits the copy", async () => {
    const h = await setup();

    // picker → work; editor → duplicate; name → "work-copy"; editor Esc.
    await runProfile(h, "", ["work", "duplicate", "work-copy", undefined]);

    expect(readProfile("work-copy")).toEqual({
      name: "work-copy",
      theme: "maple",
      model: "anthropic/claude-x",
    });
    // The original is untouched.
    expect(readProfile("work")?.theme).toBe("maple");
    expect(
      h.notifications.some((n) => n.message.includes('duplicated "work" to "work-copy"')),
    ).toBe(true);
  });

  it("duplicating onto an existing name writes nothing and leaves the target alone", async () => {
    const h = await setup();
    const before = readProfile("personal");

    // picker → work; editor → duplicate; name → "personal" (taken); editor Esc.
    await runProfile(h, "", ["work", "duplicate", "personal", undefined]);

    expect(readProfile("personal")).toEqual(before);
    expect(listProfiles()).toEqual(["personal", "work"]);
  });
});

describe("delete", () => {
  it("deletes a non-active profile, backing the file up, without reloading", async () => {
    const h = await setup();

    // picker → work; editor → delete; confirm defaults true.
    const reloads = await runProfile(h, "", ["work", "delete"]);

    expect(listProfiles()).toEqual(["personal"]);
    expect(backups(join(h.home, "profiles"), "work.json")).toHaveLength(1);
    expect(reloads).toBe(0);
    expect(activeProfile()).toBe("personal");
  });

  it("deleting the ACTIVE profile hands the session to the next one and reloads", async () => {
    const h = await setup();
    expect(activeProfile()).toBe("personal");

    const reloads = await runProfile(h, "", ["personal", "delete"]);

    expect(listProfiles()).toEqual(["work"]);
    expect(activeProfile()).toBe("work");
    expect(reloads).toBe(1);
    expect(h.notifications.some((n) => n.message === "profile: work")).toBe(true);
  });

  it("refuses to delete the LAST profile and keeps the file", async () => {
    const h = createHarness();
    writeProfile({ name: "solo" });
    await h.load(profileExtension);

    // picker → solo; editor → delete (refused); editor Esc.
    await runProfile(h, "", ["solo", "delete", undefined]);

    expect(listProfiles()).toEqual(["solo"]);
    expect(h.notifications.some((n) => n.message.includes("cannot delete the last profile"))).toBe(
      true,
    );
  });

  it("a cancelled confirm deletes nothing", async () => {
    const h = await setup();
    h.queueConfirm(false);

    await runProfile(h, "", ["work", "delete", undefined]);

    expect(listProfiles()).toEqual(["personal", "work"]);
    expect(backups(join(h.home, "profiles"), "work.json")).toHaveLength(0);
  });
});

describe("field catalog", () => {
  it("flattens the registry to block.leaf with a kind and the field's own docs", () => {
    const byPath = new Map(profileFieldCatalog().map((field) => [field.path, field]));

    expect(byPath.get("compaction.autoCompact")?.kind).toBe("boolean");
    expect(byPath.get("compaction.threshold")?.kind).toBe("number");
    expect(byPath.get("permissions")?.kind).toBe("string");
    expect(byPath.get("approval.autoApprove")?.kind).toBe("stringList");
    // A record has no single editable value — the JSON owns it.
    expect(byPath.get("codeIntel.servers")?.kind).toBe("opaque");
    expect(byPath.get("compaction.autoCompact")?.description).toContain("auto-compact");
    expect(byPath.get("compaction.autoCompact")?.block).toBe("compaction");
    expect(byPath.get("compaction.autoCompact")?.leaf).toBe("autoCompact");
    // Each standing style rule is its own editable switch, not file-only.
    expect(byPath.get("style.terseOutput")?.kind).toBe("boolean");
    expect(byPath.get("style.minimalSolution")?.kind).toBe("boolean");
  });

  it("reads and writes a field by path, dropping a block that empties out", () => {
    const base = { name: "p" };
    const set = setProfileField(base, "compaction.autoCompact", true);
    expect(getProfileField(set, "compaction.autoCompact")).toBe(true);
    expect(set.compaction).toEqual({ autoCompact: true });

    const cleared = setProfileField(set, "compaction.autoCompact", undefined);
    expect(cleared.compaction).toBeUndefined();
    expect("compaction" in cleared).toBe(false);

    const top = setProfileField(base, "permissions", "work");
    expect(top.permissions).toBe("work");
    expect(getProfileField(top, "permissions")).toBe("work");
    expect(setProfileField(top, "permissions", undefined).permissions).toBeUndefined();
  });

  it("renders a value for every kind, and the default when unset", () => {
    expect(fieldValueLabel(undefined)).toBe("(default)");
    expect(fieldValueLabel(true)).toBe("true");
    expect(fieldValueLabel(7)).toBe("7");
    expect(fieldValueLabel(["a", "b"])).toBe("a, b");
    expect(fieldValueLabel([])).toBe("(empty)");
    expect(fieldValueLabel({ a: 1 })).toBe("(set — edit in the JSON)");
  });

  it("marks a json-only field on its row rather than pretending it is editable", () => {
    const fields = profileFieldCatalog().filter((field) => field.block === "codeIntel");
    const rows = fieldRows({ name: "p" }, fields);
    expect(rows[0]).toEqual({
      value: "codeIntel.servers",
      label: "servers",
      description: "inherited · code default",
    });
  });
});

describe("all-settings board", () => {
  it("sets a boolean field through the block drill-down", async () => {
    const h = await setup();

    // work → settings → compaction → autoCompact → on, then Esc out of three boards.
    await runProfile(h, "", [
      "work",
      "settings",
      "compaction",
      "compaction.autoCompact",
      "true",
      undefined,
      undefined,
      undefined,
    ]);

    expect(readProfile("work")?.compaction).toEqual({ autoCompact: true });
  });

  it("sets a number field and clears it again with an empty value", async () => {
    const h = await setup();

    await runProfile(h, "", [
      "work",
      "settings",
      "bashTimeout",
      "bashTimeout.defaultMs",
      "120000",
      undefined,
      undefined,
      undefined,
    ]);
    expect(readProfile("work")?.bashTimeout).toEqual({ defaultMs: 120000 });

    await runProfile(h, "", [
      "work",
      "settings",
      "bashTimeout",
      "bashTimeout.defaultMs",
      "",
      undefined,
      undefined,
      undefined,
    ]);
    expect(readProfile("work")?.bashTimeout).toBeUndefined();
  });

  it("summarizes override provenance without calling inherited values unset", () => {
    expect(settingsSummary({ name: "p" })).toBe("inherits code defaults");
    expect(settingsSummary({ name: "p", permissions: "work", effort: "high" })).toBe(
      "2 profile overrides",
    );
  });
});

describe("command hide, rename and alias", () => {
  it("disables a command and can enable it again", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "commands", "profile", "disable", undefined, undefined]);
    expect(readProfile("work")?.commands?.disabled).toEqual(["profile"]);

    await runProfile(h, "", ["work", "commands", "profile", "enable", undefined, undefined]);
    expect(readProfile("work")?.commands).toBeUndefined();
  });

  it("hides a command and keeps it listed so it can be shown again", async () => {
    const h = await setup();

    // work → commands → /profile → hide, then Esc out of two boards.
    await runProfile(h, "", ["work", "commands", "profile", "hide", undefined, undefined]);

    expect(readProfile("work")?.commands?.hidden).toEqual(["profile"]);
    // The host stops reporting a hidden command; the editor must still offer it.
    expect(editableCommandNames(readProfile("work") ?? { name: "work" }, [])).toEqual(["profile"]);

    await runProfile(h, "", ["work", "commands", "profile", "show", undefined, undefined]);
    // The block empties back out rather than lingering as `{}`.
    expect(readProfile("work")?.commands).toBeUndefined();
  });

  it("renames and aliases a command through the board", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "commands", "profile", "rename", "pf", undefined, undefined]);
    expect(readProfile("work")?.commands?.rename).toEqual({ profile: "pf" });

    await runProfile(h, "", ["work", "commands", "profile", "alias", "prof", undefined, undefined]);
    expect(readProfile("work")?.commands?.alias).toEqual({ prof: "profile" });

    await runProfile(h, "", ["work", "commands", "profile", "clear-aliases", undefined, undefined]);
    expect(readProfile("work")?.commands?.alias).toEqual({});
  });

  it("summarizes what a profile does to the command surface", () => {
    expect(commandsSummary({ name: "p" })).toBe("every command as registered");
    expect(
      commandsSummary({
        name: "p",
        commands: { hidden: ["a", "b"], disabled: ["x"], rename: { c: "d" }, alias: { e: "c" } },
      }),
    ).toBe("2 hidden · 1 disabled · 1 renamed · 1 aliased");
    expect(commandState({ name: "p", commands: { hidden: ["a"] } }, "a")).toBe("hidden");
    expect(commandState({ name: "p", commands: { disabled: ["a"] } }, "a")).toBe("disabled");
    expect(commandState({ name: "p", commands: { rename: { a: "z" } } }, "a")).toBe(
      "renamed to /z",
    );
    expect(commandState({ name: "p", commands: { alias: { z: "a" } } }, "a")).toBe("also /z");
    expect(commandState({ name: "p" }, "a")).toBe("on");
  });
});

/** Shorthand for the command shape `applyCommandRules` operates on. */
function named(name: string, invocationName = name): { name: string; invocationName: string } {
  return { name, invocationName };
}

describe("applyCommandRules", () => {
  const empty = {
    hidden: new Set<string>(),
    disabled: new Set<string>(),
    rename: new Map(),
    alias: new Map(),
  };

  it("drops a hidden command from every surface", () => {
    const out = applyCommandRules([named("a"), named("b")], { ...empty, hidden: new Set(["a"]) });
    expect(out.map((c) => c.invocationName)).toEqual(["b"]);
  });

  it("renames a command, keeping its registered name for later rules", () => {
    const out = applyCommandRules([named("a"), named("b")], {
      ...empty,
      rename: new Map([["a", "z"]]),
    });
    expect(out.map((c) => c.invocationName)).toEqual(["z", "b"]);
    expect(out[0]?.name).toBe("a");
  });

  it("ignores a rename onto a name another command already answers to", () => {
    const out = applyCommandRules([named("a"), named("b")], {
      ...empty,
      rename: new Map([["a", "b"]]),
    });
    expect(out.map((c) => c.invocationName)).toEqual(["a", "b"]);
  });

  it("adds an alias resolving to its target", () => {
    const out = applyCommandRules([named("a")], { ...empty, alias: new Map([["q", "a"]]) });
    expect(out.map((c) => c.invocationName)).toEqual(["a", "q"]);
    expect(out[1]?.name).toBe("a");
  });

  it("refuses an alias that shadows a real command, and one with no target", () => {
    const out = applyCommandRules([named("a"), named("b")], {
      ...empty,
      alias: new Map([
        ["b", "a"],
        ["q", "ghost"],
      ]),
    });
    expect(out.map((c) => c.invocationName)).toEqual(["a", "b"]);
  });

  it("resolves one alias for two equivalent commands to the first, without ambiguity", () => {
    // Two extensions registering "search" resolve to search:1 / search:2.
    const out = applyCommandRules([named("search", "search:1"), named("search", "search:2")], {
      ...empty,
      alias: new Map([["find", "search"]]),
    });
    const aliased = out.filter((c) => c.invocationName === "find");
    expect(aliased).toHaveLength(1);
    expect(aliased[0]?.invocationName).toBe("find");
    expect(out.map((c) => c.invocationName)).toEqual(["search:1", "search:2", "find"]);
  });

  it("resolves an alias against a post-rename name too", () => {
    const out = applyCommandRules([named("a")], {
      ...empty,
      rename: new Map([["a", "z"]]),
      alias: new Map([["q", "z"]]),
    });
    expect(out.map((c) => c.invocationName)).toEqual(["z", "q"]);
  });
});

describe("narrow terminals", () => {
  /** The editor board's own body width inside a 20-column centered frame. */
  const NARROW_CONTENT = 14;

  it("renders the editor board at 20 columns without throwing or overflowing", () => {
    const rows = buildEditorRows(
      { name: "work", model: "anthropic/claude-x" },
      { extensions: ["sypi-profile", "sypi-web"], skills: ["demo"] },
    );
    const board = createProfileEditorBoard(rows, FAKE_THEME, identityFg, () => {});

    const body = board.render(NARROW_CONTENT);
    expect(body.length).toBeGreaterThan(0);

    // The frame the board mounts inside truncates every row to the card width,
    // so no line can wrap and break the border at 20 columns.
    const framed = card({
      title: span("accent", "profile: work"),
      body: body.map((line) => `  ${line}`),
      fg: identityFg,
      hint: "↑↓ move · click/enter edit · q/esc close",
    })(20);
    for (const line of framed) expect(visibleWidth(line)).toBe(20);
  });
});

describe("mouse parity", () => {
  it("maps a click on the editor grid to the row painted there, and misses on chrome", () => {
    const rows = buildEditorRows({ name: "work" }, { extensions: ["sypi-profile"], skills: [] });
    let chosen: string | undefined;
    const board = createProfileEditorBoard(rows, FAKE_THEME, identityFg, (value) => {
      chosen = value;
    });
    // hitTest reads the map the last render built.
    board.render(60);
    const target = board.mouseTarget;
    if (target === undefined) throw new Error("editor board exposes no mouse target");

    // Line 0 is the "modules" section title — chrome, not a row.
    expect(target.hitTest(0)).toBeUndefined();
    const { ordered } = groupEditorRows(rows);
    expect(target.hitTest(1)).toBe(0);
    expect(ordered[0]?.value).toBe("extensions");

    target.activate(0);
    expect(chosen).toBe("extensions");
  });
});
