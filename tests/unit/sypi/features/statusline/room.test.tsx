import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import type { Git, Sources } from "../../../../../apps/sypi/src/features/statusline/sources.ts";
import { StatusLine } from "../../../../../apps/sypi/src/features/statusline/view.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const WORKSPACE = "/work/project";

/** A page's bar as the shell mounts it, with the machine reads `sources` answers. */
function pageBar(sources: Sources): Feature {
  const feature = createStatusline({ sources });
  return {
    id: "shell-bar",
    install(context) {
      const stop = feature.install(context);
      context.slots.declare("shell.bar", () => (
        <StatusLine app={context.app} client={context.client} column={false} />
      ));
      return stop;
    },
  };
}

const row = (t: Mounted): string =>
  t.view
    .frame()
    .split("\n")
    .find((line) => line.includes("runtime")) ?? "";

describe("status line room", () => {
  it("keeps the folder when the branch arrives into a full bar, with no mark where none fits", async () => {
    const git: { answer?: (read: Git) => void } = {};
    const sources: Sources = {
      git: () => new Promise((resolve) => (git.answer = resolve)),
      battery: async () => null,
      versions: async () => ({}),
      load: () => ({ load1: 0, cpus: 1 }),
    };
    mounted = await mountFeature(pageBar(sources), ["shell.bar"], {
      columns: 40,
      settings: { statusline: { localHost: "mbp", left: "runtime,workspace", right: "git" } },
      workspace: WORKSPACE,
    });
    const t = mounted;
    await t.settle();
    expect(row(t)).toContain(WORKSPACE);
    git.answer?.({
      branch: "feature/a-long-branch-name",
      dirty: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      ahead: 0,
      behind: 0,
      added: 0,
      removed: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await t.settle();
    expect(row(t)).toContain(WORKSPACE);
    expect(row(t)).not.toContain("feature/");
  });
});
