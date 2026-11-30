import { describe, expect, it } from "vitest";
import { createAppStore } from "../state/app-state.ts";
import { buildCatalog } from "../theme/registry.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";
import { defaultConfig } from "../config/schema.ts";
import { defaultCatalog, registerDefaultActions } from "./defaults.ts";
import { createActionRegistry } from "./registry.ts";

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
    expect(ids).toHaveLength(50);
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
