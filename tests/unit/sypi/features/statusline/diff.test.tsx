import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import {
  parseNumstat,
  type Git,
  type Sources,
} from "../../../../../apps/sypi/src/features/statusline/sources.ts";
import { eventually } from "../../../../helpers/eventually.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const base = {
  branch: "main",
  dirty: 1,
  staged: 0,
  unstaged: 1,
  untracked: 0,
  ahead: 0,
  behind: 0,
};

describe("diff segment", () => {
  it("sums text-file lines against HEAD and ignores binary files", () => {
    expect(parseNumstat("3\t1\ta.ts\n-\t-\timg.png\n10\t0\tb.ts\n")).toEqual({
      added: 13,
      removed: 1,
    });
    expect(parseNumstat("")).toEqual({ added: 0, removed: 0 });
  });

  it("shows +N and -M from the one git read (ASCII hyphen with ascii on) and hides at 0/0", async () => {
    let git: Git = { ...base, added: 12, removed: 3 };
    let reads = 0;
    const sources: Sources = {
      git: async () => (reads++, git),
      battery: async () => null,
      versions: async () => ({}),
      load: () => ({ load1: 0, cpus: 1 }),
    };
    mounted = await mountFeature(
      createStatusline({ sources, usage: () => async () => undefined }),
      ["statusline"],
      { settings: { statusline: { left: "diff", right: "" } }, columns: 100 },
    );
    const t = mounted;
    await eventually(() => expect(t.view.frame()).toContain("+12 \u22123"));
    expect(reads).toBe(1);
    t.config.set(
      configWith({ statusline: { left: "diff", right: "" }, appearance: { ascii: true } }),
    );
    await eventually(() => expect(t.view.frame()).toContain("+12 -3"));
    git = { ...base, added: 0, removed: 0 };
    t.config.set(configWith({ statusline: { left: "runtime", right: "" } }));
    await t.settle();
    t.config.set(configWith({ statusline: { left: "diff", right: "" } }));
    await eventually(() => expect(reads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await t.settle();
    expect(t.view.frame()).not.toContain("+0");
  });
});
