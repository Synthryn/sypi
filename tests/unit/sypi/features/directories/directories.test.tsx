import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { DirectoriesResult } from "../../../../../apps/sypi/src/runtime/directories-control.ts";
import { mountFeature } from "../testing.tsx";
import { directoriesFeature } from "../../../../../apps/sypi/src/features/directories/index.tsx";
import {
  DIRS_ADD,
  DIRS_OPEN,
  DIRS_REMOVE,
} from "../../../../../apps/sypi/src/features/directories/model.ts";

const unmounts: (() => Promise<void>)[] = [];
const boxes: string[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

/** A runtime that holds the workspace's directories in memory. */
class FakeDirectories {
  held: string[] = [];
  broad: string[] = [];
  refuse: string | undefined;
  control = {
    directories: {
      list: () => Promise.resolve(this.#ok()),
      add: (path: string) => {
        if (this.refuse !== undefined) return Promise.resolve({ ok: false, reason: this.refuse });
        this.held.push(path);
        return Promise.resolve(this.#ok());
      },
      remove: (path: string) => {
        this.held = this.held.filter((held) => held !== path);
        return Promise.resolve(this.#ok());
      },
    },
  } as unknown as RuntimeControl;
  #ok(): DirectoriesResult {
    return {
      ok: true,
      directories: [...this.held],
      warnings: this.held
        .filter((path) => this.broad.includes(path))
        .map((path) => ({ path, reason: `${path} is your home directory` })),
    };
  }
}

function folders() {
  const base = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-dirs-")));
  boxes.push(base);
  const workspace = join(base, "workspace");
  const other = join(base, "other-repo");
  mkdirSync(join(workspace, "inner"), { recursive: true });
  mkdirSync(other);
  writeFileSync(join(other, "file.txt"), "x");
  return { workspace, other };
}

async function mount(
  runtime: FakeDirectories,
  workspace: string,
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns?: number; rows?: number } = {},
) {
  const m = await mountFeature(directoriesFeature({ control: runtime.control }), ["palette"], {
    settings,
    workspace,
    ...size,
  });
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s1");
  m.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
  const notices = () => {
    m.client.flush();
    return Object.values(m.client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
  };
  return { ...m, notices };
}

describe("/add-dir and /dirs", () => {
  it("adds a directory by absolute or relative path and mirrors it into the app state", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    const m = await mount(runtime, workspace);
    expect(await m.actions.run(DIRS_ADD, other)).toEqual({ ok: true });
    expect(runtime.held).toEqual([other]);
    expect(m.app.get().directories).toEqual([other]);
    expect(m.notices()).toContain(`Added ${other}.`);
    // Relative to the workspace, `..` reaches a sibling.
    expect(await m.actions.run(DIRS_ADD, "../other-repo")).toMatchObject({ ok: true });
    expect(runtime.held).toEqual([other, other]);
  });

  it("/remove-dir drops a directory by the path it was added with", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    const m = await mount(runtime, workspace);
    await m.actions.run(DIRS_ADD, other);
    await m.actions.run(DIRS_REMOVE, "../other-repo");
    expect(runtime.held).toEqual([]);
    expect(m.app.get().directories ?? []).toEqual([]);
  });

  it("refuses a missing path, a file, the workspace itself and a folder inside it", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    const m = await mount(runtime, workspace);
    expect(await m.actions.run(DIRS_ADD, "")).toMatchObject({ reason: "usage: /add-dir <path>" });
    expect(await m.actions.run(DIRS_ADD, join(other, "nope"))).toMatchObject({ ok: false });
    expect(await m.actions.run(DIRS_ADD, join(other, "file.txt"))).toMatchObject({ ok: false });
    expect(await m.actions.run(DIRS_ADD, ".")).toMatchObject({ ok: false });
    expect(await m.actions.run(DIRS_ADD, "inner")).toMatchObject({ ok: false });
    expect(m.notices()).toContain("is already part of the workspace");
    expect(runtime.held).toEqual([]);
    runtime.refuse = "the profile changed elsewhere; try again";
    expect(await m.actions.run(DIRS_ADD, other)).toMatchObject({ ok: false });
    expect(m.notices()).toContain("Could not change the directories: the profile changed");
    expect(m.app.get().directories ?? []).toEqual([]);
  });

  it("lists the workspace and added directories and removes one with its button", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    const m = await mount(runtime, workspace);
    await m.actions.run(DIRS_ADD, other);
    await m.actions.run(DIRS_OPEN);
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("other-repo");
    });
    expect(m.view.frame()).toContain("workspace");
    await m.view.user.press(m.view.getByRole("button", { name: `Remove ${other}` }));
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).not.toContain("other-repo");
    });
    expect(runtime.held).toEqual([]);
    expect(m.app.get().directories).toEqual([]);
    expect(m.view.frame()).toContain("No added directories");
    expect(m.notices()).toContain("Removed");
  });

  it("warns about a broad root in the add result and beside it in /dirs, not about an ordinary one", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    runtime.broad = [other];
    const m = await mount(runtime, workspace);
    expect(await m.actions.run(DIRS_ADD, other)).toEqual({ ok: true });
    expect(m.notices()).toContain(`Warning: ${other} is your home directory`);
    await m.actions.run(DIRS_OPEN);
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Warning:");
    });
    const quiet = await mount(new FakeDirectories(), workspace);
    expect(await quiet.actions.run(DIRS_ADD, other)).toEqual({ ok: true });
    expect(quiet.notices()).not.toContain("Warning:");
  });

  it("follows the settings: the notice and the sheet words change with the value", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    const m = await mount(runtime, workspace, {
      directories: { added: "Linked {path}", title: "Roots", empty: "Nothing linked" },
    });
    await m.actions.run(DIRS_ADD, other);
    expect(m.notices()).toContain(`Linked ${other}`);
    await m.actions.run(DIRS_OPEN);
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("Roots");
    });
  });

  it("reads the workspace's directories when it is served and says so when the runtime cannot hold them", async () => {
    const { workspace, other } = folders();
    const runtime = new FakeDirectories();
    runtime.held = [other];
    const m = await mount(runtime, workspace);
    await vi.waitFor(() => expect(m.app.get().directories).toEqual([other]));
    const bare = await mount({ control: {} as RuntimeControl } as FakeDirectories, workspace);
    expect(await bare.actions.run(DIRS_ADD, other)).toMatchObject({ ok: false });
    expect(bare.notices()).toContain("This runtime cannot hold added directories");
  });
});
