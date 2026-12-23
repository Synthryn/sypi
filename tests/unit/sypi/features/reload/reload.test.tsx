import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reloadFeature, RELOAD } from "../../../../../apps/sypi/src/features/reload/index.ts";
import { INSTRUCTIONS_RELOAD } from "../../../../../apps/sypi/src/features/instructions/index.tsx";
import { SKILLS_RELOAD } from "../../../../../apps/sypi/src/features/skills/index.tsx";
import { createSkills } from "../../../../../apps/sypi/src/features/skills/model.ts";
import { type SkillEntry } from "../../../../../apps/sypi/src/runtime/skill-settings.ts";
import { mountFeature } from "../testing.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const SKILL: SkillEntry = {
  id: "a",
  name: "A",
  description: "",
  path: "/x/a/SKILL.md",
  scope: "global",
  enabled: true,
};

describe("/reload", () => {
  const mount = async (auto: boolean) => {
    const ran: string[] = [];
    const m = await mountFeature(reloadFeature(), [], {
      settings: { reload: { auto } },
      before: ({ actions }) => {
        for (const id of [INSTRUCTIONS_RELOAD, SKILLS_RELOAD])
          actions.provide({ id, title: id, run: () => void ran.push(id) });
      },
    });
    cleanups.push(() => m.uninstall());
    return { m, ran };
  };

  it("with auto reload off, reads the parts again and says what", async () => {
    const { m, ran } = await mount(false);
    expect(m.actions.get(RELOAD)?.slash).toEqual(["reload", "refresh"]);
    const result = await m.actions.run(RELOAD);
    expect(ran).toEqual([INSTRUCTIONS_RELOAD, SKILLS_RELOAD]);
    expect(result).toMatchObject({ ok: true, message: "Reloaded rule files, skills." });
  });

  it("with auto reload on, is not offered, and appears when auto turns off", async () => {
    const { m } = await mount(true);
    expect(m.actions.get(RELOAD)).toBeUndefined();
    m.config.set({ ...m.config.get(), reload: { ...m.config.get().reload, auto: false } });
    expect(m.actions.get(RELOAD)).toBeDefined();
    m.config.set({ ...m.config.get(), reload: { ...m.config.get().reload, auto: true } });
    expect(m.actions.get(RELOAD)).toBeUndefined();
  });
});

describe("the skills list follows its folders", () => {
  const follow = async (root: string, auto: boolean) => {
    let reads = 0;
    const skills = createSkills(
      {
        list: () => {
          reads++;
          return Promise.resolve({ ok: true, skills: [SKILL] });
        },
      } as never,
      () => ({}) as never,
      { follow: { auto: () => auto, roots: () => [root] } },
    );
    cleanups.push(() => skills.dispose());
    await skills.refresh();
    return () => reads;
  };

  it("reads again after a file changes only while auto reload is on", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-reload-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const offReads = await follow(root, false);
    const onReads = await follow(root, true);
    // The platform watcher starts late and misses earlier writes, so write until it has seen one.
    await eventually(() => {
      writeFileSync(join(root, "SKILL.md"), "changed");
      expect(onReads()).toBeGreaterThan(1);
    });
    expect(offReads()).toBe(1);
  });
});
