import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { defaultCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { buildKeymap } from "../../../../apps/sypi/src/actions/keymap.ts";

const preset = (name: string, actions: Record<string, unknown> = {}) =>
  testConfig({
    keys: { preset: name },
    ...(Object.keys(actions).length > 0 ? { actions: { keymap: actions } } : {}),
  });

/** Every chord the compiled global keymap routes, by command. */
function routes(config: ReturnType<typeof testConfig>): Map<string, string[]> {
  return new Map(
    buildKeymap(config).inspection.legend.map((item) => [
      item.commandId,
      item.routes.map((route) => route.signature),
    ]),
  );
}

describe("key presets in the action catalog", () => {
  it("the default preset binds the scroll chords, each its own and none a clash", () => {
    const catalog = defaultCatalog(preset("default"));
    const chord = (id: string) => catalog.actions.find((a) => a.id === id)?.keys;
    expect(chord("transcript.lineDown")).toEqual(["alt+shift+down"]);
    expect(chord("transcript.lineUp")).toEqual(["alt+shift+up"]);
    expect(chord("transcript.halfPageDown")).toEqual(["alt+shift+pagedown"]);
    expect(chord("transcript.halfPageUp")).toEqual(["alt+shift+pageup"]);
    expect(chord("transcript.top")).toEqual(["ctrl+home"]);
    expect(catalog.byKey("ctrl+end")?.id).toBe("transcript.jumpTail");
    expect(catalog.byKey("ctrl+n")?.id).toBe("session.new");
    expect(catalog.diagnostics).toEqual([]);
  });

  it("a scroll chord emptied in settings leaves its action keyless", () => {
    const config = testConfig({ keys: { scrollLineDown: "" } });
    const catalog = defaultCatalog(config);
    expect(catalog.actions.find((a) => a.id === "transcript.lineDown")?.keys).toEqual([]);
    expect(catalog.actions.find((a) => a.id === "transcript.lineUp")?.keys).toEqual([
      "alt+shift+up",
    ]);
  });

  it("vim binds its normal-mode keys in a scope the global keymap leaves out", () => {
    const config = preset("vim");
    const catalog = defaultCatalog(config);
    const bound = (id: string) => catalog.actions.find((a) => a.id === id);
    expect(bound("vim.down")?.keys).toEqual(["j"]);
    expect(bound("vim.bottom")?.keys).toEqual(["shift+g"]);
    expect(bound("vim.halfUp")?.keys).toEqual(["ctrl+u"]);
    expect(bound("vim.find")?.keys).toEqual(["/"]);
    expect(bound("vim.palette")?.keys).toEqual([":"]);
    expect(bound("vim.down")?.keySource).toBe("preset");
    const global = [...routes(config).keys()];
    expect(global.filter((id) => id.startsWith("vim."))).toEqual([]);
    expect(routes(config).get("run.stop")).toEqual(["escape"]);
  });

  it("emacs binds its chords globally and moves what they displaced", () => {
    const config = preset("emacs");
    const catalog = defaultCatalog(config);
    expect(catalog.byKey("ctrl+n")?.id).toBe("transcript.lineDown");
    // Ctrl+P belongs to the terminal (Rex), so scrolling up keeps its default chord.
    expect(catalog.byKey("ctrl+p")).toBeUndefined();
    expect(catalog.byKey("alt+shift+up")?.id).toBe("transcript.lineUp");
    expect(catalog.byKey("ctrl+v")?.id).toBe("transcript.pageDown");
    expect(catalog.byKey("alt+v")?.id).toBe("transcript.pageUp");
    expect(catalog.byKey("ctrl+s")?.id).toBe("find.open");
    expect(catalog.byKey("ctrl+alt+n")?.id).toBe("session.new");
    expect(catalog.byKey("ctrl+k")?.id).toBe("palette.open");
    expect(catalog.diagnostics).toEqual([]);
    expect(routes(config).get("transcript.lineDown")).toEqual(["control+n"]);
  });

  it("a user binding beats the preset and the preset's action names what it lost", () => {
    const config = preset("emacs", { "session.new": { keys: ["ctrl+n"] } });
    const catalog = defaultCatalog(config);
    expect(catalog.byKey("ctrl+n")?.id).toBe("session.new");
    const lost = catalog.actions.find((a) => a.id === "transcript.lineDown");
    expect(lost?.keys).toEqual([]);
    expect(lost?.lostKeys).toEqual(["ctrl+n"]);
    expect(lost?.keySource).toBe("preset");
    expect(catalog.actions.find((a) => a.id === "session.new")?.keySource).toBe("user");
  });

  it("an unbinding by the user removes a preset key", () => {
    const config = preset("emacs", { "transcript.lineDown": { keys: [] } });
    expect(defaultCatalog(config).byKey("ctrl+n")).toBeUndefined();
  });
});
