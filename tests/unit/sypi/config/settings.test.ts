import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  density,
  keyQuit,
  labelTitle,
  SETTINGS,
  themeDirectory,
  themeId,
} from "../../../../apps/sypi/src/config/definitions.ts";
import { gemRows } from "../../../../apps/sypi/src/config/domains/gem.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { bindSettings } from "../../../../apps/sypi/src/config/bind.ts";
import { checkDefinition } from "../../../../apps/sypi/src/config/registry.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import {
  formatProblem,
  Settings,
  type ChangeSet,
} from "../../../../apps/sypi/src/config/settings.ts";

const roots: string[] = [];
describe("setting definitions", () => {
  it("have a table.key id and a default their own parser accepts", () => {
    expect(SETTINGS.definitions.map(checkDefinition).filter((p) => p !== undefined)).toEqual([]);
  });
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function layout() {
  const root = mkdtempSync(join(tmpdir(), "sypi-settings-"));
  roots.push(root);
  const home = join(root, "home");
  const workspace = join(root, "work");
  const dirs = {
    global: join(home, "config"),
    project: join(workspace, ".sypi"),
    profile: join(home, "config", "profiles", "work"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const write = (scope: keyof typeof dirs, name: string, text: string) =>
    writeFileSync(join(dirs[scope], name), text);
  const open = (extra: { debounceMs?: number; pollMs?: number } = {}) =>
    new Settings({ registry: SETTINGS, home, workspace, profile: "work", ...extra });
  return { home, dirs, write, open };
}

describe("settings layers", () => {
  it("resolves built-in < global < project < profile < live and records provenance", () => {
    const { write, open, dirs } = layout();
    write("global", "a.toml", "[labels]\ntitle = 'G'\n[gem]\nrows = 3\n");
    write("project", "a.toml", "[labels]\ntitle = 'P'\n");
    write("profile", "a.toml", "[labels]\n\ntitle = 'R'\n");
    const settings = open();
    const title = settings.handle(labelTitle);
    expect(title.get()).toBe("R");
    expect(title.effective().source).toEqual({
      layer: "profile",
      file: join(dirs.profile, "a.toml"),
      line: 3,
    });
    expect(title.effective().shadowed.map((s) => [s.source.layer, s.value])).toEqual([
      ["project", "P"],
      ["global", "G"],
      ["default", "SyPi"],
    ]);
    expect(title.get("project")).toBe("P");
    expect(title.get("live")).toBeUndefined();

    title.set("L");
    expect(title.get()).toBe("L");
    expect(title.effective().source.layer).toBe("live");
    expect(settings.handle(gemRows).effective().source.layer).toBe("global");

    expect(title.reset()).toEqual({ ok: true });
    expect(title.get()).toBe("R");
    // Control: a default nobody set reports the built-in layer.
    expect(settings.handle(keyQuit).effective().source).toEqual({ layer: "default" });
    settings.close();
  });

  it("refuses a value in a layer the setting does not allow, and accepts it where allowed", () => {
    const { write, open } = layout();
    write("project", "a.toml", "[theme]\ndirectory = '/tmp/x'\n");
    const settings = open();
    expect(settings.problems).toHaveLength(1);
    expect(settings.problems[0]).toMatchObject({ key: "theme.directory", line: 2 });
    expect(settings.get(themeDirectory)).toBe("");
    write("global", "a.toml", "[theme]\ndirectory = '/tmp/x'\n");
    write("project", "a.toml", "");
    settings.reload();
    expect(settings.problems).toEqual([]);
    // theme.directory is read at startup, so the accepted value waits for a restart.
    expect(settings.effective(themeDirectory)).toMatchObject({
      value: "/tmp/x",
      source: { layer: "global" },
      restartRequired: true,
    });
  });

  it("keeps the last valid contents of an invalid file and reports file, key and line", () => {
    const { write, open, dirs } = layout();
    write("global", "a.toml", "[labels]\ntitle = 'Good'\n");
    const settings = open();
    expect(settings.get(labelTitle)).toBe("Good");

    write("global", "a.toml", "[labels]\ntitle = 'Changed'\n\n[gem]\nrows = 99\n");
    const changes = settings.reload();
    expect(settings.get(labelTitle)).toBe("Good");
    expect(changes.changed).toEqual([]);
    expect(changes.problems).toHaveLength(1);
    expect(changes.problems[0]).toMatchObject({
      file: join(dirs.global, "a.toml"),
      key: "gem.rows",
      line: 5,
    });
    expect(formatProblem(changes.problems[0] as never)).toContain("a.toml:5 [gem.rows]");

    write("global", "a.toml", "[labels\ntitle = 1");
    expect(settings.reload().problems[0]).toMatchObject({ key: "", line: 1 });
    expect(settings.get(labelTitle)).toBe("Good");

    write("global", "a.toml", "[labels]\ntitle = 'Fixed'\nbogus = 1\n");
    expect(settings.reload().problems[0]).toMatchObject({ key: "labels.bogus", line: 3 });

    write("global", "a.toml", "[labels]\ntitle = 'Fixed'\n");
    const fixed = settings.reload();
    expect(fixed.problems).toEqual([]);
    expect(settings.get(labelTitle)).toBe("Fixed");
  });

  it("holds a non-hot setting until restart and lists it as pending", () => {
    const { write, open } = layout();
    const settings = open();
    write("global", "a.toml", "[theme]\ndirectory = 'mine'\n[labels]\ntitle = 'Hot'\n");
    const changes = settings.reload();
    expect(changes.changed).toEqual(["labels.title"]);
    expect(changes.restart).toEqual(["theme.directory"]);
    expect(settings.get(themeDirectory)).toBe("");
    expect(settings.pendingRestart).toEqual(["theme.directory"]);
    expect(settings.effective(themeDirectory)).toMatchObject({
      value: "mine",
      restartRequired: true,
    });
  });

  it("persists a value to the managed file and resets only what that file holds", () => {
    const { write, open, dirs } = layout();
    write("global", "a.toml", "[gem]\nrows = 2\n");
    const settings = open();
    const title = settings.handle(labelTitle);
    expect(title.set("Saved", "project")).toEqual({ ok: true });
    expect(title.effective().source).toMatchObject({
      layer: "project",
      file: join(dirs.project, "settings.toml"),
    });
    expect(title.reset("project")).toEqual({ ok: true });
    expect(title.get()).toBe("SyPi");
    // Control: a value written by hand is not the Settings screen's to remove.
    const rows = settings.handle(gemRows);
    const refused = rows.reset("global");
    expect(refused.ok).toBe(false);
    expect(rows.get()).toBe(2);
    expect(title.set("x", "profile")).toEqual({ ok: true });
    expect(settings.handle(density).set("huge" as never)).toMatchObject({ ok: false });
  });

  it("applies a valid file change live through the watcher and reports an invalid one", async () => {
    const { write, open, home } = layout();
    write("global", "a.toml", "[theme]\nid = 'synthryn-dark'\n");
    const settings = open({ debounceMs: 20, pollMs: 50 });
    const config = createStore(configFrom(settings, home));
    const app = createAppStore({ themeId: settings.get(themeId), runtime: undefined });
    bindSettings(settings, home, { config, app });
    const seen: ChangeSet[] = [];
    settings.observe((changes) => seen.push(changes));
    settings.start();
    const next = () =>
      new Promise<ChangeSet>((resolve) => {
        const stop = settings.observe((changes) => {
          stop();
          resolve(changes);
        });
      });

    let waiting = next();
    write("global", "a.toml", "[theme]\nid = 'paper'\n[labels]\ntitle = 'Live'\n");
    const applied = await waiting;
    expect(applied.changed.toSorted()).toEqual(["labels.title", "theme.id"]);
    expect(app.get().themeId).toBe("paper");
    expect(config.get().labels.title).toBe("Live");

    waiting = next();
    write("global", "a.toml", "[theme]\nid = 'broken'\n[gem]\nrows = 'tall'\n");
    const rejected = await waiting;
    expect(rejected.changed).toEqual([]);
    expect(rejected.problems[0]).toMatchObject({ key: "gem.rows", line: 4 });
    expect(app.get().themeId).toBe("paper");
    settings.close();
  });

  it("picks up a file added to a layer folder and a file replaced by rename", async () => {
    const { write, open, dirs } = layout();
    const settings = open({ debounceMs: 20, pollMs: 50 });
    const title = settings.handle(labelTitle);
    settings.start();
    const changed = () =>
      new Promise<void>((resolve) => {
        const stop = settings.observe(() => {
          stop();
          resolve();
        });
      });

    let waiting = changed();
    write("project", "added.toml", "[labels]\ntitle = 'Added'\n");
    await waiting;
    expect(title.get()).toBe("Added");

    waiting = changed();
    const staged = join(dirs.project, "staged.tmp");
    writeFileSync(staged, "[labels]\ntitle = 'Renamed'\n");
    renameSync(staged, join(dirs.project, "added.toml"));
    await waiting;
    expect(title.get()).toBe("Renamed");
    settings.close();
  });
});
