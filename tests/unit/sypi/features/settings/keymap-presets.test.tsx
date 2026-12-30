import { describe, expect, it } from "vitest";
import { buildKeymap } from "../../../../../apps/sypi/src/actions/keymap.ts";
import { ALT_SHIFT, CTRL_S, mountEditors, SEED } from "./editors-harness.tsx";
import { catalogFor } from "../../../../../apps/sypi/src/features/settings/panels/keymap-model.ts";

const CTRL = (key: string): string => `{Control>}${key}{/Control}`;
const EMACS = `${SEED}\n[keys]\npreset = "emacs"\n`;

/** Rows the key editor lists above `id`: it sorts by title. */
const rowOf = (m: Awaited<ReturnType<typeof mountEditors>>, id: string): number =>
  catalogFor(m.actions.list(), {})
    .actions.toSorted((a, b) => a.title.localeCompare(b.title))
    .findIndex((action) => action.id === id);

const lineWith = (frame: string, text: string): string =>
  frame.split("\n").find((line) => line.includes(text)) ?? "";

async function openKeys(m: Awaited<ReturnType<typeof mountEditors>>, id: string): Promise<void> {
  await m.open();
  await m.keys(ALT_SHIFT("k"));
  await m.keys("{ArrowDown}".repeat(rowOf(m, id)));
}

describe("key binding editor with a key preset", () => {
  it("marks keys that come from the preset, and shows the user's own as changed", async () => {
    const m = await mountEditors({ global: EMACS });
    await openKeys(m, "transcript.lineDown");
    const row = lineWith(m.frame(), "transcript.lineDown");
    expect(row).toContain("preset");
    expect(row).toContain("Ctrl+N");
    await m.keys("{Enter}");
    await m.keys(CTRL("y"));
    const changed = lineWith(m.frame(), "transcript.lineDown");
    expect(changed).toContain("changed");
    expect(changed).not.toContain("preset");
    expect(changed).toContain("Ctrl+Y");
  });

  it("names the preset's action when a chord is taken and stages nothing", async () => {
    const m = await mountEditors({ global: EMACS });
    await openKeys(m, "theme.next");
    await m.keys("{Enter}");
    await m.keys(CTRL("n"));
    expect(m.frame()).toContain("Ctrl+N already runs Scroll down");
    await m.keys("{Escape}");
    await m.keys(CTRL_S);
    expect(m.config.get().actions.keymap["theme.next"]).toBeUndefined();
  });

  it("resetting an action returns to the preset's keys, not the shipped ones", async () => {
    const m = await mountEditors({ global: EMACS });
    await openKeys(m, "session.new");
    expect(lineWith(m.frame(), "session.new")).toContain("Ctrl+Alt+N");
    await m.keys("{Enter}");
    await m.keys(CTRL("y"));
    expect(lineWith(m.frame(), "session.new")).toContain("Ctrl+Y");
    await m.keys(CTRL("r"));
    const row = lineWith(m.frame(), "session.new");
    expect(row).toContain("Ctrl+Alt+N");
    expect(row).toContain("preset");
    await m.keys(CTRL_S);
    expect(m.saved()).not.toContain("session.new");
  });

  it("shows a conflict on the preset's action when the user's own binding takes its chord", async () => {
    const mine = `${EMACS}\n[actions.keymap."session.new"]\nkeys = ["ctrl+n"]\n`;
    const m = await mountEditors({ global: mine });
    await openKeys(m, "transcript.lineDown");
    const row = lineWith(m.frame(), "transcript.lineDown");
    expect(row).toContain("conflict: Ctrl+N");
    expect(row).not.toContain("Ctrl+N  Ctrl+N");
    expect(
      buildKeymap(m.config.get())
        .inspection.legend.find((i) => i.commandId === "session.new")
        ?.routes.map((r) => r.signature),
    ).toEqual(["control+n"]);
  });
});
