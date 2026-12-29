import { describe, expect, it } from "vitest";
import { COMMAND_ALIASES } from "../../../../apps/sypi/src/actions/aliases.ts";
import { buildCatalog, normalizeChord } from "../../../../apps/sypi/src/actions/catalog.ts";
import { parseOverrides } from "../../../../apps/sypi/src/actions/overrides.ts";
import {
  defaultCatalog,
  defaultMeta,
  PARITY_EXCEPTIONS,
  shippedCatalog,
} from "../../../../apps/sypi/src/actions/defaults.ts";
import {
  createActionRegistry,
  type ActionMeta,
} from "../../../../apps/sypi/src/actions/registry.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { mountShell } from "../shell/testing.tsx";

const config = defaultConfig("/tmp/home");
const meta = (id: string, extra: Partial<ActionMeta> = {}): ActionMeta => ({
  id,
  title: id,
  ...extra,
});

/**
 * Every action reachable by key must be reachable by pointer (a palette entry), and every pointer
 * entry must be reachable from the keyboard (a key or a slash name), unless `exceptions` carries a
 * written reason for that action id. One line per violation; empty means the registry is at parity.
 */
function checkParity(
  specs: readonly Pick<ActionMeta, "id" | "keys" | "slash" | "palette">[],
  exceptions: Readonly<Record<string, string>> = {},
): string[] {
  const problems: string[] = [];
  const ids = new Set(specs.map((spec) => spec.id));
  for (const spec of specs) {
    if (exceptions[spec.id] !== undefined) continue;
    const keyed = (spec.keys?.length ?? 0) > 0;
    const typed = (spec.slash?.length ?? 0) > 0;
    const pointer = spec.palette ?? true;
    if (keyed && !pointer)
      problems.push(`${spec.id} has keys but no pointer route (palette entry)`);
    if (pointer && !keyed && !typed) {
      problems.push(`${spec.id} has a palette entry but no key or slash name`);
    }
  }
  for (const [id, reason] of Object.entries(exceptions)) {
    if (!ids.has(id)) problems.push(`parity exception for unknown action ${id}`);
    else if (reason.trim().length === 0) problems.push(`parity exception for ${id} needs a reason`);
  }
  return problems;
}

