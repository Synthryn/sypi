import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mountProfiles } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const TITLE = "labels.title";

describe("profiles page", () => {
  it("tells the user in the transcript when a profile's lineage file was damaged", async () => {
    const m = await mountProfiles(undefined, {
      seed: (home) => {
        const dir = join(home, "config", "profiles", "child");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "profile.json"), "{ not json");
      },
    });
    m.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
    m.client.switchSession("s1");
    m.client.flush();

    const text = Object.values(m.client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
    expect(text).toContain("Profile child: its lineage file was damaged");
  });

  it("creates a child from the page and lists the values it inherits", async () => {
    const m = await mountProfiles();
    m.store.create("work");
    m.store.setOwn("work", TITLE, "Work desk");
    await m.actions.run("profile.pick");
    await m.settle();
    await m.keys("v");
    await m.keys("{ArrowDown}");
    await m.keys("n");
    await m.keys("child");
    expect(m.frame()).toContain("inherits from work");
    await m.keys("{Enter}");
    const frame = m.frame();
    expect(frame).toContain("Created child");
    expect(frame).toContain("child \u2192 work");
    expect(frame).toContain(TITLE);
    expect(frame).toContain("Work desk");
    expect(frame).toContain("follow");
    expect(m.store.own("child")).toEqual({});
  });

  it("keeps a frozen value when the parent moves and reports the conflict", async () => {
    const m = await mountProfiles();
    m.store.create("work");
    m.store.setOwn("work", TITLE, "Work desk");
    m.store.create("child", "work");
    expect(m.store.freeze("child", TITLE).ok).toBe(true);
    expect(m.store.conflicts("child")).toEqual([]);
    m.store.setOwn("work", TITLE, "New desk");
    expect(m.store.resolved("child")[TITLE]).toBe("Work desk");
    expect(m.store.conflicts("child")).toEqual([
      { id: TITLE, frozen: "Work desk", parent: "New desk" },
    ]);

    await m.actions.run("profile.pick");
    await m.settle();
    await m.keys("v");
    await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("conflict: parent is now New desk, frozen at Work desk");
    // "take parent's" drops the frozen copy: the setting follows again and the conflict is gone.
    await m.keys("{Tab}t");
    expect(m.frame()).not.toContain("conflict:");
    expect(m.store.resolved("child")[TITLE]).toBe("New desk");
  });

  it("follows the parent live, and detach stops following", async () => {
    const m = await mountProfiles();
    m.store.create("work");
    m.store.setOwn("work", TITLE, "One");
    m.store.create("child", "work");
    expect(m.store.detach("child", TITLE).ok).toBe(true);
    m.store.setOwn("work", TITLE, "Two");
    expect(m.store.resolved("child")[TITLE]).toBe("One");
    expect(m.store.conflicts("child")).toEqual([]);
    expect(m.store.follow("child", TITLE).ok).toBe(true);
    expect(m.store.resolved("child")[TITLE]).toBe("Two");
  });

  it("switching the profile changes a drawn setting live, and a parent edit reaches the active child", async () => {
    const m = await mountProfiles();
    m.store.create("work");
    m.store.setOwn("work", TITLE, "Work desk");
    m.store.create("child", "work");
    expect(m.frame()).toContain("TITLE=SyPi");
    await m.actions.run("profile.pick", "child");
    await m.settle();
    expect(m.frame()).toContain("TITLE=Work desk");
    expect(m.settings.profile).toBe("child");
    m.store.setOwn("work", TITLE, "Late desk");
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("TITLE=Late desk");
    });
    await m.actions.run("profile.pick", "work");
    await m.settle();
    expect(m.frame()).toContain("TITLE=Late desk");
  });

  it("refuses a profile that does not exist and a duplicate name", async () => {
    const m = await mountProfiles();
    expect(m.store.create("a").ok).toBe(true);
    expect(m.store.create("a")).toMatchObject({ ok: false });
    expect(m.store.create("b", "missing")).toMatchObject({ ok: false });
    expect(m.store.create("bad name")).toMatchObject({ ok: false });
  });
});
