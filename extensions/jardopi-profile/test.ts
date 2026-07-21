import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { activeProfile, profilePath, readProfile, writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import profileExtension, {
  buildEditorRows,
  buildProfileMenu,
  bundledProfileBody,
  createProfilePicker,
  disabledExtensionsFor,
  explainProfile,
  gatePatterns,
  knownExtensions,
  mcpServerOn,
  mergeGatePatterns,
  presetNames,
  profileSummary,
  renderExplain,
  syncExtensionGate,
  toggleMcpServer,
  updateProfile,
} from "./index.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

/** Repo root — the jardopi package root the extension gates against. */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

async function setup(): Promise<Harness> {
  const h = createHarness();
  writeProfile({ name: "work", theme: "maple", model: "anthropic/claude-x" });
  writeProfile({ name: "personal" });
  await h.load(profileExtension);
  return h;
}

/**
 * Run /profile with a scripted command ctx: `overlays` feeds successive
 * `ctx.ui.custom` results (picker + editor + sub-pickers), `inputs` feeds
 * `ctx.ui.input`, and `reload` is stubbed (counted).
 */
async function runProfile(
  h: Harness,
  args: string,
  overlays: Array<string | undefined> = [],
  inputs: Array<string | undefined> = [],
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
      input: async (): Promise<string | undefined> => inputs.shift(),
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

describe("jardopi-profile", () => {
  it("summarizes theme and provider hints from the profile JSON", () => {
    expect(profileSummary({ name: "work", theme: "maple", model: "anthropic/claude-x" })).toBe(
      "theme:maple · anthropic",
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
      description: "theme:maple · anthropic",
    });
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
    const state = readFileSync(join(h.home, "jardopi", "state.json"), "utf8");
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

  it("warns when no profiles exist", async () => {
    const h = createHarness();
    await h.load(profileExtension);

    await runProfile(h, "");

    expect(h.notifications.at(-1)).toEqual({ message: "no profiles found", level: "warning" });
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

  it("offers argument completions filtered by prefix (keywords + profile names)", async () => {
    const h = await setup();
    const complete = completionsOf(h);

    expect(complete?.("w")?.map((c) => c.value)).toEqual(["work"]);
    // Keywords (explain/preset) lead, then profile names.
    expect(complete?.("")?.map((c) => c.value)).toEqual(["explain", "preset", "personal", "work"]);
    expect(complete?.("e")?.map((c) => c.value)).toEqual(["explain"]);
    expect(complete?.("p")?.map((c) => c.value)).toEqual(["preset", "personal"]);
    expect(complete?.("zzz")).toBeNull();
  });
});

describe("jardopi-profile seeding (session_start)", () => {
  it("seeds personal/work profiles + state.json on first session", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});

    const personal = join(h.home, "jardopi", "profiles", "personal.json");
    const work = join(h.home, "jardopi", "profiles", "work.json");
    expect(existsSync(personal)).toBe(true);
    expect(existsSync(work)).toBe(true);
    const seededPersonal = JSON.parse(readFileSync(personal, "utf8")) as Record<string, unknown>;
    const seededWork = JSON.parse(readFileSync(work, "utf8")) as Record<string, unknown>;
    delete seededPersonal["$schema"]; // editor annotation, not profile content
    delete seededWork["$schema"];
    expect(seededPersonal).toEqual({ permissions: "personal" });
    expect(seededWork).toEqual({ permissions: "work" });
    expect(activeProfile()).toBe("personal");
  });

  it("never overwrites an existing profile or state on a later session", async () => {
    const h = createHarness();
    // A user-edited profile + a non-default active profile must survive re-seed.
    writeProfile({ name: "personal", theme: "custom", permissions: "readonly" });
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await h.emit("session_start", {});

    const personal = join(h.home, "jardopi", "profiles", "personal.json");
    const kept = JSON.parse(readFileSync(personal, "utf8")) as Record<string, unknown>;
    delete kept["$schema"]; // editor annotation, not profile content
    expect(kept).toEqual({ theme: "custom", permissions: "readonly" });
  });

  it("refuses to seed the default over a present-but-unreadable state.json", async () => {
    const h = createHarness();
    // A torn/corrupt state.json must NOT be silently replaced with the default
    // profile — that was the silent work→default switch.
    mkdirSync(join(h.home, "jardopi"), { recursive: true });
    writeFileSync(join(h.home, "jardopi", "state.json"), "{ not json");
    await h.load(profileExtension);
    await h.emit("session_start", {});

    expect(readFileSync(join(h.home, "jardopi", "state.json"), "utf8")).toBe("{ not json");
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
      extensions: { enabled: ["jardopi-web"] },
    });
    const read = readProfile("full");
    expect(read?.skills).toEqual({ disabled: ["deep-research"] });
    expect(read?.subagentPreset).toBe("work");
    expect(read?.effort).toBe("high");
    expect(read?.extensions).toEqual({ enabled: ["jardopi-web"] });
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
  it("enumerates the package's extensions and computes the disabled set", () => {
    const known = knownExtensions();
    expect(known).toContain("jardopi-profile");
    expect(known).toContain("jardopi-web");

    expect(disabledExtensionsFor(undefined, known)).toEqual([]);
    expect(disabledExtensionsFor({ name: "p" }, known)).toEqual([]);
    expect(
      disabledExtensionsFor({ name: "p", extensions: { disabled: ["jardopi-web"] } }, known),
    ).toEqual(["jardopi-web"]);
    // Whitelist mode: everything else is off — but never jardopi-profile itself.
    const whitelisted = disabledExtensionsFor(
      { name: "p", extensions: { enabled: ["jardopi-web"] } },
      known,
    );
    expect(whitelisted).not.toContain("jardopi-web");
    expect(whitelisted).not.toContain("jardopi-profile");
    expect(whitelisted).toContain("jardopi-mcp");
  });

  it("builds Pi force-exclude patterns and merges them preserving foreign entries", () => {
    expect(gatePatterns(["jardopi-web"])).toEqual(["-extensions/jardopi-web/index.ts"]);
    const merged = mergeGatePatterns(
      ["-extensions/jardopi-web/index.ts", "!custom/**"],
      ["jardopi-web", "jardopi-mcp"],
      ["-extensions/jardopi-mcp/index.ts"],
    );
    expect(merged).toEqual(["!custom/**", "-extensions/jardopi-mcp/index.ts"]);
  });

  it("syncExtensionGate writes the active profile's gate into the jardopi package entry", async () => {
    const h = await setup();
    writeFileSync(join(h.home, "settings.json"), JSON.stringify({ packages: [PACKAGE_ROOT] }));
    updateProfile("personal", (p) => ({ ...p, extensions: { disabled: ["jardopi-web"] } }));

    expect(await syncExtensionGate(h.cwd)).toBe(true);
    const settings = JSON.parse(readFileSync(join(h.home, "settings.json"), "utf8")) as {
      packages: Array<string | { source: string; extensions?: string[] }>;
    };
    expect(settings.packages[0]).toEqual({
      source: PACKAGE_ROOT,
      extensions: ["-extensions/jardopi-web/index.ts"],
    });

    // Idempotent: a second sync changes nothing.
    expect(await syncExtensionGate(h.cwd)).toBe(false);

    // Clearing the gate collapses the entry back to its string form.
    updateProfile("personal", (p) => {
      const next = { ...p };
      delete next.extensions;
      return next;
    });
    expect(await syncExtensionGate(h.cwd)).toBe(true);
    const cleared = JSON.parse(readFileSync(join(h.home, "settings.json"), "utf8")) as {
      packages: unknown[];
    };
    expect(cleared.packages[0]).toBe(PACKAGE_ROOT);
  });

  it("no-ops when jardopi is not configured as a Pi package (dev mode)", async () => {
    const h = await setup();
    expect(await syncExtensionGate(h.cwd)).toBe(false);
  });

  it("a switch syncs the new profile's gate before reloading", async () => {
    const h = await setup();
    writeFileSync(join(h.home, "settings.json"), JSON.stringify({ packages: [PACKAGE_ROOT] }));
    updateProfile("work", (p) => ({ ...p, extensions: { disabled: ["jardopi-rtk"] } }));

    const reloads = await runProfile(h, "work");

    expect(reloads).toBe(1);
    const settings = JSON.parse(readFileSync(join(h.home, "settings.json"), "utf8")) as {
      packages: Array<{ extensions?: string[] }>;
    };
    expect(settings.packages[0]?.extensions).toEqual(["-extensions/jardopi-rtk/index.ts"]);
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
        extensions: { disabled: ["jardopi-web"] },
      },
      { extensions: ["jardopi-profile", "jardopi-web", "jardopi-mcp"], skills: ["demo"] },
    );
    const byKey = new Map(rows.map((row) => [row.value, row]));
    expect(byKey.get("use")?.description).toContain('"work"');
    expect(byKey.get("explain")?.description).toContain("plain-language");
    expect(byKey.get("extensions")?.description).toBe("1 on / 1 off");
    expect(byKey.get("skills")?.description).toBe("1 on / 0 off");
    expect(byKey.get("mcp")?.description).toBe("1 on / 1 off");
    expect(byKey.get("subagentPreset")?.description).toBe("(stored preset)");
    expect(byKey.get("model")?.description).toBe("anthropic/claude-x");
    expect(byKey.get("effort")?.description).toBe("high");
    expect(byKey.get("permissions")?.description).toBe("default");
    expect(byKey.get("theme")?.description).toBe("(unset)");
  });

  it("shows the input-clean row as filler-on by default and filler-off when set false", () => {
    const known = { extensions: ["jardopi-profile"], skills: [] };
    // No inclean field → default on.
    const on = buildEditorRows({ name: "p" }, known).find((row) => row.value === "inclean");
    expect(on?.description).toBe("filler on");
    // Explicit false → off.
    const off = buildEditorRows({ name: "p", inclean: { filler: false } }, known).find(
      (row) => row.value === "inclean",
    );
    expect(off?.description).toBe("filler off");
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

    // picker → "work"; editor → "extensions"; toggle "jardopi-web"; Esc; Esc.
    await runProfile(h, "", ["work", "extensions", "jardopi-web", undefined, undefined]);

    expect(readProfile("work")?.extensions).toEqual({ disabled: ["jardopi-web"] });
    // Editing a NON-active profile must not switch.
    expect(activeProfile()).toBe("personal");
  });

  it("effort sub-picker and model input persist; '(unset)' clears", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "effort", "high", undefined]);
    expect(readProfile("work")?.effort).toBe("high");

    await runProfile(h, "", ["work", "model", undefined], ["openrouter/deepseek-v4"]);
    expect(readProfile("work")?.model).toBe("openrouter/deepseek-v4");

    // The empty sentinel value clears the field.
    await runProfile(h, "", ["work", "effort", "", undefined]);
    expect(readProfile("work")?.effort).toBeUndefined();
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
    const rows = buildEditorRows({ name: "work" }, { extensions: ["jardopi-profile"], skills: [] });
    expect(rows.find((row) => row.value === "reset")?.label).toBe("reset to defaults ");
  });

  it("backs up the subagent roster and points at /reload (no reload of its own)", async () => {
    const h = await setup();
    const rosterDir = join(h.home, "jardopi", "subagents", "roster");
    mkdirSync(rosterDir, { recursive: true });
    writeFileSync(join(rosterDir, "atlas.md"), "seed");

    // picker → "work"; editor → "reset"; domain → "roster"; editor Esc.
    const reloads = await runProfile(h, "", ["work", "reset", "roster", undefined]);

    expect(existsSync(rosterDir)).toBe(false);
    const parent = join(h.home, "jardopi", "subagents");
    const [backup] = backups(parent, "roster");
    expect(backup).toBeDefined();
    if (backup !== undefined) {
      expect(readFileSync(join(parent, backup, "atlas.md"), "utf8")).toBe("seed");
    }
    // Another extension's seeder can't run from here — /reload re-seeds, no reload now.
    expect(reloads).toBe(0);
    expect(h.notifications.some((n) => n.message.includes("/reload to re-seed"))).toBe(true);
  });

  it("backs up the permission rulesets dir", async () => {
    const h = await setup();
    const rulesetsDir = join(h.home, "jardopi", "permissions");
    mkdirSync(rulesetsDir, { recursive: true });
    writeFileSync(join(rulesetsDir, "work.jsonl"), "rule");

    await runProfile(h, "", ["work", "reset", "rulesets", undefined]);

    expect(existsSync(rulesetsDir)).toBe(false);
    expect(backups(join(h.home, "jardopi"), "permissions")).toHaveLength(1);
  });

  it("resets this profile and re-seeds the bundled default immediately", async () => {
    const h = await setup();
    // setup() gives "work" a theme + model; reset must back those up and restore
    // the bundled seed (SEED_PROFILES.work = { permissions: "work" }).
    expect(readProfile("work")?.theme).toBe("maple");

    await runProfile(h, "", ["work", "reset", "profile", undefined]);

    const profilesDir = join(h.home, "jardopi", "profiles");
    expect(backups(profilesDir, "work.json")).toHaveLength(1);
    expect(readProfile("work")).toEqual({ name: "work", permissions: "work" });
  });

  it("a cancelled confirm leaves the target untouched", async () => {
    const h = await setup();
    h.queueConfirm(false);
    const before = readProfile("work");

    await runProfile(h, "", ["work", "reset", "profile", undefined]);

    expect(readProfile("work")).toEqual(before);
    expect(
      readdirSync(join(h.home, "jardopi", "profiles")).filter((e) => e.includes(".bak-")),
    ).toHaveLength(0);
  });

  it("'everything above' backs up roster, rulesets, and the profile; reloads for the active one", async () => {
    const h = await setup();
    const rosterDir = join(h.home, "jardopi", "subagents", "roster");
    const rulesetsDir = join(h.home, "jardopi", "permissions");
    mkdirSync(rosterDir, { recursive: true });
    mkdirSync(rulesetsDir, { recursive: true });
    writeFileSync(join(rosterDir, "atlas.md"), "seed");
    writeFileSync(join(rulesetsDir, "personal.jsonl"), "rule");

    // "personal" is the active profile → resetting it re-seeds + reloads on close.
    const reloads = await runProfile(h, "", ["personal", "reset", "everything", undefined]);

    expect(existsSync(rosterDir)).toBe(false);
    expect(existsSync(rulesetsDir)).toBe(false);
    expect(readProfile("personal")).toEqual({ name: "personal", permissions: "personal" });
    expect(reloads).toBe(1);
  });

  it("reports nothing to reset when a domain has no on-disk state", async () => {
    const h = await setup();

    await runProfile(h, "", ["work", "reset", "roster", undefined]);

    expect(h.notifications.some((n) => n.message.includes("nothing to reset"))).toBe(true);
  });
});

