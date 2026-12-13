import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { CTRL_L, CTRL_R, CTRL_S, mountSettings } from "./harness.tsx";

const BACKSPACES = (n: number): string => "{Backspace}".repeat(n);

describe("settings page", () => {
  it("opens from its action, replaces the main surfaces and closes with Escape", async () => {
    const m = await mountSettings();
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).toContain("COMPOSER");
    await m.open();
    expect(m.frame()).toContain("Settings");
    expect(m.frame()).not.toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("COMPOSER");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).toContain("COMPOSER");
  });

  it("names the theme by its display name and keeps its id in the detail line", async () => {
    const m = await mountSettings({ global: '[theme]\nid = "nord"\n' }, [], {
      columns: 120,
      rows: 40,
    });
    await m.open("theme.id");
    const rows = m.frame().split("\n");
    expect(rows.find((row) => row.includes("\u276f Theme"))).toContain("Nord");
    expect(rows.some((row) => /\btheme\.id = nord\b/u.test(row))).toBe(true);
    expect(rows.some((row) => /\bnord\b/u.test(row) && !row.includes("theme.id ="))).toBe(false);
  });

  it("settings.close leaves the page for other screens, but not over unsaved changes", async () => {
    const m = await mountSettings();
    expect(await m.actions.run("settings.close")).toEqual({ ok: true });
    await m.open("keys.themeNext");
    await m.keys("{Enter}");
    await m.keys("{Alt>}g{/Alt}");
    expect(await m.actions.run("settings.close")).toMatchObject({ ok: false });
    expect(m.frame()).not.toContain("TRANSCRIPT");
    await m.keys("{Escape}");
    expect(await m.actions.run("settings.close")).toEqual({ ok: true });
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("keeps the keyboard in the page after a click on a tab or a row, so Escape still leaves", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40 });
    await m.open();
    await m.view.user.press(m.view.getByText("Hotkeys"));
    await m.settle();
    await m.view.user.press(m.view.getByText("Quit"));
    await m.settle();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("a click on a key's value captures a chord; Escape drops the capture, then leaves", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40 });
    await m.open();
    await m.view.user.press(m.view.getByText("Hotkeys"));
    await m.settle();
    await m.view.user.press(m.view.getByText(/^▐?ctrl\+q▌?$/u));
    await m.settle();
    expect(m.frame()).toContain("Press the new key");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Press the new key");
    expect(m.frame()).not.toContain("TRANSCRIPT");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("Enter on a key binding captures the next chord, shows it unsaved and Save writes it", async () => {
    const m = await mountSettings();
    await m.open("keys.themeNext");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Press the new key");
    await m.keys("{Alt>}g{/Alt}");
    const row =
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("Next theme")) ?? "";
    expect(row).toContain("alt+g");
    expect(row).toContain("unsaved");
    expect(m.frame()).not.toContain("Press the new key");
    await m.keys(CTRL_S);
    expect(m.read("global")).toContain('themeNext = "alt+g"');
  });

  it("Enter on an ordered list opens the editor: Space toggles, Shift+Down reorders, Save writes the order", async () => {
    const m = await mountSettings({}, [], { columns: 140, rows: 30, still: true });
    await m.open("edits.formats");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Turn on/off");
    await m.keys("{Shift>}{ArrowDown}{/Shift}");
    await m.keys("{ArrowUp}{ArrowUp}{ }");
    await m.keys("{Escape}");
    await m.keys(CTRL_S);
    expect(m.read("global")).toMatch(/formats = "[a-z,]+"/u);
    expect(m.read("global")).not.toContain('formats = "whole,patch,replace,hashline"');
  });

  it("Enter on the provider limits opens a table: Right sets a cap and Save writes it", async () => {
    const m = await mountSettings({}, [], { columns: 140, rows: 30, still: true });
    await m.open("providers.maxInFlightByProvider");
    await m.keys("{Enter}");
    // The provider list loads on first open.
    await vi.waitFor(
      async () => {
        await m.settle();
        expect(m.frame()).toMatch(/\bno cap\s*▌?\n/u);
      },
      { timeout: 10_000 },
    );
    await m.keys("{ArrowRight}");
    expect(m.frame()).toMatch(/\s1\s*▌?\n/u);
    await m.keys("{Escape}");
    await m.keys(CTRL_S);
    expect(m.read("global")).toMatch(/maxInFlightByProvider[^\n]*\n?[^\n]*= 1/u);
  });

  it("Escape cancels a key capture without changing the binding", async () => {
    const m = await mountSettings();
    await m.open("keys.themeNext");
    await m.keys("{Enter}{Escape}");
    const row =
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("Next theme")) ?? "";
    expect(row).toContain("ctrl+t");
    expect(m.frame()).toContain("Settings");
  });

  it("compact density tightens the rows of the page itself, staged before it is saved", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 50 });
    await m.open("layout.density");
    const gap = (): number => {
      const lines = m.frame().split("\n");
      return (
        lines.findIndex((l) => l.includes("Density")) -
        lines.findIndex((l) => l.includes("Spacing"))
      );
    };
    const before = gap();
    await m.keys("{ArrowRight}");
    expect(gap()).toBeLessThan(before);
  });

  it("offers the 12-hour clock as Time format, and 24-hour is one choice away", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 50 });
    await m.open("turns.clock");
    const row =
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("Time format")) ?? "";
    expect(row).toContain("12h");
    await m.keys("{ArrowRight}");
    expect(
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("Time format")),
    ).toContain("24h");
  });

  it("focuses the setting the palette names, on its own tab", async () => {
    const m = await mountSettings({ global: "[palette]\nmaxResults = 9\n" });
    await m.open("keys.quit");
    const frame = m.frame();
    expect(frame).toContain("Quit");
    expect(frame).toContain("ctrl+q");
    const selected = frame
      .split("\n")
      .find((line) => line.includes("\u276F") && line.includes("Quit"));
    expect(selected).toBeDefined();
  });

  it("filters across tabs by label, id and description", async () => {
    const m = await mountSettings();
    await m.open();
    await m.keys("heartbeat");
    const frame = m.frame();
    expect(frame).toContain("Tool heartbeat (ms)");
    expect(frame).not.toContain("palette.maxResults");
    await m.keys(BACKSPACES(9));
    await m.keys("nonsense-xyz");
    expect(m.frame()).toContain("No setting matches");
  });

  it("shows where a value comes from and its default", async () => {
    const m = await mountSettings({ project: "[palette]\nmaxResults = 7\n" });
    await m.open("palette.maxResults");
    const frame = m.frame();
    expect(frame).toMatch(/set in project settings\.toml:2/u);
    expect(frame).toContain("default 50");
  });

  it("says a project file's program setting is ignored and keeps the default", async () => {
    const m = await mountSettings({ project: "[diagrams]\nmmdcPath = 'python3'\n" });
    await m.open("diagrams.mmdcPath");
    const frame = m.frame();
    expect(frame).toContain("settings.toml:2 cannot be set in project files; ignored");
    expect(frame).toContain("set in default");
  });

  it("stages a toggle and an integer step, writes them on Save and applies them live", async () => {
    const m = await mountSettings();
    await m.open("palette.sessions");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(m.read("global")).toBe("");
    expect(m.config.get().palette.sessions).toBe(true);
    await m.keys("{ArrowUp}");
    await m.keys("{ArrowRight}");
    await m.keys(CTRL_S);
    expect(m.frame()).toContain("Saved");
    expect(m.frame()).not.toContain("unsaved");
    expect(m.read("global")).toMatch(/\[palette\]/u);
    expect(m.read("global")).toMatch(/sessions = false/u);
    expect(m.config.get().palette.sessions).toBe(false);
    expect(m.config.get().palette.maxResults).toBe(51);
  });

  it("cycles an enum and edits text, refusing an invalid integer", async () => {
    const m = await mountSettings();
    await m.open("layout.density");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Compact");
    await m.open("palette.maxResults");
    await m.keys("{Enter}");
    await m.keys("x");
    expect(m.frame()).toContain("must be a whole number");
    await m.keys("{Enter}");
    await m.keys(CTRL_S);
    expect(m.frame()).toContain("Fix or cancel the open edit");
    expect(m.read("global")).toBe("");
    await m.keys(`${BACKSPACES(3)}12`);
    expect(m.frame()).not.toContain("must be a whole number");
    await m.keys("{Enter}");
    await m.keys(CTRL_S);
    expect(m.read("global")).toMatch(/maxResults = 12/u);
    expect(m.read("global")).toMatch(/density = "compact"/u);
    expect(m.config.get().palette.maxResults).toBe(12);
    expect(m.config.get().density).toBe("compact");
  });

  it("refuses an out-of-range integer and edits a string", async () => {
    const m = await mountSettings();
    await m.open("palette.maxResults");
    await m.keys("{Enter}");
    await m.keys(`${BACKSPACES(2)}9999`);
    expect(m.frame()).toContain("from 1 to 500");
    await m.keys("{Escape}");
    await m.open("palette.title");
    await m.keys("{Enter}");
    await m.keys("!");
    await m.keys("{Enter}");
    await m.keys(CTRL_S);
    expect(m.config.get().palette.title).toBe("Command palette!");
  });

  it("edits a value in its own row, under its label, and keeps the search field for searching", async () => {
    const m = await mountSettings({}, [], { columns: 100, rows: 30 });
    await m.open("palette.title");
    await m.keys("{Enter}");
    await m.keys("!");
    const lines = m.frame().split("\n");
    const label = lines.findIndex((l) => /❯ Title\s/u.test(l));
    const field = lines.findIndex((l) => l.includes("Command palette!"));
    expect(label).toBeGreaterThan(0);
    expect(field).toBeGreaterThan(label);
    expect(field - label).toBeLessThanOrEqual(2);
    expect(lines.slice(0, label).join("\n")).not.toContain("Command palette");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Command palette!");
    await m.keys("zzz");
    expect(m.frame()).toContain("0 / ");
  });

  it("keeps a row at the bottom of the list in view when its field opens under it", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40, still: true });
    await m.open();
    // Walk down from the top, so the row arrives at the list's bottom edge.
    for (let step = 0; step < 60 && !/❯ Tap target rows\s/u.test(m.frame()); step += 1) {
      await m.keys("{ArrowDown}");
    }
    await m.keys("{Enter}");
    const lines = m.frame().split("\n");
    const field = lines.findIndex((l) => /▐ ❯ 3\s/u.test(l));
    const detail = lines.findIndex((l) => l.includes("ui.minTargetRows  |"));
    expect(field).toBeGreaterThan(0);
    // The field and the description under it sit in the list, above the selected setting's detail line.
    expect(lines[field + 2]).toContain("Rows a tap target keeps");
    expect(field + 2).toBeLessThan(detail);
  });

  it("resets a value to its default and drops staged changes on Revert", async () => {
    const m = await mountSettings({ other: "[palette]\nmaxResults = 7\n" });
    await m.open("palette.maxResults");
    // The value lives in a file the page does not own, so a reset is refused with where to remove it.
    await m.keys(CTRL_R);
    await m.keys(CTRL_S);
    expect(m.frame()).toContain("remove it there");
    await m.view.user.press(m.view.getByRole("button", { name: "Revert" }));
    expect(m.frame()).not.toContain("unsaved");
  });

  it("resets a value the page wrote itself", async () => {
    const m = await mountSettings();
    await m.open("palette.maxResults");
    await m.keys("{ArrowRight}");
    await m.keys(CTRL_S);
    expect(m.config.get().palette.maxResults).toBe(51);
    await m.keys(CTRL_R);
    expect(m.frame()).toContain("unsaved");
    await m.keys(CTRL_S);
    expect(m.config.get().palette.maxResults).toBe(50);
    expect(m.read("global")).not.toMatch(/maxResults/u);
  });

  it("saves to the project file when that layer is chosen", async () => {
    const m = await mountSettings();
    await m.open("palette.sessions");
    await m.keys(CTRL_L);
    await m.keys("{Enter}");
    await m.keys(CTRL_S);
    expect(m.read("project")).toMatch(/sessions = false/u);
    expect(m.read("global")).toBe("");
    expect(m.frame()).toMatch(/set in project settings\.toml/u);
  });

  it("marks settings that need a restart and applies a file edited elsewhere live", async () => {
    const m = await mountSettings({ global: "[palette]\nmaxResults = 9\n" });
    await m.open("theme.directory");
    expect(m.frame()).toContain("restart needed");
    await m.open("palette.title");
    writeFileSync(m.path("global"), '[palette]\ntitle = "Elsewhere"\n');
    await vi.waitFor(() => expect(m.config.get().palette.title).toBe("Elsewhere"));
    await m.settle();
    expect(m.config.get().palette.title).toBe("Elsewhere");
    expect(m.frame()).toContain("Elsewhere");
  });

  it("warns before discarding staged changes", async () => {
    const m = await mountSettings();
    await m.open("palette.sessions");
    await m.keys("{Enter}{Escape}");
    expect(m.frame()).toContain("press the close key again");
    expect(m.frame()).not.toContain("TRANSCRIPT");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("takes its labels and hints from settings, live", async () => {
    const m = await mountSettings();
    await m.open();
    expect(m.frame()).toContain("Search settings");
    m.settings.set(SETTINGS.get("settingsUi.title") as never, "Preferences");
    m.settings.set(SETTINGS.get("settingsUi.hints") as never, "");
    m.settings.set(SETTINGS.get("settingsUi.descriptions") as never, false);
    await m.settle();
    expect(m.frame()).toContain("Preferences");
    expect(m.frame()).not.toContain("Left/Right adjust");
    expect(m.frame()).not.toContain("Heading of the command palette");
  });

  it("names a model role's default as its words, not as the empty binding's JSON", async () => {
    const m = await mountSettings();
    await m.open("modelRoles.fast");
    const frame = m.frame();
    expect(frame).toContain("modelRoles.fast");
    expect(frame).not.toContain('"credential"');
  });

  it("names the whole path of a value read from a parent folder and lists those files", async () => {
    const m = await mountSettings({ parent: "[labels]\ntitle = 'PARENT'\n" }, [], {
      columns: 200,
      rows: 40,
      still: true,
    });
    await m.open("labels.title");
    const flat = m.frame().replace(/\s+/gu, " ");
    expect(flat).toContain(`set in project ${m.parentFile}`);
    expect(flat).toContain(`read from parent folders: ${m.parentFile}`);
  });

  it("shows only the file name, and no parent list, without parent folders", async () => {
    const m = await mountSettings({ project: "[labels]\ntitle = 'OWN'\n" }, [], {
      columns: 200,
      rows: 40,
      still: true,
    });
    await m.open("labels.title");
    expect(m.frame()).toContain("set in project settings.toml");
    expect(m.frame()).not.toContain("read from parent folders");
  });
});
