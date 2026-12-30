import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import {
  inMemorySkills,
  peerSkills,
  removeSkillFolder,
  type SkillEntry,
  unavailableSkills,
} from "../../../../../apps/sypi/src/runtime/skill-settings.ts";
import { listSkills } from "../../../../../apps/sypi/src/runtime/skills.ts";
import { attachPoint, configWith, liveSource, mountFeature } from "../testing.tsx";
import { SKILLS_OPEN, skillsFeature } from "../../../../../apps/sypi/src/features/skills/index.tsx";
import { createSkills } from "../../../../../apps/sypi/src/features/skills/model.ts";

let unmount: (() => Promise<void>) | undefined;
const roots: string[] = [];
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

const REVIEW: SkillEntry = {
  id: "review",
  name: "Review",
  description: "Review a change",
  path: "/home/.agents/skills/review/SKILL.md",
  scope: "global",
  enabled: true,
};
const DEPLOY: SkillEntry = {
  id: "deploy",
  name: "Deploy",
  description: "",
  path: "/work/.agents/skills/deploy/SKILL.md",
  scope: "project",
  enabled: false,
};
const FILES = {
  "/home/.agents/skills/review/SKILL.md": "---\nname: Review\n---\nline one\nline two\nline three",
};

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  entries: readonly SkillEntry[] = [REVIEW, DEPLOY],
) {
  const source = inMemorySkills(entries, FILES);
  const m = await mountFeature(skillsFeature({ source }), ["palette"], { settings, columns: 110 });
  unmount = () => m.view.unmount();
  await m.actions.run(SKILLS_OPEN);
  await m.settle();
  return { ...m, source };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

/** Skills opened on `initial`, behind an attach hook the test fires. */
async function openAttached(initial: ReturnType<typeof unavailableSkills>) {
  const live = liveSource(initial);
  const attach = attachPoint();
  const m = await mountFeature(
    skillsFeature({ source: live.source, onAttach: attach.onAttach }),
    ["palette"],
    { columns: 110 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(SKILLS_OPEN);
  await m.settle();
  return { live, m, attach };
}

describe("skills settings", () => {
  it("a list the starting runtime refused is read again once the runtime attaches", async () => {
    const { live, m, attach } = await openAttached(unavailableSkills());
    expect(m.view.frame()).not.toContain("Review a change");
    live.attach(inMemorySkills([REVIEW], FILES));
    attach.fire();
    await m.settle();
    expect(m.view.frame()).toContain("Review a change");
  });

  it("a list already shown is not read again when a runtime attaches", async () => {
    const { live, m, attach } = await openAttached(inMemorySkills([REVIEW], FILES));
    const before = live.reads();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });

  it("stops following attaches once uninstalled", async () => {
    const { live, m, attach } = await openAttached(unavailableSkills());
    const before = live.reads();
    m.uninstall();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });

  it("lists skills with description, scope and source path", async () => {
    const m = await mount();
    const frame = m.view.frame();
    expect(frame).toContain("Review a change");
    expect(frame).toContain("No description.");
    expect(frame).toContain("/home/.agents/skills/review/SKILL.md");
    expect(frame).toContain("project");
    expect(frame).toContain("global");
  });

  it("asks before deleting, and shows tokens and uses per skill", async () => {
    const m = await mount({}, [REVIEW]);
    expect(m.view.frame()).toMatch(/~\d+ tokens/u);
    expect(m.view.frame()).toContain("used 0×");
    await press(m, /^Delete$/u);
    await m.settle();
    expect(m.view.frame()).toContain("Delete the folder of Review?");
    await press(m, /^Cancel$/u);
    expect(m.view.frame()).not.toContain("Delete the folder of");
  });

  it("turns a skill on and off through the source, in the scope the setting names", async () => {
    const m = await mount({}, [DEPLOY]);
    await press(m, /^Enable$/u);
    await press(m, /^Disable$/u);
    expect(m.source.saved).toEqual([
      { id: "deploy", enabled: true, scope: "project" },
      { id: "deploy", enabled: false, scope: "project" },
    ]);
    m.config.set(configWith({ skills: { writeScope: "global" } }));
    await m.settle();
    await press(m, /^Enable$/u);
    expect(m.source.saved.at(-1)).toEqual({ id: "deploy", enabled: true, scope: "global" });
  });

  it("shows a skill's file, cut to the configured lines", async () => {
    const m = await mount({ skills: { previewLines: 2 } }, [REVIEW]);
    await press(m, /^View file$/u);
    expect(m.view.frame()).toContain("---");
    expect(m.view.frame()).toContain("name: Review");
    expect(m.view.frame()).not.toContain("line one");
    m.config.set(configWith({ skills: { previewLines: 10 } }));
    await m.settle();
    expect(m.view.frame()).toContain("line three");
    await press(m, /^Hide file$/u);
    expect(m.view.frame()).not.toContain("line three");
  });

  it("follows its settings", async () => {
    const m = await mount(
      { skills: { title: "Abilities", showPath: false, enableLabel: "Turn on" } },
      [DEPLOY],
    );
    expect(m.view.frame()).toContain("Abilities");
    expect(m.view.frame()).not.toContain("SKILL.md");
    expect(m.view.frame()).toContain("Turn on");
  });
});

describe("skills over the runtime", () => {
  it("joins the runtime's choices with the files, and saves a choice to the runtime", async () => {
    const root = tempDir("sypi-skills-");
    const workspace = join(root, "work");
    mkdirSync(join(workspace, ".agents", "skills", "deploy"), { recursive: true });
    writeFileSync(
      join(workspace, ".agents", "skills", "deploy", "SKILL.md"),
      "---\nname: Deploy\ndescription: Ship it\n---\nbody",
    );
    const calls: unknown[] = [];
    const enabled: Record<string, boolean> = { deploy: false, lint: true };
    const peer = {
      getSkillSettings: () =>
        Promise.resolve({
          revision: 3,
          availableSkillIds: ["deploy", "lint"],
          effective: {
            enablement: Object.fromEntries(
              Object.entries(enabled).map(([k, v]) => [k, { enabled: v }]),
            ),
            enabledSkillIds: [],
          },
        }),
      setSkillSettings: (
        scope: string,
        revision: number,
        patch: { enabled: Record<string, boolean> },
      ) => {
        calls.push({ scope, revision, patch });
        Object.assign(enabled, patch.enabled);
        return Promise.resolve({ status: "updated" });
      },
    };
    const source = peerSkills(
      peer as never,
      { profile: () => "p", workspace: () => workspace },
      () => listSkills(workspace, [".agents/skills"]),
    );
    expect(await source.list()).toMatchObject({
      ok: true,
      skills: [
        { id: "deploy", name: "Deploy", description: "Ship it", scope: "project", enabled: false },
        { id: "lint", name: "lint", path: undefined, enabled: true },
      ],
    });
    expect(await source.setEnabled("deploy", true, "project")).toEqual({ ok: true });
    expect(calls).toEqual([
      { scope: "project", revision: 3, patch: { enabled: { deploy: true } } },
    ]);
    expect(await source.list()).toMatchObject({ skills: [{ id: "deploy", enabled: true }, {}] });
    const listed = await source.list();
    const path = listed.ok ? listed.skills[0]?.path : undefined;
    expect(await source.read(path ?? "")).toContain("body");
  });
});

describe("skills model", () => {
  it("keeps the newest listing when an older request answers last", async () => {
    const answers: ((skills: readonly SkillEntry[]) => void)[] = [];
    const skills = createSkills(
      {
        list: () =>
          new Promise((resolve) => answers.push((list) => resolve({ ok: true, skills: list }))),
      } as never,
      () => ({}) as never,
    );
    const older = skills.refresh();
    const newer = skills.refresh();
    answers[1]?.([REVIEW]);
    await newer;
    answers[0]?.([DEPLOY]);
    await older;
    expect(skills.state.get().skills).toEqual([REVIEW]);
  });

  it("deletes a folder only after the confirm, edits through the host, and counts uses", async () => {
    const removed: string[] = [];
    const opened: string[] = [];
    const base = inMemorySkills([REVIEW]);
    const source = {
      ...base,
      remove: (path: string) => {
        removed.push(path);
        return base.remove(path);
      },
    };
    const skills = createSkills(source, () => ({}) as never, {
      profile: () => "Work",
      edit: (path) => (opened.push(path), undefined),
      uses: { counts: () => ({ [REVIEW.id]: 3 }), record: () => undefined },
    });
    await skills.refresh();
    expect(skills.state.get().uses).toEqual({ [REVIEW.id]: 3 });
    skills.edit(REVIEW.id);
    expect(opened).toEqual([REVIEW.path]);
    skills.requestDelete(REVIEW.id);
    skills.cancelDelete();
    await skills.confirmDelete();
    expect(removed).toEqual([]);
    skills.requestDelete(REVIEW.id);
    await skills.confirmDelete();
    expect(removed).toEqual([REVIEW.path]);
    expect(skills.state.get().skills).toEqual([]);
  });
});

/** Long enough for a change to be seen and read once. */
// test-lint-allow no-real-sleep: a file watcher that rightly ignores a change emits nothing to await
const settled = () => new Promise((resolve) => setTimeout(resolve, 600));

describe("following the skill folders", () => {
  it("re-reads for a skill's own folder, also a new one, and not for files deeper down", async () => {
    const root = tempDir("sypi-skill-watch-");
    mkdirSync(join(root, "review", "assets"), { recursive: true });
    let reads = 0;
    const base = inMemorySkills([REVIEW]);
    const skills = createSkills(
      {
        ...base,
        list: () => {
          reads++;
          return base.list();
        },
      },
      () => ({}) as never,
      { follow: { auto: () => true, roots: () => [root] } },
    );
    await skills.refresh();
    await settled();
    let before = reads;
    writeFileSync(join(root, "review", "assets", "data.txt"), "x");
    await settled();
    expect(reads).toBe(before);
    const start = reads;
    mkdirSync(join(root, "added"));
    // Read when the folder is seen, and again once its own watcher is up: a file written while it
    // was still starting would otherwise wait for the next change.
    await eventually(() => expect(reads).toBeGreaterThanOrEqual(start + 2));
    await settled();
    before = reads;
    writeFileSync(join(root, "added", "SKILL.md"), "x");
    await eventually(() => expect(reads).toBeGreaterThan(before));
    skills.dispose();
  });
});

describe("removing a skill folder", () => {
  it("deletes a listed skill folder and refuses links, strangers and a bare path", async () => {
    const root = tempDir("sypi-skill-rm-");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "x");
    const skills = join(root, "skills");
    mkdirSync(join(skills, "real"), { recursive: true });
    writeFileSync(join(skills, "real", "SKILL.md"), "---\nname: real\ndescription: d\n---\n");
    symlinkSync(outside, join(skills, "link"));
    const info = (dir: string) => ({
      path: join(skills, dir, "SKILL.md"),
      name: dir,
      description: "",
      scope: "global" as const,
    });
    const found = () => Promise.resolve([info("real"), info("link")] as never);

    expect((await removeSkillFolder(join(skills, "link", "SKILL.md"), found)).ok).toBe(false);
    expect((await removeSkillFolder(join(outside, "keep.txt"), found)).ok).toBe(false);
    expect((await removeSkillFolder(join(skills, "..", "outside", "SKILL.md"), found)).ok).toBe(
      false,
    );
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    expect((await removeSkillFolder(join(skills, "real", "SKILL.md"), found)).ok).toBe(true);
    expect(existsSync(join(skills, "real"))).toBe(false);
  });
});