describe("presets", () => {
  it("names the three bundled presets", () => {
    expect(presetNames()).toEqual(["full", "lean", "paranoid"]);
  });

  it("seeds the presets as ordinary swappable profiles on session_start", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});

    for (const name of ["lean", "full", "paranoid"]) {
      expect(existsSync(profilePath(name))).toBe(true);
      // The seeded profile file is exactly the bundle body (plus its name).
      expect(readProfile(name)).toEqual({ name, ...bundledProfileBody(name) });
    }
  });

  it("bundledProfileBody falls back: preset > seed > empty", () => {
    expect(bundledProfileBody("full").effort).toBe("high");
    expect(bundledProfileBody("work")).toEqual({ permissions: "work" });
    expect(bundledProfileBody("nope")).toEqual({});
  });

  it("`/profile preset <name>` materializes the bundle and switches to it", async () => {
    const h = await setup();

    const reloads = await runProfile(h, "preset lean");

    expect(readProfile("lean")).toEqual({ name: "lean", ...bundledProfileBody("lean") });
    expect(activeProfile()).toBe("lean");
    // Applying a preset is a switch → one reload.
    expect(reloads).toBe(1);
    expect(h.notifications.some((n) => n.message === 'preset: applied "lean"')).toBe(true);
  });

  it("`/profile preset` (no arg) applies the picked preset", async () => {
    const h = await setup();

    // picker → "full".
    await runProfile(h, "preset", ["full"]);

    expect(readProfile("full")).toEqual({ name: "full", ...bundledProfileBody("full") });
    expect(activeProfile()).toBe("full");
  });

  it("re-applying an edited preset asks to confirm; declining is a no-op", async () => {
    const h = await setup();
    // A user-edited "lean" profile that differs from the bundle.
    writeProfile({ name: "lean", effort: "high" });
    h.queueConfirm(false);

    const reloads = await runProfile(h, "preset lean");

    // Edits survive, no switch, no reload.
    expect(readProfile("lean")).toEqual({ name: "lean", effort: "high" });
    expect(activeProfile()).toBe("personal");
    expect(reloads).toBe(0);
  });

  it("re-applying an edited preset overwrites after an explicit confirm", async () => {
    const h = await setup();
    writeProfile({ name: "lean", effort: "high" });
    h.queueConfirm(true);

    const reloads = await runProfile(h, "preset lean");

    expect(readProfile("lean")).toEqual({ name: "lean", ...bundledProfileBody("lean") });
    expect(activeProfile()).toBe("lean");
    expect(reloads).toBe(1);
  });

  it("errors on an unknown preset name and keeps the active profile", async () => {
    const h = await setup();
    await runProfile(h, "work");

    await runProfile(h, "preset ghost");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("ghost");
    expect(activeProfile()).toBe("work");
  });
});

