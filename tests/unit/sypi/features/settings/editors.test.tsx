import { describe, expect, it, vi } from "vitest";
import { defaultCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { buildKeymap } from "../../../../../apps/sypi/src/actions/keymap.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { contrast } from "../../../../../apps/sypi/src/theme/color.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { ALT, ALT_SHIFT, CTRL_S, SEED, PROBE_ONLY, mountEditors } from "./editors-harness.tsx";
import { catalogFor } from "../../../../../apps/sypi/src/features/settings/panels/keymap-model.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const themes = buildCatalog(builtinThemes()).themes;
const CTRL = (key: string): string => `{Control>}${key}{/Control}`;
const DOWN = (times: number): string => "{ArrowDown}".repeat(times);
type Mounted = Awaited<ReturnType<typeof mountEditors>>;

/** The hover preview is drawn once the theme cursor has rested. */
const rested = (m: Mounted, check: () => void): Promise<void> =>
  eventually(async () => {
    await m.settle();
    check();
  });

/** The colours the probe segment reports the shell draws its text in. */
function colours(frame: string): { ink: string; subtle: string } {
  const match = /ink=(#\w+) subtle=(#\w+)/u.exec(frame);
  return { ink: match?.[1] ?? "", subtle: match?.[2] ?? "" };
}

/** Rows the key editor lists above `id`, to move the cursor onto it. */
const keymapRow = (m: Mounted, id: string): number =>
  catalogFor(m.actions.list(), {})
    .actions.toSorted((a, b) => a.title.localeCompare(b.title))
    .findIndex((action) => action.id === id);

describe("status line editor", () => {
  it("moving a segment to the other group and saving redraws the status line", async () => {
    const m = await mountEditors({}, 64);
    const bar = () =>
      m
        .frame()
        .split("\n")
        .findLast((line) => line.includes("Default"))
        ?.split("│")
        .at(-1) ?? "";
    expect(bar().indexOf("Default")).toBeLessThan(bar().indexOf("project"));
    await m.open();
    await m.keys(ALT("s"));
    expect(m.frame()).toContain("Left (4)");
    expect(m.frame()).toContain("probe");
    await m.keys(DOWN(1));
    await m.keys("{Shift>}{ArrowRight}{/Shift}");
    expect(m.frame()).toContain("Left (3)");
    await m.keys(CTRL_S);
    expect(m.saved()).toContain('left = "runtime,workspace,model"');
    expect(m.saved()).toContain("profile");
    await m.keys("{Escape}{Escape}");
    expect(bar().indexOf("Default")).toBeGreaterThan(bar().indexOf("project"));
  });

  it("previews the staged layout before anything is saved", async () => {
    const m = await mountEditors({}, 48);
    await m.open();
    await m.keys(ALT("s"));
    await m.keys(DOWN(1));
    await m.keys("{Shift>}{ArrowRight}{/Shift}");
    expect(m.saved()).toBe(SEED);
    const preview = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("/work/project") && line.includes("Default"));
    // the preview line follows the staged layout, the live bar still the saved one; the phone
    // preview has no room for the workspace at 45 columns, so it is not among these lines
    // (the sidebar's project row shows the workspace but not the profile)
    expect(preview.map((line) => line.indexOf("Default") > line.indexOf("/work/proj"))).toEqual([
      true,
      false,
    ]);
  });

  it("a preset stages its layout and style, and saving writes them", async () => {
    const m = await mountEditors({}, 48);
    await m.open();
    await m.keys(ALT("s"));
    await m.view.user.press(m.view.getByRole("button", { name: "Chips" }));
    await m.settle();
    expect(m.frame()).toContain("Centre (0)");
    expect(m.saved()).toBe(SEED);
    await m.view.user.press(m.view.getByRole("button", { name: /^Save \(\d+\)$/u }));
    await m.settle();
    expect(m.saved()).toContain("chips = true");
    expect(m.saved()).toContain('left = "runtime,workspace"');
    expect(m.config.get().statusline.chips).toBe(true);
  });

  it.each([70, 90, 120])(
    "fits the preview to the room the page gives it, not the window, at %i columns",
    async (columns) => {
      const m = await mountEditors({}, 36, columns);
      await m.open();
      await m.keys(ALT("s"));
      const lines = m.frame().split("\n");
      const heading = lines.findIndex((line) => line.includes("Preview"));
      expect(heading).toBeGreaterThan(-1);
      const preview = lines[heading + 1] ?? "";
      // a segment is whole or dropped, never cut: the bar ends in a lone ` …` marker when some
      // listed segment did not fit, and that marker is the only ellipsis
      expect(preview.replace(/ …\s*$/u, "")).not.toContain("…");
      expect(preview.trimEnd().length).toBeLessThanOrEqual(columns);
    },
  );

  it("hiding a plugin segment saves it hidden even though plugins default to shown", async () => {
    const m = await mountEditors({}, 64);
    await m.open();
    await m.keys(ALT("s"));
    // left 4, then right: 13 listed + the changes segment + probe -> probe is row 18
    await m.keys(DOWN(18));
    await m.keys("{Shift>}{ArrowRight}{/Shift}");
    await m.keys(CTRL_S);
    expect(m.settings.get(SETTINGS.get("statusline.unlisted") as never)).toBe("hidden");
    await m.keys("{Escape}{Escape}");
    expect(m.frame()).not.toContain("subtle=");
  });

  it("raising a segment's priority writes the priority setting", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("s"));
    await m.keys(DOWN(3));
    await m.keys("{Alt>}{ArrowUp}{/Alt}");
    await m.keys(CTRL_S);
    expect(m.saved()).toMatch(/priority = "[a-z,]*model[a-z,]*"/u);
    expect(m.config.get().statusline.priority.indexOf("model")).toBeLessThan(
      m.config.get().statusline.priority.indexOf("notifications"),
    );
  });

  it("takes its labels from settings", async () => {
    const m = await mountEditors();
    m.settings.set(SETTINGS.get("editors.titleStatusline") as never, "Bar layout");
    await m.open();
    await m.keys(ALT("s"));
    expect(m.frame()).toContain("Bar layout");
  });
});

