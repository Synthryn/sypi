import { showFocus } from "../../../../helpers/sytui-version.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import { createLibrary } from "../../../../../apps/sypi/src/features/prompts/library.ts";
import {
  createPromptsFeature,
  PROMPTS_OPEN,
} from "../../../../../apps/sypi/src/features/prompts/index.tsx";
import {
  argumentHint,
  expandTemplate,
  findTemplate,
  parseTemplate,
  serializeTemplate,
} from "../../../../../apps/sypi/src/features/prompts/templates.ts";
import { eventually } from "../../../../helpers/eventually.ts";
/** Only `folder` of the other setups' prompt folders switched on. */
const only = (folder: string) => ({
  foreignDirs: Object.fromEntries(
    [".claude/commands", ".codex/prompts", ".opencode/commands", ".agents/commands"].map((f) => [
      f,
      f === folder,
    ]),
  ),
});
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

const REVIEW =
  "---\ndescription: Review a file\narguments: <file> [focus]\n---\nReview $1 for $2 issues.\n";

/** Prompts and composer over a throwaway global and project prompts folder. */
async function mountPrompts(
  settings: Record<string, unknown> = {},
  size: { columns?: number; rows?: number } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-prompts-"));
  const global = join(root, "home");
  const project = join(root, "project");
  for (const folder of [global, project]) mkdirSync(folder);
  writeFileSync(join(global, "review.md"), REVIEW);
  writeFileSync(join(global, "hello.md"), "Say hello.\n");
  writeFileSync(join(project, "hello.md"), "Say hello to the project.\n");
  const opened: string[] = [];
  const prompts = createPromptsFeature({ open: (path) => opened.push(path) });
  const both: Feature = {
    id: "prompts-and-composer",
    install(context) {
      const undo = [composerFeature.install(context), prompts.install(context)];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
  const m = await mountFeature(both, ["palette", "composer"], {
    // The sheet scrolls inside the window, so its buttons need room to be in view.
    rows: 40,
    ...size,
    settings: {
      prompts: { directory: global, projectDirectory: project, ...settings },
      ui: { motionScale: 0 }, // a sheet still sliding in moves the buttons a press aims at
    },
  });
  m.client.switchSession("s1");
  await m.settle();
  cleanups.push(async () => {
    await m.view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  const draft = (): string => selectDraft(m.client.get(), "s1");
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const press = async (name: string): Promise<void> => {
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  /** The saved prompts are read just after the first frame. */
  const loaded = (id: string) => eventually(() => expect(m.actions.get(id)).toBeDefined());
  return { ...m, global, project, opened, draft, keys, press, loaded, frame: () => m.view.frame() };
}

describe("prompt files", () => {
  it("reads description and arguments, and shows placeholders as a hint", () => {
    const parsed = parseTemplate(REVIEW);
    expect(parsed).toMatchObject({ description: "Review a file", arguments: "<file> [focus]" });
    expect(argumentHint({ arguments: "", body: "Do $2 then $1, all: $ARGUMENTS" })).toBe(
      "$1 $2 $ARGUMENTS",
    );
    expect(argumentHint({ arguments: "", body: "plain" })).toBe("");
  });

  it("expands positional, all and rest arguments", () => {
    expect(expandTemplate("$1|$2|$@|${@:2}", ["a", "b", "c"])).toBe("a|b|a b c|b c");
    expect(expandTemplate("$3 end", ["a"])).toBe(" end");
  });

  it("round-trips through the file text", () => {
    const text = serializeTemplate({ description: "d", arguments: "<x>", body: "b $1" });
    expect(text).toBe("---\ndescription: d\narguments: <x>\n---\nb $1\n");
    expect(serializeTemplate({ description: "", arguments: "", body: "b" })).toBe("b\n");
    expect(parseTemplate(text)).toMatchObject({
      description: "d",
      arguments: "<x>",
      body: "b $1\n",
    });
  });
});

describe("saved prompts", () => {
  it("runs a prompt as its own slash command, listed with its description and arguments", async () => {
    const m = await mountPrompts();
    await m.loaded("prompts.use.review");
    expect(m.actions.get("prompts.use.review")).toMatchObject({
      title: "Review a file · <file> [focus]",
      slash: ["review"],
    });
    await m.keys("/review src/app.ts security{Enter}");
    expect(m.draft()).toBe("Review src/app.ts for security issues.");
  });

  it("puts a template in the composer through /prompts, project first", async () => {
    const m = await mountPrompts();
    await m.actions.run(PROMPTS_OPEN, 'hello "and goodbye"');
    expect(m.draft()).toBe("Say hello to the project.\n\nand goodbye");
    expect(m.actions.get("prompts.use.hello")?.subtitle).toContain("project");
  });

  it("lists, previews and uses a prompt that waits for its arguments", async () => {
    const m = await mountPrompts();
    await m.actions.run(PROMPTS_OPEN);
    await m.settle();
    await m.keys("review");
    expect(m.frame()).toContain("Review a file");
    expect(m.frame()).toContain("Review $1 for $2 issues.");
    await m.keys("{Enter}");
    expect(m.draft()).toBe("/review ");
  });

  it("cuts the preview after the chosen number of lines", async () => {
    const m = await mountPrompts({ previewLines: 2 });
    writeFileSync(join(m.global, "long.md"), "alpha\nbeta\ngamma\ndelta\n");
    await m.loaded("prompts.use.long");
    await m.actions.run(PROMPTS_OPEN);
    await m.settle();
    await m.keys("long");
    expect(m.frame()).toContain("beta");
    expect(m.frame()).toContain("…");
    expect(m.frame()).not.toContain("gamma");
  });

  it("follows files that change on disk", async () => {
    const m = await mountPrompts();
    await m.loaded("prompts.use.review");
    // A platform watcher can start late and miss a write, so write until the prompt shows up.
    await eventually(() => {
      writeFileSync(join(m.global, "later.md"), "---\ndescription: Added later\n---\nbody\n");
      expect(m.actions.get("prompts.use.later")).toBeDefined();
    });
    rmSync(join(m.global, "later.md"));
    await eventually(() => expect(m.actions.get("prompts.use.later")).toBeUndefined());
  });

  it("creates, edits, duplicates and deletes from the manager", async () => {
    const m = await mountPrompts();
    await m.actions.run(PROMPTS_OPEN, "new standup");
    await m.settle();
    expect(m.frame()).toContain("standup");
    // The editor closes, and Duplicate shows, once the file is written, not merely created.
    await m.press("Save");
    await eventually(async () => {
      await m.settle();
      expect(m.view.queryByRole("button", { name: "Save" })).toBeNull();
    });
    await m.loaded("prompts.use.standup");
    const path = join(m.global, "standup.md");
    expect(readFileSync(path, "utf8")).toBe("$ARGUMENTS\n");
    await m.keys("standup");
    await m.press("Edit");
    await showFocus(m.view.user);
    await m.keys("{Tab}Daily notes");
    await m.press("Save");
    await eventually(() => m.press("Duplicate"));
    expect(readFileSync(path, "utf8")).toContain("description: Daily notes");
    // The copy is selected (row and preview both name it) only after the list is read again.
    await eventually(async () => {
      await m.settle();
      expect(m.frame().split("/standup-copy")).toHaveLength(3);
    });
    expect(existsSync(join(m.global, "standup-copy.md"))).toBe(true);
    await m.press("Delete");
    expect(m.frame()).toContain("Delete /standup-copy?");
    await m.press("Delete");
    await eventually(() => expect(existsSync(join(m.global, "standup-copy.md"))).toBe(false));
  });

  it("refuses bad and taken names, and never leaves its folder", async () => {
    const m = await mountPrompts();
    expect(await m.actions.run(PROMPTS_OPEN, "nope")).toEqual({
      ok: false,
      reason: "No prompt named nope",
    });
    expect((await m.actions.run(PROMPTS_OPEN, "new ../escape")).ok).toBe(false);
    const library = createLibrary({
      config: () => testConfig({ prompts: { directory: m.global } }).prompts,
      projectDir: () => undefined,
      changed: () => undefined,
      auto: () => true,
    });
    await library.reload();
    library.startNew("hello");
    expect(await library.save()).toBe(false);
    expect(library.state.get().error).toBe("A prompt named hello already exists here");
    library.startNew("../escape");
    expect(await library.save()).toBe(false);
    library.dispose();
    expect(readFileSync(join(m.global, "hello.md"), "utf8")).toBe("Say hello.\n");
    expect(existsSync(join(m.global, "..", "escape.md"))).toBe(false);
  });

  it("reads the extra folders after the own one, and a prompt of the own folder wins on a shared name", async () => {
    const m = await mountPrompts();
    const extra = mkdtempSync(join(tmpdir(), "sypi-prompts-extra-"));
    cleanups.push(() => rmSync(extra, { recursive: true, force: true }));
    writeFileSync(join(extra, "hello.md"), "From the team folder.\n");
    writeFileSync(join(extra, "deploy.md"), "Deploy it.\n");
    let list: readonly { name: string; body: string; path: string }[] = [];
    const library = createLibrary({
      config: () =>
        testConfig({ prompts: { directory: m.global, extraDirectories: [extra] } }).prompts,
      projectDir: () => undefined,
      changed: (next) => (list = next),
      auto: () => true,
    });
    await library.reload();
    library.dispose();
    expect(list.map((t) => t.name)).toEqual(["deploy", "hello", "hello", "review"]);
    expect(list.find((t) => t.name === "deploy")?.path).toBe(join(extra, "deploy.md"));
    expect(list.find((t) => t.name === "hello")?.body).toBe("Say hello.\n");
  });

  it("reads the switched-on prompt folders of other setups in the workspace and the home folder", async () => {
    const m = await mountPrompts();
    const workspace = join(m.global, "..", "work");
    const home = join(m.global, "..", "user");
    for (const [root, folder, file, text] of [
      [workspace, ".claude/commands", "ship.md", "Ship $ARGUMENTS now.\n"],
      [workspace, ".codex/prompts", "audit.md", "Audit it.\n"],
      [home, ".opencode/commands", "tidy.md", "Tidy up.\n"],
      [home, ".claude/commands", "hello.md", "Foreign hello.\n"],
    ] as const) {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, file), text);
    }
    let list: readonly { name: string; body: string; source: string }[] = [];
    const load = async (commands: Record<string, unknown>) => {
      const library = createLibrary({
        config: () =>
          testConfig({
            prompts: { directory: m.global, projectDirectory: m.project },
            commands,
          }).prompts,
        projectDir: () => m.project,
        foreignRoots: () => ({ workspace, home }),
        changed: (next) => (list = next),
        auto: () => true,
      });
      await library.reload();
      library.dispose();
      return list.map((t) => `${t.source}:${t.name}`);
    };
    expect(await load({})).toEqual([
      "project:audit",
      "global:hello",
      "project:hello",
      "global:hello",
      "global:review",
      "project:ship",
      "global:tidy",
    ]);
    expect(list.find((t) => t.name === "ship")?.body).toBe("Ship $ARGUMENTS now.\n");
    const without = await load(only(""));
    expect(without).toEqual(["global:hello", "project:hello", "global:review"]);
    expect(await load(only(".codex/prompts"))).toEqual([
      "project:audit",
      "global:hello",
      "project:hello",
      "global:review",
    ]);
  });

  it("never writes to a foreign folder, and the user's own prompt wins a name clash", async () => {
    const m = await mountPrompts();
    const workspace = join(m.global, "..", "work");
    const folder = join(workspace, ".claude/commands");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "hello.md"), "Foreign hello.\n");
    writeFileSync(join(folder, "ship.md"), "Ship it.\n");
    const library = createLibrary({
      config: () =>
        testConfig({ prompts: { directory: m.global }, commands: only(".claude/commands") })
          .prompts,
      projectDir: () => undefined,
      foreignRoots: () => ({ workspace, home: join(m.global, "..", "user") }),
      changed: () => undefined,
      auto: () => true,
    });
    await library.reload();
    const list = library.state.get().list;
    const foreign = (name: string) => {
      const found = list.find((t) => t.name === name && t.foreign !== undefined);
      if (found === undefined) throw new Error(`no foreign ${name}`);
      return found;
    };
    expect(findTemplate(list, "hello")?.body).toBe("Say hello.\n");
    expect(findTemplate(list, "ship")?.foreign).toBe(".claude/commands");

    expect(await library.remove(foreign("ship"))).toBe(false);
    library.confirmRemove(foreign("ship"));
    expect(library.state.get().confirming).toBeUndefined();
    expect(existsSync(join(folder, "ship.md"))).toBe(true);

    library.startEdit(foreign("hello"));
    expect(await library.save()).toBe(false);
    expect(readFileSync(join(m.global, "hello.md"), "utf8")).toBe("Say hello.\n");
    expect(readFileSync(join(folder, "hello.md"), "utf8")).toBe("Foreign hello.\n");

    library.startEdit(foreign("ship"));
    library.change({ name: "dispatch" });
    expect(await library.save()).toBe(true);
    expect(existsSync(join(folder, "ship.md"))).toBe(true);
    expect(readFileSync(join(m.global, "dispatch.md"), "utf8")).toBe("Ship it.\n");
    library.startEdit(foreign("ship"));
    expect(await library.save()).toBe(true);
    expect(readFileSync(join(m.global, "ship.md"), "utf8")).toBe("Ship it.\n");
    expect(readFileSync(join(folder, "ship.md"), "utf8")).toBe("Ship it.\n");
    library.dispose();
  });

  it("treats project files as text: symlinks and oversized files are not prompts", async () => {
    const m = await mountPrompts();
    symlinkSync(join(m.global, "review.md"), join(m.project, "linked.md"));
    writeFileSync(join(m.project, "huge.md"), "x".repeat(70_000));
    writeFileSync(join(m.project, "plain.md"), "plain\n");
    await m.loaded("prompts.use.plain");
    await m.actions.run(PROMPTS_OPEN);
    expect(m.actions.get("prompts.use.linked")).toBeUndefined();
    expect(m.actions.get("prompts.use.huge")).toBeUndefined();
  });

  it("leaves a name that a built-in command uses to the built-in", async () => {
    const m = await mountPrompts();
    writeFileSync(join(m.global, "prompts.md"), "shadow\n");
    writeFileSync(join(m.global, "after.md"), "after\n");
    await m.loaded("prompts.use.after");
    await m.actions.run(PROMPTS_OPEN, "hello");
    expect(m.actions.get("prompts.use.prompts")).toBeUndefined();
  });

  it("fits a phone window", async () => {
    const m = await mountPrompts({}, { columns: 45, rows: 60 });
    await m.actions.run(PROMPTS_OPEN);
    await m.settle();
    expect(m.frame()).toContain("Review a file");
    await m.keys("review");
    await m.press("Duplicate");
    await eventually(() => expect(existsSync(join(m.global, "review-copy.md"))).toBe(true));
  });

  it("is absent while the plugin is turned off and follows its labels", async () => {
    const m = await mountPrompts({ enabled: false });
    expect(m.actions.get(PROMPTS_OPEN)).toBeUndefined();
    m.config.set(
      testConfig({
        prompts: { enabled: true, directory: m.global, notFound: "nothing called {name}" },
      }),
    );
    const result = await m.actions.run(PROMPTS_OPEN, "nope");
    expect(result).toEqual({ ok: false, reason: "nothing called nope" });
  });
});
