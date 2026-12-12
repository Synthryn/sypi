import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import {
  defaultCatalog,
  registerDefaultActions,
} from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";

function setup() {
  const store = createAppStore({ themeId: "synthryn", runtime: undefined });
  const registry = createActionRegistry();
  let exited = 0;
  registerDefaultActions(registry, {
    store,
    catalog: buildCatalog(builtinThemes()),
    exit: () => void (exited += 1),
  });
  return { store, registry, exited: () => exited };
}

describe("theme actions", () => {
  it("theme.set switches the live theme and refuses an unknown one", async () => {
    const { store, registry } = setup();
    await registry.run("theme.set", "ember");
    expect(store.get().themeId).toBe("ember");
    expect(() => registry.run("theme.set", "nope")).toThrow(/unknown theme/u);
    expect(store.get().themeId).toBe("ember");
  });

  it("theme.next walks the catalog in order and wraps around", async () => {
    const { store, registry } = setup();
    const ids = buildCatalog(builtinThemes()).themes.map((theme) => theme.id);
    const seen: string[] = [];
    for (let i = 0; i < ids.length + 1; i++) {
      await registry.run("theme.next");
      seen.push(store.get().themeId);
    }
    // Every builtin theme reaches the walk once, however many the catalog ships.
    expect(new Set(ids).size).toBe(builtinThemes().length);
    expect(seen).toEqual([...ids.slice(1), ids[0], ids[1]]);
  });

  it("app.quit exits", async () => {
    const { registry, exited } = setup();
    await registry.run("app.quit");
    expect(exited()).toBe(1);
  });
});

describe("default keys while the composer has focus", () => {
  // The focused text field takes these before a session-wide key sees them (Ctrl+Y redoes, ...).
  const EDITING = ["a", "b", "d", "e", "f", "h", "k", "u", "w", "y", "z"];

  it("leaves every approval and session key to the session, none a text-editing chord", () => {
    const taken = defaultCatalog(defaultConfig("/tmp/home"))
      .actions.filter((action) => action.keyScope === "session")
      .flatMap((action) => action.keys.map((key) => ({ id: action.id, key })))
      .filter(({ key }) => EDITING.some((letter) => key === `ctrl+${letter}`));
    expect(taken).toEqual([]);
  });
});

describe("a declared slash command", () => {
  it("is a declared name, so it never reads as a prompt", () => {
    const catalog = defaultCatalog(defaultConfig("/tmp/home"));
    expect(catalog.bySlash("extensions")?.id).toBe("extensions.open");
  });

  it("refuses until a feature provides its handler", async () => {
    const registry = createActionRegistry(
      () => ({ activeSessionId: "s1" }),
      (id) => (id === "context.open" ? "Token map" : undefined),
    );
    registerDefaultActions(registry, {
      store: createAppStore({ themeId: "synthryn", runtime: undefined }),
      catalog: buildCatalog(builtinThemes()),
      exit: () => undefined,
    });
    expect(await registry.run("help.open")).toEqual({
      ok: false,
      reason: "Help is not available yet",
    });
    expect(await registry.run("context.open")).toEqual({
      ok: false,
      reason: "Token map is not available yet",
    });
    const opened: (string | undefined)[] = [];
    registry.provide({
      id: "extensions.open",
      run: (argument) => void opened.push(argument),
    });
    expect(await registry.run("extensions.open", "arg")).toEqual({ ok: true });
    expect(opened).toEqual(["arg"]);
  });
});

describe("the model preset action", () => {
  it("has a palette entry but no slash name, while /model keeps its own", () => {
    const catalog = defaultCatalog(testConfig());
    expect(catalog.actions.find((a) => a.id === "model.preset")?.slash ?? []).toEqual([]);
    expect(catalog.actions.find((a) => a.id === "model.pick")?.slash).toContain("model");
  });
});

describe("the editing keys", () => {
  it("alt+e edits the draft, alt+shift+e edits the last message", () => {
    const catalog = defaultCatalog(testConfig());
    expect(catalog.byKey("alt+e")?.id).toBe("composer.editDraft");
    expect(catalog.byKey("alt+shift+e")?.id).toBe("message.edit.last");
    expect(catalog.byKey("ctrl+l")?.id).toBe("app.redraw");
    expect(catalog.byKey("alt+shift+p")?.id).toBe("plan.toggle");
  });

  it("thinking and tool activity have no key until one is set", () => {
    const bare = defaultCatalog(testConfig());
    expect(bare.actions.find((a) => a.id === "thinking.toggle")?.keys).toEqual([]);
    expect(bare.actions.find((a) => a.id === "tools.activity.cycle")?.keys).toEqual([]);
    const set = defaultCatalog(
      testConfig({ keys: { thinkingToggle: "alt+shift+k", toolActivity: "alt+shift+y" } }),
    );
    expect(set.byKey("alt+shift+k")?.id).toBe("thinking.toggle");
    expect(set.byKey("alt+shift+y")?.id).toBe("tools.activity.cycle");
    expect(set.diagnostics).toEqual([]);
  });
});