describe("key binding editor", () => {
  it("names the action that holds a chord and stages nothing until the user swaps", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT_SHIFT("k"));
    await m.keys(DOWN(keymapRow(m, "theme.next")));
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Press the new keys");
    await m.keys(CTRL("n"));
    expect(m.frame()).toContain("Ctrl+N already runs New session");
    await m.keys("{Escape}");
    await m.keys(CTRL_S);
    expect(m.saved()).not.toContain("keymap");
    expect(m.config.get().actions.keymap).toEqual({});

    await m.keys("{Enter}");
    await m.keys(CTRL("n"));
    await m.keys(CTRL("w"));
    await m.keys(CTRL_S);
    const bound = m.config.get().actions;
    expect(bound.keymap["theme.next"]?.keys).toEqual(["ctrl+n"]);
    expect(bound.keymap["session.new"]?.keys).toEqual(["alt+shift+n", "ctrl+t"]);
  });

  it("a free chord rebinds the action and the new chord runs it", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT_SHIFT("k"));
    await m.keys(DOWN(keymapRow(m, "theme.next")));
    await m.keys("{Enter}");
    await m.keys(CTRL("y"));
    expect(m.frame()).toContain("changed");
    await m.keys(CTRL_S);
    const config = m.config.get();
    const entry = buildKeymap(config).inspection.legend.find(
      (item) => item.commandId === "theme.next",
    );
    expect(entry?.routes.map((route) => route.signature)).toEqual(["control+y"]);
    const holder = defaultCatalog(config).byKey("ctrl+y");
    expect(holder?.id).toBe("theme.next");
    const before = m.app.get().themeId;
    await m.actions.run(holder?.id ?? "");
    expect(m.app.get().themeId).not.toBe(before);
    expect(defaultCatalog(config).byKey("ctrl+t")).toBeUndefined();
  });

  it("resets an action to its default keys", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT_SHIFT("k"));
    await m.keys(DOWN(keymapRow(m, "theme.next")));
    await m.keys("{Enter}");
    await m.keys(CTRL("y"));
    expect(m.frame()).toContain("Ctrl+Y");
    await m.keys(CTRL("r"));
    expect(m.frame()).not.toContain("Ctrl+Y");
    expect(m.frame()).toContain("Ctrl+T");
    await m.keys(CTRL_S);
    expect(m.saved()).not.toContain("keymap");
  });
});

const count = (scheme: "dark" | "light") =>
  themes.filter((theme) => theme.scheme === scheme).length;
const DARK = `Dark (${count("dark")})`;
const LIGHT = `Light (${count("light")})`;

