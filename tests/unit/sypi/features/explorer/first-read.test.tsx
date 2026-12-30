import { afterEach, expect, it, vi } from "vitest";
import type * as ExplorerGit from "../../../../../apps/sypi/src/features/explorer/git.ts";
import { explorerFeature } from "../../../../../apps/sypi/src/features/explorer/index.tsx";
import { EXPLORER_OPEN } from "../../../../../apps/sypi/src/features/explorer/model.ts";
import { signal } from "../../../../../apps/sypi/src/runtime/signal.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountFeature } from "../testing.tsx";
import { cleanup, project } from "./fixture.ts";

/** The first step of every read of the tree waits for this, to see the frame before it. */
const held = vi.hoisted(() => ({ read: Promise.resolve() }));
vi.mock("../../../../../apps/sypi/src/features/explorer/git.ts", async (importOriginal) => {
  const git = await importOriginal<typeof ExplorerGit>();
  return {
    ...git,
    repoStatus: async (workspace: string) => {
      await held.read;
      return git.repoStatus(workspace);
    },
  };
});

afterEach(cleanup);

it("says it is reading, not that nothing is there, until the first read is in", async () => {
  const workspace = project({ "src/a.ts": "a" });
  const [read, finishRead] = signal();
  held.read = read;
  const m = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
    settings: { progress: { reduceMotion: true } },
    columns: 100,
    rows: 40,
  });
  try {
    m.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace } }));
    await m.actions.run(EXPLORER_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Reading the folder");
    expect(m.view.frame()).not.toContain("Nothing to list");
    finishRead();
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("src/");
    });
    expect(m.view.frame()).not.toContain("Reading the folder");
  } finally {
    finishRead();
    await m.view.unmount();
  }
});