describe("slash names", () => {
  it("resolves an alias to the canonical action and completes only canonical names", () => {
    const catalog = defaultCatalog(config);
    expect(catalog.bySlash("/move")?.id).toBe("workspace.cd");
    expect(catalog.bySlash("btw")?.id).toBe("session.side");
    expect(catalog.complete("").map((c) => c.name)).toContain("cd");
    expect(catalog.complete("").map((c) => c.name)).not.toContain("move");
    expect(catalog.complete("mo").map((c) => c.name)).toEqual(["model"]);
  });

  it("ships the core slash set", () => {
    const names = defaultCatalog(config)
      .complete("")
      .map((c) => c.name);
    for (const name of [
      "model",
      "profile",
      "new",
      "resume",
      "settings",
      "cd",
      "side",
      "compact",
      "help",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("renames, aliases and keeps the old name as an alias", () => {
    const { overrides } = parseOverrides({
      commands: { "workspace.cd": { rename: "chdir", aliases: ["go"], title: "Go to folder" } },
    });
    const catalog = defaultCatalog(config, overrides);
    expect(catalog.actions.find((a) => a.id === "workspace.cd")?.slash).toEqual([
      "chdir",
      "cd",
      "move",
      "go",
    ]);
    expect(catalog.bySlash("go")?.id).toBe("workspace.cd");
    expect(catalog.complete("ch")).toEqual([
      { name: "chdir", title: "Go to folder", id: "workspace.cd" },
    ]);
    expect(catalog.complete("cd")).toEqual([]);
  });

  it("leaves a hidden action out of completion and palette", () => {
    const { overrides } = parseOverrides({ commands: { "session.compact": { hidden: true } } });
    const catalog = defaultCatalog(config, overrides);
    expect(catalog.complete("").map((c) => c.id)).not.toContain("session.compact");
    expect(catalog.palette().map((a) => a.id)).not.toContain("session.compact");
    expect(catalog.complete("").map((c) => c.id)).toContain("session.new");
  });

  it("orders completion by priority", () => {
    const { overrides } = parseOverrides({ commands: { "help.open": { priority: 5 } } });
    expect(defaultCatalog(config, overrides).complete("")[0]?.id).toBe("help.open");
  });

  it("settles a slash-name clash by priority with one diagnostic", () => {
    const catalog = buildCatalog([meta("a", { slash: ["x"] }), meta("b", { slash: ["x"] })], {
      keymap: {},
      commands: { b: { priority: 2 } },
    });
    expect(catalog.bySlash("x")?.id).toBe("b");
    expect(catalog.diagnostics).toHaveLength(1);
    expect(catalog.diagnostics[0]).toMatch(/slash name x .*b wins/u);
  });
});

describe("familiar aliases", () => {
  it("answers to the names people already type", () => {
    const catalog = defaultCatalog(config);
    const typed: Record<string, string> = {
      exit: "app.quit",
      q: "app.quit",
      clear: "session.clear",
      reset: "session.new",
      plugins: "extensions.open",
      extensions: "extensions.open",
      marketplace: "extensions.open",
      "?": "help.open",
      sessions: "session.switch",
      continue: "session.switch",
      config: "settings.open",
      m: "model.pick",
      summarize: "session.compact",
    };
    expect(Object.entries(typed)).not.toHaveLength(0);
    for (const [name, id] of Object.entries(typed)) expect(catalog.bySlash(name)?.id).toBe(id);
    expect(catalog.complete("").map((c) => c.name)).not.toContain("exit");
  });

  it("opens the core goal under /objective, the name the goal package also offers", () => {
    const catalog = buildCatalog([meta("goal.run", { slash: ["goal"] })]);
    expect(catalog.bySlash("objective")?.id).toBe("goal.run");
  });

  it("never takes a name another action declares", () => {
    const catalog = buildCatalog([meta("a", { slash: ["new"] }), meta("b", { slash: ["clear"] })]);
    expect(catalog.bySlash("clear")?.id).toBe("b");
    expect(catalog.actions.find((a) => a.id === "a")?.slash).toEqual(["new", "reset"]);
    expect(catalog.diagnostics).toEqual([]);
  });

  it("has no name twice and no alias that is another command's own name", () => {
    const all = Object.values(COMMAND_ALIASES).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((name) => name in COMMAND_ALIASES)).toEqual([]);
    expect(defaultCatalog(config).diagnostics).toEqual([]);
  });
});

describe("keys", () => {
  it("normalizes chord spelling", () => {
    expect(normalizeChord("Shift+Ctrl+P")).toBe("ctrl+shift+p");
  });

  it("rebinds from keymap.* and drops the default chord", () => {
    const { overrides } = parseOverrides({ keymap: { "session.new": { keys: ["Ctrl+Alt+N"] } } });
    const catalog = defaultCatalog(config, overrides);
    expect(catalog.byKey("ctrl+alt+n")?.id).toBe("session.new");
    expect(catalog.byKey("ctrl+n")).toBeUndefined();
  });

  it("an empty list unbinds", () => {
    const { overrides } = parseOverrides({ keymap: { "session.new": { keys: [] } } });
    expect(defaultCatalog(config, overrides).byKey("ctrl+n")).toBeUndefined();
  });

  it("a conflict yields a diagnostic and the declared winner, regardless of order", () => {
    const { overrides } = parseOverrides({
      keymap: { "session.new": { keys: ["ctrl+o"], priority: 3 } },
    });
    const catalog = defaultCatalog(config, overrides);
    expect(catalog.byKey("ctrl+o")?.id).toBe("session.new");
    expect(catalog.actions.find((a) => a.id === "session.switch")?.keys).toEqual([]);
    expect(catalog.diagnostics).toHaveLength(1);
    expect(catalog.diagnostics[0]).toContain("session.new wins (priority 3)");
    const reversed = buildCatalog(defaultMeta(config.keys).toReversed(), overrides);
    expect(reversed.byKey("ctrl+o")?.id).toBe("session.new");
  });

  it("without priority a user's binding beats a default, and core beats a plugin", () => {
    const user = buildCatalog([meta("a", { keys: ["f1"] }), meta("b")], {
      keymap: { b: { keys: ["f1"] } },
      commands: {},
    });
    expect(user.byKey("f1")?.id).toBe("b");
    const plugin = buildCatalog([
      meta("p", { keys: ["f2"], owner: "plugin:x" }),
      meta("c", { keys: ["f2"] }),
    ]);
    expect(plugin.byKey("f2")?.id).toBe("c");
  });

  it("records the region a scoped chord belongs to", () => {
    const catalog = defaultCatalog(config);
    expect(catalog.byKey("enter")?.keyScope).toBe("composer");
  });
});

describe("overrides parsing", () => {
  it("reports bad entries and keeps the good ones", () => {
    const { overrides, problems } = parseOverrides({
      keymap: { a: { keys: "ctrl+a" }, b: { keys: ["f1"] } },
      commands: { c: { hidden: "yes", title: "C" } },
    });
    expect(problems).toHaveLength(2);
    expect(overrides.keymap["b"]).toEqual({ keys: ["f1"] });
    expect(overrides.commands["c"]).toEqual({ title: "C" });
  });
});

describe("registry", () => {
  it("removes plugin-owned actions and leaves core alone", () => {
    const registry = createActionRegistry();
    registry.register({ id: "core.a", title: "A", run: () => undefined });
    registry.register({ id: "p.a", title: "P", owner: "plugin:p", run: () => undefined });
    const off = registry.register({
      id: "p.b",
      title: "P2",
      owner: "plugin:p",
      run: () => undefined,
    });
    off();
    expect(registry.unregisterOwner("plugin:p")).toBe(1);
    expect(registry.list().map((a) => a.id)).toEqual(["core.a"]);
    expect(() => registry.register({ id: "core.a", title: "A", run: () => undefined })).toThrow(
      /already/u,
    );
  });

  it("an unavailable action explains why instead of running", () => {
    const registry = createActionRegistry(() => ({ overlayOpen: true }));
    let ran = 0;
    registry.register({
      id: "x",
      title: "X",
      when: (c) => c.overlayOpen !== true,
      whyNot: "close the overlay",
      run: () => void (ran += 1),
    });
    expect(registry.run("x")).toEqual({ ok: false, reason: "close the overlay" });
    expect(ran).toBe(0);
  });
});

describe("parity", () => {
  it("the shipped actions are at parity", () => {
    expect(checkParity(shippedCatalog(config).actions, PARITY_EXCEPTIONS)).toEqual([]);
  });

  it.each([
    ["full", config.responsive.menuLabel, "palette.open"],
    ["zen", config.responsive.menuLabel, "palette.open"],
    ["focus", "Leave focus mode", "focus.toggle"],
  ])("%s mode draws a control for the pointer", async (mode, name, action) => {
    const t = await mountShell([composerFeature], mode === "zen" ? { ui: { mode } } : {});
    const ran: string[] = [];
    const run = t.actions.run.bind(t.actions);
    t.actions.run = (id, ...args) => {
      ran.push(id);
      return run(id, ...args);
    };
    if (mode === "focus") t.app.set((state) => ({ ...state, focus: true }));
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name }));
    expect(ran).toContain(action);
    expect(shippedCatalog(config).actions.map((a) => a.id)).toContain(action);
    await t.stop();
  });
});

it("applies what was bound for the stats package page to the page usage-insights took over", () => {
  const { overrides } = parseOverrides({
    keymap: { "page.stats.stats": { keys: ["alt+i"] } },
    commands: { "page.stats.stats": { rename: "numbers" } },
  });
  expect(overrides.keymap["page.usage-insights.stats"]).toEqual({ keys: ["alt+i"] });
  expect(overrides.commands["page.usage-insights.stats"]).toEqual({ rename: "numbers" });
});
