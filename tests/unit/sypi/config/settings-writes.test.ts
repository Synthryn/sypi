import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { density, labelTitle, SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { gemRows } from "../../../../apps/sypi/src/config/domains/gem.ts";
import { Settings, type ChangeSet } from "../../../../apps/sypi/src/config/settings.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function layout() {
  const root = mkdtempSync(join(tmpdir(), "sypi-settings-writes-"));
  roots.push(root);
  const home = join(root, "home");
  const dirs = { global: join(home, "config") };
  mkdirSync(dirs.global, { recursive: true });
  const write = (scope: keyof typeof dirs, name: string, text: string) =>
    writeFileSync(join(dirs[scope], name), text);
  const open = () => new Settings({ registry: SETTINGS, home });
  return { dirs, write, open };
}

describe("settings writes", () => {
  it("a run of saves and resets persists, notifies, and picks up hand edits made in between", () => {
    const { write, open, dirs } = layout();
    const settings = open();
    const seen: ChangeSet[] = [];
    settings.observe((changes) => seen.push(changes));
    const titles: [string, string][] = [];
    const title = settings.handle(labelTitle);
    title.listen((value, previous) => titles.push([value, previous]));

    expect(title.set("Saved", "global")).toEqual({ ok: true });
    expect(readFileSync(join(dirs.global, "settings.toml"), "utf8")).toContain("Saved");
    expect(titles).toEqual([["Saved", "SyPi"]]);
    // Edited by hand while nothing watches: the next save's reload must still read it.
    write("global", "a.toml", "[gem]\nrows = 3\n[theme]\ndirectory = 'mine'\n");
    expect(title.reset("global")).toEqual({ ok: true });
    expect(titles).toEqual([
      ["Saved", "SyPi"],
      ["SyPi", "Saved"],
    ]);
    expect(settings.get(gemRows)).toBe(3);
    expect(seen.at(-1)).toMatchObject({
      changed: ["gem.rows", "labels.title"],
      restart: ["theme.directory"],
    });
    // A later unrelated save keeps the waiting restart listed.
    expect(settings.handle(density).set("compact")).toEqual({ ok: true });
    expect(seen.at(-1)).toMatchObject({
      changed: ["layout.density"],
      restart: ["theme.directory"],
    });
    // A value removed by hand falls back to its default, and a restart no longer needed clears.
    write("global", "a.toml", "");
    expect(title.set("Again", "global")).toEqual({ ok: true });
    expect(settings.get(gemRows)).toBe(2);
    expect(seen.at(-1)).toMatchObject({ changed: ["gem.rows", "labels.title"], restart: [] });
    expect(settings.pendingRestart).toEqual([]);
    settings.close();
  });
});