describe("op:explain", () => {
  it("maps each SET setting to its value and a plain-language effect", () => {
    const lines = explainProfile({
      name: "x",
      effort: "high",
      memory: { autoCapture: true },
      cacheAttribution: false,
    });
    const byLabel = new Map(lines.map((line) => [line.label, line]));

    expect(byLabel.get("effort")?.value).toBe("high");
    expect(byLabel.get("effort")?.does).toContain("thinking depth");
    expect(byLabel.get("memory.autoCapture")?.value).toBe("on");
    expect(byLabel.get("memory.autoCapture")?.does).toContain("memory store");
    expect(byLabel.get("cacheAttribution")?.value).toBe("off");
    // Unset settings are not explained.
    expect(byLabel.has("theme")).toBe(false);
  });

  it("renders active settings plus a defaults note for a preset profile", () => {
    const text = renderExplain("full", { name: "full", ...bundledProfileBody("full") });

    expect(text).toContain('Profile "full"');
    expect(text).toContain("Active settings");
    expect(text).toContain("effort = high");
    expect(text).toContain("memory.autoCapture = on");
    expect(text).toContain("cacheAttribution = on");
    expect(text).toContain("At jardopi defaults:");
    expect(text).toContain("theme");
  });

  it("explains a bare profile as all-defaults without crashing", () => {
    const text = renderExplain("bare", { name: "bare" });
    expect(text).toContain("nothing set");
    expect(text).toContain("At jardopi defaults:");
  });

  it("ignores unknown/off-schema keys defensively", () => {
    // Forward-compatible profiles keep unknown keys; explain only reads known ones.
    writeFileSync(profilePath("future"), JSON.stringify({ theme: "maple", future: { x: true } }));
    const profile = readProfile("future");
    expect(profile).toBeDefined();
    if (profile !== undefined) {
      const text = renderExplain("future", profile);
      expect(text).toContain("theme = maple");
    }
  });

  it("`/profile explain <name>` notifies the named profile's rundown", async () => {
    const h = await setup();

    await runProfile(h, "explain work");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("info");
    expect(last?.message).toContain('Profile "work"');
    expect(last?.message).toContain("theme = maple");
    expect(last?.message).toContain("model = anthropic/claude-x");
  });

  it("`/profile explain` (no arg) explains the active profile", async () => {
    const h = await setup();
    await runProfile(h, "work");

    await runProfile(h, "explain");

    expect(h.notifications.at(-1)?.message).toContain('Profile "work"');
  });

  it("`/profile explain` errors on an unknown profile", async () => {
    const h = await setup();

    await runProfile(h, "explain ghost");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("ghost");
  });

  it("the editor `explain` row notifies the rundown without marking the profile dirty", async () => {
    const h = await setup();

    // picker → "work"; editor → "explain"; editor Esc. "work" is not active → no reload.
    const reloads = await runProfile(h, "", ["work", "explain", undefined]);

    expect(reloads).toBe(0);
    expect(h.notifications.some((n) => n.message.includes('Profile "work"'))).toBe(true);
  });
});
