import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { cleanup, project } from "../explorer/fixture.ts";
import { explorerFeature } from "../../../../../apps/sypi/src/features/explorer/index.tsx";
import { EXPLORER_OPEN } from "../../../../../apps/sypi/src/features/explorer/model.ts";
import { readWorkspace } from "../../../../../apps/sypi/src/features/home/workspace.ts";
import { readFolder } from "../../../../../apps/sypi/src/features/projects/folder.ts";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import type { Sources } from "../../../../../apps/sypi/src/features/statusline/sources.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  cleanup();
});

describe("git.enabled", () => {
  it("stops the status line's branch reads, and starts them again when turned back on", async () => {
    let reads = 0;
    const sources: Sources = {
      git: async () => (
        reads++,
        {
          branch: "feat/x",
          dirty: 0,
          staged: 0,
          unstaged: 0,
          untracked: 0,
          ahead: 0,
          behind: 0,
          added: 0,
          removed: 0,
        }
      ),
      battery: async () => null,
      versions: async () => ({}),
      load: () => ({ load1: 0, cpus: 1 }),
    };
    const settings = { statusline: { left: "git", right: "" } };
    mounted = await mountFeature(createStatusline({ sources }), ["statusline"], {
      settings: { ...settings, git: { enabled: false } },
      columns: 100,
    });
    await mounted.settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(0);
    expect(mounted.view.frame()).not.toContain("feat/x");

    mounted.config.set(configWith({ ...settings, git: { enabled: true } }));
    await vi.waitFor(async () => {
      await mounted?.settle();
      expect(mounted?.view.frame()).toContain("feat/x");
    });
    expect(reads).toBe(1);

    mounted.config.set(configWith({ ...settings, git: { enabled: false } }));
    await vi.waitFor(async () => {
      await mounted?.settle();
      expect(mounted?.view.frame()).not.toContain("feat/x");
    });
  });

  it("shows no git markers in the file tree when off, and does when on", async () => {
    const root = project({ "README.md": "hi" }, true);
    writeFileSync(join(root, "README.md"), "changed");
    for (const enabled of [false, true]) {
      mounted = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
        settings: { progress: { reduceMotion: true }, git: { enabled } },
        columns: 100,
        rows: 40,
      });
      mounted.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: root } }));
      mounted.client.switchSession("s1");
      mounted.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
      await mounted.settle();
      await mounted.actions.run(EXPLORER_OPEN);
      await vi.waitFor(async () => {
        await mounted?.settle();
        expect(mounted?.view.frame()).toContain("README.md");
      });
      expect(/README\.md\s+M/u.test(mounted.view.frame())).toBe(enabled);
      await mounted.view.unmount();
      mounted = undefined;
    }
  });

  it("reads no branch for the home card or the project list when off", async () => {
    const root = project({ "README.md": "hi" }, true);
    expect((await readWorkspace(root, [])).branch).toBeTypeOf("string");
    expect((await readWorkspace(root, [], false)).branch).toBeUndefined();
    expect((await readFolder(root)).branch).toBeTypeOf("string");
    expect(await readFolder(root, false)).toEqual({ exists: true, branch: undefined });
  });
});
