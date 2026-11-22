import { describe, expect, it } from "vitest";
import { createAppStore } from "../state/app-state.ts";
import { buildCatalog } from "../theme/registry.ts";
import { BUILTIN_THEMES } from "../theme/themes/builtin.ts";
import { registerDefaultActions } from "./defaults.ts";
import { createActionRegistry } from "./registry.ts";

function setup() {
  const store = createAppStore({ themeId: "synthryn", runtime: undefined });
  const registry = createActionRegistry();
  let exited = 0;
  registerDefaultActions(registry, {
    store,
    catalog: buildCatalog(BUILTIN_THEMES),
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
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
      await registry.run("theme.next");
      seen.push(store.get().themeId);
    }
    expect(seen).toEqual([
      "paper",
      "midnight",
      "mono",
      "forest",
      "ember",
      "slate",
      "synthryn",
      "paper",
    ]);
  });

  it("app.quit exits", async () => {
    const { registry, exited } = setup();
    await registry.run("app.quit");
    expect(exited()).toBe(1);
  });
});