describe("themes and appearance editor", () => {
  it("restyles the shell while the cursor is on a theme and keeps the composer draft", async () => {
    const m = await mountEditors({ global: PROBE_ONLY }, 36, 260);
    await m.keys("hello draft");
    expect(m.frame()).toContain("hello draft");
    const original = colours(m.frame());
    expect(original.ink).not.toBe("");
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(1));
    await rested(m, () => expect(colours(m.frame())).not.toEqual(original));
    expect(m.app.get().themeId).not.toBe(themes[0]?.id);
    await m.keys("{Escape}");
    expect(colours(m.frame())).toEqual(original);
    await m.keys("{Escape}");
    expect(m.frame()).toContain("hello draft");
  });

  it("moves the theme cursor at once and redraws the app only in the theme it rests on", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    const drawn: string[] = [];
    const stop = m.app.subscribe(() => drawn.push(m.app.get().themeId));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await m.keys(DOWN(5));
    // None of the themes the cursor passed over was drawn; the one it rests on is, once.
    expect(drawn).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    await m.settle();
    vi.useRealTimers();
    stop();
    const listed = [
      ...themes.filter((t) => t.scheme === "dark"),
      ...themes.filter((t) => t.scheme === "light"),
    ];
    const at = listed.findIndex((t) => t.id === themes[0]?.id);
    expect([...new Set(drawn)]).toEqual([listed[at + 5]?.id]);
    await m.keys("{Escape}");
    expect(m.app.get().themeId).toBe(themes[0]?.id);
  });

  it("lets Tab, Shift+Tab and Up from the first theme leave the editor", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    expect(m.frame()).toContain("Ctrl+S save");
    await m.keys("{Tab}");
    expect(m.frame()).not.toContain(DARK);
    await m.keys(ALT("t"));
    await m.keys("{Shift>}{Tab}{/Shift}");
    expect(m.frame()).not.toContain(DARK);
    await m.keys(ALT("t"));
    await m.keys("{ArrowDown}{ArrowUp}");
    expect(m.frame()).toContain(DARK);
    // Up from the first row leaves rather than wrapping to the last theme.
    await m.keys("{ArrowUp}".repeat(themes.length));
    expect(m.frame()).not.toContain(DARK);
    expect(m.frame()).toContain("Behaviour");
  });

  it("groups the themes as Dark and Light and previews one from the Light group", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    expect(m.frame()).toContain(DARK);
    expect(m.frame()).not.toContain(LIGHT);
    await m.keys(DOWN(count("dark") + 1));
    expect(m.frame()).toContain(LIGHT);
    await rested(m, () =>
      expect(themes.find((theme) => theme.id === m.app.get().themeId)?.scheme).toBe("light"),
    );
    await m.keys("{Escape}");
    expect(m.app.get().themeId).toBe(themes[0]?.id);
  });

  it("narrows the list as you type, previews the first match and keeps it on Enter", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    await m.keys("nord");
    expect(m.frame()).toContain("Nord");
    expect(m.frame()).not.toContain("Dracula");
    expect(m.frame()).not.toContain("Density");
    expect(m.app.get().themeId).toBe("nord");
    await m.keys("{Enter}");
    await m.keys(CTRL_S);
    expect(m.saved()).toContain('id = "nord"');
    await m.keys("zzzz");
    expect(m.frame()).toContain("No theme matches");
  });

  it("opens the theme under the cursor in the studio with its key", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    await m.keys("dracula");
    await m.keys(ALT_SHIFT("i"));
    expect(m.frame()).toContain("Theme studio");
    expect(m.frame()).toContain("#21222c");
  });

  it("keeps the chosen theme through Save", async () => {
    const m = await mountEditors();
    await m.keys("kept text");
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(1));
    await m.keys("{Enter}");
    const chosen = m.app.get().themeId;
    await m.keys(CTRL_S);
    expect(m.saved()).toContain(`id = "${chosen}"`);
    await m.keys("{Escape}{Escape}");
    expect(m.app.get().themeId).toBe(chosen);
    expect(m.frame()).toContain("kept text");
  });

  it("puts the theme back when the page closes without saving", async () => {
    const m = await mountEditors();
    const first = m.app.get().themeId;
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(2));
    await m.keys("{Enter}");
    expect(m.app.get().themeId).not.toBe(first);
    await m.keys("{Escape}{Escape}{Escape}");
    expect(m.app.get().themeId).toBe(first);
  });

  it("draws no non-ASCII glyph in ASCII mode", async () => {
    const m = await mountEditors();
    await m.open();
    expect(m.frame()).toMatch(/\P{ASCII}/u);
    await m.keys(ALT("t"));
    await m.keys(DOWN(themes.length + 1));
    await m.keys("{Enter}");
    expect(m.config.get().appearance.ascii).toBe(true);
    expect(m.frame()).not.toMatch(/\P{ASCII}/u);
    expect(m.frame()).toContain("on");
    await m.keys(CTRL_S);
    expect(m.saved()).toContain("ascii = true");
  });

  it("raises the contrast of text in high contrast mode", async () => {
    const m = await mountEditors({ global: PROBE_ONLY }, 36, 260);
    const canvas = themes[0]?.colors.canvas ?? "";
    const before = colours(m.frame());
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(themes.length + 2));
    await m.keys("{Enter}");
    const after = colours(m.frame());
    expect(after.subtle).not.toBe(before.subtle);
    expect(contrast(after.subtle, canvas)).toBeGreaterThanOrEqual(7);
    expect(contrast(after.subtle, canvas)).toBeGreaterThan(contrast(before.subtle, canvas));
    expect(after.ink).toBe("#ffffff");
  });

  it("switches density live and saves it", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(themes.length));
    // This row has no menu: each Enter takes the next value.
    await m.keys("{Enter}");
    expect(m.frame()).toMatch(/Density +comfortable/u);
    await m.keys("{Enter}");
    expect(m.config.get().density).toBe("compact");
    expect(m.saved()).toBe(SEED);
    await m.keys(CTRL_S);
    expect(m.saved()).toContain('density = "compact"');
  });

  it("drops the previewed options on Revert", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    await m.keys(DOWN(themes.length + 1));
    await m.keys("{Enter}");
    expect(m.config.get().appearance.ascii).toBe(true);
    // Ctrl+U deletes the search field's line, so the Revert button drops the preview.
    await m.view.user.press(m.view.getByRole("button", { name: "Revert" }));
    expect(m.config.get().appearance.ascii).toBe(false);
  });
});
