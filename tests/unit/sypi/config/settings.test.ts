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
import {
  editsGeneratedBlock,
  editsGeneratedNudge,
} from "../../../../apps/sypi/src/config/domains/edits.ts";
import { parentConfigDirs } from "../../../../apps/sypi/src/config/files.ts";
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
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("setting definitions", () => {
  it("have a table.key id and a default their own parser accepts", () => {
    expect(SETTINGS.definitions.map(checkDefinition).filter((p) => p !== undefined)).toEqual([]);
  });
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

function putConfig(dir: string, text: string): string {
  mkdirSync(join(dir, ".sypi"), { recursive: true });
  writeFileSync(join(dir, ".sypi", "x.toml"), text);
  return join(dir, ".sypi", "x.toml");
}

describe("project config walk-up", () => {
  function repo() {
    const root = mkdtempSync(join(tmpdir(), "sypi-walkup-"));
    roots.push(root);
    const home = join(root, "home");
    const top = join(root, "repo");
    const workspace = join(top, "pkg", "app");
    mkdirSync(join(home, "config"), { recursive: true });
    mkdirSync(join(top, ".git"), { recursive: true });
    mkdirSync(workspace, { recursive: true });
    return { root, home, top, workspace, put: putConfig };
  }

  it("reads parent folders up to the repository root, nearest first, and not above it", () => {
    const { root, home, top, workspace, put } = repo();
    put(root, "[labels]\ntitle = 'ABOVE'\n[gem]\nrows = 9\n");
    const topFile = put(top, "[labels]\ntitle = 'TOP'\n[gem]\nrows = 4\n");
    const midFile = put(join(top, "pkg"), "[labels]\ntitle = 'MID'\n");
    put(workspace, "[gem]\nrows = 2\n");
    const settings = new Settings({ registry: SETTINGS, home, workspace });
    expect(settings.handle(labelTitle).get()).toBe("MID");
    expect(settings.handle(labelTitle).effective().source.file).toBe(midFile);
    expect(settings.get(SETTINGS.get("gem.rows") as never)).toBe(2);
    expect(settings.parentConfigFiles).toEqual([topFile, midFile]);
  });

  it("reads only the workspace's folder when a trusted layer turns walking up off", () => {
    const { home, top, workspace, put } = repo();
    put(top, "[labels]\ntitle = 'TOP'\n");
    writeFileSync(join(home, "config", "a.toml"), "[config]\nprojectWalkUp = false\n");
    const settings = new Settings({ registry: SETTINGS, home, workspace });
    expect(settings.handle(labelTitle).get()).toBe("SyPi");
    expect(settings.parentConfigFiles).toEqual([]);
  });

  it("lets a parent file set no more than the workspace's own file may", () => {
    const { home, top, workspace, put } = repo();
    put(top, "[config]\nprojectWalkUp = false\n[diagrams]\nmmdcPath = 'python3'\n");
    const settings = new Settings({ registry: SETTINGS, home, workspace });
    expect(settings.effective(SETTINGS.get("diagrams.mmdcPath") as never).value).toBe("mmdc");
    expect(settings.parentConfigFiles).toHaveLength(1);
    expect(settings.problems.map((p) => p.key).toSorted()).toEqual([
      "config.projectWalkUp",
      "diagrams.mmdcPath",
    ]);
  });
});

describe("parent config folders", () => {
  function tree() {
    const root = mkdtempSync(join(tmpdir(), "sypi-parents-"));
    roots.push(root);
    const home = join(root, "home");
    const global = join(home, ".config", "sypi");
    const outside = join(root, "srv", "a", "b");
    const inHome = join(home, "work", "proj");
    mkdirSync(outside, { recursive: true });
    mkdirSync(inHome, { recursive: true });
    return { root, home, global, outside, inHome };
  }

  it("with no repository and a workspace outside home reads no parent folder", () => {
    const { root, home, global, outside } = tree();
    expect(parentConfigDirs(outside, global, home)).toEqual([]);
    // Control: a repository root above the same workspace is still honoured.
    mkdirSync(join(root, "srv", ".git"));
    expect(parentConfigDirs(outside, global, home)).toEqual([
      join(root, "srv", ".sypi"),
      join(root, "srv", "a", ".sypi"),
    ]);
  });

  it("with no repository inside home stops below home", () => {
    const { home, global, inHome } = tree();
    expect(parentConfigDirs(inHome, global, home)).toEqual([join(home, "work", ".sypi")]);
  });
});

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

  it("a save replaces an earlier session-only value at once; a later session value still wins", () => {
    const { open } = layout();
    const settings = open();
    const title = settings.handle(labelTitle);
    title.set("A");
    expect(title.set("B", "global")).toEqual({ ok: true });
    expect(title.get()).toBe("B");
    expect(title.effective().source.layer).toBe("global");
    expect(title.get("live")).toBeUndefined();
    // Control: a session-only write after the save applies for the session.
    title.set("C");
    expect(title.get()).toBe("C");
    expect(title.get("global")).toBe("B");
    settings.close();
  });

  it("carries a saved edits.generatedFiles over to its replacements without dropping the file", () => {
    const { write, open } = layout();
    write("global", "a.toml", "[labels]\ntitle = 'Kept'\n[edits]\ngeneratedFiles = \"block\"\n");
    write("profile", "a.toml", '[edits]\ngeneratedFiles = "off"\ngeneratedNudge = "lockfiles"\n');
    write("project", "a.toml", '[edits]\ngeneratedFiles = "block"\n');
    const old = open();
    // The other settings of the same file still apply.
    expect(old.get(labelTitle)).toBe("Kept");
    expect(old.problems.map((p) => p.key)).toEqual(Array(3).fill("edits.generatedFiles"));
    expect(old.problems[0]?.message).toContain('edits.generatedBlock = "both"');
    // The profile's old "off" lowers the block; its own nudge wins over the carried one.
    expect(old.get(editsGeneratedBlock)).toBe("none");
    expect(old.get(editsGeneratedNudge)).toBe("lockfiles");
    old.close();
    // A repository file cannot set these sensitive replacements, so its old key is only reported.
    write("profile", "a.toml", "");
    const repo = open();
    expect(repo.get(editsGeneratedBlock)).toBe("both");
    expect(repo.problems.map((p) => p.message)).toEqual([
      expect.stringContaining('read as edits.generatedNudge = "both"'),
      "was replaced by edits.generatedNudge and edits.generatedBlock; ignored",
    ]);
    repo.close();
    // Control: the new keys load with no notice.
    for (const scope of ["profile", "project"] as const) write(scope, "a.toml", "");
    write("global", "a.toml", '[edits]\ngeneratedNudge = "both"\ngeneratedBlock = "headers"\n');
    const next = open();
    expect(next.problems).toEqual([]);
    expect(next.get(editsGeneratedBlock)).toBe("headers");
    next.close();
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

  it("drops only a refused key, and keeps the last contents of a file that stops parsing", () => {
    const { write, open, dirs } = layout();
    write("global", "a.toml", "[labels]\ntitle = 'Good'\n");
    const settings = open();
    expect(settings.get(labelTitle)).toBe("Good");

    write("global", "a.toml", "[labels]\ntitle = 'Changed'\n\n[gem]\nrows = 99\n");
    const changes = settings.reload();
    expect(settings.get(labelTitle)).toBe("Changed");
    expect(changes.changed).toEqual(["labels.title"]);
    expect(changes.problems).toHaveLength(1);
    expect(changes.problems[0]).toMatchObject({
      file: join(dirs.global, "a.toml"),
      key: "gem.rows",
      line: 5,
    });
    expect(formatProblem(changes.problems[0] as never)).toContain("a.toml:5 [gem.rows]");

    write("global", "a.toml", "[labels\ntitle = 1");
    expect(settings.reload().problems[0]).toMatchObject({ key: "", line: 1, unreadable: true });
    expect(settings.get(labelTitle)).toBe("Changed");

    write("global", "a.toml", "[labels]\ntitle = 'Fixed'\nbogus = 1\n");
    expect(settings.reload().problems[0]).toMatchObject({ key: "labels.bogus", line: 3 });

    write("global", "a.toml", "[labels]\ntitle = 'Fixed'\n");
    const fixed = settings.reload();
    expect(fixed.problems).toEqual([]);
    expect(settings.get(labelTitle)).toBe("Fixed");
  });

  it("loads a saved file with removed keys, reports each once, and applies the rest", () => {
    const { write, open } = layout();
    write(
      "global",
      "a.toml",
      "[labels]\ntitle = 'Kept'\n[session]\nautoCompact = true\ncompactThreshold = 70\ncompactThresholdTokens = 5000\n[context]\nidleCompactMinutes = 7\nidleCompactTokens = 1234\n[tools]\nspinnerMs = 60\n[intent]\nspinnerMs = 120\n[environment]\nresizeScrollback = 'rebuild'\n",
    );
    const settings = open();
    expect(settings.get(labelTitle)).toBe("Kept");
    expect(settings.problems.map((p) => [p.key, p.message])).toEqual([
      ["session.autoCompact", "is no longer a setting; ignored"],
      ["session.compactThreshold", "is no longer a setting; ignored"],
      ["session.compactThresholdTokens", "is no longer a setting; ignored"],
      ["tools.spinnerMs", "is no longer a setting; ignored"],
      ["environment.resizeScrollback", "is no longer a setting; ignored"],
    ]);
    expect(configFrom(settings, "/home").intent.spinnerMs).toBe(120);
    const { continuity } = configFrom(settings, "/home").session;
    expect(continuity.idleCompactMinutes).toBe(7);
    expect(continuity.idleCompactTokens).toBe(1234);
    settings.close();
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
    expect(rejected.changed.toSorted()).toEqual(["labels.title", "theme.id"]);
    expect(rejected.problems[0]).toMatchObject({ key: "gem.rows", line: 4 });
    expect(app.get().themeId).toBe("broken");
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
